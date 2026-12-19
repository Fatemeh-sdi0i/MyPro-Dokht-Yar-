// تست مرورگری: گردش وضعیت سفارش در حالت محلی و وضعیت «لغو شده». داده‌ی نمونه است.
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

// پیش‌فرض: تأیید همه‌ی گفتگوها؛ آزمون‌ها در صورت نیاز آن را جایگزین می‌کنند
let dialogs = [];
let dialogAnswer = true;
async function openApp() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  contexts.push(ctx);
  await installSimulation(ctx);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("dialog", (d) => { dialogs.push(d.message()); (dialogAnswer ? d.accept() : d.dismiss()); });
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

const orderStatus = (page, customer) => page.evaluate((c) => state.orders.find((o) => o.customer === c && !o.deletedAt).status, customer);
async function openDetail(page, customer) {
  await page.evaluate((c) => openOrderDetail(state.orders.find((o) => o.customer === c && !o.deletedAt).id), customer);
  await page.waitForSelector("#odTitle");
}

test("گردش یک‌قدمی؛ تحویل‌شده هیچ دکمه‌ی «به عقب» ساده‌ای ندارد و برگرداندن فقط با تأیید انجام می‌شود", async () => {
  dialogs = []; dialogAnswer = true;
  const page = await openApp();
  await createOrder(page, { customer: "گردش-الف", price: "1000000", deposit: "1000000" });
  await openDetail(page, "گردش-الف");
  assert.equal(await page.textContent("#orderDetailStatusBtn"), "تغییر وضعیت به «در حال دوخت»");
  for (const label of ["در حال دوخت", "آماده تحویل", "تحویل شده"]) {
    await page.click("#orderDetailStatusBtn");
    await page.waitForFunction((l) => document.getElementById("toast").textContent.includes(l), label, { timeout: 15000 });
  }
  assert.equal(await orderStatus(page, "گردش-الف"), "delivered");
  assert.equal(await page.locator('[data-od-status="next"]').count(), 0, "تحویل‌شده دکمه‌ی مرحله‌ی بعد ندارد");
  assert.equal(await page.locator('#orderDetail button:has-text("در انتظار شروع")').count(), 0, "بازگشت یک‌کلیکی به «در انتظار شروع» در صفحه‌ی جزئیات وجود ندارد");
  assert.equal(await page.textContent('[data-od-status="reopen"]'), "برگرداندن به «آماده تحویل»");

  dialogAnswer = false; // لغو تأیید
  await page.click('[data-od-status="reopen"]');
  await page.waitForTimeout(200);
  assert.equal(await orderStatus(page, "گردش-الف"), "delivered", "بدون تأیید تغییری نمی‌کند");
  assert.match(dialogs.at(-1), /برگردانده شود/);

  dialogAnswer = true;
  await page.click('[data-od-status="reopen"]');
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("آماده تحویل"), null, { timeout: 15000 });
  assert.equal(await orderStatus(page, "گردش-الف"), "ready");
});

test("تحویل با مانده فقط با تأیید انجام می‌شود و هشدار مبلغ باقی‌مانده را نشان می‌دهد", async () => {
  dialogs = []; dialogAnswer = false;
  const page = await openApp();
  await createOrder(page, { customer: "مانده-تست", price: "1000000", deposit: "" });
  await openDetail(page, "مانده-تست");
  await page.click("#orderDetailStatusBtn"); // در حال دوخت
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("در حال دوخت"), null, { timeout: 15000 });
  await page.click("#orderDetailStatusBtn"); // آماده تحویل
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("آماده تحویل"), null, { timeout: 15000 });
  await page.click("#orderDetailStatusBtn"); // تحویل با مانده: تأیید نمی‌شود
  await page.waitForTimeout(200);
  assert.equal(await orderStatus(page, "مانده-تست"), "ready", "بدون تأیید تحویل ثبت نمی‌شود");
  assert.match(dialogs.at(-1), /باقی مانده/);
  assert.match(dialogs.at(-1), /۱٬۰۰۰٬۰۰۰|۱,۰۰۰,۰۰۰|1,000,000/);

  dialogAnswer = true;
  await page.click("#orderDetailStatusBtn");
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("تحویل شده"), null, { timeout: 15000 });
  assert.equal(await orderStatus(page, "مانده-تست"), "delivered");
});

test("لغو سفارش: از درآمد، بدهی، دیرکرد و تحویل‌های نزدیک خارج می‌شود و قابل بازگردانی است", async () => {
  dialogs = []; dialogAnswer = true;
  const page = await openApp();
  await createOrder(page, { customer: "لغو-تست", desc: "کت لغو", price: "500000", deposit: "" });
  await page.evaluate(() => go("customers"));
  const before = await page.locator("#customersBody tr", { hasText: "لغو-تست" }).locator("td").allTextContents();
  assert.equal(before[5], "بدهکار", "قبل از لغو مشتری بدهکار است");

  await openDetail(page, "لغو-تست");
  await page.click('[data-od-status="cancel"]');
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("لغو شده"), null, { timeout: 15000 });
  assert.equal(await orderStatus(page, "لغو-تست"), "cancelled");
  assert.match(dialogs.at(-1), /لغو شود/);

  await page.evaluate(() => go("customers"));
  const after = await page.locator("#customersBody tr", { hasText: "لغو-تست" }).locator("td").allTextContents();
  assert.equal(after[5], "تسویه", "سفارش لغوشده بدهی ایجاد نمی‌کند");

  await page.evaluate(() => go("dashboard"));
  assert.equal((await page.textContent("#upcomingList")).includes("کت لغو"), false, "سفارش لغوشده در تحویل‌های نزدیک نیست");

  await openDetail(page, "لغو-تست");
  assert.equal(await page.locator('[data-od-status="next"]').count(), 0);
  assert.equal(await page.locator('[data-od-status="cancel"]').count(), 0, "لغوشده دوباره لغو نمی‌شود");
  await page.click('[data-od-status="restore"]');
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("در انتظار شروع"), null, { timeout: 15000 });
  assert.equal(await orderStatus(page, "لغو-تست"), "waiting");
});

test("پرداخت جدید برای سفارش لغوشده ثبت نمی‌شود و فیلتر «لغو شده» کار می‌کند", async () => {
  dialogs = []; dialogAnswer = true;
  const page = await openApp();
  await createOrder(page, { customer: "پرداخت-لغو", desc: "پیراهن", price: "400000" });
  await page.evaluate(() => {
    const o = state.orders.find((x) => x.customer === "پرداخت-لغو" && !x.deletedAt);
    o.status = "cancelled";
    renderAll();
  });
  await page.evaluate(() => openPaymentForm(state.orders.find((x) => x.customer === "پرداخت-لغو" && !x.deletedAt)));
  assert.match(await page.textContent("#toast"), /پرداخت جدید ثبت نمی‌شود/);
  assert.equal(await page.evaluate(() => document.getElementById("paymentForm").classList.contains("show")), false);

  await page.evaluate(() => go("orders"));
  await page.click('input[name="status"][value="cancelled"]');
  const rows = await page.locator("#ordersBody tr").allTextContents();
  assert.ok(rows.some((r) => r.includes("پرداخت-لغو") && r.includes("لغو شده")), "فیلتر لغو شده سفارش را نشان می‌دهد");
});

test("هیچ خطای صفحه‌ای در طول آزمون‌ها نبوده است", () => {
  assert.deepEqual(pageErrors, []);
});
