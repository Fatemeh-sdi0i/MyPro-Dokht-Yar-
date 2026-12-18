/*
 * تاریخچه‌ی تغییرات سفارش (حالت محلی). هر سفارش فهرست اختیاری order.history دارد:
 *   { at: ISO زمان ثبت, field, from, to }
 *  - field: "created" | "status" | "customer" | "desc" | "type" | "due" | "price" | "measures.bust" | "measures.waist" | "measures.hip" | "measures.length"
 *  - from/to: مقدار قبلی و جدید به شکل ساده (متن، عدد یا null)
 *
 * قاعده‌ها:
 *  - فقط مقدارهای واقعاً تغییرکرده ثبت می‌شوند؛ ذخیره‌ی بدون تغییر هیچ ردیفی نمی‌سازد.
 *  - تاریخچه فقط همراه تغییر موفق سفارش ذخیره می‌شود؛ در خطای ذخیره، فهرست قبلی برمی‌گردد (در app).
 *  - سفارش‌های قدیمی بدون order.history یعنی «هنوز ثبتی نیست» و هیچ مقدار ساختگی ساخته نمی‌شود.
 */
(function (root) {
  "use strict";

  const Jal = typeof module !== "undefined" && module.exports ? require("./jalali.js") : root.Jalali;

  const TRACKED = [
    { field: "customer", label: "مشتری" },
    { field: "desc", label: "توضیحات" },
    { field: "type", label: "نوع سفارش" },
    { field: "due", label: "تاریخ تحویل" },
    { field: "price", label: "مبلغ سفارش" },
    { field: "measures.bust", label: "دورسینه" },
    { field: "measures.waist", label: "دور کمر" },
    { field: "measures.hip", label: "دور باسن" },
    { field: "measures.length", label: "قد لباس" },
    { field: "measures.sleeve", label: "قد آستین" },
    { field: "measures.arm", label: "دور بازو" },
    { field: "measures.wrist", label: "دور مچ" },
    { field: "measures.shoulder", label: "سرشانه" },
    { field: "measures.torso", label: "قد بالاتنه" },
  ];
  const LABEL = Object.fromEntries(TRACKED.map((t) => [t.field, t.label]));
  LABEL.status = "وضعیت";

  function toFa(text) {
    return String(text).replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]);
  }

  // مقدار یک فیلد پیگیری‌شده از سفارش، به شکل ساده
  function valueOf(order, field) {
    if (field.startsWith("measures.")) {
      const key = field.slice("measures.".length);
      const m = order && order.measures;
      return m && typeof m[key] === "number" ? m[key] : null;
    }
    const v = order ? order[field] : undefined;
    if (v === undefined || v === null) return null;
    if (typeof v === "string") {
      const t = v.trim();
      return t === "" ? null : t;
    }
    return v;
  }

  function same(a, b) {
    return a === b;
  }

  // ردیف‌های تغییرِ بین دو وضعیت سفارش؛ اگر چیزی عوض نشده باشد فهرست خالی است
  function diff(before, after, at) {
    const out = [];
    for (const t of TRACKED) {
      const from = valueOf(before, t.field);
      const to = valueOf(after, t.field);
      if (!same(from, to)) out.push({ at, field: t.field, from, to });
    }
    return out;
  }

  function statusEntry(from, to, at) {
    return { at, field: "status", from: from ?? null, to: to ?? null };
  }

  function createdEntry(at) {
    return { at, field: "created", from: null, to: null };
  }

  // افزودن ردیف‌ها به فهرست موجود، بدون تغییر دادن فهرست قبلی
  function append(list, entries) {
    return [...(Array.isArray(list) ? list : []), ...entries];
  }

  // زمان محلی دستگاه به شکل تاریخ شمسی و ساعت
  function formatAt(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return { date: "—", time: "" };
    const gy = d.getFullYear();
    const gm = String(d.getMonth() + 1).padStart(2, "0");
    const gd = String(d.getDate()).padStart(2, "0");
    const date = toFa(Jal.isoToJalaliString(`${gy}-${gm}-${gd}`));
    const time = toFa(`${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`);
    return { date, time };
  }

  /*
   * متن قابل فهم یک ردیف. opts.show(field, value) مقدار را برای نمایش می‌سازد (مبلغ، وضعیت، نوع)
   */
  function describe(entry, opts) {
    const show = (field, value) => (opts && opts.show ? opts.show(field, value) : toFa(String(value)));
    if (entry.field === "created") return "سفارش ثبت شد";
    const label = LABEL[entry.field] || entry.field;
    if (entry.from === null && entry.to === null) return `${label} ثبت شد`;
    if (entry.from === null) return `${label} تنظیم شد: ${show(entry.field, entry.to)}`;
    if (entry.to === null) return `${label} حذف شد (قبلی: ${show(entry.field, entry.from)})`;
    return `${label} از ${show(entry.field, entry.from)} به ${show(entry.field, entry.to)} تغییر کرد`;
  }

  const api = { TRACKED, valueOf, diff, statusEntry, createdEntry, append, formatAt, describe };
  root.OrderHistory = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
