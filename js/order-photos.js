/*
 * منطق ثبت سفارش همراه با عکس و بازیابی ثبت‌های نیمه‌کاره (R3a). بدون DOM؛ وابستگی‌ها تزریق می‌شوند.
 *
 * مالکیت: هر سفارش جدید uid تصادفی دارد. عکس‌ها با uid مالک می‌شوند و دفتر refs (LocalStore) این پیوند را ثبت می‌کند.
 * شماره‌ی سفارش هیچ نقشی در مالکیت ندارد.
 *
 * ترتیب ثبت (همه داخل LocalStore.runExclusive؛ یک قفل مشترک بین تب‌ها):
 *   ۱. دفتر journal ثبت را با شناسه‌ی عکس‌ها می‌نویسد (پیش از هر ردیف عکس).
 *   ۲. ردیف‌های عکس نسخه‌ی ۲ نوشته می‌شوند. اگر یکی شکست بخورد، ردیف‌های همین ثبت حذف می‌شوند.
 *   ۳. دفتر refs نوشته می‌شود (پیش از state).
 *   ۴. state با applyState نوشته می‌شود؛ این نقطه‌ی تثبیت است. اگر ناموفق باشد refs و ردیف‌ها برمی‌گردند.
 *   ۵. attempt در refs و journal نهایی می‌شود (اگر این مرحله شکست بخورد، بازیابی بعدی انجام می‌دهد).
 *
 * بازیابی (هنگام راه‌اندازی): برای هر attempt در journal:
 *   - اگر سفارش آن uid در state تثبیت شده باشد، attempt نهایی می‌شود.
 *   - وگرنه، فقط همان ردیف‌های همان attempt (با شرط مالک) و همان refs برگردانده می‌شوند.
 * هیچ عکسی بدون این مسیر حذف یا به سفارش دیگری متصل نمی‌شود.
 */
(function (root) {
  const LIMIT = 5;

  const MESSAGES = {
    too_many: "حداکثر ۵ عکس برای هر سفارش مجاز است",
    total_exceeded: "فضای ذخیره‌ی عکس‌ها پر است؛ عکس دیگری اضافه نمی‌شود",
    journal_pending: "یک ثبت عکس نیمه‌کاره مانده است. صفحه را تازه کنید تا بازیابی انجام شود؛ چیزی ثبت نشد.",
    uid_has_photos: "این سفارش قبلاً عکس دارد؛ ثبت تکراری انجام نشد.",
    photo_failed: "ذخیره‌ی عکس انجام نشد؛ سفارش ثبت نشد و عکس‌های این ثبت حذف شدند.",
    save_failed: "ذخیره‌ی سفارش انجام نشد؛ عکس‌های این ثبت حذف شدند و چیزی تغییر نکرد.",
    cleanup_failed: "بعضی عکس‌های ناتمام حذف نشدند؛ این موارد در بازیابی بعدی بررسی می‌شوند.",
    storage_unavailable: "ذخیره‌سازی عکس در این مرورگر در دسترس نیست",
    storage_error: "خواندن یا نوشتن عکس‌ها انجام نشد؛ چیزی تغییر نکرد.",
    no_locks: "این مرورگر قفل مشترک ندارد؛ عکس‌ها ذخیره نمی‌شوند و چیزی تغییر نکرد.",
    not_persistent: "ذخیره‌ی دائمی فعال نیست؛ عکس ذخیره نمی‌شود.",
    aux_unreadable: "دفتر عکس‌ها قابل خواندن نیست؛ ثبت عکس متوقف شد و چیزی تغییر نکرد.",
    aux_invalid: "دفتر عکس‌ها ساختار نامعتبر دارد؛ ثبت عکس متوقف شد و چیزی تغییر نکرد.",
    refs_conflict: "دفتر عکس‌ها در تب دیگری تغییر کرده؛ صفحه را تازه کنید.",
    bad_input: "عکس یا سفارش نامعتبر است",
    default: "ذخیره‌ی عکس انجام نشد",
  };

  // پیام فارسی برای کد خطای PhotoStore، LocalStore یا ImagePrep
  function messageFor(code, prepMessages) {
    if (prepMessages && prepMessages[code]) return prepMessages[code];
    if (MESSAGES[code]) return MESSAGES[code];
    if (root.PhotoStore && root.PhotoStore.MESSAGES && root.PhotoStore.MESSAGES[code]) return root.PhotoStore.MESSAGES[code];
    if (code === "key_missing" || code === "vault_unavailable" || code === "no_vault" || code === "no_webcrypto") return MESSAGES.storage_unavailable;
    return MESSAGES.default;
  }

  // ظرفیت: چند عکس دیگر جا دارد (count شامل پیش‌نمایش‌های در حال پردازش هم هست)
  function capacity(count, limit = LIMIT) {
    return Math.max(0, limit - Math.max(0, count));
  }

  function isUid(v) {
    return typeof v === "string" && /^u[0-9a-f]{32}$/.test(v);
  }

  // حذف عکس‌های یک attempt از refs و ردیف‌ها و journal؛ فقط ردیف‌های همین مالک و همین attempt
  async function rollbackAttempt(tx, PhotoStore, attempt, ownerUid, photoIds) {
    const refs = await tx.readRefs();
    const entry = refs.entries[ownerUid];
    if (entry) {
      const keep = entry.photos.filter((p) => p.attempt !== attempt);
      const entries = { ...refs.entries };
      if (keep.length === 0) delete entries[ownerUid];
      else entries[ownerUid] = { photos: keep };
      if (keep.length !== entry.photos.length) await tx.writeRefs({ entries }, refs.refsRev);
    }
    await PhotoStore.deleteRows(photoIds.map((id) => ({ id, ownerUid })));
    const j = await tx.readJournal();
    if (j.attempts[attempt]) {
      delete j.attempts[attempt];
      await tx.writeJournal(j);
    }
  }

  // نهایی‌کردن attempt پس از تثبیت سفارش: attempt در refs پاک می‌شود و از journal حذف می‌شود
  async function finalizeAttempt(tx, ownerUid, attempt) {
    const refs = await tx.readRefs();
    const entry = refs.entries[ownerUid];
    if (entry && entry.photos.some((p) => p.attempt === attempt)) {
      const entries = { ...refs.entries };
      entries[ownerUid] = { photos: entry.photos.map((p) => (p.attempt === attempt ? { id: p.id, attempt: null } : p)) };
      await tx.writeRefs({ entries }, refs.refsRev);
    }
    const j = await tx.readJournal();
    if (j.attempts[attempt]) {
      delete j.attempts[attempt];
      await tx.writeJournal(j);
    }
  }

  /**
   * ثبت یک سفارش جدید همراه با عکس‌ها.
   * @param {object} args
   * @param {object} args.LocalStore  runExclusive و نوشتن state را فراهم می‌کند
   * @param {object} args.PhotoStore
   * @param {string} args.ownerUid  uid سفارش؛ باید از پیش ساخته شده باشد
   * @param {Uint8Array[]} args.photos
   * @param {(tx: object) => Promise<void>} args.applyState  سفارش را به state اضافه و با tx.commit می‌نویسد؛ اگر ناموفق باشد خطا می‌دهد و خودش برمی‌گرداند
   */
  async function saveOrderPhotos({ LocalStore, PhotoStore, ownerUid, photos, applyState, limit = LIMIT }) {
    const fail = (code, cleanupFailed = false) => ({
      ok: false,
      code,
      message: messageFor(code) + (cleanupFailed ? " " + MESSAGES.cleanup_failed : ""),
      photoIds: [],
    });
    if (!isUid(ownerUid) || typeof applyState !== "function") return fail("bad_input");
    if (!Array.isArray(photos) || photos.length === 0) return fail("bad_input");
    if (photos.length > limit) return fail("too_many");

    try {
      return await LocalStore.runExclusive(async (tx) => {
        const journal = await tx.readJournal(); // دفتر غیرقابل‌خواندن خطا می‌دهد
        if (Object.keys(journal.attempts).length > 0) return fail("journal_pending");
        const refs = await tx.readRefs();
        if (refs.entries[ownerUid]) return fail("uid_has_photos");

        const attempt = PhotoStore.newPhotoId();
        const ids = photos.map(() => PhotoStore.newPhotoId());
        journal.attempts[attempt] = { ownerUid, photoIds: ids, createdAt: Date.now() };
        await tx.writeJournal(journal); // ۱

        const rollback = async () => {
          try {
            await rollbackAttempt(tx, PhotoStore, attempt, ownerUid, ids);
            return false;
          } catch (err) {
            return true; // باقی‌مانده در journal است و بازیابی بعدی آن را حل می‌کند
          }
        };

        try {
          for (let i = 0; i < photos.length; i += 1) {
            await PhotoStore.putOwnedPhoto({ id: ids[i], ownerUid, bytes: photos[i] }); // ۲
          }
        } catch (err) {
          const left = await rollback();
          return fail(err && err.code === "total_exceeded" ? "total_exceeded" : "photo_failed", left);
        }

        try {
          const entries = { ...refs.entries, [ownerUid]: { photos: ids.map((id) => ({ id, attempt })) } };
          await tx.writeRefs({ entries }, refs.refsRev); // ۳
        } catch (err) {
          const left = await rollback();
          return fail("save_failed", left);
        }

        try {
          await applyState(tx); // ۴: نقطه‌ی تثبیت
        } catch (err) {
          // applyState خودش state حافظه را برمی‌گرداند؛ اینجا refs و ردیف‌ها برمی‌گردند
          const refsLeft = await (async () => {
            try {
              const r = await tx.readRefs();
              const e = r.entries[ownerUid];
              if (e) {
                const entries = { ...r.entries };
                delete entries[ownerUid];
                await tx.writeRefs({ entries }, r.refsRev);
              }
              return false;
            } catch (e2) { return true; }
          })();
          const left = await rollback();
          return fail("save_failed", refsLeft || left);
        }

        try {
          await finalizeAttempt(tx, ownerUid, attempt); // ۵
        } catch (err) {
          // سفارش تثبیت شده است؛ attempt باقی‌مانده در بازیابی بعدی نهایی می‌شود
        }
        return { ok: true, code: "", message: "", photoIds: ids };
      });
    } catch (err) {
      const code = err && err.code ? err.code : "storage_error";
      return fail(code);
    }
  }

  /**
   * بازیابی ثبت‌های نیمه‌کاره در راه‌اندازی. فقط داخل قفل مشترک.
   * committedUids از state تثبیت‌شده خوانده می‌شود؛ هیچ داده‌ی دیگری لمس نمی‌شود.
   */
  async function recoverPending({ LocalStore, PhotoStore }) {
    try {
      return await LocalStore.runExclusive(async (tx) => {
        const journal = await tx.readJournal();
        const attempts = Object.keys(journal.attempts);
        const report = { ok: true, finalized: 0, rolledBack: 0, failed: [] };
        if (attempts.length === 0) return report;
        const committed = await tx.committedUids();
        for (const attempt of attempts) {
          const at = journal.attempts[attempt];
          try {
            if (committed.has(at.ownerUid)) {
              await finalizeAttempt(tx, at.ownerUid, attempt);
              report.finalized += 1;
            } else {
              await rollbackAttempt(tx, PhotoStore, attempt, at.ownerUid, at.photoIds);
              report.rolledBack += 1;
            }
          } catch (err) {
            report.failed.push(attempt);
            report.ok = false;
          }
        }
        return report;
      });
    } catch (err) {
      return { ok: false, code: err && err.code ? err.code : "storage_error", finalized: 0, rolledBack: 0, failed: [] };
    }
  }

  /**
   * مدل خواندن معتبر (R3b). فقط این تابع برای شمارش یا خلاصه‌ی عکس سفارش‌ها مجاز است.
   * هر سفارش فقط وقتی «ok» است که همه‌ی این شرط‌ها برقرار باشد:
   *   - uid آن در state تثبیت‌شده باشد (سفارش واقعاً وجود دارد)؛
   *   - هر ارجاع attempt=null داشته باشد (ثبت نهایی شده و در journal معلق نیست)؛
   *   - ردیف هر عکس موجود، نسخه‌ی ۲ و با ownerUid همان uid باشد؛
   *   - ردیف با AAD درست رمزگشایی شود.
   * ردیف‌های بدون ارجاع (یتیم) و ردیف‌های نسخه‌ی ۱ در شمارش نمی‌آیند و فقط گزارش می‌شوند.
   * هیچ داده‌ای نوشته یا حذف نمی‌شود.
   */
  async function readModel({ LocalStore, PhotoStore }) {
    try {
      return await LocalStore.runExclusive(async (tx) => {
        const refs = await tx.readRefs();
        const committed = await tx.committedUids();
        // state خوانده‌شده باید JSON معتبر با آرایه‌ی orders باشد؛ وگرنه فهرست سفارش‌ها معتبر نیست
        // و نباید از آن «صفر عکس» ساخت.
        const st = await tx.state();
        if (st && st.text !== null) {
          let parsed = null;
          try { parsed = JSON.parse(st.text); } catch (e) { parsed = null; }
          if (!parsed || !Array.isArray(parsed.orders)) {
            return { ok: false, code: "state_unreadable", orders: {}, orphanIds: [] };
          }
        }
        const orders = {};
        const referenced = new Set();
        for (const uid of Object.keys(refs.entries)) {
          const reasons = [];
          if (!committed.has(uid)) reasons.push("order_missing");
          let good = 0;
          for (const p of refs.entries[uid].photos) {
            referenced.add(p.id);
            if (p.attempt !== null) { reasons.push("not_final"); continue; }
            const row = await PhotoStore.getRow(p.id);
            if (!row) { reasons.push("row_missing"); continue; }
            if (row.v !== 2 || row.ownerUid !== uid) { reasons.push("owner_mismatch"); continue; }
            try {
              await PhotoStore.decryptRow(row);
            } catch (err) {
              reasons.push("decrypt_failed");
              continue;
            }
            good += 1;
          }
          const ok = reasons.length === 0;
          orders[uid] = { state: ok ? "ok" : "invalid", count: ok ? good : null, reasons: [...new Set(reasons)].sort() };
        }
        // سفارش ثبت‌شده‌ی معتبر که هیچ ارجاعی ندارد: یعنی هیچ عکسی ندارد و شمارش آن صفر است
        for (const uid of committed) {
          if (!isUid(uid) || Object.prototype.hasOwnProperty.call(orders, uid)) continue;
          orders[uid] = { state: "ok", count: 0, reasons: [] };
        }
        const orphanIds = (await PhotoStore.scanRows())
          .filter((r) => !referenced.has(r.id))
          .map((r) => ({ id: r.id, v: r.v, ownerUid: r.ownerUid }));
        return { ok: true, orders, orphanIds };
      });
    } catch (err) {
      return { ok: false, code: err && err.code ? err.code : "storage_error", orders: {}, orphanIds: [] };
    }
  }

  // شمارش عکس‌های یک سفارش فقط از مدل معتبر.
  // عدد صفر یعنی سفارش ثبت‌شده‌ی معتبر بدون عکس؛ null یعنی مدل ناموفق، uid نامعتبر،
  // سفارشی که در state ثبت نشده، یا سفارشی که ارجاع/ردیف نامعتبر دارد (شمارش قابل اتکا نیست).
  function photoCount(model, orderUid) {
    if (!model || !model.ok || !isUid(orderUid)) return null;
    const o = model.orders[orderUid];
    return o && o.state === "ok" ? o.count : null;
  }

  root.OrderPhotos = {
    saveOrderPhotos, recoverPending, readModel, photoCount, messageFor, capacity, isUid,
    LIMIT, MESSAGES,
  };
})(typeof window !== "undefined" ? window : globalThis);
