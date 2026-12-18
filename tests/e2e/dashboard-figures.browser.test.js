// تست مرورگری: اعداد داشبورد و جدول مشتریان در حالت محلی باید از داده‌ی واقعی باشند؛ اعداد ثابت و درصد رشد نباید نمایش داده شوند.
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

async function openApp() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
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

async function addCustomer(page, name) {
  await page.evaluate(() => go("customers"));
  await page.click("#addCustomerBtn");
  await page.waitForSelector("#customerForm.show");
  await page.fill('#customerForm input[name="name"]', name);
  await page.fill('#customerForm input[name="phone"]', "09121112233");
  await page.click('#customerForm button[type="submit"]');
  await page.waitForFunction(() => !document.getElementById("customerForm").classList.contains("show"), null, { timeout: 15000 });
}

// ردیف مشتری در جدول: [نام، تعداد، آخرین سفارش، وضعیت]
async function customerRow(page, name) {
  await page.evaluate(() => go("customers"));
  const cells = await page.locator("#customersBody tr", { hasText: name }).locator("td").allTextContents();
  return { name: cells[1], count: cells[3], last: cells[4], status: cells[5] };
}

test("تعداد سفارش مشتری از سفارش‌های واقعی است؛ قبلاً با مقدار ذخیره‌شده‌ی صفر می‌ماند", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "شمارش-الف", desc: "کت" });
  await createOrder(page, { customer: "شمارش-الف", desc: "شلوار" });
  const row = await customerRow(page, "شمارش-الف");
  assert.equal(row.count, "۲");
  assert.notEqual(row.last, "—", "آخرین سفارش نمایش داده می‌شود");
  assert.match(row.last, /^[۰-۹]{4}\/[۰-۹]{2}\/[۰-۹]{2}$/);
});

test("مشتری بدون سفارش صفر، «—» و «بدون سفارش» نشان داده می‌شود", async () => {
  const page = await openApp();
  await addCustomer(page, "بی-سفارش");
  const row = await customerRow(page, "بی-سفارش");
  assert.equal(row.count, "۰");
  assert.equal(row.last, "—");
  assert.equal(row.status, "بدون سفارش");
});

test("وضعیت مالی: مانده‌ی باز «بدهکار»، تسویه‌شده «تسویه» است", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "بدهکار-تست", price: "1000000", deposit: "" });
  await createOrder(page, { customer: "تسویه-تست", price: "500000", deposit: "500000" });
  assert.equal((await customerRow(page, "بدهکار-تست")).status, "بدهکار");
  assert.equal((await customerRow(page, "تسویه-تست")).status, "تسویه");
});

test("آخرین سفارش بر اساس تاریخ ثبت است، نه ترتیب افزودن", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "ترتیب-تست", desc: "اول" });
  await createOrder(page, { customer: "ترتیب-تست", desc: "دوم" });
  await page.evaluate(() => {
    const mine = state.orders.filter((o) => o.customer === "ترتیب-تست");
    mine[0].created = "۱۴۰۵/۰۱/۰۱"; // اولین افزوده‌شده، قدیمی‌ترین تاریخ
    mine[1].created = "۱۴۰۵/۱۲/۰۵"; // دومین افزوده‌شده، جدیدترین تاریخ
    renderAll();
  });
  assert.equal((await customerRow(page, "ترتیب-تست")).last, "۱۴۰۵/۱۲/۰۵");
});

test("سفارش حذف‌شده در تعداد و آخرین سفارش شمرده نمی‌شود", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "حذفی-سفارش", desc: "یکی" });
  await createOrder(page, { customer: "حذفی-سفارش", desc: "دومی" });
  await page.evaluate(() => {
    const mine = state.orders.filter((o) => o.customer === "حذفی-سفارش");
    mine[1].deletedAt = new Date().toISOString();
    renderAll();
  });
  assert.equal((await customerRow(page, "حذفی-سفارش")).count, "۱");
});

test("درصد رشد ثابت در داشبورد و کارت‌های ثابت مشتریان نمایش داده نمی‌شوند؛ «مشتریان کل» با تعداد واقعی برابر است", async () => {
  const page = await openApp();
  await addCustomer(page, "کل-تست-الف");
  await addCustomer(page, "کل-تست-ب");
  await page.evaluate(() => go("dashboard"));
  const dashText = await page.evaluate(() => document.getElementById("dashboard").innerText);
  assert.equal(/نسبت به ماه قبل/.test(dashText), false, "درصد رشد ثابت حذف شده است");
  assert.equal(/↑/.test(dashText), false);

  await page.evaluate(() => go("customers"));
  const custText = await page.evaluate(() => document.querySelector(".customer-stats").innerText);
  assert.equal(/مشتریان فعال/.test(custText), false, "کارت «مشتریان فعال» بدون معیار حذف شده است");
  assert.equal(/مشتریان جدید/.test(custText), false, "کارت «مشتریان جدید» بدون معیار حذف شده است");
  assert.equal(/↑/.test(custText), false);
  const live = await page.evaluate(() => liveCustomers().length);
  assert.equal(await page.textContent("#customerCount"), live.toString().replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]));
});

test("هیچ خطای صفحه‌ای در طول آزمون‌ها نبوده است", () => {
  assert.deepEqual(pageErrors, []);
});
