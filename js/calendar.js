/*
 * منطق تقویم کاری و تحویل سفارش‌ها (فقط محاسبه؛ به DOM و شبکه وابسته نیست).
 * تاریخ‌ها با js/jalali.js (شمسی ↔ میلادی) و وضعیت تحویل با js/due-status.js محاسبه می‌شوند.
 * هفته از شنبه شروع می‌شود (تقویم شمسی).
 *  - سفارش لغوشده و حذف‌شده در تقویم نمایش داده نمی‌شوند.
 *  - سفارش بدون تاریخ تحویل معتبر در شبکه‌ی روز و هفته نمی‌آید (از سایر بخش‌ها حذف نمی‌شود).
 *  - سفارش تحویل‌شده با kind = "delivered" و دیرکرد با kind = "late" برچسب می‌خورد.
 */
(function (root) {
  "use strict";

  const Jal = typeof module !== "undefined" && module.exports ? require("./jalali.js") : root.Jalali;
  const Due = typeof module !== "undefined" && module.exports ? require("./due-status.js") : root.DueStatus;

  const BUSY_THRESHOLD = 3; // روزی که این تعداد یا بیشتر سفارش دارد «شلوغ» است
  const WEEKDAYS = ["شنبه", "یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه"];
  const MONTHS = ["فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"];

  const pad2 = (n) => String(n).padStart(2, "0");
  const DAY_MS = 86400000;

  function isoFromDate(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }
  function dateFromIso(iso) {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(y, m - 1, d);
  }
  function addDaysIso(iso, n) {
    const d = dateFromIso(iso);
    d.setDate(d.getDate() + n);
    return isoFromDate(d);
  }
  /** شاخص روز هفته با شنبه = 0 */
  function weekdayIndex(iso) {
    return (dateFromIso(iso).getDay() + 1) % 7;
  }
  /** شنبه‌ی همان هفته‌ی iso */
  function weekStartIso(iso) {
    return addDaysIso(iso, -weekdayIndex(iso));
  }
  function jalaliParts(iso) {
    const [y, m, d] = iso.split("-").map(Number);
    return Jal.gregorianToJalali(y, m, d);
  }
  /** تاریخ شمسی (jy, jm, jd) به ISO؛ اگر روز در آن ماه نباشد null */
  function isoFromJalali(jy, jm, jd) {
    return Jal.jalaliStringToISO(`${jy}/${pad2(jm)}/${pad2(jd)}`);
  }
  /** طول ماه شمسی: ۳۱ برای ۱..۶، ۳۰ برای ۷..۱۱، و اسفند ۲۹ یا ۳۰ بسته به کبیسه */
  function monthLength(jy, jm) {
    if (jm <= 6) return 31;
    if (jm <= 11) return 30;
    return isoFromJalali(jy, 12, 30) ? 30 : 29;
  }
  /**
   * ماه شمسی برای نمایش: شبکه‌ی ۷ ستونه از شنبه.
   * cells: آرایه‌ای از { iso, jd, inMonth } به‌اندازه‌ی مضرب ۷ (روزهای خارج از ماه هم هستند تا شبکه کامل شود).
   */
  function buildMonth(jy, jm, todayIso) {
    const first = isoFromJalali(jy, jm, 1);
    const lead = weekdayIndex(first);
    const len = monthLength(jy, jm);
    const cells = [];
    for (let i = 0; i < lead; i++) {
      const iso = addDaysIso(first, i - lead);
      cells.push({ iso, jd: jalaliParts(iso).jd, inMonth: false, isToday: iso === todayIso });
    }
    for (let d = 1; d <= len; d++) {
      const iso = isoFromJalali(jy, jm, d);
      cells.push({ iso, jd: d, inMonth: true, isToday: iso === todayIso });
    }
    while (cells.length % 7 !== 0) {
      const last = cells[cells.length - 1].iso;
      const iso = addDaysIso(last, 1);
      cells.push({ iso, jd: jalaliParts(iso).jd, inMonth: false, isToday: iso === todayIso });
    }
    return { jy, jm, label: `${MONTHS[jm - 1]} ${jy}`, cells };
  }
  /** هفت روز از شنبه‌ی هفته‌ی iso */
  function weekDays(anchorIso, todayIso) {
    const start = weekStartIso(anchorIso);
    const out = [];
    for (let i = 0; i < 7; i++) {
      const iso = addDaysIso(start, i);
      out.push({ iso, jd: jalaliParts(iso).jd, weekday: WEEKDAYS[i], isToday: iso === todayIso });
    }
    return out;
  }
  /** جابه‌جایی ماه شمسی به اندازه‌ی delta (مثلاً -1 یا +1) */
  function shiftMonth(jy, jm, delta) {
    const idx = jy * 12 + (jm - 1) + delta;
    return { jy: Math.floor(idx / 12), jm: (idx % 12) + 1 };
  }

  /** اعمال فیلتر نوع و وضعیت. kind: "all" | "sewing" | "repair"؛ state: "all" | "open" | "delivered" */
  function passesFilter(order, kind, state) {
    if (kind !== "all" && order.type !== kind) return false;
    if (state === "open" && order.status === "delivered") return false;
    if (state === "delivered" && order.status !== "delivered") return false;
    return true;
  }

  /**
   * ورودی‌ها را بر اساس تاریخ تحویل ISO گروه می‌کند.
   * خروجی: Map(iso → [{ order, due: { kind, days, iso } }]) مرتب‌شده بر اساس وضعیت (دیرکرد اول).
   */
  function entriesByDate(orders, todayIso, opts = {}) {
    const kind = opts.kind || "all";
    const state = opts.state || "all";
    const map = new Map();
    for (const order of Array.isArray(orders) ? orders : []) {
      if (!order || order.deletedAt || order.status === "cancelled") continue;
      if (!passesFilter(order, kind, state)) continue;
      // تاریخ ISO را خودمان می‌گیریم: dueStatus برای سفارش تحویل‌شده تاریخ را برنمی‌گرداند
      const iso = Jal.jalaliStringToISO(String(order.due ?? "").trim());
      if (!iso) continue; // بدون تاریخ معتبر
      const due = { ...Due.dueStatus(order.due, order.status, todayIso), iso };
      if (!map.has(iso)) map.set(iso, []);
      map.get(iso).push({ order, due });
    }
    const rank = { late: 0, today: 1, near: 2, ok: 3, done: 4 };
    for (const list of map.values()) list.sort((a, b) => rank[a.due.kind] - rank[b.due.kind]);
    return map;
  }

  /** سفارش‌های دیرکرد (تحویل‌نشده و گذشته)، با بیشترین تأخیر اول */
  function lateItems(orders, todayIso, opts = {}) {
    const items = [];
    for (const list of entriesByDate(orders, todayIso, { kind: opts.kind, state: "open" }).values()) {
      for (const it of list) if (it.due.kind === "late") items.push(it);
    }
    items.sort((a, b) => a.due.days - b.due.days);
    return items;
  }

  function isBusy(count) {
    return count >= BUSY_THRESHOLD;
  }

  const api = {
    BUSY_THRESHOLD, WEEKDAYS, MONTHS,
    weekdayIndex, weekStartIso, addDaysIso, jalaliParts, isoFromJalali,
    monthLength, buildMonth, weekDays, shiftMonth,
    passesFilter, entriesByDate, lateItems, isBusy,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Calendar = api;
})(typeof window !== "undefined" ? window : globalThis);
