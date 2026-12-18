// تست مرورگری: تغییر نام مشتری در حالت محلی. داده‌ی نمونه است.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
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
  await waitReady(page);
  return page;
}

async function waitReady(page) {
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  await page.waitForFunction(() => LocalStore.isReady(), null, { timeout: 15000 });
}

async function createOrder(page, { customer, desc = "دوخت", price = "1000000" }) {
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.fill('#orderForm [name=customer]', customer);
  await page.fill('#orderForm [name=description]', desc);
  await page.fill('#orderForm [name=price]', price);
  await page.click('#orderForm button[type=submit]');
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
}

async function openCustomer(page, name) {
  await page.evaluate(() => go("customers"));
  await page.locator("#customersBody tr", { hasText: name }).locator("td").nth(1).click();
  await page.waitForFunction(() => document.querySelector("#customerDetail h2") !== null, null, { timeout: 15000 });
}

const snapshot = (page) => page.evaluate(() => ({
  customers: state.customers.map((c) => ({ id: c.id, name: c.name, deletedAt: c.deletedAt || null })),
  orders: state.orders.map((o) => ({ id: o.id, customer: o.customer, customerId: o.customerId })),
}));

test("تغییر نام: شناسه‌ی مشتری و پیوند همه‌ی سفارش‌هایش ثابت می‌ماند و بعد از بارگذاری مجدد هم نام جدید دیده می‌شود", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "نام-قدیمی", desc: "کت" });
  await createOrder(page, { customer: "نام-قدیمی", desc: "شلوار" });
  await createOrder(page, { customer: "دیگری", desc: "پیراهن" });
  const before = await snapshot(page);
  const target = before.customers.find((c) => c.name === "نام-قدیمی");
  const linkedBefore = before.orders.filter((o) => o.customerId === target.id).map((o) => o.id);
  assert.equal(linkedBefore.length, 2);

  await openCustomer(page, "نام-قدیمی");
  await page.click("[data-rename-customer]");
  await page.waitForSelector("#renameCustomerForm.show");
  assert.equal(await page.inputValue('#renameCustomerForm [name=name]'), "نام-قدیمی", "فرم با نام فعلی پر می‌شود");
  await page.fill('#renameCustomerForm [name=name]', "  نام-جدید  ");
  await page.click('#renameCustomerForm button[type=submit]');
  await page.waitForFunction(() => !document.getElementById("renameCustomerForm").classList.contains("show"), null, { timeout: 15000 });

  const after1 = await snapshot(page);
  const renamed = after1.customers.find((c) => c.id === target.id);
  assert.equal(renamed.name, "نام-جدید", "نام با فاصله‌های اضافه‌ی بیرون تمیز شد");
  assert.deepEqual(after1.orders.filter((o) => o.customerId === target.id).map((o) => o.id), linkedBefore);
  assert.ok(after1.orders.filter((o) => o.customerId === target.id).every((o) => o.customer === "نام-جدید"));
  assert.equal(after1.orders.filter((o) => o.customer === "دیگری").length, 1, "مشتری دیگر دست‌نخورده است");
  assert.match(await page.textContent("#customerDetail"), /نام-جدید/);

  const durable = await page.evaluate(() => LocalStore.getStatus().persistent === true);
  await page.reload();
  await waitReady(page);
  const reloaded = await snapshot(page);
  if (durable) {
    assert.equal(reloaded.customers.find((c) => c.id === target.id).name, "نام-جدید", "بعد از بارگذاری مجدد ماندگار است");
    assert.ok(reloaded.orders.filter((o) => o.customerId === target.id).every((o) => o.customer === "نام-جدید"));
  } else {
    // WebKit در CI کلید را در IndexedDB نگه نمی‌دارد: برنامه فقط‌نشست است و هیچ تغییری دائمی نمی‌شود
    assertFallbackAllowed("ذخیره‌ی رمزشده‌ی دائمی (CryptoKey در IndexedDB)", "تغییر نام مشتری بعد از بارگذاری مجدد");
    assert.equal(reloaded.customers.find((c) => c.id === target.id), undefined, "در حالت فقط‌نشست تغییری دائمی نوشته نمی‌شود");
  }
});

test("نام تکراری، نام خالی و نام‌های سفارش‌های دیگر پذیرفته نمی‌شوند؛ فرم باز می‌ماند و داده تغییری نمی‌کند", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "علی-تست" });
  await createOrder(page, { customer: "رضا-تست" });
  const before = await snapshot(page);

  await openCustomer(page, "رضا-تست");
  await page.click("[data-rename-customer]");
  await page.waitForSelector("#renameCustomerForm.show");
  await page.fill('#renameCustomerForm [name=name]', "علی-تست");
  await page.click('#renameCustomerForm button[type=submit]');
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => document.getElementById("renameCustomerForm").classList.contains("show")), true, "فرم باز می‌ماند");
  assert.match(await page.textContent('#renameCustomerForm [data-err-for="name"]'), /مشتری دیگری با این نام/);

  await page.fill('#renameCustomerForm [name=name]', "   ");
  await page.click('#renameCustomerForm button[type=submit]');
  await page.waitForTimeout(200);
  assert.match(await page.textContent('#renameCustomerForm [data-err-for="name"]'), /نام مشتری را وارد کنید/);
  assert.deepEqual(await snapshot(page), before, "هیچ داده‌ای تغییر نکرد");

  await page.click('#renameCustomerForm [data-close]');
  await page.waitForFunction(() => !document.getElementById("renameCustomerForm").classList.contains("show"));
});

test("ذخیره‌ی ناموفق: نام و نام سفارش‌ها به حالت قبل برمی‌گردند و فرم برای تلاش دوباره باز می‌ماند", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "خطا-تست" });
  const before = await snapshot(page);
  await openCustomer(page, "خطا-تست");
  await page.click("[data-rename-customer]");
  await page.waitForSelector("#renameCustomerForm.show");
  await page.fill('#renameCustomerForm [name=name]', "خطا-جدید");
  await page.evaluate(() => { window.__realSave = saveState; saveState = async () => false; });
  await page.click('#renameCustomerForm button[type=submit]');
  await page.waitForTimeout(300);
  await page.evaluate(() => { saveState = window.__realSave; });
  assert.deepEqual(await snapshot(page), before, "نام و سفارش‌ها برگشتند");
  assert.equal(await page.evaluate(() => document.getElementById("renameCustomerForm").classList.contains("show")), true);
  assert.equal(await page.inputValue('#renameCustomerForm [name=name]'), "خطا-جدید", "ورودی کاربر حفظ شده است");

  await page.click('#renameCustomerForm button[type=submit]');
  await page.waitForFunction(() => !document.getElementById("renameCustomerForm").classList.contains("show"), null, { timeout: 15000 });
  assert.equal((await snapshot(page)).customers.find((c) => c.name === "خطا-جدید")?.name, "خطا-جدید");
});

test("مشتری حذف‌شده قابل تغییر نام نیست و دکمه‌ی ویرایش نام ندارد", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "حذفی-تست" });
  await page.evaluate(() => {
    const c = state.customers.find((x) => x.name === "حذفی-تست");
    c.deletedAt = new Date().toISOString();
  });
  // مشتری حذف‌شده در جدول زنده نیست؛ جزئیات او را مستقیم رندر می‌کنیم
  await page.evaluate(() => renderCustomerDetail(state.customers.find((x) => x.name === "حذفی-تست")));
  assert.equal(await page.locator("#customerDetail [data-rename-customer]").count(), 0);
  const res = await page.evaluate(() => { openRenameCustomer(state.customers.find((x) => x.name === "حذفی-تست").id); return document.getElementById("renameCustomerForm").classList.contains("show"); });
  assert.equal(res, false, "فرم برای مشتری حذف‌شده باز نمی‌شود");
});

test("در تلفن، دکمه و فرم تغییر نام بدون سرریز افقی نمایش داده می‌شوند", async () => {
  const page = await openApp({ width: 390, height: 844 });
  await createOrder(page, { customer: "موبایل-تست" });
  await openCustomer(page, "موبایل-تست");
  await page.click("[data-rename-customer]");
  await page.waitForSelector("#renameCustomerForm.show");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert.equal(overflow, false, "صفحه سرریز افقی ندارد");
  await page.click('#renameCustomerForm [data-close]');
});

test("فایل پشتیبان با مشتری تکراری در مرحله‌ی بررسی رد می‌شود؛ دکمه‌ی بازگردانی نمی‌آید و داده تغییر نمی‌کند", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "تکراری-فایل" });
  // فایل قدیمی بدون شناسه‌ی مشتری: دو مشتری هم‌نام، سفارش‌ها فقط با نام به مشتری وصل‌اند
  const payload = await page.evaluate(() => JSON.parse(JSON.stringify(state)));
  payload.customers = payload.customers.map(({ id, ...rest }) => rest);
  payload.orders = payload.orders.map(({ customerId, ...rest }) => rest);
  const original = payload.customers.find((c) => c.name === "تکراری-فایل");
  payload.customers.push({ ...original });
  const file = path.join(os.tmpdir(), `dokhtyar-dup-${process.pid}-${Date.now()}.json`);
  fs.writeFileSync(file, JSON.stringify(payload));
  try {
    const before = await snapshot(page);
    await page.evaluate(() => { go("settings"); document.querySelectorAll("details").forEach((d) => { d.open = true; }); });
    await page.setInputFiles("#backupCheckFile", file);
    await page.click("#backupCheckBtn");
    await page.waitForFunction(() => /دلیل/.test(document.getElementById("backupMsg").textContent), null, { timeout: 15000 });
    const msg = await page.textContent("#backupMsg");
    assert.match(msg, /این فایل بازگردانی نمی‌شود/);
    assert.match(msg, /نام تکراری: «تکراری-فایل» \(2 مشتری با این نام\)/);
    assert.match(msg, /ادغام خودکار انجام نمی‌شود/);
    assert.equal(await page.evaluate(() => verifiedBackup), null, "فایل معتبر ثبت نمی‌شود");
    assert.equal(await page.isVisible("#backupRestoreBtn"), false, "دکمه‌ی بازگردانی نمی‌آید");
    assert.deepEqual(await snapshot(page), before, "هیچ داده‌ای تغییر نکرد");
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test("هیچ خطای صفحه‌ای در طول آزمون‌ها نبوده است", () => {
  assert.deepEqual(pageErrors, []);
});
