// تست مرورگری: وضعیت مالی مشتری و باطل کردن پرداخت (حالت محلی). داده‌ی نمونه است.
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

const ordersOf = (page, customer) => page.evaluate((c) => state.orders.filter((x) => x.customer === c).map((o) => JSON.parse(JSON.stringify(o))), customer);

async function openDetailFor(page, id) {
  await page.evaluate((id) => openOrderDetail(id), id);
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail", null, { timeout: 15000 });
}

async function openCustomer(page, name) {
  await page.evaluate(() => go("customers"));
  await page.locator("#customersBody tr", { hasText: name }).locator("td").nth(1).click();
  await page.waitForFunction(() => document.querySelector("#customerDetail .cf-metrics, #customerDetail .detail-empty") !== null, null, { timeout: 15000 });
}

const metrics = (page) => page.evaluate(() => [...document.querySelectorAll("#customerDetail .cf-metrics div")].map((d) => d.textContent));
const fm = (page, n) => page.evaluate((n) => formatMoney(n), n);

async function recordPaymentOnDetail(page, { amount, date = "۱۴۰۵/۰۹/۲۰" }) {
  await page.click("[data-od-pay]");
  await page.waitForSelector("#paymentForm.show");
  await page.fill('#paymentForm [name=amount]', amount);
  await page.fill('#paymentForm [name=date]', date);
  await page.click('#paymentForm button[type=submit]');
  await page.waitForFunction(() => !document.getElementById("paymentForm").classList.contains("show"), null, { timeout: 15000 });
}

test("مشتری با دو سفارش: مجموع، پرداخت‌شده، مانده و تعداد بدهکارها درست است", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "خانم-الف", desc: "مانتو", price: "1000000", deposit: "300000" });
  await createOrder(page, { customer: "خانم-الف", desc: "شلوار", price: "500000" });
  // سفارش «شلوار» را کامل پرداخت می‌کنیم؛ «مانتو» با بیعانه‌ی ۳۰۰٬۰۰۰ همچنان بدهکار است
  const list = await ordersOf(page, "خانم-الف");
  const shalvar = list.find((o) => o.desc === "شلوار");
  await openDetailFor(page, shalvar.id);
  await recordPaymentOnDetail(page, { amount: "500000" });
  await openCustomer(page, "خانم-الف");
  const m = await metrics(page);
  assert.equal(m.length, 4);
  assert.match(m[0], /۲/, "تعداد سفارش‌ها");
  assert.ok(m[1].includes(await fm(page, 1500000)), "مجموع مبلغ");
  assert.ok(m[2].includes(await fm(page, 800000)), "پرداخت‌شده");
  assert.ok(m[3].includes(await fm(page, 700000)), "مانده");
  assert.match(await page.textContent("#customerDetail"), /۱ سفارش هنوز پرداخت کامل نشده/);
});

test("مشتری بدون سفارش صفر نشان داده می‌شود و خطا نمی‌دهد", async () => {
  const page = await openApp();
  await page.evaluate(() => {
    state.customers.unshift({ id: "c-empty", name: "بی‌سفارش", phone: "", count: 0, last: "—", state: "فعال", note: "" });
  });
  await openCustomer(page, "بی‌سفارش");
  assert.match(await page.textContent("#customerDetail"), /هنوز سفارشی برای این مشتری ثبت نشده/);
  const m = await metrics(page);
  assert.ok(m[3].includes(await fm(page, 0)));
});

test("سفارش قدیمی بدون فیلد پرداخت در وضعیت مالی مشتری بدهی کامل است", async () => {
  const page = await openApp();
  await page.evaluate(() => {
    state.customers.unshift({ id: "c-old", name: "قدیمی-مشتری", phone: "", count: 1, last: "—", state: "فعال", note: "" });
    state.orders.unshift({ orderUid: "old-x", id: "1405-OLD", customer: "قدیمی-مشتری", customerId: "c-old", type: "sewing", desc: "قدیمی", created: "۱۴۰۵/۰۱/۰۱", due: "تعیین نشده", status: "waiting", price: 750000 });
  });
  await openCustomer(page, "قدیمی-مشتری");
  const m = await metrics(page);
  assert.ok(m[3].includes(await fm(page, 750000)), "مانده همان قیمت است");
  assert.match(await page.textContent("#customerDetail"), /۱ سفارش هنوز پرداخت کامل نشده/);
});

test("دکمه‌ی سفارش در پنل مشتری به جزئیات و سابقه‌ی پرداخت همان سفارش می‌رود", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "دسترسی", desc: "کت", price: "200000", deposit: "50000" });
  await openCustomer(page, "دسترسی");
  await page.click("[data-cust-order]");
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail", null, { timeout: 15000 });
  assert.match(await page.textContent(".pay-list"), /بیعانه/);
});

test("باطل کردن پرداخت: با دلیل و تأیید، پرداخت در سابقه می‌ماند، از جمع‌ها کم می‌شود و همه‌ی نماها به‌روز می‌شوند", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "باطل-کن", desc: "دامن", price: "1000000", deposit: "300000" });
  const [o] = await ordersOf(page, "باطل-کن");
  await openDetailFor(page, o.id);
  await page.click("[data-pay-void]");
  await page.waitForSelector("#voidForm.show");
  assert.match(await page.textContent("#voidSummary"), /بیعانه|۳۰۰٬۰۰۰|300/);
  // بدون دلیل و بدون تأیید
  await page.click('#voidForm button[type=submit]');
  assert.match(await page.textContent('#voidForm [data-err-for="reason"]'), /حداقل ۳/);
  assert.match(await page.textContent('#voidForm [data-err-for="confirm"]'), /تأیید را علامت بزنید/);
  // دلیل کوتاه
  await page.fill('#voidForm [name=reason]', "ab");
  await page.click('#voidForm button[type=submit]');
  assert.match(await page.textContent('#voidForm [data-err-for="reason"]'), /حداقل ۳/);
  assert.equal((await ordersOf(page, "باطل-کن"))[0].payments[0].voidedAt, undefined, "هنوز باطل نشده");
  // دلیل معتبر و تأیید
  await page.fill('#voidForm [name=reason]', "مبلغ اشتباه وارد شد");
  await page.check('#voidForm [name=confirm]');
  await page.click('#voidForm button[type=submit]');
  await page.waitForFunction(() => !document.getElementById("voidForm").classList.contains("show"), null, { timeout: 15000 });

  const after = (await ordersOf(page, "باطل-کن"))[0];
  assert.equal(after.payments.length, 1, "پرداخت حذف نشده است");
  assert.equal(after.payments[0].amount, 300000, "مبلغ اصلی ثبت شده می‌ماند");
  assert.equal(after.payments[0].voidReason, "مبلغ اشتباه وارد شد");
  assert.ok(after.payments[0].voidedAt, "تاریخ باطل شدن ثبت شده");
  assert.equal(await page.locator("[data-pay-void]").count(), 0, "پرداخت باطل‌شده دوباره قابل باطل کردن نیست");
  const body = await page.textContent("#orderDetailBody");
  assert.match(body, /باطل‌شده/);
  assert.match(body, /مبلغ اشتباه وارد شد/);
  assert.equal(await page.textContent(".pay-badge.unpaid, .pay-badge.partial, .pay-badge.settled"), "پرداخت‌نشده");

  await openCustomer(page, "باطل-کن");
  const m = await metrics(page);
  assert.ok(m[2].includes(await fm(page, 0)), "پرداخت‌شده صفر شد");
  assert.ok(m[3].includes(await fm(page, 1000000)), "مانده دوباره کل قیمت است");
});

test("باطل کردن پس از ذخیره‌ی ناموفق: سفارش و پرداخت دست‌نخورده می‌مانند و تلاش دوباره کار می‌کند", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "ناموفق-باطل", desc: "جلیقه", price: "900000", deposit: "200000" });
  const [o] = await ordersOf(page, "ناموفق-باطل");
  await openDetailFor(page, o.id);
  await page.click("[data-pay-void]");
  await page.waitForSelector("#voidForm.show");
  await page.fill('#voidForm [name=reason]', "اشتباه ثبت شد");
  await page.check('#voidForm [name=confirm]');
  await page.evaluate(() => { window.__realSave = saveState; saveState = async () => false; });
  await page.click('#voidForm button[type=submit]');
  await page.waitForTimeout(300);
  await page.evaluate(() => { saveState = window.__realSave; });
  assert.equal(await page.evaluate(() => document.getElementById("voidForm").classList.contains("show")), true, "فرم باز می‌ماند");
  assert.equal(await page.inputValue('#voidForm [name=reason]'), "اشتباه ثبت شد");
  const unchanged = (await ordersOf(page, "ناموفق-باطل"))[0];
  assert.equal(unchanged.payments[0].voidedAt, undefined, "پرداخت باطل نشد");
  assert.equal(unchanged.payments[0].voidReason, undefined);
  await page.click('#voidForm button[type=submit]');
  await page.waitForFunction(() => !document.getElementById("voidForm").classList.contains("show"), null, { timeout: 15000 });
  assert.equal((await ordersOf(page, "ناموفق-باطل"))[0].payments[0].voidReason, "اشتباه ثبت شد");
});

test("دوبار ارسال باطل کردن فقط یک بار اعمال می‌شود", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "دوبار-باطل", desc: "روسری", price: "400000", deposit: "100000" });
  const [o] = await ordersOf(page, "دوبار-باطل");
  await openDetailFor(page, o.id);
  await page.click("[data-pay-void]");
  await page.waitForSelector("#voidForm.show");
  await page.fill('#voidForm [name=reason]', "دوبار کلیک شد");
  await page.check('#voidForm [name=confirm]');
  await page.evaluate(() => {
    const f = document.getElementById("voidForm");
    f.requestSubmit();
    f.requestSubmit();
  });
  await page.waitForFunction(() => !document.getElementById("voidForm").classList.contains("show"), null, { timeout: 15000 });
  const after = (await ordersOf(page, "دوبار-باطل"))[0];
  assert.equal(after.payments.length, 1);
  assert.equal(after.payments[0].voidReason, "دوبار کلیک شد");
});

test("پرداخت باطل‌شده بعد از بارگذاری مجدد صفحه هم در سابقه می‌ماند", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "پایدار", desc: "پالتو", price: "600000", deposit: "150000" });
  const [o] = await ordersOf(page, "پایدار");
  await openDetailFor(page, o.id);
  await page.click("[data-pay-void]");
  await page.waitForSelector("#voidForm.show");
  await page.fill('#voidForm [name=reason]', "ثبت دوباره");
  await page.check('#voidForm [name=confirm]');
  await page.click('#voidForm button[type=submit]');
  await page.waitForFunction(() => !document.getElementById("voidForm").classList.contains("show"), null, { timeout: 15000 });
  await page.reload();
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  await page.waitForFunction(() => LocalStore.isReady(), null, { timeout: 15000 });
  // موتوری که کلید ماندگار ندارد (WebKit در بعضی شرایط) داده را پس از بارگذاری مجدد نگه نمی‌دارد؛
  // در آن حالت فقط رفتار امن «فقط‌نشست» بررسی می‌شود، همان قراردادی که آزمون‌های دیگر دارند
  const persistent = await page.evaluate(() => LocalStore.getStatus().persistent === true);
  if (!persistent) {
    assertFallbackAllowed("cryptoKeyIdb", "پرداخت باطل‌شده بعد از بارگذاری مجدد");
    return;
  }
  await openDetailFor(page, o.id);
  assert.match(await page.textContent(".pay-list"), /باطل‌شده/);
  assert.match(await page.textContent(".pay-list"), /ثبت دوباره/);
  // پشتیبان محلی کل وضعیت را می‌نویسد؛ پرداخت باطل‌شده با دلیلش باید در آن باشد
  const payload = await page.evaluate(() => backupPayload());
  const exported = payload.orders.find((x) => x.id === o.id).payments[0];
  assert.equal(exported.voidReason, "ثبت دوباره");
  assert.ok(exported.voidedAt);
  assert.equal(exported.amount, 150000);
});

test("صفحه‌ی مشتری و فرم باطل کردن در تلفن بدون سرریز افقی است", async () => {
  const page = await openApp({ width: 390, height: 844 });
  await createOrder(page, { customer: "موبایل-مالی", desc: "کیف", price: "300000", deposit: "100000" });
  await openCustomer(page, "موبایل-مالی");
  const cust = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.equal(cust, 0, "صفحه‌ی مشتری");
  const [o] = await ordersOf(page, "موبایل-مالی");
  await openDetailFor(page, o.id);
  await page.click("[data-pay-void]");
  await page.waitForSelector("#voidForm.show");
  const modal = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.equal(modal, 0, "فرم باطل کردن");
});

test("هیچ خطای صفحه‌ای در طول آزمون‌ها نبوده است", () => {
  assert.deepEqual(pageErrors, []);
});
