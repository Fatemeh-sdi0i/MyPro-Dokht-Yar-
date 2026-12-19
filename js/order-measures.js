/*
 * اندازه‌های لباس (حالت محلی): اندازه‌های پیش‌فرض، اندازه‌های سفارشی و توضیح هر اندازه.
 * همه‌ی اندازه‌ها اختیاری‌اند؛ خالی یعنی «ثبت نشده» و هیچ عدد فرضی ذخیره نمی‌شود.
 *
 * ساختار ذخیره‌شده (روی مشتری و روی سفارش، هر کدام فقط وقتی لازم باشد):
 *   measures:        { bust: 90, waist: 70, ... }          اندازه‌های پیش‌فرض (سانتی‌متر)
 *   measureNotes:    { bust: "از برجسته‌ترین قسمت ...", ... }   توضیح هر اندازه‌ی پیش‌فرض
 *   customMeasures:  [{ id, name, value, unit, note }]     اندازه‌های سفارشی با واحد cm | mm | inch
 *
 * ماژول به DOM وابسته نیست و چیزی نمی‌نویسد. کلیدهای SERVER_KEYS همان چهار اندازه‌ای‌اند که سرور ذخیره می‌کند.
 */
(function (root) {
  "use strict";

  // کلید داخلی، برچسب فارسی و نام فیلد فرم (m_ + کلید)
  const STANDARD = [
    { key: "bust", label: "دورسینه" },
    { key: "waist", label: "دور کمر" },
    { key: "hip", label: "دور باسن" },
    { key: "length", label: "قد لباس" },
    { key: "sleeve", label: "قد آستین" },
    { key: "arm", label: "دور بازو" },
    { key: "wrist", label: "دور مچ" },
    { key: "shoulder", label: "سرشانه" },
    { key: "torso", label: "قد بالاتنه" },
  ];
  const FIELDS = STANDARD.map((f) => ({ ...f, input: "m_" + f.key }));
  const SERVER_KEYS = ["bust", "waist", "hip", "length"];
  const STANDARD_LABELS = STANDARD.map((f) => f.label);

  const UNITS = {
    cm: { label: "سانتی‌متر", max: 300 },
    mm: { label: "میلی‌متر", max: 3000 },
    inch: { label: "اینچ", max: 120 },
  };
  const DEFAULT_UNIT = "cm";
  const MIN = 1;
  const MAX = 300;
  const NAME_MAX = 40;
  const NOTE_MAX = 200;
  const ERROR = "فقط عدد، تا یک رقم اعشار.";

  // ارقام فارسی و عربی و جداکننده‌ی اعشار فارسی به شکل استاندارد تبدیل می‌شوند
  function normalize(raw) {
    return String(raw ?? "")
      .replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
      .replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x0660)
      .replace(/[٫,]/g, ".")
      .trim();
  }

  // خروجی: { value: number|null } یا { error }. خالی یعنی «ثبت نشده» و خطا نیست.
  function parseValue(raw, unit) {
    const u = UNITS[unit] || UNITS[DEFAULT_UNIT];
    const s = normalize(raw);
    if (s === "") return { value: null };
    if (!/^\d{1,4}(\.\d)?$/.test(s)) return { error: ERROR };
    const n = Number(s);
    if (n < MIN || n > u.max) return { error: `عدد باید بین ${MIN} تا ${u.max} ${u.label} باشد.` };
    return { value: n };
  }

  // اندازه‌ی پیش‌فرض همیشه به سانتی‌متر است
  function parseMeasure(raw) {
    return parseValue(raw, DEFAULT_UNIT);
  }

  function cleanText(raw) {
    return String(raw ?? "").replace(/\s+/g, " ").trim();
  }

  // توضیح: متن آزاد تا ۲۰۰ نویسه؛ خالی یعنی «بدون توضیح»
  function parseNote(raw) {
    const s = cleanText(raw);
    if (s.length > NOTE_MAX) return { error: `توضیح نباید بیشتر از ${NOTE_MAX} نویسه باشد.` };
    return { value: s };
  }

  // از یک مجموعه‌ی ورودی‌های فرم (تابع get(name)) اندازه‌های پیش‌فرض معتبر را می‌سازد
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

  // اندازه‌ی سفارشی: نام، مقدار، واحد و توضیح. خروجی { item } یا { errors: { name?, value?, unit?, note? } }
  // ردیفی که همه‌اش خالی است «ردیف خالی» است و خطا نیست.
  function validateCustom(row) {
    const name = cleanText(row && row.name);
    const unit = row && row.unit ? row.unit : DEFAULT_UNIT;
    const note = parseNote(row && row.note);
    const value = parseValue(row && row.value, unit);
    const errors = {};
    if (!UNITS[unit]) errors.unit = "واحد معتبر نیست.";
    if (note.error) errors.note = note.error;
    if (value.error) errors.value = value.error;
    if (!name && value.value === null && !note.value) return { empty: true };
    if (!name) errors.name = "نام اندازه را وارد کنید.";
    else if (name.length > NAME_MAX) errors.name = `نام اندازه نباید بیشتر از ${NAME_MAX} نویسه باشد.`;
    else if (STANDARD_LABELS.includes(name)) errors.name = "این نام برای یک اندازه‌ی پیش‌فرض است؛ نام دیگری بگذارید.";
    if (value.value === null && !value.error) errors.value = "مقدار اندازه را وارد کنید.";
    if (Object.keys(errors).length) return { errors };
    return { item: { name, value: value.value, unit, note: note.value || "" } };
  }

  function hasAny(measures) {
    return Boolean(measures) && FIELDS.some((f) => typeof measures[f.key] === "number");
  }

  // آیا داده‌ی اندازه (مقدار، توضیح یا سفارشی) وجود دارد؟
  function hasData(src) {
    if (!src) return false;
    if (hasAny(src.measures)) return true;
    if (src.measureNotes && Object.values(src.measureNotes).some((n) => typeof n === "string" && n.trim())) return true;
    return Array.isArray(src.customMeasures) && src.customMeasures.length > 0;
  }

  // برای نمایش: اندازه‌های پیش‌فرض ثبت‌شده یا دارای توضیح، سپس اندازه‌های سفارشی
  function presentAll(src) {
    const rows = [];
    FIELDS.forEach((f) => {
      const v = src && src.measures ? src.measures[f.key] : undefined;
      const note = src && src.measureNotes && typeof src.measureNotes[f.key] === "string" ? src.measureNotes[f.key] : "";
      if (typeof v === "number" || note) rows.push({ label: f.label, value: typeof v === "number" ? v : null, unitLabel: "", note, custom: false });
    });
    (Array.isArray(src && src.customMeasures) ? src.customMeasures : []).forEach((c) => {
      const u = UNITS[c.unit] || UNITS[DEFAULT_UNIT];
      rows.push({ label: c.name, value: c.value, unitLabel: u.label, note: c.note || "", custom: true });
    });
    return rows;
  }

  // برای نمایش ساده (سازگار با نسخه‌ی قبل): فقط اندازه‌های عددی پیش‌فرض
  function present(measures) {
    if (!hasAny(measures)) return [];
    return FIELDS.filter((f) => typeof measures[f.key] === "number")
      .map((f) => ({ label: f.label, value: measures[f.key] }));
  }

  // تعداد اندازه‌های ثبت‌شده (پیش‌فرض عددی + سفارشی) برای خلاصه‌ی کارت
  function countOf(src) {
    if (!src) return 0;
    const std = src.measures ? FIELDS.filter((f) => typeof src.measures[f.key] === "number").length : 0;
    const custom = Array.isArray(src.customMeasures) ? src.customMeasures.length : 0;
    return std + custom;
  }

  const api = {
    countOf,
    STANDARD, FIELDS, SERVER_KEYS, UNITS, DEFAULT_UNIT, MIN, MAX, NAME_MAX, NOTE_MAX,
    parseMeasure, parseValue, parseNote, fromInputs, validateCustom,
    hasAny, hasData, present, presentAll, normalize, cleanText,
  };
  root.OrderMeasures = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
