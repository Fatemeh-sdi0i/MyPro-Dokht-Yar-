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
