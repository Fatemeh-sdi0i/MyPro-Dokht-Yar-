// تست مرورگری: گزارش مالی و عملکرد خیاطی (حالت محلی). داده‌ی نمونه است.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const playwright = require("playwright");
const { installSimulation, assertFallbackAllowed } = require("./engine-capabilities.js");

const ROOT = path.resolve(__dirname, "../..");
const ENGINE = process.env.BROWSER || "chromium";
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };

let server, base, browser;
const contexts = [];
const pageErrors = [];

before(async () => {
  server = http.createServer((req, res) => {
    const clean = decodeURIComponent(req.url.split("?")[0]);
    const p = path.join(ROOT, clean === "/" ? "index.html" : clean);
    fs.readFile(p, (err, data) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] || "application/octet-stream", "Cache-Control": "no-store" });
      res.end(data);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await playwright[ENGINE].launch();
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close();
  server?.close();
});

async function openApp(viewport = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ viewport });
  contexts.push(ctx);
  await installSimulation(ctx);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("dialog", (d) => d.accept());
  await page.goto(base + "/index.html");
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  await page.waitForFunction(() => LocalStore.isReady(), null, { timeout: 15000 });
  return page;
}

const closed = (page, id) => page.waitForFunction((i) => !document.getElementById(i).classList.contains("show"), id, { timeout: 15000 });

async function createOrder(page, { customer, price }) {
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.fill('#orderForm [name=customer]', customer);
  await page.fill('#orderForm [name=description]', "دوخت");
  await page.fill('#orderForm [name=price]', price);
  await page.click('#orderForm button[type=submit]');
  await closed(page, "orderForm");
}

async function openOrder(page, customer) {
  const id = await page.evaluate((c) => state.orders.find((x) => x.customer === c).id, customer);
  await page.evaluate((i) => openOrderDetail(i), id);
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail", null, { timeout: 15000 });
}

// عددهای گزارش را از همان منطق می‌گیریم و با متن صفحه مقایسه می‌کنیم
const report = (page) => page.evaluate(() => {
  const [jy, jm] = Jalali.todayJalali().split("/").map(Number);
  const r = FinanceReport.monthRange(jy, jm);
  return FinanceReport.build(state, r);
});
const reportText = (page) => page.textContent("#reportsContent .fin-report");
const money = (n) => n.toLocaleString("en-US").replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]);
const hasMoney = (text, n) => text.includes(money(n));

async function openReports(page) {
  await page.evaluate(() => go("reports"));
  await page.waitForSelector("#reportsContent .fin-report");
}

test("گزارش ماه جاری بازه‌ی شمسی درست و عددهای صفر را نشان می‌دهد", async () => {
  const page = await openApp();
  await openReports(page);
  const expected = await page.evaluate(() => {
    const [jy, jm] = Jalali.todayJalali().split("/").map(Number);
    return FinanceReport.monthRange(jy, jm).label;
  });
  assert.match(await reportText(page), new RegExp(expected.replace(/\s/g, "\\s")));
  const r = await report(page);
  assert.ok(await reportText(page).then((t) => t.includes("گزارش مالی و عملکرد خیاطی")));
  assert.equal(typeof r.netCash, "number");
  assert.deepEqual(pageErrors, []);
});

test("ثبت سفارش، پرداخت و تخصیص دستمزد، گزارش را به‌روز می‌کند؛ ابطال پرداخت آن را کم می‌کند", async () => {
  const page = await openApp();
  const before = await report(page);
  await createOrder(page, { customer: "گزارش-مشتری", price: "1000000" });
  await openOrder(page, "گزارش-مشتری");
  await page.click("[data-od-pay]");
  await page.waitForSelector("#paymentForm.show");
  await page.fill('#paymentForm [name=amount]', "400000");
  await page.click('#paymentForm button[type=submit]');
  await closed(page, "paymentForm");

  await openOrder(page, "گزارش-مشتری");
  await page.click("[data-as-add]");
  await page.waitForSelector("#assignForm.show");
  await page.selectOption('#assignForm [name=staffId]', await page.evaluate(() => String(state.staff.find((s) => s.active).id)));
  await page.fill('#assignForm [name=wage]', "300000");
  await page.click('#assignForm button[type=submit]');
  await closed(page, "assignForm");

  await openReports(page);
  let r = await report(page);
  assert.equal(r.orderCount - before.orderCount, 1);
  assert.equal(r.orderTotal - before.orderTotal, 1000000);
  assert.equal(r.paymentsIn - before.paymentsIn, 400000);
  assert.equal(r.agreedWages - before.agreedWages, 300000);
  let text = await reportText(page);
  assert.ok(hasMoney(text, r.paymentsIn), "پرداخت مشتری در گزارش دیده می‌شود");
  assert.ok(hasMoney(text, r.agreedMargin), "سود تخمینی دیده می‌شود");
  assert.match(text, /سود تخمینی بر اساس توافق/);
  // این تخصیص دستمزد دارد، پس هشدار «قطعی نیست» نباید باشد
  assert.equal(r.unsetWages, 0);
  assert.doesNotMatch(text, /تخمینی و قطعی نیست/);

  // ابطال پرداخت: پرداخت باطل‌شده از پرداخت واقعی کم می‌شود
  await openOrder(page, "گزارش-مشتری");
  await page.click("[data-pay-void]");
  await page.waitForSelector("#voidForm.show");
  await page.fill('#voidForm [name=reason]', "ثبت اشتباه");
  await page.check('#voidForm [name=confirm]');
  await page.click('#voidForm button[type=submit]');
  await closed(page, "voidForm");
  await openReports(page);
  r = await report(page);
  assert.equal(r.paymentsIn - before.paymentsIn, 0, "پرداخت باطل‌شده حساب نمی‌شود");
  assert.equal(r.owedNow - before.owedNow, 1000000, "مانده‌ی بدهی دوباره کامل است");
  assert.deepEqual(pageErrors, []);
});

test("پرداخت دستمزد در گزارش دیده می‌شود و مانده‌ی دستمزد تا امروز را کم می‌کند", async () => {
  const page = await openApp();
  const id = await page.evaluate(() => state.staff.find((s) => s.active).id);
  const before = await report(page);
  await page.evaluate((i) => { go("coworkers"); openStaffDetail(i); }, id);
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "staffDetail");
  const owed = await page.evaluate((i) => StaffWages.totals(state.staff.find((s) => String(s.id) === String(i)), state.orders).remaining, id);
  if (owed > 0) {
    await page.click("[data-sd-pay]");
    await page.waitForSelector("#wagePayForm.show");
    await page.fill('#wagePayForm [name=amount]', String(Math.min(owed, 50000)));
    await page.click('#wagePayForm button[type=submit]');
    await closed(page, "wagePayForm");
    await openReports(page);
    const r = await report(page);
    assert.equal(r.wagesPaid - before.wagesPaid, Math.min(owed, 50000));
    assert.equal(r.wagesRemainingNow, before.wagesRemainingNow - Math.min(owed, 50000));
  }
  assert.deepEqual(pageErrors, []);
});

test("بازه‌ی دلخواه: بازه‌ی خالی صفر، بازه‌ی نامعتبر خطا و تغییر ماه کار می‌کند", async () => {
  const page = await openApp();
  await openReports(page);
  await page.selectOption("#frMode", "custom");
  await page.fill("#frFrom", "۱۳۹۹/۰۱/۰۱");
  await page.fill("#frTo", "۱۳۹۹/۰۱/۳۱");
  await page.click("#frApply");
  await page.waitForSelector("#reportsContent .fin-report");
  const r = await report(page);
  assert.equal(await page.evaluate(() => FinanceReport.build(state, FinanceReport.customRange("۱۳۹۹/۰۱/۰۱", "۱۳۹۹/۰۱/۳۱")).orderCount), 0);
  assert.equal(r.orderCount >= 0, true);
  assert.match(await reportText(page), /۰ سفارش|سفارش‌های ثبت‌شده در بازه/);

  await page.fill("#frFrom", "۱۴۰۵/۰۹/۳۰");
  await page.fill("#frTo", "۱۴۰۵/۰۹/۰۱");
  await page.click("#frApply");
  assert.match(await page.textContent("#frError"), /نباید بعد از تاریخ پایان/);

  await page.selectOption("#frMode", "month");
  await page.selectOption("#frMonth", "1");
  await page.fill("#frYear", "1404");
  await page.dispatchEvent("#frYear", "change");
  assert.match(await reportText(page), /فروردین 1404/);
  assert.deepEqual(pageErrors, []);
});

test("داده‌ی قدیمی (نمونه‌ی سرور و تاریخ‌های قدیمی) بدون خطا نمایش داده می‌شود", async () => {
  const page = await openApp();
  await openReports(page);
  const count = await page.evaluate(() => state.orders.length);
  assert.ok(count > 0);
  assert.ok(await page.isVisible("#reportsContent .fin-report"));
  assert.deepEqual(pageErrors, []);
});

test("گزارش مالی در گوشی بدون سرریز افقی نمایش داده می‌شود", async () => {
  const page = await openApp({ width: 390, height: 844 });
  await openReports(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  assert.equal(overflow, false);
  assert.deepEqual(pageErrors, []);
});

test("سفارش لغوشده‌ی بدون پرداخت در مانده‌ی بدهی جاری نیست و جداگانه یادداشت می‌شود", async () => {
  const page = await openApp();
  const before = await page.evaluate(() => {
    const [jy, jm] = Jalali.todayJalali().split("/").map(Number);
    const created = toFaDigits(Jalali.isoToJalaliString(FinanceReport.monthRange(jy, jm).start));
    const b = FinanceReport.build(state, FinanceReport.monthRange(jy, jm)).owedNow;
    state.orders.push({ id: "cancel-test", customer: "نمونه لغو", customerId: "cust-01", type: "sewing", desc: "لغو", created, due: created, status: "cancelled", price: 1234000, payments: [] });
    return b;
  });
  await openReports(page);
  const note = await page.textContent("#reportsContent .rpt-cancelled-note");
  assert.match(note, /۱,۲۳۴,۰۰۰/, "مانده‌ی لغوشده جداگانه نمایش داده می‌شود");
  const after = await page.evaluate(() => {
    const [jy, jm] = Jalali.todayJalali().split("/").map(Number);
    return FinanceReport.build(state, FinanceReport.monthRange(jy, jm)).owedNow;
  });
  assert.equal(after, before, "بدهی جاری با افزودن سفارش لغوشده تغییر نمی‌کند");
  const debtorNames = await page.$$eval("#reportsContent .rpt-list b", (els) => els.map((e) => e.textContent));
  assert.ok(!debtorNames.includes("نمونه لغو"), "سفارش لغوشده در فهرست بدهکاران نیست");
  assert.deepEqual(pageErrors, []);
});

test("رگرسیون: تراکنش دستی ثبت‌شده از فرم امور مالی در گزارش و نمودار ماهانه دیده می‌شود", async () => {
  const page = await openApp();
  // تاریخ اول ماه جاری (شمسی) را از همان منطق برنامه می‌گیریم
  const day = await page.evaluate(() => {
    const [jy, jm] = Jalali.todayJalali().split("/").map(Number);
    return toFaDigits(`${jy}/${String(jm).padStart(2, "0")}/01`);
  });
  await page.evaluate(() => go("finance"));
  await page.click("#addTxBtn");
  await page.waitForSelector("#txForm.show");
  await page.selectOption("#txForm [name=kind]", "income");
  await page.fill("#txForm [name=amount]", "1234000");
  await page.fill("#txForm [name=date]", day);
  await page.fill("#txForm [name=note]", "تست رگرسیون");
  await page.click("#txForm button[type=submit]");
  await page.waitForFunction(() => !document.getElementById("txForm").classList.contains("show"), null, { timeout: 15000 });

  await openReports(page);
  const r = await report(page);
  assert.equal(r.manualIncome, 1234000, "تراکنش محلی در جمع درآمد دستی بازه است");
  const hit = await page.$eval("#reportsContent .rpt-month.hit .rpt-bars i.in", (el) => el.style.width);
  assert.notEqual(hit, "0%", "ماه جاری در نمودار ورودی نقدی دارد");
  const emptyMsgs = await page.$$eval("#reportsContent .rpt-empty", (els) => els.map((e) => e.textContent));
  assert.ok(!emptyMsgs.some((t) => t.includes("هنوز پرداخت یا تراکنشی")), "پیام خالی نمودار نمایش داده نمی‌شود");
  assert.deepEqual(pageErrors, []);
});
