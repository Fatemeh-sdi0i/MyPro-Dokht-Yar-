// قواعد اندازه‌های سفارش (حالت سرور). برچسب‌ها و حدها باید با js/order-measures.js یکی باشند.
const { HttpError } = require('./util');
// همان پاک‌سازی js/customer-match.js: حروف عربی به فارسی، فاصله‌های اضافه حذف
const clean = (raw) => String(raw ?? '')
  .normalize('NFC')
  .replace(/\u064A/g, '\u06CC')
  .replace(/\u0643/g, '\u06A9')
  .replace(/\s+/g, ' ')
  .trim();

// کلید API، ستون پایگاه داده و برچسب فارسی هر اندازه‌ی پیش‌فرض
const STANDARD = [
  { key: 'bust', col: 'measure_bust', label: 'دورسینه' },
  { key: 'waist', col: 'measure_waist', label: 'دور کمر' },
  { key: 'hip', col: 'measure_hip', label: 'دور باسن' },
  { key: 'length', col: 'measure_length', label: 'قد لباس' },
  { key: 'sleeve', col: 'measure_sleeve', label: 'قد آستین' },
  { key: 'arm', col: 'measure_arm', label: 'دور بازو' },
  { key: 'wrist', col: 'measure_wrist', label: 'دور مچ' },
  { key: 'shoulder', col: 'measure_shoulder', label: 'سرشانه' },
  { key: 'torso', col: 'measure_torso', label: 'قد بالاتنه' },
];
const STANDARD_LABELS = STANDARD.map((s) => s.label);
const UNITS = { cm: 300, mm: 3000, inch: 120 };
const DEFAULT_UNIT = 'cm';
const NAME_MAX = 40;
const NOTE_MAX = 200;
const CUSTOM_MAX = 30;
const VALUE_MSG = 'اندازه باید عدد بین ۱ تا ۳۰۰ با حداکثر یک رقم اعشار باشد';

// عدد در پیام‌ها به ارقام فارسی، مثل بقیه‌ی پیام‌های سرور
const fa = (n) => String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);

const invalid = (msg) => new HttpError(400, 'invalid_measure', msg);
const num = (v) => (v === null || v === undefined ? null : Number(v));

// عدد یک اندازه بین ۱ و max با حداکثر یک رقم اعشار. null یعنی پاک‌کردن؛ undefined یعنی نامعتبر
function measureValue(raw, max = 300) {
  if (raw === null) return null;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 1 || raw > max) return undefined;
  if (Math.abs(raw * 10 - Math.round(raw * 10)) > 1e-9) return undefined;
  return raw;
}

// اندازه‌های پیش‌فرض فرستاده‌شده: فقط کلیدهای موجود؛ null یعنی پاک‌کردن
function parseStandard(input) {
  const cols = {};
  for (const s of STANDARD) {
    if (input[s.key] === undefined) continue;
    const v = measureValue(input[s.key]);
    if (v === undefined) throw invalid(VALUE_MSG);
    cols[s.col] = v;
  }
  return cols;
}

// اندازه‌های سفارشی: نام یکتا و غیر از نام اندازه‌های پیش‌فرض، واحد cm | mm | inch، و مقدار در حد همان واحد
function parseCustom(input) {
  if (input === null || input === undefined) return [];
  if (input.length > CUSTOM_MAX) throw invalid(`تعداد اندازه‌های سفارشی نباید بیشتر از ${fa(CUSTOM_MAX)} باشد`);
  const seen = new Set();
  return input.map((item) => {
    const name = clean(item.name);
    if (!name) throw invalid('نام اندازه‌ی سفارشی را وارد کنید');
    if (name.length > NAME_MAX) throw invalid(`نام اندازه نباید بیشتر از ${fa(NAME_MAX)} نویسه باشد`);
    if (STANDARD_LABELS.includes(name)) throw invalid('این نام برای یک اندازه‌ی پیش‌فرض است؛ نام دیگری بگذارید');
    if (seen.has(name)) throw invalid('اندازه‌ی سفارشی با این نام تکراری است');
    seen.add(name);
    const unit = item.unit || DEFAULT_UNIT;
    if (!Object.prototype.hasOwnProperty.call(UNITS, unit)) throw invalid('واحد معتبر نیست');
    const value = measureValue(item.value, UNITS[unit]);
    if (value === undefined || value === null) throw invalid(`عدد باید بین ۱ تا ${fa(UNITS[unit])} باشد`);
    const note = clean(item.note);
    if (note.length > NOTE_MAX) throw invalid(`توضیح نباید بیشتر از ${fa(NOTE_MAX)} نویسه باشد`);
    return { name, value, unit, note };
  });
}

// همه‌ی تغییرهای اندازه‌ی یک درخواست. hasValue یعنی درخواست اندازه‌ی واقعی دارد (برای دوخت)
function measureChanges(body) {
  const cols = body.measures === undefined ? {} : parseStandard(body.measures);
  const custom = body.custom_measures === undefined ? undefined : parseCustom(body.custom_measures);
  const hasValue = Object.values(cols).some((v) => typeof v === 'number') || Boolean(custom && custom.length);
  return { cols, custom, hasValue };
}

// جفت‌های ستون ← مقدار برای UPDATE (jsonb به‌صورت متن)
function measurePairs(changes) {
  const pairs = Object.entries(changes.cols);
  if (changes.custom !== undefined) pairs.push(['custom_measures', JSON.stringify(changes.custom)]);
  return pairs;
}

// شکل خروجی API برای یک ردیف سفارش
function measuresOut(o) {
  const measures = {};
  for (const s of STANDARD) measures[s.key] = num(o[s.col]);
  return { measures, custom_measures: o.custom_measures || [] };
}

// طرح JSON برای ورودی API
const standardSchema = () => Object.fromEntries(STANDARD.map((s) => [s.key, { type: ['number', 'null'], minimum: 1, maximum: 300 }]));
const customSchema = () => ({
  type: ['array', 'null'], maxItems: CUSTOM_MAX,
  items: {
    type: 'object', additionalProperties: false, required: ['name', 'value', 'unit'],
    properties: {
      name: { type: 'string', maxLength: 200 },
      value: { type: 'number' },
      unit: { type: 'string', enum: Object.keys(UNITS) },
      note: { type: 'string', maxLength: 600 },
    },
  },
});

module.exports = {
  STANDARD, STANDARD_LABELS, UNITS, CUSTOM_MAX,
  measureValue, parseCustom, measureChanges, measurePairs, measuresOut,
  standardSchema, customSchema,
};
