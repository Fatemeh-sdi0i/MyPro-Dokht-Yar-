// تست واحد: تطبیق نام مشتری، پیدا کردن مشتری برای سفارش، تغییر نام و پروفایل اندازه (حالت محلی)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Match = require("../js/customer-match.js");
const CustomerLink = require("../js/customer-link.js");

const newId = (() => { let n = 0; return () => `id-${++n}`; })();

test("نام‌های با فاصله‌ی اضافه و حروف عربی ی/ي و ک/ك یکی حساب می‌شوند", () => {
  assert.equal(Match.clean("  مریم   احمدی  "), "مریم احمدی");
  assert.equal(Match.key("مريم احمدي"), Match.key("مریم احمدی"));
  assert.equal(Match.key("كیمیا"), Match.key("کیمیا"));
  assert.equal(Match.key("   "), "");
});

test("liveByName مشتری حذف‌شده را پیشنهاد نمی‌دهد و sameName آن را برای تکراری‌ها می‌شمارد", () => {
  const customers = [
    { id: "a", name: "مریم احمدی" },
    { id: "b", name: "زهرا کریمی", deletedAt: "2026-01-01" },
  ];
  assert.deepEqual(Match.liveByName(customers, "مريم  احمدي").map((c) => c.id), ["a"]);
  assert.deepEqual(Match.liveByName(customers, "زهرا کریمی"), []);
  assert.equal(Match.sameName(customers, "زهرا کریمی").length, 1);
});

test("ثبت سفارش با نام متفاوت از نظر فاصله و حروف عربی، مشتری تکراری نمی‌سازد", () => {
  const data = { customers: [{ id: "c1", name: "کیمیا رضایی", phone: "", count: 0, last: "—", state: "فعال", note: "" }], orders: [] };
  const r = CustomerLink.resolveCustomerForOrder(data, " كيميا   رضايي ", newId);
  assert.equal(r.created, false);
  assert.equal(r.customer.id, "c1");
  assert.equal(data.customers.length, 1);
});

test("مشتری جدید با نام تمیز ساخته می‌شود و نام‌های دیگر همچنان ساخته می‌شوند", () => {
  const data = { customers: [], orders: [] };
  const r = CustomerLink.resolveCustomerForOrder(data, "  علی  محمدی ", newId);
  assert.equal(r.created, true);
  assert.equal(r.customer.name, "علی محمدی");
  assert.equal(data.customers.length, 1);
});

test("مشتری حذف‌شده با نام متفاوت از نظر حروف هم برای ثبت سفارش خطا می‌دهد", () => {
  const data = { customers: [{ id: "c1", name: "یاسمن کاظمی", deletedAt: "x" }], orders: [] };
  const r = CustomerLink.resolveCustomerForOrder(data, "یاسمن کاظمی ", newId);
  assert.ok(r.error);
  assert.equal(data.customers.length, 1);
});

test("تغییر نام به نامی که با مشتری دیگر فرقی ندارد جز حروف عربی رد می‌شود", () => {
  const data = { customers: [
    { id: "c1", name: "مریم احمدی" },
    { id: "c2", name: "نیلوفر صادقی" },
  ], orders: [{ id: "S1", customerId: "c2", customer: "نیلوفر صادقی" }] };
  const r = CustomerLink.renameCustomer(data, "c2", "مريم  احمدي");
  assert.equal(r.ok, false);
  assert.equal(data.customers[1].name, "نیلوفر صادقی");
  assert.equal(data.orders[0].customer, "نیلوفر صادقی");
});

test("پروفایل اندازه فقط مشتری را تغییر می‌دهد و اندازه‌های سفارش‌های قبلی دست‌نخورده می‌مانند", () => {
  const orderMeasures = { bust: 88, waist: 70, hip: 95, length: 110 };
  const data = {
    customers: [{ id: "c1", name: "مریم احمدی" }],
    orders: [{ id: "S1", customerId: "c1", customer: "مریم احمدی", measures: orderMeasures }],
  };
  const r = CustomerLink.setCustomerMeasures(data, "c1", { measures: { bust: 90, waist: 72 }, measureNotes: { bust: "از برجسته‌ترین قسمت" } });
  assert.equal(r.ok, true);
  assert.deepEqual(r.prev, {});
  assert.deepEqual(data.customers[0].measures, { bust: 90, waist: 72 });
  assert.deepEqual(data.customers[0].measureNotes, { bust: "از برجسته‌ترین قسمت" });
  assert.deepEqual(data.orders[0].measures, orderMeasures, "اندازه‌ی سفارش قبلی نباید تغییر کند");
  assert.equal(data.orders[0].measureNotes, undefined);
});

test("ذخیره‌ی خالی پروفایل همه‌ی بخش‌ها را پاک می‌کند؛ سفارش‌ها اندازه‌ی خودشان را دارند و rollback مقدار قبلی را برمی‌گرداند", () => {
  const data = {
    customers: [{ id: "c1", name: "مریم", measures: { bust: 90 }, customMeasures: [{ id: "x", name: "قد فاق", value: 25, unit: "cm", note: "" }] }],
    orders: [{ id: "S1", customerId: "c1", customer: "مریم", measures: { bust: 88 } }],
  };
  const r = CustomerLink.setCustomerMeasures(data, "c1", {});
  assert.equal("measures" in data.customers[0], false);
  assert.equal("customMeasures" in data.customers[0], false);
  assert.deepEqual(data.orders[0].measures, { bust: 88 });
  CustomerLink.restoreCustomerMeasures(data.customers[0], r.prev);
  assert.deepEqual(data.customers[0].measures, { bust: 90 });
  assert.equal(data.customers[0].customMeasures.length, 1);
  assert.equal("measureNotes" in data.customers[0], false);
});

test("مشتری بدون پروفایل (داده‌ی قدیمی) با تغییر اندازه سازگار است", () => {
  const data = { customers: [{ id: "c1", name: "زهرا" }], orders: [] };
  const r = CustomerLink.setCustomerMeasures(data, "c1", { measures: { length: 110 } });
  assert.equal(r.ok, true);
  assert.deepEqual(data.customers[0].measures, { length: 110 });
  assert.equal(CustomerLink.setCustomerMeasures(data, "nope", {}).ok, false);
});

test("پروفایل اندازه (پیش‌فرض، توضیح، سفارشی) از بازیابی پشتیبان عبور می‌کند", () => {
  const parsed = {
    customers: [{ id: "c1", name: "مریم احمدی", measures: { bust: 90 }, measureNotes: { bust: "توضیح" }, customMeasures: [{ id: "q", name: "قد فاق", value: 25, unit: "cm", note: "" }] }],
    orders: [{ id: "S1", customerId: "c1", customer: "مریم احمدی", measures: { bust: 88 }, customMeasures: [{ id: "q2", name: "فاصله سینه", value: 18, unit: "cm", note: "" }] }],
  };
  const res = CustomerLink.prepareRestore(parsed, newId);
  assert.equal(res.ok, true);
  assert.deepEqual(res.data.customers[0].measures, { bust: 90 });
  assert.deepEqual(res.data.customers[0].measureNotes, { bust: "توضیح" });
  assert.equal(res.data.customers[0].customMeasures[0].name, "قد فاق");
  assert.equal(res.data.orders[0].customMeasures[0].name, "فاصله سینه");
});
