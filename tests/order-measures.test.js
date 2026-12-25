// آزمون‌های واحد اندازه‌های لباس (js/order-measures.js). داده‌ی نمونه است.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const M = require("../js/order-measures.js");

test("اندازه‌ی خالی ثبت‌نشده است و خطا نیست", () => {
  assert.deepEqual(M.parseMeasure(""), { value: null });
  assert.deepEqual(M.parseMeasure("   "), { value: null });
  assert.deepEqual(M.parseMeasure(undefined), { value: null });
});

test("عدد فارسی، عربی و اعشار با ویرگول فارسی پذیرفته می‌شود", () => {
  assert.deepEqual(M.parseMeasure("۹۰"), { value: 90 });
  assert.deepEqual(M.parseMeasure("٩٠"), { value: 90 });
  assert.deepEqual(M.parseMeasure("۷۰٫۵"), { value: 70.5 });
  assert.deepEqual(M.parseMeasure("70.5"), { value: 70.5 });
});

test("متن، علامت منفی، بیش از یک اعشار و اعشار دو رقمی رد می‌شود", () => {
  for (const bad of ["abc", "-5", "90cm", "12.25", "1.5.5", "۹۰ سانت"]) {
    assert.ok(M.parseMeasure(bad).error, `باید رد شود: ${bad}`);
  }
});

test("حدود مجاز ۱ تا ۳۰۰ سانتی‌متر است", () => {
  assert.equal(M.parseMeasure("0").error, "عدد باید بین 1 تا 300 سانتی‌متر باشد.");
  assert.equal(M.parseMeasure("301").error, "عدد باید بین 1 تا 300 سانتی‌متر باشد.");
  assert.deepEqual(M.parseMeasure("1"), { value: 1 });
  assert.deepEqual(M.parseMeasure("300"), { value: 300 });
});

test("fromInputs فقط مقدارهای معتبر را برمی‌گرداند و خطاها را جدا نگه می‌دارد", () => {
  const data = { m_bust: "۹۰", m_waist: "", m_hip: "x", m_length: "۱۱۰٫۵" };
  const r = M.fromInputs((n) => data[n]);
  assert.deepEqual(r.values, { bust: 90, length: 110.5 });
  assert.deepEqual(Object.keys(r.errors), ["m_hip"]);
});

test("hasAny و present: سفارش بدون اندازه و بدون مقدار عددی خالی است", () => {
  assert.equal(M.hasAny(undefined), false);
  assert.equal(M.hasAny({}), false);
  assert.equal(M.hasAny({ bust: 90 }), true);
  assert.deepEqual(M.present(undefined), []);
  assert.deepEqual(M.present({ waist: 70, hip: 95 }), [
    { label: "دور کمر", value: 70 },
    { label: "دور باسن", value: 95 },
  ]);
});

test("اندازه‌های پیش‌فرض کامل‌اند و فقط چهار کلید سرور در حالت سرور ارسال می‌شوند", () => {
  assert.equal(M.FIELDS.length, 9, "همه‌ی ۹ اندازه‌ی پیش‌فرض، در حالت محلی و سرور یکسان‌اند");
  assert.deepEqual(M.FIELDS.map((f) => f.key), ["bust", "waist", "hip", "length", "sleeve", "arm", "wrist", "shoulder", "torso"]);
  assert.equal(M.parseMeasure("90").value, 90);
});

test("اندازه‌ی سفارشی: نام، مقدار، واحد پیش‌فرض سانتی‌متر و توضیح اختیاری", () => {
  assert.deepEqual(M.validateCustom({ name: " قد  فاق ", value: "۲۵", unit: "", note: "" }).item, { name: "قد فاق", value: 25, unit: "cm", note: "" });
  assert.deepEqual(M.validateCustom({ name: "قد دامن", value: "24", unit: "inch", note: "از کمر تا زمین" }).item.unit, "inch");
  assert.deepEqual(M.validateCustom({ name: "", value: "", unit: "cm", note: "" }), { empty: true }, "ردیف کاملاً خالی خطا نیست");
});

test("اندازه‌ی سفارشی نامعتبر خطا دارد: بدون نام، بدون مقدار، واحد ناشناخته، حد واحد و نام تکراری پیش‌فرض", () => {
  assert.ok(M.validateCustom({ name: "", value: "20", unit: "cm" }).errors.name);
  assert.ok(M.validateCustom({ name: "قد فاق", value: "", unit: "cm" }).errors.value);
  assert.ok(M.validateCustom({ name: "قد فاق", value: "20", unit: "yard" }).errors.unit);
  assert.ok(M.validateCustom({ name: "قد فاق", value: "130", unit: "inch" }).errors.value, "اینچ بالاتر از ۱۲۰ نمی‌پذیرد");
  assert.ok(M.validateCustom({ name: "دور کمر", value: "70", unit: "cm" }).errors.name, "نام پیش‌فرض را نمی‌پذیرد");
  assert.ok(M.validateCustom({ name: "قد فاق", value: "20", unit: "cm", note: "x".repeat(201) }).errors.note);
});

test("hasData و presentAll: توضیح و اندازه‌ی سفارشی هم داده‌ی اندازه‌اند", () => {
  assert.equal(M.hasData({}), false);
  assert.equal(M.hasData({ measureNotes: { bust: "از برجسته‌ترین قسمت" } }), true);
  assert.equal(M.hasData({ customMeasures: [{ name: "قد فاق", value: 20, unit: "cm" }] }), true);
  const rows = M.presentAll({ measures: { bust: 90 }, measureNotes: { arm: "از شانه تا آرنج" }, customMeasures: [{ name: "قد دامن", value: 60, unit: "inch", note: "" }] });
  assert.deepEqual(rows.map((r) => [r.label, r.value]), [["دورسینه", 90], ["دور بازو", null], ["قد دامن", 60]]);
  assert.equal(rows[1].note, "از شانه تا آرنج");
  assert.equal(rows[2].unitLabel, "اینچ");
});

test("countOf: شمار اندازه‌های عددی پیش‌فرض و سفارشی؛ توضیح تنها شمرده نمی‌شود", () => {
  assert.equal(M.countOf(undefined), 0);
  assert.equal(M.countOf({ measureNotes: { bust: "x" } }), 0);
  assert.equal(M.countOf({ measures: { bust: 90, arm: 30 }, customMeasures: [{ name: "قد فاق", value: 20, unit: "cm" }] }), 3);
});
