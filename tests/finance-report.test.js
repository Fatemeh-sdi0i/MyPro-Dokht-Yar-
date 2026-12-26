// آزمون‌های واحد گزارش مالی (js/finance-report.js). داده‌ی نمونه است.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const F = require("../js/finance-report.js");
const J = require("../js/jalali.js");

const SEP = F.monthRange(1405, 9); // آذر ۱۴۰۵ (۱۴۰۵/۰۹)

test("بازه‌ی ماه شمسی از اولین تا آخرین روز همان ماه است", () => {
  assert.equal(SEP.start, "2026-11-22");
  assert.equal(SEP.end, "2026-12-21");
  assert.equal(SEP.label, "آذر 1405");
});

test("طول ماه‌ها از تقویم گرفته می‌شود؛ اسفند ۱۴۰۵ آخرینش ۲۹ است (سال کبیسه نیست)", () => {
  const esf = F.monthRange(1405, 12);
  assert.equal(esf.end, J.jalaliStringToISO("1405/12/29"));
  assert.equal(J.jalaliStringToISO("1405/12/30"), null);
  const far = F.monthRange(1405, 1);
  assert.equal(far.end, J.jalaliStringToISO("1405/01/31"));
});

test("ماه‌های ۳۰ و ۳۱ روزه درست پایان می‌یابند", () => {
  assert.equal(F.monthRange(1405, 7).end, J.jalaliStringToISO("1405/07/30"));
  assert.equal(F.monthRange(1405, 6).end, J.jalaliStringToISO("1405/06/31"));
});

test("بازه‌ی دلخواه: هر دو تاریخ شامل‌اند، ارقام فارسی پذیرفته می‌شوند و ترتیب باید درست باشد", () => {
  const r = F.customRange("۱۴۰۵/۰۹/۰۱", "۱۴۰۵/۰۹/۱۵");
  assert.equal(r.start, J.jalaliStringToISO("1405/09/01"));
  assert.equal(r.end, J.jalaliStringToISO("1405/09/15"));
  assert.ok(F.customRange("1405/09/15", "1405/09/01").error);
  assert.ok(F.customRange("", "1405/09/01").error);
  assert.ok(F.customRange("1405/09/01", "1405/13/01").error);
});

test("inRange مرزهای بازه را شامل می‌شود و تاریخ خالی را نمی‌پذیرد", () => {
  assert.equal(F.inRange(SEP.start, SEP), true);
  assert.equal(F.inRange(SEP.end, SEP), true);
  assert.equal(F.inRange(null, SEP), false);
  assert.equal(F.inRange("2026-12-22", SEP), false);
});

// وضعیت نمونه: پرداخت باطل، پرداخت خارج بازه، سفارش قدیمی، سفارش حذف‌شده، سفارش بدون تاریخ،
// دستمزد توافقی و بدون توافق، دستمزد پرداختی داخل و خارج بازه، تراکنش دستی داخل و خارج بازه
const fixture = () => ({
  orders: [
    { id: "A", created: "۱۴۰۵/۰۹/۰۵", price: 1000000,
      payments: [
        { id: "p1", amount: 300000, date: "۱۴۰۵/۰۹/۰۶" },
        { id: "p2", amount: 200000, date: "۱۴۰۵/۰۹/۰۷", voidedAt: "2026-12-05T00:00:00Z" },
      ],
      assignments: [{ staffId: 1, wage: 200000 }] },
    { id: "B", created: "۱۴۰۵/۰۸/۲۸", price: 500000,
      payments: [{ id: "p3", amount: 500000, date: "۱۴۰۵/۰۹/۰۱" }] },
    { id: "C", created: "۱۴۰۵/۰۹/۱۰", price: 700000,
      assignments: [{ staffId: 1, wage: null }, { staffId: 2, wage: 100000 }] },
    { id: "D", created: "۱۴۰۵/۰۹/۱۲", price: 999, deletedAt: "2026-12-10T00:00:00Z" },
    { id: "E", created: "تعیین نشده", price: 111 },
  ],
  staff: [
    { id: 1, wagePayments: [
      { id: "w1", amount: 150000, date: "۱۴۰۵/۰۹/۱۵" },
      { id: "w2", amount: 50000, date: "۱۴۰۴/۱۲/۰۱" },
    ] },
    { id: 2, wagePayments: [] },
  ],
  transactions: [
    { id: 1, kind: "income", amount: 40000, occurred_on: "2026-12-01" },
    { id: 2, kind: "expense", amount: 30000, occurred_on: "2026-11-21" },
    { id: 3, kind: "expense", amount: 20000, occurred_on: "2026-12-03" },
    { id: 4, kind: "expense", amount: 777, occurred_on: "2026-12-03", deletedAt: "x" },
  ],
});

test("سفارش‌های ثبت‌شده در بازه: فقط زنده و با تاریخ ثبت داخل بازه", () => {
  const r = F.build(fixture(), SEP);
  assert.equal(r.orderCount, 2, "A و C");
  assert.equal(r.orderTotal, 1700000);
  assert.equal(r.undatedOrders, 1, "سفارش بدون تاریخ معتبر جداگانه شمرده می‌شود");
});

test("پرداخت واقعی مشتری: پرداخت باطل‌شده حساب نمی‌شود و تاریخ پرداخت ملاک است", () => {
  const r = F.build(fixture(), SEP);
  // A: ۳۰۰٬۰۰۰ (۲۰۰٬۰۰۰ باطل است)؛ B: ۵۰۰٬۰۰۰ با تاریخ پرداخت داخل بازه، با وجود ثبت سفارش قبل از بازه
  assert.equal(r.paymentsIn, 800000);
  assert.equal(r.paymentCount, 2);
});

test("مانده‌ی بدهی مشتری‌ها تا امروز است و به بازه وابسته نیست", () => {
  const r = F.build(fixture(), SEP);
  // A: 1000000-300000 = 700000؛ B: 0؛ C: 700000؛ E: 111 (زنده، حتی بدون تاریخ)؛ D حذف‌شده است
  assert.equal(r.owedNow, 1400111);
  assert.equal(r.owingCustomers, 3);
  const other = F.build(fixture(), F.monthRange(1404, 1));
  assert.equal(other.owedNow, r.owedNow);
});

test("دستمزد توافق‌شده بازه، بدون توافق شمرده و دستمزد خالی صفر حساب می‌شود", () => {
  const r = F.build(fixture(), SEP);
  assert.equal(r.agreedWages, 300000, "۲۰۰٬۰۰۰ از A و ۱۰۰٬۰۰۰ از C");
  assert.equal(r.unsetWages, 1);
  assert.equal(r.agreedMargin, 1700000 - 300000);
});

test("دستمزد پرداخت‌شده فقط داخل بازه و مانده‌ی دستمزد تا امروز", () => {
  const r = F.build(fixture(), SEP);
  assert.equal(r.wagesPaid, 150000, "پرداخت ۱۴۰۴/۱۲/۰۱ خارج بازه است");
  assert.equal(r.wagePaymentCount, 1);
  assert.equal(r.undatedWagePayments, 0);
  // همکار ۱: توافق ۲۰۰٬۰۰۰، پرداخت کل ۲۰۰٬۰۰۰ → مانده ۰؛ همکار ۲: توافق ۱۰۰٬۰۰۰ → مانده ۱۰۰٬۰۰۰
  assert.equal(r.wagesRemainingNow, 100000);
});

test("تراکنش‌های دستی داخل بازه؛ تراکنش حذف‌شده نادیده گرفته می‌شود", () => {
  const r = F.build(fixture(), SEP);
  assert.equal(r.manualIncome, 40000);
  assert.equal(r.manualExpense, 20000);
});

test("خالص جریان نقدی = پرداخت مشتری + درآمد دستی − پرداخت دستمزد − هزینه‌ی دستی", () => {
  const r = F.build(fixture(), SEP);
  assert.equal(r.cashIn, 840000);
  assert.equal(r.cashOut, 170000);
  assert.equal(r.netCash, 670000);
});

test("داده‌ی قدیمی بدون پرداخت، تخصیص، دستمزد و تراکنش صفر گزارش می‌دهد", () => {
  const legacy = { orders: [{ id: "1", created: "۱۴۰۵/۰۹/۰۵", price: 400000 }], staff: [{ id: 1 }], transactions: [] };
  const r = F.build(legacy, SEP);
  assert.equal(r.orderCount, 1);
  assert.equal(r.orderTotal, 400000);
  assert.equal(r.paymentsIn, 0);
  assert.equal(r.agreedWages, 0);
  assert.equal(r.wagesPaid, 0);
  assert.equal(r.netCash, 0);
  assert.equal(r.owedNow, 400000);
});

test("بازه‌ی بدون رویداد همه‌ی جمع‌های بازه صفر است", () => {
  const r = F.build(fixture(), F.monthRange(1399, 1));
  assert.equal(r.orderCount, 0);
  assert.equal(r.paymentsIn, 0);
  assert.equal(r.wagesPaid, 0);
  assert.equal(r.netCash, 0);
});

// ---------- سری ماهانه، بدهکاران و مانده‌ی دستمزد (برای نمایش گزارش) ----------

test("سری ماهانه: هر ماه همان ورودی و خروجی build را دارد و جمع ماه‌ها با جمع بازه‌ی سال برابر است", () => {
  const data = {
    orders: [
      { id: "a", created: "۱۴۰۵/۰۱/۱۰", price: 1000, payments: [{ amount: 400, date: "۱۴۰۵/۰۱/۱۵" }] },
      { id: "b", created: "۱۴۰۵/۰۳/۱۰", price: 500, payments: [{ amount: 500, date: "۱۴۰۵/۰۳/۲۰" }] },
    ],
    staff: [],
    transactions: [
      { id: 1, kind: "expense", amount: 200, occurred_on: "2026-04-28" },
      { id: 2, kind: "income", amount: 300, occurred_on: "2026-05-27" },
    ],
  };
  const series = FinanceReport.monthlySeries(data, 1405);
  assert.equal(series.length, 12);
  const jan = series[0];
  assert.equal(jan.cashIn, 400);
  assert.equal(jan.net, 400);
  const yearIn = series.reduce((s, m) => s + m.cashIn, 0);
  const yearOut = series.reduce((s, m) => s + m.cashOut, 0);
  const whole = FinanceReport.build(data, FinanceReport.customRange("۱۴۰۵/۰۱/۰۱", "۱۴۰۵/۱۲/۲۹"));
  assert.equal(yearIn, whole.cashIn);
  assert.equal(yearOut, whole.cashOut);
});

test("سری ماهانه: داده‌ی خالی همه‌ی ماه‌ها صفر است", () => {
  const series = FinanceReport.monthlySeries({ orders: [], staff: [], transactions: [] }, 1405);
  assert.ok(series.every((m) => m.cashIn === 0 && m.cashOut === 0 && m.net === 0));
});

test("بدهکاران: جمع بدهی‌ها دقیقاً برابر owedNow در build است و حذف‌شده‌ها نیستند", () => {
  const data = {
    orders: [
      { id: "a", customer: "مریم", customerId: "c1", status: "progress", created: "۱۴۰۵/۰۱/۱۰", price: 1000, payments: [{ amount: 300, date: "۱۴۰۵/۰۱/۱۰" }] },
      { id: "b", customer: "مریم", customerId: "c1", status: "waiting", created: "۱۴۰۵/۰۲/۱۰", price: 500, payments: [] },
      { id: "c", customer: "سارا", customerId: "c2", status: "delivered", created: "۱۴۰۵/۰۲/۱۰", price: 800, payments: [{ amount: 800, date: "۱۴۰۵/۰۲/۱۱" }] },
      { id: "d", customer: "نگار", customerId: "c3", status: "cancelled", created: "۱۴۰۵/۰۳/۱۰", price: 200, payments: [] },
      { id: "e", customer: "حذف", customerId: "c4", status: "waiting", created: "۱۴۰۵/۰۳/۱۰", price: 900, payments: [], deletedAt: "x" },
    ],
    staff: [],
    transactions: [],
  };
  const list = FinanceReport.debtors(data);
  const total = list.reduce((s, d) => s + d.owed, 0);
  const whole = FinanceReport.build(data, FinanceReport.customRange("۱۴۰۵/۰۱/۰۱", "۱۴۰۵/۱۲/۲۹"));
  assert.equal(total, whole.owedNow);
  assert.deepEqual(list.map((d) => d.name), ["مریم"], "سفارش لغوشده‌ی «نگار» در فهرست بدهکاران نیست");
  assert.equal(list[0].owed, 1200);
  assert.equal(list[0].orders, 2);
});

test("سفارش لغوشده از بدهی جاری خارج است؛ بدون پرداخت، پرداخت جزئی و پرداخت کامل", () => {
  const cancelled = (id, price, paid) => ({
    id, customer: "ل", customerId: "cl", status: "cancelled", created: "۱۴۰۵/۰۸/۰۱", price,
    payments: paid ? [{ amount: paid, date: "۱۴۰۵/۰۸/۰۲" }] : [],
  });
  const data = {
    orders: [cancelled("none", 1000, 0), cancelled("part", 1000, 400), cancelled("full", 1000, 1000)],
    staff: [], transactions: [],
  };
  const r = FinanceReport.build(data, FinanceReport.customRange("۱۴۰۵/۰۸/۰۱", "۱۴۰۵/۰۸/۳۰"));
  assert.equal(r.owedNow, 0, "هیچ بدهی جاری نیست");
  assert.equal(r.owingCustomers, 0);
  assert.equal(r.cancelledOwed, 1600, "مانده‌ی لغوشده فقط جداگانه شمرده می‌شود (1000 + 600)");
  assert.equal(r.cancelledOwing, 2, "دو سفارش لغوشده مانده‌ی باز دارند؛ سفارش کاملاً پرداخت‌شده نه");
  assert.deepEqual(FinanceReport.debtors(data), []);
});

test("سفارش لغوشده با پرداخت: پرداخت‌های آن در پرداخت واقعی بازه می‌مانند و تاریخچه دست‌نخورده است", () => {
  const order = {
    id: "x", customer: "ل", customerId: "cl", status: "cancelled", created: "۱۴۰۵/۰۸/۰۱", price: 1000,
    payments: [{ id: "p1", amount: 400, date: "۱۴۰۵/۰۸/۰۲" }, { id: "p2", amount: 9, date: "۱۴۰۵/۰۸/۰۳", voidedAt: "x", voidReason: "اشتباه" }],
  };
  const before = JSON.stringify(order);
  const r = FinanceReport.build({ orders: [order], staff: [], transactions: [] }, FinanceReport.customRange("۱۴۰۵/۰۸/۰۱", "۱۴۰۵/۰۸/۳۰"));
  assert.equal(r.paymentsIn, 400, "پول واقعاً دریافت شده در جریان نقدی می‌ماند");
  assert.equal(r.paymentCount, 1, "پرداخت باطل‌شده شمرده نمی‌شود");
  assert.equal(JSON.stringify(order), before, "داده‌ی سفارش تغییر نمی‌کند");
});

test("لغو سفارش فقط بدهی جاری را تغییر می‌دهد؛ سود، جریان نقدی و دستمزد همان می‌مانند", () => {
  const data = {
    orders: [
      { id: "l", customer: "A", customerId: "c1", status: "progress", created: "۱۴۰۵/۰۸/۰۱", price: 1000, payments: [{ amount: 300, date: "۱۴۰۵/۰۸/۰۲" }], assignments: [{ staffId: 1, wage: 100 }] },
      { id: "x", customer: "B", customerId: "c2", status: "cancelled", created: "۱۴۰۵/۰۸/۰۳", price: 800, payments: [{ amount: 250, date: "۱۴۰۵/۰۸/۰۴" }], assignments: [{ staffId: 1, wage: 200 }] },
    ],
    staff: [{ id: 1, name: "ف", wagePayments: [{ amount: 50, date: "۱۴۰۵/۰۸/۰۵" }] }],
    transactions: [],
  };
  const range = FinanceReport.customRange("۱۴۰۵/۰۸/۰۱", "۱۴۰۵/۰۸/۳۰");
  const r = FinanceReport.build(data, range);
  assert.equal(r.owedNow, 700, "فقط سفارش جاری");
  assert.equal(r.orderTotal, 1800, "سفارش لغوشده هنوز در ارزش ثبت‌شده‌ی بازه است (رفتار قبلی)");
  assert.equal(r.agreedWages, 300);
  assert.equal(r.agreedMargin, 1500);
  assert.equal(r.paymentsIn, 550);
  assert.equal(r.wagesPaid, 50);
  assert.equal(r.netCash, 500);
});

test("مانده‌ی دستمزد همکاران: جمع با wagesRemainingNow برابر است و پرداخت بیش از توافق منفی می‌شود", () => {
  const data = {
    orders: [
      { id: "a", status: "progress", created: "۱۴۰۵/۰۱/۱۰", price: 1000, payments: [], assignments: [{ staffId: 1, wage: 300 }, { staffId: 2, wage: 100 }] },
    ],
    staff: [
      { id: 1, name: "فاطمه", wagePayments: [{ amount: 100, date: "۱۴۰۵/۰۱/۲۰" }] },
      { id: 2, name: "زهرا", wagePayments: [{ amount: 250, date: "۱۴۰۵/۰۱/۲۰" }] },
    ],
    transactions: [],
  };
  const rows = FinanceReport.staffBalances(data);
  const whole = FinanceReport.build(data, FinanceReport.customRange("۱۴۰۵/۰۱/۰۱", "۱۴۰۵/۱۲/۲۹"));
  assert.equal(rows.reduce((s, r) => s + r.remaining, 0), whole.wagesRemainingNow);
  assert.equal(rows.find((r) => r.name === "فاطمه").remaining, 200);
  assert.equal(rows.find((r) => r.name === "زهرا").remaining, -150);
});

// ---------- تراکنش دستی حالت محلی (فقط تاریخ شمسی date) ----------

test("رگرسیون: تراکنش دستی حالت محلی با تاریخ شمسی date در جمع بازه و سری ماهانه حساب می‌شود", () => {
  const data = {
    orders: [], staff: [],
    transactions: [
      { id: 1, kind: "income", category: "سایر", amount: 1234000, date: "۱۴۰۵/۰۹/۲۰", note: "تست" },
      { id: 2, kind: "expense", category: "پارچه", amount: 500, date: "1405/09/03", note: "" },
    ],
  };
  const r = FinanceReport.build(data, FinanceReport.monthRange(1405, 9));
  assert.equal(r.manualIncome, 1234000, "درآمد دستی محلی دیده می‌شود");
  assert.equal(r.manualExpense, 500, "تاریخ ASCII هم پذیرفته می‌شود");
  assert.equal(r.netCash, 1233500);
  const azar = FinanceReport.monthlySeries(data, 1405)[8];
  assert.equal(azar.cashIn, 1234000);
  assert.equal(azar.cashOut, 500);
  assert.equal(azar.net, 1233500);
});

test("رگرسیون: occurred_on (ISO) اگر باشد بر date شمسی ارجحیت دارد", () => {
  const data = {
    orders: [], staff: [],
    transactions: [{ id: 1, kind: "income", amount: 700, occurred_on: "2026-12-10", date: "۱۴۰۵/۰۸/۰۱" }],
  };
  const r = FinanceReport.build(data, FinanceReport.monthRange(1405, 9));
  assert.equal(r.manualIncome, 700, "تاریخ ISO معتبر است و تاریخ شمسی نادیده گرفته می‌شود");
  assert.equal(FinanceReport.build(data, FinanceReport.monthRange(1405, 8)).manualIncome, 0);
});

test("تراکنش بدون تاریخ معتبر در هیچ جمعی نیست و جداگانه شمرده می‌شود", () => {
  const data = {
    orders: [], staff: [],
    transactions: [
      { id: 1, kind: "expense", amount: 999, date: "تعیین نشده" },
      { id: 2, kind: "expense", amount: 888, date: "" },
      { id: 3, kind: "income", amount: 100, date: "۱۴۰۵/۰۹/۰۱" },
    ],
  };
  const r = FinanceReport.build(data, FinanceReport.monthRange(1405, 9));
  assert.equal(r.undatedTransactions, 2);
  assert.equal(r.manualExpense, 0);
  assert.equal(r.manualIncome, 100);
});

test("داده‌ی حالت سرور (تاریخ ISO) همان عدد داده‌ی محلی (تاریخ شمسی) را می‌دهد", () => {
  const localShape = {
    orders: [{ id: "a", orderUid: "a", customerId: "c1", customer: "الف", status: "delivered", price: 500000, created: "1405/09/05",
      payments: [{ amount: 200000, date: "1405/09/06" }, { amount: 50000, date: "1405/09/07", voidedAt: "x" }],
      assignments: [{ staffId: "s1", wage: 100000 }] }],
    staff: [{ id: "s1", name: "علی", wagePayments: [{ amount: 40000, date: "1405/09/10" }] }],
    transactions: [{ id: "t1", kind: "expense", amount: 30000, date: "1405/09/12" }],
  };
  const serverShape = {
    orders: [{ id: "a", orderUid: "a", customerId: "c1", customer: "الف", status: "delivered", price: 500000, created: "2026-11-25",
      payments: [{ amount: 200000, date: "2026-11-26", voidedAt: null }, { amount: 50000, date: "2026-11-27", voidedAt: "x" }],
      assignments: [{ staffId: "s1", wage: 100000 }] }],
    staff: [{ id: "s1", name: "علی", deletedAt: null, wagePayments: [{ amount: 40000, date: "2026-12-01" }] }],
    transactions: [{ id: "t1", kind: "expense", amount: 30000, occurred_on: "2026-12-03" }],
  };
  const a = F.build(localShape, SEP);
  const b = F.build(serverShape, SEP);
  assert.equal(b.paymentsIn, a.paymentsIn);
  assert.equal(b.wagesPaid, a.wagesPaid);
  assert.equal(b.manualExpense, a.manualExpense);
  assert.equal(b.owedNow, a.owedNow);
  assert.equal(b.agreedWages, a.agreedWages);
});
