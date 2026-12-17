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
    confirm_required: "برای این کار تأیید صریح لازم است؛ چیزی تغییر نکرد.",
    stale_view: "این فهرست قدیمی شده است (در تب دیگری تغییر کرده). صفحه را تازه کنید؛ چیزی تغییر نکرد.",
    not_found: "این عکس دیگر وجود ندارد؛ فهرست را تازه کنید.",
    not_deletable: "عکس‌های سالم یا در حال ثبت از اینجا حذف نمی‌شوند.",
    not_attachable: "این عکس قابل وصل کردن نیست؛ ابتدا وضعیت آن را بررسی کنید.",
    target_missing: "سفارش مقصد در فهرست نیست؛ وصل انجام نشد.",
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

  /*
   * طبقه‌بندی هر عکس (R4). همه‌ی بخش‌ها (مدل خواندن، پنل بررسی و اقدام‌ها) از همین یک اسکن استفاده می‌کنند.
   *   A: ارجاع نهایی، سفارش تثبیت‌شده، ردیف سالم  → سالم (شمارش می‌شود؛ هرگز خودکار یا دستی حذف نمی‌شود)
   *   B: ارجاع نهایی و سالم، ولی سفارش در state نیست (سفارش حذف یا ناقص) → فقط با تأیید حذف یا وصل
   *   C: ارجاع با attempt معلق → منتظر بازیابی؛ هیچ اقدامی ندارد
   *   D: ارجاع بدون ردیف عکس → فقط با تأیید حذف ارجاع
   *   E: ردیف مالک نادرست یا رمزگشایی ناموفق → فقط با تأیید حذف ردیف
   *   F: ردیف بدون ارجاع (یتیم؛ نسخه‌ی ۱ یا ۲) → با تأیید حذف یا وصل به یک سفارش
   * هیچ عکسی خودکار حذف یا به سفارش دیگری وصل نمی‌شود.
   */
  async function scanLocked(tx, PhotoStore) {
    const refs = await tx.readRefs();
    const committed = await tx.committedUids();
    const items = [];
    const referenced = new Set();
    const orderReasons = {};
    for (const uid of Object.keys(refs.entries)) {
      const reasons = new Set();
      if (!committed.has(uid)) reasons.add("order_missing");
      for (const p of refs.entries[uid].photos) {
        referenced.add(p.id);
        const item = { uid, id: p.id, attempt: p.attempt, ownerUid: uid, status: "ok", class: "A", legacy: false, orderId: null };
        if (p.attempt !== null) {
          item.status = "not_final"; item.class = "C";
        } else {
          const row = await PhotoStore.getRow(p.id);
          if (!row) { item.status = "row_missing"; item.class = "D"; }
          else if (row.v !== 2 || row.ownerUid !== uid) { item.status = "owner_mismatch"; item.class = "E"; }
          else {
            try { await PhotoStore.decryptRow(row); } catch (err) { item.status = "decrypt_failed"; item.class = "E"; }
          }
          if (item.class === "A" && !committed.has(uid)) item.class = "B";
        }
        if (item.status !== "ok" && item.status !== "not_final") reasons.add(item.status);
        if (item.status === "not_final") reasons.add("not_final");
        items.push(item);
      }
      orderReasons[uid] = [...reasons].sort();
    }
    const orphans = [];
    for (const r of await PhotoStore.scanRows()) {
      if (referenced.has(r.id)) continue;
      orphans.push({ id: r.id, class: "F", v: r.v, ownerUid: r.v === 2 ? r.ownerUid : null, orderId: r.v === 1 ? r.orderId : null, legacy: r.v === 1, size: r.size, createdAt: r.createdAt });
    }
    return { refs, committed, items, orphans, orderReasons };
  }

  // مدل خواندن معتبر (R3b، با R4 هم‌راستا): سفارش ok است وقتی همه‌ی عکس‌هایش کلاس A باشند.
  async function readModel({ LocalStore, PhotoStore }) {
    try {
      return await LocalStore.runExclusive(async (tx) => {
        // state خوانده‌شده باید JSON معتبر با آرایه‌ی orders باشد (R3b)؛ وگرنه فهرست سفارش‌ها معتبر نیست
        // و نباید از آن «صفر عکس» ساخت.
        const st = await tx.state();
        if (st && st.text !== null) {
          let parsed = null;
          try { parsed = JSON.parse(st.text); } catch (e) { parsed = null; }
          if (!parsed || !Array.isArray(parsed.orders)) {
            return { ok: false, code: "state_unreadable", orders: {}, orphanIds: [] };
          }
        }
        const s = await scanLocked(tx, PhotoStore);
        const orders = {};
        for (const uid of Object.keys(s.orderReasons)) {
          const mine = s.items.filter((i) => i.uid === uid);
          const reasons = new Set(s.orderReasons[uid]);
          const bad = mine.some((i) => i.class !== "A");
          const ok = !bad && reasons.size === 0;
          orders[uid] = { state: ok ? "ok" : "invalid", count: ok ? mine.length : null, reasons: [...reasons].sort() };
        }
        // سفارش ثبت‌شده‌ی معتبر که هیچ ارجاعی ندارد: هیچ عکسی ندارد و شمارش آن صفر است (R3b)
        for (const uid of s.committed) {
          if (!isUid(uid) || Object.prototype.hasOwnProperty.call(orders, uid)) continue;
          orders[uid] = { state: "ok", count: 0, reasons: [] };
        }
        return { ok: true, orders, orphanIds: s.orphans.map((o) => ({ id: o.id, v: o.v, ownerUid: o.ownerUid })) };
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

  // ارجاع‌ها بدون عکس‌های حذف‌شده؛ سفارشی که فهرست عکسش خالی شود، ورودی‌اش هم حذف می‌شود (ورودی خالی نمی‌ماند)
  function entriesWithout(refs, shouldDrop) {
    const entries = {};
    for (const uid of Object.keys(refs.entries)) {
      const photos = refs.entries[uid].photos.filter((p) => !shouldDrop(uid, p));
      if (photos.length > 0) entries[uid] = { photos };
    }
    return entries;
  }

  // کلید حذف یک ردیف از روی ردیف واقعی آن (مالک واقعی، نه مالک ادعایی ارجاع)
  function rowKey(row) {
    return row.v === 2 ? { id: row.id, ownerUid: row.ownerUid } : { id: row.id, legacy: true, orderId: row.orderId };
  }

  // پنل بررسی (R4): طبقه‌بندی کامل به‌همراه revision دفتر refs برای CAS اقدام‌ها (تب‌های دیگر).
  // counts: شمارش ارجاع‌ها به تفکیک کلاس (هر ارجاع یک کلاس)؛ orphans: ردیف‌های بدون ارجاع (F)؛
  // rows: تعداد ردیف‌های واقعی در پایگاه = ارجاع‌های دارای ردیف + یتیم‌ها (ارجاع D ردیف ندارد).
  async function classify({ LocalStore, PhotoStore }) {
    try {
      return await LocalStore.runExclusive(async (tx) => {
        const s = await scanLocked(tx, PhotoStore);
        const counts = { A: 0, B: 0, C: 0, D: 0, E: 0, F: s.orphans.length };
        for (const i of s.items) counts[i.class] += 1;
        const rows = s.items.filter((i) => i.status !== "row_missing").length + s.orphans.length;
        const journal = await LocalStore.photoJournalState();
        return { ok: true, refsRev: s.refs.refsRev, counts, rows, items: s.items, orphans: s.orphans, journal };
      });
    } catch (err) {
      return { ok: false, code: err && err.code ? err.code : "storage_error", counts: {}, rows: 0, items: [], orphans: [], journal: null };
    }
  }

  // حذف یک عکس با تأیید: کلاس‌های B، D، E، F. A و C هرگز حذف نمی‌شوند.
  // ترتیب: ارجاع (CAS) سپس ردیف. اگر حذف ردیف شکست بخورد، ارجاع رفته و ردیف یتیم (F) می‌ماند و گزارش می‌شود.
  // فقط همان یک شناسه تغییر می‌کند؛ ارجاع‌های دیگر سفارش‌ها دست‌نخورده‌اند.
  async function deleteItem({ LocalStore, PhotoStore, id, expectedRefsRev, confirmed }) {
    if (confirmed !== true) return { ok: false, code: "confirm_required" };
    try {
      return await LocalStore.runExclusive(async (tx) => {
        const s = await scanLocked(tx, PhotoStore);
        if (s.refs.refsRev !== expectedRefsRev) return { ok: false, code: "stale_view" };
        const item = s.items.find((i) => i.id === id) || null;
        const orphan = s.orphans.find((o) => o.id === id) || null;
        const target = item || orphan;
        if (!target) return { ok: false, code: "not_found" };
        if (target.class === "A" || target.class === "C") return { ok: false, code: "not_deletable" };
        if (item) {
          await tx.writeRefs({ entries: entriesWithout(s.refs, (uid, p) => p.id === id && uid === item.uid) }, s.refs.refsRev);
        }
        if (target.class !== "D") {
          const row = await PhotoStore.getRow(id);
          if (row) {
            try {
              await PhotoStore.deleteRows([rowKey(row)]);
            } catch (err) {
              return { ok: false, code: "cleanup_failed", partial: item !== null, id };
            }
          }
        }
        return { ok: true, deleted: id, class: target.class };
      });
    } catch (err) {
      return { ok: false, code: err && err.code ? err.code : "storage_error" };
    }
  }

  // uid تازه برای سفارش قدیمی (بدون uid): تصادفی ۱۲۸ بیتی؛ بدون جایگزین (مثل newOrderUid)
  function newUid() {
    const b = new Uint8Array(16);
    globalThis.crypto.getRandomValues(b);
    return "u" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  }

  function actionError(code) {
    const e = new Error(MESSAGES[code] || MESSAGES.default);
    e.code = code;
    return e;
  }

  // وصل یک عکس (کلاس B یا F) به یک سفارش، با تأیید. عکس دوباره با AAD مالک جدید رمزنگاری می‌شود.
  // هدف: toUid (سفارش دارای uid) یا toLegacyId (سفارش قدیمی بدون uid؛ uid تازه با assignUid(tx, legacyId, uid) داده می‌شود).
  // assignUid باید داخل همان قفل، uid را روی سفارش بگذارد و state را تثبیت کند؛ اگر ناموفق باشد خطا یا {ok:false} برمی‌گرداند.
  // ترتیب: ردیف جدید → uid سفارش قدیمی (تثبیت state) → refs (CAS) → حذف ردیف قدیم.
  // شکست پیش از refs، ردیف جدید را حذف می‌کند. اگر فقط refs شکست بخورد، سفارش قدیمی uid می‌ماند (بدون عکس؛ بی‌ضرر).
  async function attachItem({ LocalStore, PhotoStore, id, toUid, toLegacyId, assignUid, expectedRefsRev, confirmed }) {
    if (confirmed !== true) return { ok: false, code: "confirm_required" };
    const legacy = toLegacyId !== undefined && toLegacyId !== null;
    if (legacy ? (typeof toLegacyId !== "string" || !toLegacyId || typeof assignUid !== "function") : !isUid(toUid)) {
      return { ok: false, code: "bad_input" };
    }
    try {
      return await LocalStore.runExclusive(async (tx) => {
        const s = await scanLocked(tx, PhotoStore);
        if (s.refs.refsRev !== expectedRefsRev) return { ok: false, code: "stale_view" };
        const item = s.items.find((i) => i.id === id) || null;
        const orphan = s.orphans.find((o) => o.id === id) || null;
        const target = item || orphan;
        if (!target) return { ok: false, code: "not_found" };
        if (target.class !== "B" && target.class !== "F") return { ok: false, code: "not_attachable" };
        if (!legacy && !s.committed.has(toUid)) return { ok: false, code: "target_missing" };
        const targetUid = legacy ? newUid() : toUid;
        if (!legacy && (s.refs.entries[toUid] ? s.refs.entries[toUid].photos.length : 0) >= LIMIT) return { ok: false, code: "too_many" };
        const row = await PhotoStore.getRow(id);
        if (!row) return { ok: false, code: "not_found" };
        const bytes = await PhotoStore.decryptRow(row);
        const newId = PhotoStore.newPhotoId();
        await PhotoStore.putOwnedPhoto({ id: newId, ownerUid: targetUid, bytes });
        try {
          if (legacy) {
            const got = await assignUid(tx, toLegacyId, targetUid);
            if (!got || got.ok !== true) throw actionError((got && got.code) || "target_missing");
          }
          const entries = entriesWithout(s.refs, (uid, p) => p.id === id && item !== null && uid === item.uid);
          entries[targetUid] = { photos: [...(entries[targetUid] ? entries[targetUid].photos : []), { id: newId, attempt: null }] };
          await tx.writeRefs({ entries }, s.refs.refsRev);
        } catch (err) {
          await PhotoStore.deleteRows([{ id: newId, ownerUid: targetUid }]);
          throw err;
        }
        let cleanup = "done";
        try {
          await PhotoStore.deleteRows([rowKey(row)]);
        } catch (err) {
          cleanup = "old_row_kept";
        }
        return { ok: true, attached: id, newId, toUid: targetUid, legacy, cleanup };
      });
    } catch (err) {
      return { ok: false, code: err && err.code ? err.code : "storage_error" };
    }
  }

  // بایگانی دفتر ثبت خراب با تأیید (A4)
  async function archiveJournal({ LocalStore, confirmed }) {
    try {
      const res = await LocalStore.runExclusive((tx) => tx.archiveJournal(confirmed));
      return { ok: true, ...res };
    } catch (err) {
      return { ok: false, code: err && err.code ? err.code : "storage_error" };
    }
  }

  // نمای عکس‌های یک سفارش برای نمایش (فقط خواندنی). قانون اعتبار همان readModel است:
  // سفارش ثبت‌شده، همه‌ی ارجاع‌ها نهایی، و هر ردیف کلاس A و قابل رمزگشایی.
  // فقط عکس‌های همین uid برمی‌گردند؛ ردیف‌های یتیم و عکس سفارش‌های دیگر هرگز نمی‌آیند.
  // اگر سفارش معتبر نباشد، هیچ بایتی برنمی‌گردد.
  async function orderPhotoView({ LocalStore, PhotoStore }, orderUid) {
    if (!isUid(orderUid)) return { ok: false, code: "bad_input" };
    try {
      return await LocalStore.runExclusive(async (tx) => {
        const st = await tx.state();
        if (st && st.text !== null) {
          let parsed = null;
          try { parsed = JSON.parse(st.text); } catch (e) { parsed = null; }
          if (!parsed || !Array.isArray(parsed.orders)) return { ok: false, code: "state_unreadable" };
        }
        const s = await scanLocked(tx, PhotoStore);
        if (!s.committed.has(orderUid)) return { ok: false, code: "order_missing" };
        const mine = s.items.filter((i) => i.uid === orderUid);
        const reasons = [...(s.orderReasons[orderUid] || [])].sort();
        const bad = reasons.length > 0 || mine.some((i) => i.class !== "A");
        if (bad) return { ok: true, state: "invalid", photos: [], reasons };
        const photos = [];
        for (const it of mine) {
          const row = await PhotoStore.getRow(it.id);
          if (!row) return { ok: true, state: "invalid", photos: [], reasons: ["row_missing"] };
          photos.push({ id: it.id, bytes: await PhotoStore.decryptRow(row) });
        }
        return { ok: true, state: "ok", photos, reasons: [] };
      });
    } catch (err) {
      return { ok: false, code: err && err.code ? err.code : "storage_error" };
    }
  }

  root.OrderPhotos = {
    saveOrderPhotos, recoverPending, readModel, orderPhotoView, photoCount, classify, deleteItem, attachItem, archiveJournal, messageFor, capacity, isUid, newUid,
    LIMIT, MESSAGES,
  };
})(typeof window !== "undefined" ? window : globalThis);
