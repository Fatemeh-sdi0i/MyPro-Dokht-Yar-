// تست مرورگری: تاریخچه‌ی تغییرات سفارش و پیگیری تحویل (حالت محلی). داده‌ی نمونه است.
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
  const ctx = await browser.newContext({ viewport, acceptDownloads: true });
  contexts.push(ctx);
  await installSimulation(ctx);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("dialog", (d) => (d.type() === "prompt" ? d.accept("بازگردانی") : d.accept()));
  await page.goto(base + "/index.html");
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  await page.waitForFunction(() => LocalStore.isReady(), null, { timeout: 15000 });
  return page;
}

const closed = (page, id) => page.waitForFunction((i) => !document.getElementById(i).classList.contains("show"), id, { timeout: 15000 });

async function createOrder(page, { customer, price = "1000000", due = "" }) {
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.selectOption('#orderForm [name=type]', "sewing");
  await page.fill('#orderForm [name=customer]', customer);
  await page.fill('#orderForm [name=description]', "مانتو");
  await page.fill('#orderForm [name=price]', price);
  if (due) await page.fill('#orderForm [name=due]', due);
  await page.click('#orderForm button[type=submit]');
  await closed(page, "orderForm");
}

const orderOf = (page, customer) => page.evaluate((c) => {
  const o = state.orders.find((x) => x.customer === c);
  return o ? JSON.parse(JSON.stringify(o)) : null;
}, customer);

async function openOrder(page, customer) {
  const id = (await orderOf(page, customer)).id;
  await page.evaluate((i) => openOrderDetail(i), id);
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail", null, { timeout: 15000 });
}

async function editOrder(page, customer, changes, { stayOpen = false } = {}) {
  await openOrder(page, customer);
  await page.click("[data-od-edit]");
  await page.waitForSelector("#orderForm.show");
  if (changes.price !== undefined) await page.fill('#orderForm [name=price]', changes.price);
  if (changes.due !== undefined) await page.fill('#orderForm [name=due]', changes.due);
  if (changes.bust !== undefined) { await page.click('#orderMeasureOpen'); await page.fill('#orderForm [name=m_bust]', changes.bust); }
  await page.click('#orderForm button[type=submit]');
  if (stayOpen) { await page.waitForTimeout(400); return; }
  await closed(page, "orderForm");
}

const histText = (page) => page.textContent("#orderDetailBody .hist-list, #orderDetailBody .od-card:has-text('تاریخچه‌ی تغییرات')");
const histCount = async (page, customer) => (await orderOf(page, customer)).history?.length ?? 0;

test("ثبت سفارش، تاریخچه‌ی «ثبت» می‌سازد و پس از بارگذاری مجدد می‌ماند", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "تاریخچه-۱" });
  const o = await orderOf(page, "تاریخچه-۱");
  assert.equal(o.history.length, 1);
  assert.equal(o.history[0].field, "created");
  await openOrder(page, "تاریخچه-۱");
  assert.match(await histText(page), /سفارش ثبت شد/);

  await page.reload();
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  await page.waitForFunction(() => LocalStore.isReady(), null, { timeout: 15000 });
  const persistent = await page.evaluate(() => LocalStore.getStatus().persistent === true);
  if (!persistent) {
    assertFallbackAllowed("cryptoKeyIdb", "تاریخچه پس از بارگذاری مجدد");
    return;
  }
  assert.equal(await histCount(page, "تاریخچه-۱"), 1);
  assert.deepEqual(pageErrors, []);
});

test("تغییر تاریخ تحویل، مبلغ و اندازه با مقدار قبلی و جدید ثبت می‌شود؛ ذخیره‌ی بدون تغییر ردیف نمی‌سازد", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "تاریخچه-۲", due: "۱۴۰۵/۰۹/۲۰" });
  await editOrder(page, "تاریخچه-۲", { price: "1500000", due: "۱۴۰۵/۰۹/۲۵", bust: "92" });
  let h = (await orderOf(page, "تاریخچه-۲")).history;
  const fields = h.map((e) => e.field);
  assert.ok(fields.includes("due") && fields.includes("price") && fields.includes("measures.bust"), `فیلدها: ${fields}`);
  const due = h.find((e) => e.field === "due");
  assert.equal(due.from, "۱۴۰۵/۰۹/۲۰");
  assert.equal(due.to, "۱۴۰۵/۰۹/۲۵");
  const bust = h.find((e) => e.field === "measures.bust");
  assert.equal(bust.from, null);
  assert.equal(bust.to, 92);

  const before = h.length;
  await editOrder(page, "تاریخچه-۲", { price: "1500000" }); // بدون تغییر
  assert.equal(await histCount(page, "تاریخچه-۲"), before, "ذخیره‌ی بدون تغییر ردیف تکراری نمی‌سازد");

  await openOrder(page, "تاریخچه-۲");
  const text = await histText(page);
  assert.match(text, /تاریخ تحویل از ۱۴۰۵\/۰۹\/۲۰ به ۱۴۰۵\/۰۹\/۲۵ تغییر کرد/);
  assert.match(text, /مبلغ سفارش از .* به .* تغییر کرد/);
  assert.match(text, /دورسینه تنظیم شد: ۹۲ سانتی‌متر/);
  assert.deepEqual(pageErrors, []);
});

test("تغییر وضعیت سفارش زمان و مقدار قبلی/جدید را ثبت می‌کند", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "تاریخچه-۳" });
  await openOrder(page, "تاریخچه-۳");
  await page.click("[data-od-status]");
  await page.waitForFunction(() => state.orders.find((x) => x.customer === "تاریخچه-۳").status === "progress");
  const o = await orderOf(page, "تاریخچه-۳");
  const e = o.history.at(-1);
  assert.equal(e.field, "status");
  assert.equal(e.from, "waiting");
  assert.equal(e.to, "progress");
  assert.match(e.at, /^\d{4}-\d{2}-\d{2}T/);
  await openOrder(page, "تاریخچه-۳");
  assert.match(await histText(page), /وضعیت از در انتظار شروع به در حال دوخت تغییر کرد/);
  assert.deepEqual(pageErrors, []);
});

test("ذخیره‌ی ناموفق هیچ تغییری یا ردیفی را باقی نمی‌گذارد", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "تاریخچه-۴", price: "1000000" });
  const h0 = await histCount(page, "تاریخچه-۴");
  // شبیه‌سازی خطای ذخیره‌ی محلی
  await page.evaluate(() => { window.saveState = async () => false; });
  await editOrder(page, "تاریخچه-۴", { price: "2000000", due: "۱۴۰۵/۱۰/۰۱" }, { stayOpen: true });
  assert.ok(await page.evaluate(() => document.getElementById("orderForm").classList.contains("show")), "فرم با مقدارها باز می‌ماند");
  await page.evaluate(() => closeModal());
  const after = await orderOf(page, "تاریخچه-۴");
  assert.equal(after.price, 1000000, "مبلغ برنگشته است");
  assert.equal(after.due, "تعیین نشده", "تاریخ تحویل برنگشته است");
  assert.equal(after.history.length, h0, "ردیف تاریخچه‌ی ناموفق ثبت شده است");

  await openOrder(page, "تاریخچه-۴");
  await page.click("[data-od-status]");
  await page.waitForTimeout(300);
  const s = await orderOf(page, "تاریخچه-۴");
  assert.equal(s.status, "waiting", "وضعیت در خطا برگشته است");
  assert.equal(s.history.length, h0, "ردیف وضعیت ناموفق ثبت نشده است");
  await page.evaluate(() => { delete window.saveState; });
  assert.deepEqual(pageErrors, []);
});

test("تاریخچه در پشتیبان است و پس از بازگردانی همان می‌ماند", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "تاریخچه-۵" });
  await editOrder(page, "تاریخچه-۵", { price: "1300000" });
  const expected = JSON.stringify((await orderOf(page, "تاریخچه-۵")).history);

  await page.evaluate(() => go("settings"));
  await page.evaluate(() => document.querySelectorAll("details").forEach((d) => (d.open = true)));
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#exportBtn")]);
  const fs2 = require("fs");
  const file = require("path").join(require("os").tmpdir(), `order-history-${Date.now()}.json`);
  await dl.saveAs(file);
  const backup = JSON.parse(fs2.readFileSync(file, "utf8"));
  const inBackup = backup.orders.find((x) => x.customer === "تاریخچه-۵");
  assert.equal(JSON.stringify(inBackup.history), expected, "تاریخچه در فایل پشتیبان است");

  // بازگردانی فقط روی حافظه‌ی دائمی مجاز است؛ موتوری که آن را ندارد بازگردانی را رد می‌کند (قرارداد آزمون‌های دیگر)
  const persistent = await page.evaluate(() => LocalStore.getStatus().persistent === true);
  if (!persistent) {
    assertFallbackAllowed("cryptoKeyIdb", "بازگردانی تاریخچه‌ی سفارش");
    assert.deepEqual(pageErrors, []);
    fs2.unlinkSync(file);
    return;
  }

  // تغییر پس از پشتیبان، سپس بازگردانی
  await editOrder(page, "تاریخچه-۵", { price: "1400000" });
  await page.evaluate(() => go("settings"));
  await page.evaluate(() => document.querySelectorAll("details").forEach((d) => (d.open = true)));
  await page.setInputFiles("#backupCheckFile", file);
  await page.click("#backupCheckBtn");
  await page.waitForFunction(() => document.body.textContent.includes("فایل ساده معتبر است"), null, { timeout: 15000 });
  await page.evaluate(() => document.querySelectorAll("details").forEach((d) => (d.open = true)));
  // دکمه‌ی بازگردانی پس از بررسی فعال می‌شود؛ در WebKit کمی دیرتر از پیام موفقیت
  await page.waitForFunction(() => !document.getElementById("backupRestoreBtn").disabled, null, { timeout: 15000 });
  await page.click("#backupRestoreBtn");
  await page.waitForFunction(() => document.body.textContent.includes("بازگردانی شد"), null, { timeout: 15000 });
  assert.equal(JSON.stringify((await orderOf(page, "تاریخچه-۵")).history), expected, "تاریخچه پس از بازگردانی همان است");
  fs2.unlinkSync(file);
  assert.deepEqual(pageErrors, []);
});

test("فیلتر «فقط نیازمند توجه» سفارش امروز را نشان می‌دهد و تحویل‌شده‌ها را کنار می‌گذارد", async () => {
  const page = await openApp();
  const today = await page.evaluate(() => Jalali.todayJalali());
  await createOrder(page, { customer: "تاریخچه-امروز", due: today });
  await createOrder(page, { customer: "تاریخچه-آینده", due: "۱۴۰۶/۰۱/۰۱" });
  await page.evaluate(() => go("orders"));
  await page.check("#dueOnly");
  const rows = await page.$$eval("#ordersBody tr", (trs) => trs.map((tr) => ({ text: tr.textContent, cls: tr.className })));
  assert.ok(rows.some((r) => r.text.includes("تاریخچه-امروز") && r.cls.includes("urg-today")), "سفارش امروز دیده می‌شود");
  assert.ok(!rows.some((r) => r.text.includes("تاریخچه-آینده")), "سفارش دور از موعد نیست");
  assert.ok(rows.every((r) => /urg-/.test(r.cls) || r.text.includes("پیدا نشد")), "فقط سفارش‌های نیازمند توجه");
  await page.click("#resetFilters");
  assert.equal(await page.isChecked("#dueOnly"), false);
  assert.deepEqual(pageErrors, []);
});

test("در گوشی بدون سرریز افقی نمایش داده می‌شود", async () => {
  const page = await openApp({ width: 390, height: 844 });
  await createOrder(page, { customer: "تاریخچه-گوشی" });
  await openOrder(page, "تاریخچه-گوشی");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  assert.equal(overflow, false);
  assert.deepEqual(pageErrors, []);
});
