// تست مرورگری: فرم ثبت سفارش (حالت محلی). داده‌ی نمونه است. اجرای Chromium، Firefox و WebKit با BROWSER.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const playwright = require("playwright");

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
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("dialog", (d) => d.accept());
  await page.goto(base + "/index.html");
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  await page.waitForFunction(() => LocalStore.isReady(), null, { timeout: 15000 });
  return page;
}

async function openOrderForm(page, type = "sewing") {
  await page.locator(`[data-new-order="${type}"]`).first().click();
  await page.waitForSelector("#orderForm.show");
}

async function fieldError(page, name) {
  return page.locator(`#orderForm [data-err-for="${name}"]`).textContent();
}

async function orderCountFor(page, customer) {
  return page.evaluate((c) => state.orders.filter((o) => o.customer === c).length, customer);
}

async function orderTotal(page) {
  return page.evaluate(() => state.orders.length);
}

test("ارسال خالی: خطای فارسی زیر هر فیلد، فرم باز و بدون ثبت سفارش", async () => {
  const page = await openApp();
  await openOrderForm(page);
  const before = await orderTotal(page);
  await page.click("#orderForm button[type=submit]");
  assert.equal(await fieldError(page, "customer"), "نام مشتری را وارد کنید.");
  assert.equal(await fieldError(page, "description"), "شرح سفارش را وارد کنید.");
  assert.equal(await page.evaluate(() => document.activeElement.name), "customer");
  assert.equal(await page.getAttribute("#orderForm [name=customer]", "aria-invalid"), "true");
  assert.ok(await page.evaluate(() => document.getElementById("orderForm").classList.contains("show")));
  assert.equal(await orderTotal(page), before);
});

test("شرح خالی و قیمت نامعتبر: خطا زیر همان فیلد و مقدارهای واردشده حفظ می‌شوند", async () => {
  const page = await openApp();
  await openOrderForm(page);
  await page.fill("#orderForm [name=customer]", "مریم تست");
  await page.fill("#orderForm [name=price]", "1.5");
  await page.click("#orderForm button[type=submit]");
  assert.equal(await fieldError(page, "description"), "شرح سفارش را وارد کنید.");
  assert.equal(await fieldError(page, "price"), "قیمت باید عدد صحیح و بدون اعشار باشد.");
  assert.equal(await fieldError(page, "customer"), "");
  assert.equal(await page.inputValue("#orderForm [name=customer]"), "مریم تست");
  assert.equal(await page.inputValue("#orderForm [name=price]"), "1.5");
});

test("تاریخ شمسی نامعتبر: خطا روی تاریخ و بدون ثبت", async () => {
  const page = await openApp();
  await openOrderForm(page);
  await page.fill("#orderForm [name=customer]", "علی تست");
  await page.fill("#orderForm [name=description]", "دوخت شلوار");
  await page.fill("#orderForm [name=due]", "۱۴۰۵/۱۳/۴۰");
  await page.click("#orderForm button[type=submit]");
  assert.match(await fieldError(page, "due"), /تاریخ تحویل/);
  assert.equal(await orderCountFor(page, "علی تست"), 0);
  // تایپ دوباره خطا را پاک می‌کند
  await page.fill("#orderForm [name=due]", "۱۴۰۵/۰۹/۲۰");
  assert.equal(await fieldError(page, "due"), "");
});

test("ثبت معتبر یک‌بار انجام می‌شود، حتی با دوبار ارسال پشت‌سرهم", async () => {
  const page = await openApp();
  await openOrderForm(page, "repair");
  await page.fill("#orderForm [name=customer]", "زهرا تست");
  await page.fill("#orderForm [name=description]", "تعویض زیپ");
  await page.fill("#orderForm [name=price]", "250000");
  await page.evaluate(() => {
    const f = document.getElementById("orderForm");
    f.requestSubmit();
    f.requestSubmit(); // ارسال دوم پیش از پایان ذخیره باید نادیده گرفته شود
  });
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
  assert.equal(await orderCountFor(page, "زهرا تست"), 1);
  const saved = await page.evaluate(() => state.orders.find((o) => o.customer === "زهرا تست"));
  assert.equal(saved.type, "repair");
  assert.equal(saved.desc, "تعویض زیپ");
  assert.equal(saved.price, 250000);
});

test("متن نمونه‌ی شرح سفارش با نوع (دوخت یا تعمیر) هماهنگ است", async () => {
  const page = await openApp();
  await openOrderForm(page, "sewing");
  assert.equal(await page.getAttribute("#orderForm [name=description]", "placeholder"), "مثلاً دوخت مانتو");
  await page.selectOption("#orderForm [name=type]", "repair");
  assert.equal(await page.getAttribute("#orderForm [name=description]", "placeholder"), "مثلاً تعویض زیپ شلوار");
});

test("هیچ خطای صفحه‌ای در طول آزمون‌ها نبوده است", () => {
  assert.deepEqual(pageErrors, []);
});
