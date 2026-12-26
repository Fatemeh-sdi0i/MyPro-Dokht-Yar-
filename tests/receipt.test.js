// تست واحد: ساخت HTML رسید سفارش و رسید پرداخت (js/receipt.js). داده‌ی نمونه است.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const R = require("../js/receipt.js");

const env = {
  money: (n) => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ","),
  digits: (s) => String(s ?? ""),
  esc: (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
  typeLabel: (t) => ({ sewing: "دوخت لباس", repair: "تعمیرات" })[t] ?? "—",
  statusLabel: (s) => ({ waiting: "در انتظار شروع", progress: "در حال دوخت", cancelled: "لغو شده" })[s] ?? "—",
};
const shop = { name: "مزون دوخت‌یار", owner: "فاطمه سعیدی", phone: "۰۲۱۲۳۴", address: "تهران", currency: "تومان" };
const order = { id: "۱۴۰۵-۰۲۱", created: "۱۴۰۵/۰۸/۱۰", due: "۱۴۰۵/۰۸/۱۴", desc: "دوخت لباس مجلسی", type: "sewing", status: "progress" };
const customer = { name: "مریم احمدی", phone: "۰۹۱۲۱۲۳۴۵۶۷" };

test("رسید سفارش: مشخصات شاپ، مشتری، سفارش، پرداخت‌ها، جمع‌ها و مانده را دارد", () => {
  const html = R.orderReceiptHtml({
    shop, currency: "تومان", order, customer,
    payments: [{ date: "۱۴۰۵/۰۸/۱۰", amount: 2000000, note: "بیعانه" }, { date: "۱۴۰۵/۰۸/۱۲", amount: 1000000, note: "" }],
    voidedCount: 0, price: 8500000, paid: 3000000, balance: 5500000, printedAt: "۱۴۰۵/۰۸/۱۵", env,
  });
  for (const expected of ["مزون دوخت‌یار", "رسید سفارش", "۱۴۰۵-۰۲۱", "مریم احمدی", "دوخت لباس مجلسی", "در حال دوخت", "۱۴۰۵/۰۸/۱۴", "2,000,000", "1,000,000", "8,500,000 تومان", "3,000,000 تومان", "5,500,000 تومان", "بیعانه", "۱۴۰۵/۰۸/۱۵"]) {
    assert.ok(html.includes(expected), `باید شامل باشد: ${expected}`);
  }
  assert.ok(html.includes("مانده حساب"));
});

test("سفارش بدون پرداخت پیام خالی نشان می‌دهد و باطل‌شده‌ها در جمع نیستند؛ تعداد آن‌ها یادآوری می‌شود", () => {
  const html = R.orderReceiptHtml({ shop, order, customer, payments: [], voidedCount: 2, price: 100, paid: 0, balance: 100, printedAt: "x", env });
  assert.ok(html.includes("هنوز پرداختی ثبت نشده است."));
  assert.ok(html.includes("2 پرداخت باطل‌شده در سابقه ثبت است"), "تعداد باطل‌شده نمایش داده شود");
});

test("متن کاربر (شرح، نام، یادداشت) escape می‌شود و اسکریپت اجرا نمی‌شود", () => {
  const html = R.orderReceiptHtml({
    shop, order: { ...order, desc: "<img src=x onerror=alert(1)>" },
    customer: { name: "<script>x</script>", phone: "" },
    payments: [{ date: "۱۴۰۵/۰۸/۱۰", amount: 1, note: "<b>n</b>" }],
    voidedCount: 0, price: 1, paid: 1, balance: 0, printedAt: "x", env,
  });
  assert.ok(!html.includes("<img"), "تصویر خام نیست");
  assert.ok(!html.includes("<script>"), "اسکریپت خام نیست");
  assert.ok(!html.includes("<b>n</b>"));
  assert.ok(html.includes("&lt;script&gt;"));
});

test("رسید پرداخت: شماره‌ی پرداخت، مبلغ همان پرداخت و مانده‌ی فعلی را نشان می‌دهد", () => {
  const html = R.paymentReceiptHtml({
    shop, order, customer,
    payment: { id: "p2", date: "۱۴۰۵/۰۸/۱۲", amount: 1000000, note: "نقدی" },
    price: 8500000, paid: 3000000, balance: 5500000, printedAt: "۱۴۰۵/۰۸/۱۵", currency: "تومان", env,
  });
  for (const expected of ["رسید پرداخت", "شماره پرداخت:", "2", "1,000,000", "۱۴۰۵/۰۸/۱۲", "نقدی", "5,500,000 تومان", "امضای دریافت‌کننده"]) {
    assert.ok(html.includes(expected), `باید شامل باشد: ${expected}`);
  }
  assert.equal(R.paymentNumber("p12"), "12");
  assert.equal(R.paymentNumber(undefined), "—");
});

test('رسید پرداخت حالت سرور: شماره‌ی پرداخت از ورودی صریح گرفته می‌شود (شناسه‌ی UUID شماره نیست)', () => {
  const env = { money: (n) => String(n), digits: (s) => String(s), esc: (s) => String(s), typeLabel: () => "دوخت", statusLabel: () => "در حال انجام" };
  const html = R.paymentReceiptHtml({
    shop: { name: "مزون" }, order: { id: "۱۴۰۵-۰۰۱", desc: "کت" }, customer: { name: "علی" },
    payment: { id: "7f3a9c2e-1b4d-4e5f-8a6b-0c1d2e3f4a5b", number: 3, date: "۱۴۰۵/۰۸/۱۲", amount: 500 },
    price: 1000, paid: 500, balance: 500, printedAt: "۱۴۰۵/۰۸/۱۵", currency: "تومان", env,
  });
  assert.match(html, /شماره پرداخت:<\/span>\s*3|شماره پرداخت:[^<]*<\/span>\s*3/);
  assert.ok(!html.includes("7f3a9c2e"), "شناسه‌ی UUID نباید در رسید چاپ شود");
});
