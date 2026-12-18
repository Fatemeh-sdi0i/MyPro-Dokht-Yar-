/*
 * تطبیق نام مشتری (حالت محلی).
 * نام‌ها پیش از مقایسه یکسان می‌شوند تا «مریم  احمدی» (با فاصله‌ی اضافه) و «ي/ك» عربی با «ی/ک» فارسی
 * یک مشتری حساب شوند و مشتری تکراری ساخته نشود. خود نام ذخیره‌شده تغییر نمی‌کند مگر هنگام ثبت مشتری تازه.
 *
 * این ماژول به DOM وابسته نیست و چیزی نمی‌نویسد.
 */
(function (root) {
  "use strict";

  // نام تمیز برای نمایش و ذخیره: حروف عربی به فارسی، فاصله‌های اضافه حذف
  function clean(raw) {
    return String(raw ?? "")
      .normalize("NFC")
      .replace(/\u064A/g, "\u06CC") // ي → ی
      .replace(/\u0643/g, "\u06A9") // ك → ک
      .replace(/\s+/g, " ")
      .trim();
  }

  // کلید مقایسه: نام تمیز با حروف یکسان؛ خالی یعنی نام معتبر نیست
  function key(raw) {
    return clean(raw);
  }

  // همه‌ی مشتری‌های هم‌نام (حتی حذف‌شده‌ها)، برای تشخیص تکراری
  function sameName(customers, raw) {
    const k = key(raw);
    if (!k) return [];
    return (Array.isArray(customers) ? customers : []).filter((c) => c && key(c.name) === k);
  }

  // فقط مشتری‌های زنده‌ی هم‌نام؛ برای پیشنهاد در فرم سفارش
  function liveByName(customers, raw) {
    return sameName(customers, raw).filter((c) => !c.deletedAt);
  }

  const api = { clean, key, sameName, liveByName };
  root.CustomerMatch = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
