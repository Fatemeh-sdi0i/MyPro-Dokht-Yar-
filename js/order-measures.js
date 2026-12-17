/*
 * اندازه‌های لباس برای سفارش‌های دوخت (حالت محلی).
 * هر اندازه اختیاری است و به سانتی‌متر ذخیره می‌شود؛ سفارش بدون اندازه همان شکل قبلی را دارد.
 * فیلد order.measures فقط وقتی ساخته می‌شود که حداقل یک اندازه باشد.
 *
 * این ماژول به DOM وابسته نیست و چیزی نمی‌نویسد؛ فقط تبدیل و اعتبارسنجی ورودی را انجام می‌دهد.
 */
(function (root) {
  "use strict";

  // کلید داخلی (در داده‌ی ذخیره‌شده)، نام فیلد فرم، و برچسب فارسی
  const FIELDS = [
    { key: "bust", input: "m_bust", label: "دورسینه" },
    { key: "waist", input: "m_waist", label: "دور کمر" },
    { key: "hip", input: "m_hip", label: "دور باسن" },
    { key: "length", input: "m_length", label: "قد لباس" },
  ];

  const MIN = 1;
  const MAX = 300;
  const ERROR = "فقط عدد، تا یک رقم اعشار و به سانتی‌متر.";
  const RANGE_ERROR = `عدد باید بین ${MIN} تا ${MAX} سانتی‌متر باشد.`;

  // ارقام فارسی و عربی و جداکننده‌ی اعشار فارسی به شکل استاندارد تبدیل می‌شوند
  function normalize(raw) {
    return String(raw ?? "")
      .replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
      .replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x0660)
      .replace(/[٫,]/g, ".")
      .trim();
  }

  // خروجی: { value: number|null } یا { error: string }. خالی یعنی «ثبت نشده» و خطا نیست.
  function parseMeasure(raw) {
    const s = normalize(raw);
    if (s === "") return { value: null };
    if (!/^\d{1,3}(\.\d)?$/.test(s)) return { error: ERROR };
    const n = Number(s);
    if (n < MIN || n > MAX) return { error: RANGE_ERROR };
    return { value: n };
  }

  // از یک مجموعه‌ی ورودی‌های فرم (تابع get(name)) اندازه‌های معتبر را می‌سازد
  function fromInputs(get) {
    const values = {};
    const errors = {};
    for (const f of FIELDS) {
      const r = parseMeasure(get(f.input));
      if (r.error) errors[f.input] = r.error;
      else if (r.value !== null) values[f.key] = r.value;
    }
    return { values, errors };
  }

  function hasAny(measures) {
    return Boolean(measures) && FIELDS.some((f) => typeof measures[f.key] === "number");
  }

  // برای نمایش: فقط اندازه‌های ثبت‌شده، به شکل برچسب و مقدار
  function present(measures) {
    if (!hasAny(measures)) return [];
    return FIELDS.filter((f) => typeof measures[f.key] === "number")
      .map((f) => ({ label: f.label, value: measures[f.key] }));
  }

  const api = { FIELDS, MIN, MAX, parseMeasure, fromInputs, hasAny, present, normalize };
  root.OrderMeasures = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
