// آزمون‌های واحد پرداخت‌های سفارش (js/order-payments.js). داده‌ی نمونه است.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const P = require("../js/order-payments.js");

const order = (price, amounts = []) => ({ price, payments: amounts.map((a) => ({ amount: a })) });

test("سفارش بدون فیلد پرداخت، بدون پرداخت است و مانده‌اش کل قیمت است", () => {
  const o = { price: 500000 };
  assert.deepEqual(P.payments(o), []);
  assert.equal(P.paidTotal(o), 0);
  assert.equal(P.balance(o), 500000);
  assert.equal(P.statusOf(o), "unpaid");
});

test("وضعیت: پرداخت‌نشده، ناقص و تسویه‌شده", () => {
  assert.equal(P.statusOf(order(1000000, [])), "unpaid");
  assert.equal(P.statusOf(order(1000000, [300000, 200000])), "partial");
  assert.equal(P.statusOf(order(1000000, [1000000])), "settled");
  assert.equal(P.statusOf(order(0, [])), "settled", "سفارش بدون مبلغ چیزی بدهکار نیست");
  assert.equal(P.STATUS_LABEL.unpaid, "پرداخت‌نشده");
  assert.equal(P.STATUS_LABEL.partial, "پرداخت ناقص");
  assert.equal(P.STATUS_LABEL.settled, "تسویه‌شده");
});

test("مجموع پرداخت‌ها و مانده محاسبه می‌شوند و مانده منفی نمی‌شود", () => {
  const o = order(1000000, [100000, 250000]);
  assert.equal(P.paidTotal(o), 350000);
  assert.equal(P.balance(o), 650000);
  assert.equal(P.balance(order(100, [500])), 0);
});

test("مبلغ پرداخت: خالی، صفر، منفی، اعشاری و متن رد می‌شود؛ عدد فارسی پذیرفته است", () => {
  for (const bad of ["", "۰", "0", "-5", "1.5", "۱۰٫۵", "abc"]) {
    assert.ok(P.parseAmount(bad).error, `باید رد شود: «${bad}»`);
  }
  assert.deepEqual(P.parseAmount("۲۰۰۰۰۰۰"), { value: 2000000 });
  assert.deepEqual(P.parseAmount("۲٬۰۰۰٬۰۰۰"), { value: 2000000 });
});

test("بیعانه: خالی یعنی صفر؛ منفی و اعشاری رد می‌شود", () => {
  assert.deepEqual(P.parseDeposit(""), { value: 0 });
  assert.deepEqual(P.parseDeposit("۳۰۰۰۰۰"), { value: 300000 });
  assert.ok(P.parseDeposit("-1").error);
  assert.ok(P.parseDeposit("2.5").error);
});

test("پرداخت بیشتر از مانده پذیرفته نمی‌شود؛ تا سقف مانده مجاز است", () => {
  const o = order(1000000, [300000]);
  assert.ok(P.checkNewPayment(o, 700001).error);
  assert.deepEqual(P.checkNewPayment(o, 700000), { ok: true });
  assert.ok(P.checkNewPayment(order(1000, [1000]), 1).error, "سفارش تسویه‌شده پرداخت تازه نمی‌پذیرد");
});

test("قیمت جدید نمی‌تواند از مبلغ پرداخت‌شده کمتر شود", () => {
  const o = order(1000000, [400000]);
  assert.ok(P.checkPrice(o, 300000).error);
  assert.deepEqual(P.checkPrice(o, 400000), { ok: true });
  assert.deepEqual(P.checkPrice(order(1000000, []), 0), { ok: true });
});

test("یادداشت پرداخت کوتاه و بدون فاصله‌ی اضافی است", () => {
  assert.deepEqual(P.parseNote("  پرداخت   نقدی "), { value: "پرداخت نقدی" });
  assert.deepEqual(P.parseNote(""), { value: "" });
  assert.ok(P.parseNote("x".repeat(P.NOTE_MAX + 1)).error);
});

test("پرداخت تازه شناسه‌ی ترتیبی یکتا می‌گیرد", () => {
  const o = order(1000, [100]);
  const p = P.makePayment(o, { amount: 200, date: "۱۴۰۵/۰۹/۲۰", note: "" });
  assert.equal(p.id, "p2");
  assert.equal(p.amount, 200);
  assert.equal(P.makePayment({ price: 1 }, { amount: 1, date: "", note: "" }).id, "p1");
});

test("پیام‌های عددی با ارقام فارسی و جداکننده‌ی هزارگان نوشته می‌شوند", () => {
  assert.equal(P.money(1234567), "۱٬۲۳۴٬۵۶۷");
  assert.match(P.checkNewPayment(order(1000000, [300000]), 900000).error, /۷۰۰٬۰۰۰/);
});

// ---- ابطال پرداخت و جمع مشتری ----
test("پرداخت باطل‌شده از مجموع پرداخت‌شده و مانده حذف می‌شود، اما در فهرست می‌ماند", () => {
  const o = order(1000000, [300000, 200000]);
  const target = o.payments[1];
  P.markVoided(target, { date: "۱۴۰۵/۰۹/۲۱", reason: "مبلغ اشتباه" });
  assert.equal(o.payments.length, 2, "رکورد حذف نشده است");
  assert.equal(target.amount, 200000, "مبلغ اصلی دست‌نخورده است");
  assert.equal(P.paidTotal(o), 300000);
  assert.equal(P.balance(o), 700000);
  assert.equal(P.statusOf(o), "partial");
  assert.equal(P.voidedPayments(o).length, 1);
  assert.equal(P.activePayments(o).length, 1);
  assert.equal(target.voidReason, "مبلغ اشتباه");
});

test("باطل کردن می‌تواند وضعیت را از تسویه‌شده به ناقص برگرداند", () => {
  const o = order(500000, [300000, 200000]);
  assert.equal(P.statusOf(o), "settled");
  P.markVoided(o.payments[1], { date: "d", reason: "اشتباه" });
  assert.equal(P.statusOf(o), "partial");
  assert.equal(P.balance(o), 200000);
});

test("پرداخت باطل‌شده دوباره باطل نمی‌شود و شناسه‌ی ناموجود رد می‌شود", () => {
  const o = { price: 1000, payments: [{ id: "p1", amount: 100 }] };
  assert.equal(P.findVoidable(o, "p1").payment.id, "p1");
  P.markVoided(o.payments[0], { date: "d", reason: "اشتباه" });
  assert.match(P.findVoidable(o, "p1").error, /قبلاً باطل/);
  assert.match(P.findVoidable(o, "p9").error, /پیدا نشد/);
});

test("دلیل باطل کردن الزامی و در بازه‌ی مجاز است", () => {
  assert.ok(P.parseVoidReason("").error);
  assert.ok(P.parseVoidReason("  ab  ").error, "کمتر از حداقل");
  assert.ok(P.parseVoidReason("x".repeat(P.VOID_REASON_MAX + 1)).error);
  assert.deepEqual(P.parseVoidReason("  مبلغ   اشتباه "), { value: "مبلغ اشتباه" });
});

test("جمع مشتری: مجموع مبلغ، پرداخت‌شده، مانده و تعداد بدهکارها از داده‌ی سفارش‌ها", () => {
  const orders = [
    order(1000000, [300000]),      // ناقص
    order(500000, [500000]),       // تسویه
    order(200000, []),             // پرداخت‌نشده
    order(400000, [100000]),       // ناقص با پرداخت باطل‌شده‌ی بعدی
  ];
  P.markVoided(orders[3].payments[0], { date: "d", reason: "اشتباه" });
  const s = P.summarize(orders);
  assert.deepEqual(s, { count: 4, total: 2100000, paid: 800000, balance: 1300000, owing: 3 });
  assert.deepEqual(P.summarize([]), { count: 0, total: 0, paid: 0, balance: 0, owing: 0 });
});

test("سفارش قدیمی بدون فیلد پرداخت در جمع مشتری بدهی کل قیمت است", () => {
  const s = P.summarize([{ price: 750000 }]);
  assert.deepEqual(s, { count: 1, total: 750000, paid: 0, balance: 750000, owing: 1 });
});
