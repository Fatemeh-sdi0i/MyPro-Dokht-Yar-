// تست مرورگری: بیعانه، ثبت پرداخت، مانده و تسویه‌ی سفارش (حالت محلی). داده‌ی نمونه است.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const playwright = require("playwright");
const { installSimulation } = require("./engine-capabilities.js");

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

async function createOrder(page, { customer, desc = "دوخت", price = "1000000", deposit = "" }) {
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.fill('#orderForm [name=customer]', customer);
  await page.fill('#orderForm [name=description]', desc);
  await page.fill('#orderForm [name=price]', price);
  if (deposit) await page.fill('#orderForm [name=deposit]', deposit);
  await page.click('#orderForm button[type=submit]');
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
}

const orderBy = (page, customer) => page.evaluate((c) => {
  const o = state.orders.find((x) => x.customer === c);
  return o ? JSON.parse(JSON.stringify(o)) : null;
}, customer);

async function openDetailFor(page, id) {
  await page.evaluate((id) => openOrderDetail(id), id);
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail", null, { timeout: 15000 });
}

const badge = (page) => page.textContent(".pay-badge");

async function recordPayment(page, { amount, date, note = "" }) {
  await page.click("[data-od-pay]");
  await page.waitForSelector("#paymentForm.show");
  if (amount !== undefined) await page.fill('#paymentForm [name=amount]', amount);
  if (date !== undefined) await page.fill('#paymentForm [name=date]', date);
  if (note) await page.fill('#paymentForm [name=note]', note);
  await page.click('#paymentForm button[type=submit]');
}

const payFormOpen = (page) => page.evaluate(() => document.getElementById("paymentForm").classList.contains("show"));
const payErr = (page, name) => page.textContent(`#paymentForm [data-err-for="${name}"]`);

test("بیعانه هنگام ثبت سفارش ذخیره می‌شود و سفارش «پرداخت ناقص» است", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "بیعانه-دار", price: "1000000", deposit: "300000" });
  const o = await orderBy(page, "بیعانه-دار");
  assert.equal(o.payments.length, 1);
  assert.equal(o.payments[0].amount, 300000);
  assert.equal(o.payments[0].note, "بیعانه");
  await openDetailFor(page, o.id);
  assert.equal(await badge(page), "پرداخت ناقص");
});

test("بیعانه بیشتر از مبلغ کل پذیرفته نمی‌شود و چیزی ذخیره نمی‌شود", async () => {
  const page = await openApp();
  const total = await page.evaluate(() => state.orders.length);
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.fill('#orderForm [name=customer]', "بیعانه-زیاد");
  await page.fill('#orderForm [name=description]', "دوخت");
  await page.fill('#orderForm [name=price]', "100000");
  await page.fill('#orderForm [name=deposit]', "200000");
  await page.click('#orderForm button[type=submit]');
  assert.match(await page.textContent('#orderForm [data-err-for="deposit"]'), /از مبلغ کل بیشتر/);
  assert.equal(await page.evaluate(() => state.orders.length), total);
});

test("ثبت پرداخت: مانده کم می‌شود، تاریخ شمسی ذخیره می‌شود و وضعیت به تسویه‌شده می‌رسد", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "پرداخت-کامل", price: "1000000", deposit: "300000" });
  const o = await orderBy(page, "پرداخت-کامل");
  await openDetailFor(page, o.id);
  await recordPayment(page, { amount: "۲۰۰۰۰۰", date: "۱۴۰۵/۰۹/۲۰", note: "  نقدی  " });
  await page.waitForFunction(() => !document.getElementById("paymentForm").classList.contains("show"), null, { timeout: 15000 });
  let after = await orderBy(page, "پرداخت-کامل");
  assert.equal(after.payments.length, 2);
  assert.deepEqual(after.payments[1].amount, 200000);
  assert.equal(after.payments[1].date, "۱۴۰۵/۰۹/۲۰");
  assert.equal(after.payments[1].note, "نقدی");
  assert.equal(await badge(page), "پرداخت ناقص");
  await openDetailFor(page, o.id);
  await recordPayment(page, { amount: "500000", date: "۱۴۰۵/۰۹/۲۱" });
  await page.waitForFunction(() => !document.getElementById("paymentForm").classList.contains("show"), null, { timeout: 15000 });
  assert.equal(await badge(page), "تسویه‌شده");
  assert.equal(await page.locator("[data-od-pay]").count(), 0, "سفارش تسویه‌شده دکمه‌ی پرداخت ندارد");
  after = await orderBy(page, "پرداخت-کامل");
  assert.equal(after.payments.length, 3);
  assert.equal(after.id, o.id);
  assert.equal(after.orderUid, o.orderUid);
});

test("پرداخت بیشتر از مانده، صفر، منفی، اعشاری و تاریخ نامعتبر پذیرفته نمی‌شود", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "اعتبارسنجی-پرداخت", price: "1000000", deposit: "300000" });
  const o = await orderBy(page, "اعتبارسنجی-پرداخت");
  await openDetailFor(page, o.id);
  await recordPayment(page, { amount: "800000", date: "۱۴۰۵/۰۹/۲۰" });
  assert.match(await payErr(page, "amount"), /بیشتر از مانده/);
  assert.equal(await payFormOpen(page), true, "فرم باز می‌ماند");
  for (const bad of ["0", "-5", "1.5"]) {
    await page.fill('#paymentForm [name=amount]', bad);
    await page.click('#paymentForm button[type=submit]');
    assert.match(await payErr(page, "amount"), /عدد صحیح|بزرگ‌تر از صفر|وارد کنید/, `«${bad}»`);
  }
  await page.fill('#paymentForm [name=amount]', "1000");
  await page.fill('#paymentForm [name=date]', "۱۴۰۵/۱۳/۴۰");
  await page.click('#paymentForm button[type=submit]');
  assert.match(await payErr(page, "date"), /تاریخ پرداخت/);
  assert.equal((await orderBy(page, "اعتبارسنجی-پرداخت")).payments.length, 1, "هیچ پرداختی ثبت نشد");
});

test("سفارش بدون بیعانه «پرداخت‌نشده» است و داده‌ی قدیمی بدون فیلد پرداخت سازگار است", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "بدون-پرداخت", price: "400000" });
  const o = await orderBy(page, "بدون-پرداخت");
  assert.equal(o.payments, undefined, "فیلد پرداخت فقط وقتی پرداخت هست ساخته می‌شود");
  await openDetailFor(page, o.id);
  assert.equal(await badge(page), "پرداخت‌نشده");
  assert.match(await page.textContent("#orderDetailBody"), /هنوز پرداختی ثبت نشده است/);
  // سفارش قدیمی که هیچ فیلدی ندارد
  await page.evaluate(() => { state.orders.push({ orderUid: "legacy-x", id: "1405-LEG", customer: "قدیمی", customerId: "", type: "sewing", desc: "قدیمی", created: "۱۴۰۵/۰۱/۰۱", due: "تعیین نشده", status: "waiting", price: 0 }); });
  await openDetailFor(page, "1405-LEG");
  assert.equal(await badge(page), "تسویه‌شده", "سفارش بدون مبلغ بدهکار نیست");
});

test("ویرایش قیمت: کمتر از مبلغ پرداخت‌شده رد می‌شود و پرداخت‌ها دست‌نخورده می‌مانند", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "قیمت-ویرایش", price: "1000000", deposit: "400000" });
  const o = await orderBy(page, "قیمت-ویرایش");
  await openDetailFor(page, o.id);
  await page.click("[data-od-edit]");
  await page.waitForSelector("#orderForm.show");
  await page.fill('#orderForm [name=price]', "300000");
  await page.click('#orderForm button[type=submit]');
  assert.match(await page.textContent('#orderForm [data-err-for="price"]'), /کمتر از مبلغ پرداخت‌شده/);
  assert.deepEqual(await orderBy(page, "قیمت-ویرایش"), o, "سفارش دست‌نخورده است");
  await page.fill('#orderForm [name=price]', "500000");
  await page.click('#orderForm button[type=submit]');
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
  const after = await orderBy(page, "قیمت-ویرایش");
  assert.equal(after.price, 500000);
  assert.deepEqual(after.payments, o.payments, "پرداخت‌ها با ویرایش تغییر نمی‌کنند");
  assert.equal(after.id, o.id);
  assert.equal(after.orderUid, o.orderUid);
});

test("ثبت ناموفق پرداخت: فرم با مقدارها باز می‌ماند، پرداختی اضافه نمی‌شود و تلاش دوباره یک پرداخت می‌سازد", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "پرداخت-ناموفق", price: "1000000" });
  const o = await orderBy(page, "پرداخت-ناموفق");
  await openDetailFor(page, o.id);
  await page.click("[data-od-pay]");
  await page.waitForSelector("#paymentForm.show");
  await page.fill('#paymentForm [name=amount]', "250000");
  await page.fill('#paymentForm [name=note]', "نیمه‌اول");
  await page.evaluate(() => { window.__realSave = saveState; saveState = async () => false; });
  await page.click('#paymentForm button[type=submit]');
  await page.waitForTimeout(300);
  await page.evaluate(() => { saveState = window.__realSave; });
  assert.equal(await payFormOpen(page), true);
  assert.equal(await page.inputValue('#paymentForm [name=amount]'), "250000");
  assert.equal(await page.inputValue('#paymentForm [name=note]'), "نیمه‌اول");
  assert.equal((await orderBy(page, "پرداخت-ناموفق")).payments, undefined, "پرداختی ذخیره نشد");
  await page.click('#paymentForm button[type=submit]');
  await page.waitForFunction(() => !document.getElementById("paymentForm").classList.contains("show"), null, { timeout: 15000 });
  const after = await orderBy(page, "پرداخت-ناموفق");
  assert.equal(after.payments.length, 1);
  assert.equal(after.payments[0].amount, 250000);
});

test("دوبار ارسال پرداخت فقط یک پرداخت می‌سازد", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "دوبار-پرداخت", price: "1000000" });
  const o = await orderBy(page, "دوبار-پرداخت");
  await openDetailFor(page, o.id);
  await page.click("[data-od-pay]");
  await page.waitForSelector("#paymentForm.show");
  await page.fill('#paymentForm [name=amount]', "100000");
  await page.evaluate(() => {
    const f = document.getElementById("paymentForm");
    f.requestSubmit();
    f.requestSubmit();
  });
  await page.waitForFunction(() => !document.getElementById("paymentForm").classList.contains("show"), null, { timeout: 15000 });
  assert.equal((await orderBy(page, "دوبار-پرداخت")).payments.length, 1);
});

test("خط مانده در داشبورد نمایش داده می‌شود و وقتی بدهی نیست پنهان است", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "داشبورد-بدهی", price: "1000000", deposit: "100000" });
  await page.evaluate(() => go("dashboard"));
  await page.waitForFunction(() => !document.getElementById("outstandingLine").hidden, null, { timeout: 15000 });
  assert.match(await page.textContent("#outstandingLine"), /مانده‌ی حساب مشتریان/);
  // نمونه‌های داخلی برنامه هم بدهی دارند؛ برای حالت «بدون بدهی» همه‌ی سفارش‌ها را تسویه می‌کنیم
  await page.evaluate(() => {
    state.orders.forEach((x) => { x.payments = [{ id: "p9", amount: Number(x.price) || 0, date: "۱۴۰۵/۰۹/۲۰", note: "" }]; });
    renderDashboard();
  });
  assert.equal(await page.evaluate(() => document.getElementById("outstandingLine").hidden), true, "بدون بدهی خط پنهان است");
});

test("صفحه‌ی پرداخت در تلفن بدون سرریز افقی است", async () => {
  const page = await openApp({ width: 390, height: 844 });
  await createOrder(page, { customer: "موبایل-پرداخت", price: "1000000", deposit: "300000" });
  const o = await orderBy(page, "موبایل-پرداخت");
  await openDetailFor(page, o.id);
  const detailOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.equal(detailOverflow, 0, "صفحه‌ی جزئیات");
  await page.click("[data-od-pay]");
  await page.waitForSelector("#paymentForm.show");
  const formOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.equal(formOverflow, 0, "فرم پرداخت");
});

test("هیچ خطای صفحه‌ای در طول آزمون‌ها نبوده است", () => {
  assert.deepEqual(pageErrors, []);
});
