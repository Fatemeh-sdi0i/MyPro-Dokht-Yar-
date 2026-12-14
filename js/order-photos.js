/*
 * منطق ثبت سفارش همراه با عکس (PR C). بدون DOM؛ وابستگی‌ها تزریق می‌شوند تا در Node آزموده شود.
 *
 * ترتیب ثبت (فقط حالت محلی):
 *   ۱. اگر برای شناسه‌ی سفارش از قبل عکسی هست (یتیم از ثبت شکست‌خورده)، ثبت متوقف می‌شود؛ هیچ‌چیز حذف نمی‌شود.
 *   ۲. عکس‌ها یکی‌یکی با PhotoStore.putPhoto ذخیره می‌شوند؛ اگر یکی شکست بخورد، عکس‌های همین ثبت حذف می‌شوند.
 *   ۳. سفارش با commitOrder نوشته می‌شود (که خودش در صورت شکست، سفارش را از state برمی‌دارد).
 *   ۴. اگر commitOrder ناموفق باشد، عکس‌های همین ثبت حذف می‌شوند تا یتیم نماند.
 * آنچه در state سفارش‌ها تغییر می‌کند فقط توسط commitOrder است؛ عکس‌ها با orderId به سفارش وصل‌اند.
 */
(function (root) {
  const LIMIT = 5;

  const MESSAGES = {
    too_many: "حداکثر ۵ عکس برای هر سفارش مجاز است",
    total_exceeded: "فضای ذخیره‌ی عکس‌ها پر است؛ عکس دیگری اضافه نمی‌شود",
    leftover: "برای این شماره‌ی سفارش از ثبت قبلی عکس مانده است؛ ثبت متوقف شد و چیزی حذف نشد. لطفاً موضوع را بررسی کنید.",
    photo_failed: "ذخیره‌ی عکس انجام نشد؛ سفارش ثبت نشد و عکس‌های این ثبت حذف شدند.",
    save_failed: "ذخیره‌ی سفارش انجام نشد؛ عکس‌های این ثبت حذف شدند و چیزی تغییر نکرد.",
    cleanup_failed: "بعضی عکس‌های ناتمام حذف نشدند؛ پیش از ثبت دوباره همین شماره، باید بررسی شوند.",
    storage_unavailable: "ذخیره‌سازی عکس در این مرورگر در دسترس نیست",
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

    if (photos.length === 0) {
      const committed = await commitOrder();
      return committed ? { ok: true, message: "", photoIds: [], cleanupFailed: [] } : fail("save_failed");
    }

    const leftover = await PhotoStore.listPhotos(orderId);
    if (leftover.length > 0) return fail("leftover");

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

  root.OrderPhotos = { saveOrderWithPhotos, messageFor, capacity, LIMIT, MESSAGES };
})(typeof window !== "undefined" ? window : globalThis);
