/*
 * منطق ثبت سفارش همراه با عکس (PR C) و پاک‌سازی عکس‌های باقی‌مانده. بدون DOM؛ وابستگی‌ها تزریق می‌شوند تا در Node آزموده شود.
 *
 * ترتیب ثبت (فقط حالت محلی، همیشه زیر قفل مشترک بین تب‌ها اگر Web Locks باشد):
 *   ۱. اگر برای شناسه‌ی سفارش عکسی باقی مانده، ثبت متوقف می‌شود؛ هیچ‌چیز حذف نمی‌شود.
 *      (این بررسی برای سفارش بدون عکس هم انجام می‌شود تا عکس یتیم به سفارش جدید وصل نشود.)
 *   ۲. عکس‌ها یکی‌یکی با PhotoStore.putPhoto ذخیره می‌شوند؛ اگر یکی شکست بخورد، عکس‌های همین ثبت حذف می‌شوند.
 *   ۳. سفارش با commitOrder نوشته می‌شود (که خودش در صورت شکست، سفارش را از state برمی‌دارد).
 *   ۴. اگر commitOrder ناموفق باشد، عکس‌های همین ثبت حذف می‌شوند تا یتیم نماند.
 *
 * پاک‌سازی عکس باقی‌مانده (فقط با تأیید صریح کاربر و فقط برای یک شماره‌ی مشخص):
 *   - هیچ سفارشی، فعال یا حذف‌شده‌ی نرم، با همان شماره نباشد. فهرست از ذخیره‌ی تأییدشده خوانده می‌شود.
 *   - داده‌ی سفارش‌ها کامل و معتبر خوانده شده باشد (loadKnownIds در غیر این صورت null می‌دهد).
 *   - قفل مشترک با ifAvailable گرفته شود؛ اگر Web Locks نباشد یا قفل آزاد نباشد، هیچ حذفی انجام نمی‌شود.
 *   - حذف با PhotoStore.deleteOrderPhotos در یک تراکنش انجام می‌شود؛ یا همه حذف می‌شوند یا هیچ‌کدام.
 */
(function (root) {
  const LIMIT = 5;
  // نام قفل مشترک بین تب‌ها: ثبت سفارش با عکس و پاک‌سازی عکس باقی‌مانده را سریال می‌کند
  const LOCK_NAME = "dokhtyar-order-photos";

  const MESSAGES = {
    too_many: "حداکثر ۵ عکس برای هر سفارش مجاز است",
    total_exceeded: "فضای ذخیره‌ی عکس‌ها پر است؛ عکس دیگری اضافه نمی‌شود",
    leftover: "برای این شماره‌ی سفارش از ثبت قبلی عکس مانده است؛ ثبت متوقف شد و چیزی حذف نشد. برای پاک‌سازی آن، از بخش زیر فرم استفاده کنید.",
    photo_failed: "ذخیره‌ی عکس انجام نشد؛ سفارش ثبت نشد و عکس‌های این ثبت حذف شدند.",
    save_failed: "ذخیره‌ی سفارش انجام نشد؛ عکس‌های این ثبت حذف شدند و چیزی تغییر نکرد.",
    cleanup_failed: "بعضی عکس‌های ناتمام حذف نشدند؛ پیش از ثبت دوباره همین شماره، باید بررسی شوند.",
    storage_unavailable: "ذخیره‌سازی عکس در این مرورگر در دسترس نیست",
    storage_error: "خواندن عکس‌های ذخیره‌شده انجام نشد؛ ثبت متوقف شد و چیزی تغییر نکرد.",
    no_lock: "پاک‌سازی عکس‌های باقی‌مانده در این مرورگر امن نیست و انجام نشد. داده‌ها تغییری نکردند.",
    busy: "در تب دیگری ثبت یا پاک‌سازی در جریان است؛ کمی صبر کنید و دوباره تلاش کنید. چیزی حذف نشد.",
    state_unverified: "داده‌ی سفارش‌ها کامل و معتبر خوانده نشد؛ پاک‌سازی انجام نشد.",
    order_exists: "برای این شماره‌ی سفارش، سفارشی در داده‌ها وجود دارد؛ این عکس‌ها یتیم نیستند و حذف نشدند.",
    none: "عکس باقی‌مانده‌ای برای این شماره پیدا نشد.",
    id_taken: "این شماره‌ی سفارش قبلاً برای یک سفارش ثبت‌شده استفاده شده و این صفحه آن را نمی‌بیند. برای ثبت، صفحه را تازه کنید. تا آن موقع چیزی ثبت یا حذف نشده است.",
    cleanup_delete_failed: "حذف عکس‌های باقی‌مانده انجام نشد؛ هیچ عکسی حذف نشد و عکس‌های معتبر دست‌نخورده ماندند.",
    default: "ذخیره‌ی عکس انجام نشد",
  };

  // پیام فارسی برای کد خطای PhotoStore یا ImagePrep
  function messageFor(code, prepMessages) {
    if (prepMessages && prepMessages[code]) return prepMessages[code];
    if (MESSAGES[code]) return MESSAGES[code];
    if (code === "key_missing" || code === "vault_unavailable" || code === "no_vault" || code === "no_webcrypto") return MESSAGES.storage_unavailable;
    return MESSAGES.default;
  }

  // ظرفیت: چند عکس دیگر جا دارد (count شامل پیش‌نمایش‌های در حال پردازش هم هست)
  function capacity(count, limit = LIMIT) {
    return Math.max(0, limit - Math.max(0, count));
  }

  async function cleanup(PhotoStore, ids) {
    const failed = [];
    for (const id of ids) {
      try { await PhotoStore.deletePhoto(id); } catch (e) { failed.push(id); }
    }
    return failed;
  }

  function hasLocks(locks) {
    return Boolean(locks && typeof locks.request === "function");
  }

  // اجرای fn زیر قفل مشترک. بدون Web Locks، fn بدون قفل اجرا می‌شود؛ در آن حالت پاک‌سازی هم انجام نمی‌شود.
  function withLock(locks, fn) {
    if (!hasLocks(locks)) return fn();
    return locks.request(LOCK_NAME, () => fn());
  }

  /**
   * توضیح یک توقف «leftover» برای کاربر: آیا شماره را سفارش معتبری دارد (کاربر باید صفحه را تازه کند)،
   * یا واقعاً عکس یتیم است (پاک‌سازی تأییدشده ممکن است)، یا وضعیت قابل تشخیص نیست.
   */
  async function explainLeftover({ orderId, PhotoStore, loadKnownIds }) {
    const r = await inspectLeftover({ orderId, PhotoStore, loadKnownIds });
    if (r.code === "order_exists") return { kind: "id_taken", message: MESSAGES.id_taken };
    if (r.ok) return { kind: "orphan", message: MESSAGES.leftover };
    if (r.code === "none") return { kind: "gone", message: MESSAGES.none };
    return { kind: "unknown", message: MESSAGES.leftover };
  }

  // بررسی مالکیت فقط خواندنی: یتیم است اگر هیچ سفارشی (فعال یا حذف‌شده) با این شماره نباشد
  async function ownershipCheck(orderId, PhotoStore, loadKnownIds) {
    const known = await loadKnownIds();
    if (!known || typeof known.has !== "function") return { code: "state_unverified" };
    if (known.has(orderId)) return { code: "order_exists" };
    const rows = await PhotoStore.listPhotos(orderId);
    if (rows.length === 0) return { code: "none" };
    const bytes = rows.reduce((s, r) => s + (Number(r.size) || 0), 0);
    return { count: rows.length, bytes };
  }

  function failure(code) {
    return { ok: false, code, message: MESSAGES[code] || MESSAGES.default, count: 0, bytes: 0 };
  }

  // فقط برای نمایش تعداد و حجم پیش از تأیید کاربر؛ چیزی حذف نمی‌کند
  async function inspectLeftover({ orderId, PhotoStore, loadKnownIds, locks }) {
    // بدون قفل مشترک حتی نمایش هم معنا ندارد: پاک‌سازی در این مرورگر انجام نمی‌شود، پس پیام همان را می‌گوید
    if (locks !== undefined && !hasLocks(locks)) return failure("no_lock");
    try {
      const c = await ownershipCheck(orderId, PhotoStore, loadKnownIds);
      if (c.code) return failure(c.code);
      return { ok: true, code: "", message: "", count: c.count, bytes: c.bytes };
    } catch (err) {
      return failure("storage_error");
    }
  }

  /**
   * پاک‌سازی عکس‌های باقی‌مانده‌ی یک شماره‌ی سفارش. فقط پس از تأیید صریح کاربر فراخوانده شود.
   * @param {object} args
   * @param {string} args.orderId
   * @param {object} args.PhotoStore
   * @param {object} args.locks  navigator.locks (اگر نباشد، انجام نمی‌شود)
   * @param {() => Promise<Set<string>|null>} args.loadKnownIds  شماره‌های همه‌ی سفارش‌ها از ذخیره‌ی تأییدشده؛ null یعنی نامعتبر
   */
  async function clearLeftover({ orderId, PhotoStore, locks, loadKnownIds }) {
    if (!hasLocks(locks)) return failure("no_lock");
    let result = failure("busy");
    try {
      await locks.request(LOCK_NAME, { ifAvailable: true }, async (lock) => {
        if (!lock) return; // قفل آزاد نبود: هیچ‌چیز انجام نمی‌شود
        let check;
        try {
          check = await ownershipCheck(orderId, PhotoStore, loadKnownIds);
        } catch (err) {
          result = failure("storage_error");
          return;
        }
        if (check.code) { result = failure(check.code); return; }
        try {
          const count = await PhotoStore.deleteOrderPhotos(orderId); // یک تراکنش: همه یا هیچ
          result = { ok: true, code: "", message: "", count, bytes: check.bytes };
        } catch (err) {
          result = failure("cleanup_delete_failed");
        }
      });
    } catch (err) {
      return failure("no_lock");
    }
    return result;
  }

  /**
   * @param {object} args
   * @param {string} args.orderId  شناسه‌ی سفارش (پیش از ذخیره مشخص است)
   * @param {Uint8Array[]} args.photos  خروجی آماده‌شده‌ی ImagePrep
   * @param {object} args.PhotoStore
   * @param {() => Promise<boolean>} args.commitOrder  سفارش را می‌نویسد؛ false یعنی نوشته نشد و خودش برگردانده است
   * @returns {Promise<{ok: boolean, code?: string, message: string, photoIds: string[], cleanupFailed: string[]}>}
   */
  async function saveOrderWithPhotos({ orderId, photos, PhotoStore, commitOrder, limit = LIMIT }) {
    const fail = (code, extra = {}) => {
      const cleanupFailed = extra.cleanupFailed || [];
      const message = messageFor(code) + (cleanupFailed.length ? " " + MESSAGES.cleanup_failed : "");
      return { ok: false, code, message, photoIds: [], cleanupFailed };
    };
    if (!Array.isArray(photos) || photos.length > limit) return fail("too_many");

    // عکس باقی‌مانده حتی برای سفارش بدون عکس ثبت را متوقف می‌کند، تا به سفارش جدید وصل نشود
    let leftover = [];
    try {
      leftover = await PhotoStore.listPhotos(orderId);
    } catch (err) {
      // بدون ذخیره‌ساز در دسترس، عکسی هم وجود ندارد که به سفارش وصل شود: سفارش بدون عکس ادامه می‌یابد
      if (photos.length === 0 && err && err.code === "storage_unavailable") leftover = [];
      else return fail(err && err.code ? err.code : "storage_error");
    }
    if (leftover.length > 0) return fail("leftover");

    if (photos.length === 0) {
      const committed = await commitOrder();
      return committed ? { ok: true, message: "", photoIds: [], cleanupFailed: [] } : fail("save_failed");
    }

    const ids = [];
    for (const bytes of photos) {
      try {
        ids.push(await PhotoStore.putPhoto(orderId, bytes));
      } catch (err) {
        const failed = await cleanup(PhotoStore, ids);
        return fail(err && err.code === "total_exceeded" ? "total_exceeded" : "photo_failed", { cleanupFailed: failed });
      }
    }

    let committed = false;
    try {
      committed = await commitOrder();
    } catch (err) {
      committed = false;
    }
    if (committed) return { ok: true, message: "", photoIds: ids, cleanupFailed: [] };

    const failed = await cleanup(PhotoStore, ids);
    return fail("save_failed", { cleanupFailed: failed });
  }

  root.OrderPhotos = {
    saveOrderWithPhotos, inspectLeftover, explainLeftover, clearLeftover, withLock, messageFor, capacity,
    LIMIT, LOCK_NAME, MESSAGES,
  };
})(typeof window !== "undefined" ? window : globalThis);
