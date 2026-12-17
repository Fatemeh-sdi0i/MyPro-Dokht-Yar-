// آزمون‌های واحد دستمزد همکاران (js/staff-wages.js). داده‌ی نمونه است.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const W = require("../js/staff-wages.js");

const staff = (extra = {}) => ({ id: 1, name: "نمونه", active: true, ...extra });
const order = (id, extra = {}) => ({ id: String(id), orderUid: `uid-${id}`, customer: "م", price: 1000000, ...extra });

test("دستمزد خالی یعنی هنوز توافق نشده؛ عدد فارسی پذیرفته می‌شود؛ صفر و اعشار رد می‌شوند", () => {
  assert.deepEqual(W.parseWage(""), { value: null });
  assert.equal(W.parseWage("۱۲۰۰۰۰").value, 120000);
  assert.equal(W.parseWage("1,200,000").value, 1200000);
  assert.ok(W.parseWage("0").error);
  assert.ok(W.parseWage("1.5").error);
  assert.ok(W.parseWage("abc").error);
});

test("مبلغ پرداخت دستمزد باید عدد صحیح مثبت باشد", () => {
  assert.ok(W.parsePayment("").error);
  assert.ok(W.parsePayment("-5").error);
  assert.equal(W.parsePayment("۵۰۰۰۰").value, 50000);
});

test("شماره تماس اختیاری است؛ اگر نوشته شود باید موبایل ۱۱ رقمی باشد", () => {
  assert.deepEqual(W.parsePhone(""), { value: "" });
  assert.equal(W.parsePhone("۰۹۱۲۳۴۵۶۷۸۹").value, "09123456789");
  assert.ok(W.parsePhone("0912").error);
});

test("سفارش‌های قدیمی بدون orderUid با کلید محلی شناسایی می‌شوند", () => {
  assert.equal(W.orderKey({ id: "7" }), "L:7");
  assert.equal(W.orderKey({ id: "7", orderUid: "abc" }), "abc");
});

test("داده‌ی قدیمی (بدون تخصیص و پرداخت دستمزد) صفر حساب می‌شود", () => {
  const t = W.totals(staff(), [order(1), order(2)]);
  assert.deepEqual(t, { orders: 0, agreed: 0, unset: 0, paid: 0, remaining: 0 });
});

test("مجموع توافق‌شده، تعداد بدون دستمزد، پرداخت‌شده و باقی‌مانده درست است", () => {
  const s = staff({ wagePayments: [{ id: "w1", amount: 300000, date: "۱۴۰۵/۰۹/۲۰", note: "" }] });
  const orders = [
    order(1, { assignments: [{ staffId: 1, wage: 1000000 }] }),
    order(2, { assignments: [{ staffId: 1, wage: null }] }),
    order(3, { assignments: [{ staffId: 2, wage: 999 }] }), // همکار دیگر
  ];
  assert.deepEqual(W.totals(s, orders), { orders: 2, agreed: 1000000, unset: 1, paid: 300000, remaining: 700000 });
});

test("سفارش حذف‌شده هنوز در تعهد دستمزد همکار حساب می‌شود", () => {
  const s = staff();
  const orders = [order(1, { deletedAt: "2026-01-01T00:00:00Z", assignments: [{ staffId: 1, wage: 400000 }] })];
  assert.equal(W.totals(s, orders).agreed, 400000);
});

test("تخصیص جدید و تغییر دستمزد فقط در محاسبه‌ی فرضی اعمال می‌شوند", () => {
  const s = staff();
  const orders = [order(1, { assignments: [{ staffId: 1, wage: 100000 }] }), order(2)];
  const added = W.totals(s, orders, { orderUid: "uid-2", staffId: 1, wage: 250000 });
  assert.equal(added.orders, 2);
  assert.equal(added.agreed, 350000);
  const changed = W.totals(s, orders, { orderUid: "uid-1", staffId: 1, wage: 90000 });
  assert.equal(changed.agreed, 90000);
  assert.equal(changed.orders, 1);
  assert.equal(W.totals(s, orders).agreed, 100000, "محاسبه‌ی فرضی داده‌ی اصلی را تغییر نمی‌دهد");
});

test("حذف تخصیص (تغییر همکار) مانده را کم می‌کند و کاهش زیر پرداخت رد می‌شود", () => {
  const s = staff({ wagePayments: [{ id: "w1", amount: 300000, date: "d", note: "" }] });
  const orders = [order(1, { assignments: [{ staffId: 1, wage: 300000 }] })];
  const removed = W.totals(s, orders, { orderUid: "uid-1", staffId: 1, remove: true });
  assert.equal(removed.remaining, -300000);
  assert.ok(W.checkChange(removed).error);
  const lowered = W.totals(s, orders, { orderUid: "uid-1", staffId: 1, wage: 200000 });
  assert.ok(W.checkChange(lowered).error);
  const fine = W.totals(s, orders, { orderUid: "uid-1", staffId: 1, wage: 300000 });
  assert.deepEqual(W.checkChange(fine), { ok: true });
});

test("پرداخت دستمزد هرگز بیشتر از باقی‌مانده‌ی توافق‌شده نیست", () => {
  const t = { agreed: 500000, paid: 300000, remaining: 200000 };
  assert.ok(W.checkNewPayment(t, 250000).error);
  assert.deepEqual(W.checkNewPayment(t, 200000), { ok: true });
  assert.ok(W.checkNewPayment({ remaining: 0 }, 1).error);
});

test("پرداخت دستمزد شناسه‌ی ترتیبی دارد و فهرست قبلی را دست نمی‌زند", () => {
  const s = staff({ wagePayments: [{ id: "w1", amount: 1, date: "d", note: "" }] });
  const p = W.makePayment(s, { amount: 5, date: "d2", note: "یادداشت" });
  assert.equal(p.id, "w2");
  assert.equal(s.wagePayments.length, 1);
});

test("حذف همکار فقط وقتی ممکن است که سابقه‌ی سفارش یا پرداخت نداشته باشد", () => {
  assert.deepEqual(W.canDelete(staff(), [order(1)]), { ok: true });
  assert.ok(W.canDelete(staff(), [order(1, { assignments: [{ staffId: 1, wage: null }] })]).error, "تخصیص سفارش (حتی بدون دستمزد) مانع حذف است");
  assert.ok(W.canDelete(staff({ wagePayments: [{ id: "w1", amount: 1 }] }), []).error, "پرداخت دستمزد مانع حذف است");
});

test("یادداشت پرداخت حداکثر ۸۰ نویسه است", () => {
  assert.equal(W.parseNote("  سلام   دنیا ").value, "سلام دنیا");
  assert.ok(W.parseNote("x".repeat(81)).error);
});
