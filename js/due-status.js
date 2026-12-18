/*
 * محاسبه‌ی وضعیت تحویل سفارش: دیرکرد، امروز، نزدیک (تا سه روز) و بقیه.
 * فقط محاسبه است؛ چیزی را نمایش یا ذخیره نمی‌کند و به DOM و شبکه وابسته نیست.
 * تاریخ تحویل به شکل شمسی متنی (مثلاً ۱۴۰۵/۰۹/۱۴) است و با js/jalali.js به ISO تبدیل می‌شود.
 * امروز از ساعت دستگاه گرفته می‌شود، نه از TODAY_JALALI (که ثابت نمایشی است).
 */
(function (root) {
  "use strict";

  const Jal = typeof module !== "undefined" && module.exports ? require("./jalali.js") : root.Jalali;
  const DAY_MS = 86400000;
  const NEAR_DAYS = 3;

  function pad2(n) { return String(n).padStart(2, "0"); }

  /** تاریخ امروز به شکل YYYY-MM-DD بر اساس ساعت محلی دستگاه. */
  function todayIso(now = new Date()) {
    return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
  }

  /** اختلاف روزها بین دو تاریخ ISO (dueIso - todayIso)، بدون وابستگی به منطقه‌ی زمانی. */
  function dayDiff(dueIso, todayIsoStr) {
    const [dy, dm, dd] = dueIso.split("-").map(Number);
    const [ty, tm, td] = todayIsoStr.split("-").map(Number);
    return Math.round((Date.UTC(dy, dm - 1, dd) - Date.UTC(ty, tm - 1, td)) / DAY_MS);
  }

  /**
   * وضعیت تحویل یک سفارش.
   * kind:
   *   "done"  سفارش تحویل شده است؛ دیرکرد یا نزدیکی معنا ندارد
   *   "none"  تاریخ تحویل خالی، «تعیین نشده» یا نامعتبر است
   *   "late"  تاریخ گذشته و سفارش تحویل نشده (days < 0)
   *   "today" تاریخ تحویل امروز است (days = 0)
   *   "near"  بین ۱ تا ۳ روز مانده (days 1..3)
   *   "ok"    بیش از ۳ روز مانده
   */
  function dueStatus(dueText, orderStatus, todayIsoStr) {
    if (orderStatus === "delivered" || orderStatus === "cancelled") return { kind: "done", days: null, iso: null };
    const iso = Jal.jalaliStringToISO(String(dueText ?? "").trim());
    if (!iso) return { kind: "none", days: null, iso: null };
    const days = dayDiff(iso, todayIsoStr);
    let kind = "ok";
    if (days < 0) kind = "late";
    else if (days === 0) kind = "today";
    else if (days <= NEAR_DAYS) kind = "near";
    return { kind, days, iso };
  }

  const RANK = { late: 0, today: 1, near: 2 };

  /**
   * سفارش‌های نیازمند توجه (دیرکرد، امروز، نزدیک) به ترتیب اولویت: اول دیرکرد با بیشترین روز، بعد امروز، بعد نزدیک‌ترها.
   * سفارش‌های حذف‌شده (deletedAt) و تحویل‌شده و بدون تاریخ معتبر کنار گذاشته می‌شوند.
   */
  function attentionItems(orders, todayIsoStr) {
    const items = [];
    for (const order of Array.isArray(orders) ? orders : []) {
      if (!order || order.deletedAt) continue;
      const status = dueStatus(order.due, order.status, todayIsoStr);
      if (RANK[status.kind] === undefined) continue;
      items.push({ order, status });
    }
    items.sort((a, b) => RANK[a.status.kind] - RANK[b.status.kind] || a.status.days - b.status.days);
    return items;
  }

  const api = { NEAR_DAYS, todayIso, dayDiff, dueStatus, attentionItems };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.DueStatus = api;
})(typeof window !== "undefined" ? window : globalThis);
