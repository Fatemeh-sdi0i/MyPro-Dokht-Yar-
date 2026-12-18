// آزمون‌های واحد تاریخچه‌ی تغییرات سفارش (js/order-history.js). داده‌ی نمونه است.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const H = require("../js/order-history.js");

const base = () => ({
  customer: "مریم", desc: "مانتو", type: "sewing", due: "۱۴۰۵/۰۹/۰۸", price: 1000000,
  measures: { bust: 90, waist: 70 },
});

test("ذخیره‌ی بدون تغییر هیچ ردیفی نمی‌سازد (جلوگیری از تاریخچه‌ی تکراری)", () => {
  assert.deepEqual(H.diff(base(), base(), "t"), []);
});

test("تغییر تاریخ تحویل، مبلغ و اندازه با مقدار قبلی و جدید ثبت می‌شود", () => {
  const after = { ...base(), due: "۱۴۰۵/۰۹/۱۲", price: 1200000, measures: { bust: 92, waist: 70 } };
  assert.deepEqual(H.diff(base(), after, "t"), [
    { at: "t", field: "due", from: "۱۴۰۵/۰۹/۰۸", to: "۱۴۰۵/۰۹/۱۲" },
    { at: "t", field: "price", from: 1000000, to: 1200000 },
    { at: "t", field: "measures.bust", from: 90, to: 92 },
  ]);
});

test("اندازه‌ای که حذف یا اضافه می‌شود از null به عدد یا برعکس ثبت می‌شود", () => {
  const removed = { ...base(), measures: { bust: 90 } };
  assert.deepEqual(H.diff(base(), removed, "t"), [{ at: "t", field: "measures.waist", from: 70, to: null }]);
  const prev = { ...base(), measures: { bust: 90 } };
  const added = { ...base(), measures: { bust: 90, length: 110 } };
  assert.deepEqual(H.diff(prev, added, "t"), [{ at: "t", field: "measures.length", from: null, to: 110 }]);
});

test("فاصله‌های اضافه‌ی متن، تغییر واقعی نیستند", () => {
  assert.deepEqual(H.diff({ desc: "مانتو" }, { desc: "  مانتو " }, "t"), []);
  assert.deepEqual(H.diff({ desc: "" }, { desc: "   " }, "t"), []);
});

test("سفارش قدیمی بدون فیلد تاریخچه: افزودن ردیف فهرست قبلی (نبود تاریخچه) را خراب نمی‌کند", () => {
  const old = base();
  const list = H.append(undefined, [H.statusEntry("waiting", "progress", "t")]);
  assert.equal(list.length, 1);
  assert.equal(old.history, undefined, "سفارش قدیمی تغییری نمی‌کند");
});

test("append فهرست قبلی را دست‌نخورده می‌گذارد (برای بازگردانی در خطای ذخیره)", () => {
  const prev = [H.createdEntry("t0")];
  const next = H.append(prev, [H.statusEntry("waiting", "progress", "t1")]);
  assert.equal(prev.length, 1);
  assert.equal(next.length, 2);
});

test("ردیف وضعیت و ثبت سفارش", () => {
  assert.deepEqual(H.statusEntry("waiting", "progress", "t"), { at: "t", field: "status", from: "waiting", to: "progress" });
  assert.deepEqual(H.createdEntry("t"), { at: "t", field: "created", from: null, to: null });
});

test("متن توصیف هر ردیف فارسی و قابل فهم است", () => {
  const show = (field, v) => (field === "price" ? `${v} تومان` : String(v));
  assert.equal(H.describe(H.createdEntry("t")), "سفارش ثبت شد");
  assert.equal(
    H.describe({ field: "due", from: "۱۴۰۵/۰۹/۰۸", to: "۱۴۰۵/۰۹/۱۲" }, { show }),
    "تاریخ تحویل از ۱۴۰۵/۰۹/۰۸ به ۱۴۰۵/۰۹/۱۲ تغییر کرد"
  );
  assert.equal(H.describe({ field: "price", from: 1000, to: 1200 }, { show }), "مبلغ سفارش از 1000 تومان به 1200 تومان تغییر کرد");
  assert.equal(H.describe({ field: "measures.waist", from: null, to: 70 }, { show }), "دور کمر تنظیم شد: 70");
  assert.equal(H.describe({ field: "measures.waist", from: 70, to: null }, { show }), "دور کمر حذف شد (قبلی: 70)");
});

test("زمان ثبت به تاریخ شمسی و ساعت محلی تبدیل می‌شود", () => {
  const iso = new Date(2026, 11, 18, 10, 5).toISOString(); // ۱۸ دسامبر ۲۰۲۶ ساعت ۱۰:۰۵ محلی
  assert.deepEqual(H.formatAt(iso), { date: "۱۴۰۵/۰۹/۲۷", time: "۱۰:۰۵" });
  assert.deepEqual(H.formatAt("نامعتبر"), { date: "—", time: "" });
});
