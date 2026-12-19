// تست مرورگری: ویرایش سفارش و اندازه‌های دوخت (حالت محلی). داده‌ی نمونه است؛ عکس واقعی نیست.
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

// ثبت سفارش جدید از فرم واقعی
async function createOrder(page, { type = "sewing", customer, desc, price = "100000", due = "", measures = {} }) {
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.selectOption("#orderForm [name=type]", type);
  await page.fill('#orderForm [name=customer]', customer);
  await page.fill('#orderForm [name=description]', desc);
  await page.fill('#orderForm [name=price]', price);
  if (due) await page.fill('#orderForm [name=due]', due);
  if (Object.keys(measures).length) await ensureMeasurePanel(page);
  for (const [name, v] of Object.entries(measures)) await page.fill(`#orderForm [name=${name}]`, v);
  await page.click('#orderForm button[type=submit]');
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
}

const orderByCustomer = (page, customer) => page.evaluate((c) => {
  const o = state.orders.find((x) => x.customer === c);
  return o ? JSON.parse(JSON.stringify(o)) : null;
}, customer);

const orderTotal = (page) => page.evaluate(() => state.orders.length);

async function openDetailFor(page, id) {
  await page.evaluate((id) => openOrderDetail(id), id);
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail", null, { timeout: 15000 });
}

async function openEditFromDetail(page) {
  await page.click("[data-od-edit]");
  await page.waitForSelector("#orderForm.show");
}

// بخش اندازه‌ها در فرم سفارش بسته است؛ اگر بسته باشد باز می‌شود
async function ensureMeasurePanel(page) {
  if (await page.locator("#orderMeasurePanel").isHidden() && await page.locator("#orderMeasureOpen").isVisible()) {
    await page.click("#orderMeasureOpen");
    await page.waitForSelector("#orderMeasurePanel:not([hidden])");
  }
}


async function submitEdit(page) {
  await page.click('#orderForm button[type=submit]');
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
}

test("فرم ثبت: بخش اندازه فقط برای دوخت دیده می‌شود و اندازه‌ها ذخیره می‌شوند", async () => {
  const page = await openApp();
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.selectOption("#orderForm [name=type]", "repair");
  assert.equal(await page.isVisible("#orderMeasureField"), false, "تعمیر: بخش اندازه پنهان است");
  await page.selectOption("#orderForm [name=type]", "sewing");
  assert.equal(await page.isVisible("#orderMeasureField"), true, "دوخت: بخش اندازه دیده می‌شود");
  await page.click('#orderForm button[type=submit]');
  assert.match(await page.textContent('#orderForm [data-err-for="customer"]'), /نام مشتری/);
  await page.fill('#orderForm [name=customer]', "مشتری اندازه");
  await page.fill('#orderForm [name=description]', "دوخت مانتو");
  await ensureMeasurePanel(page);
  await page.fill('#orderForm [name=m_bust]', "۹۰");
  await ensureMeasurePanel(page);
  await page.fill('#orderForm [name=m_waist]', "۷۰٫۵");
  await page.click('#orderForm button[type=submit]');
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
  const saved = await orderByCustomer(page, "مشتری اندازه");
  assert.deepEqual(saved.measures, { bust: 90, waist: 70.5 });
  await createOrder(page, { type: "sewing", customer: "بدون اندازه", desc: "دوخت شلوار" });
  assert.equal((await orderByCustomer(page, "بدون اندازه")).measures, undefined, "سفارش بدون اندازه همان شکل قبلی است");
});

test("ویرایش: شناسه و orderUid ثابت‌اند، وضعیت حفظ می‌شود و سفارش تکراری ساخته نمی‌شود", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "ویرایش‌شونده", desc: "دوخت اولیه", price: "100000", due: "۱۴۰۵/۰۹/۲۰", measures: { m_bust: "۸۸", m_length: "۱۰۰" } });
  const before = await orderByCustomer(page, "ویرایش‌شونده");
  const total = await orderTotal(page);
  await openDetailFor(page, before.id);
  await page.evaluate(() => { state.orders.find((o) => o.customer === "ویرایش‌شونده").status = "progress"; });
  await openEditFromDetail(page);
  assert.match(await page.textContent("#orderFormTitle"), /ویرایش سفارش/);
  assert.equal(await page.textContent("#orderSubmitBtn"), "ذخیره تغییرات");
  assert.equal(await page.isVisible("#orderStatusField"), false, "وضعیت در ویرایش دیده نمی‌شود");
  assert.equal(await page.isVisible("#orderPhotoField"), false, "بخش عکس در ویرایش دیده نمی‌شود");
  assert.equal(await page.inputValue("#orderForm [name=description]"), "دوخت اولیه");
  assert.equal(await page.inputValue("#orderForm [name=m_bust]"), "۸۸");
  await page.fill('#orderForm [name=description]', "دوخت ویرایش‌شده");
  await page.fill('#orderForm [name=price]', "250000");
  await page.fill('#orderForm [name=due]', "۱۴۰۵/۱۰/۰۱");
  await ensureMeasurePanel(page);
  await page.fill('#orderForm [name=m_waist]', "۶۵");
  await ensureMeasurePanel(page);
  await page.fill('#orderForm [name=m_length]', "");
  await submitEdit(page);
  const after = await orderByCustomer(page, "ویرایش‌شونده");
  assert.equal(after.id, before.id);
  assert.equal(after.orderUid, before.orderUid);
  assert.equal(after.status, "progress", "وضعیت تغییر نمی‌کند");
  assert.equal(after.desc, "دوخت ویرایش‌شده");
  assert.equal(after.price, 250000);
  assert.equal(after.due, "۱۴۰۵/۱۰/۰۱");
  assert.deepEqual(after.measures, { bust: 88, waist: 65 }, "اندازه‌ی خالی‌شده حذف و بقیه حفظ می‌شوند");
  assert.equal(await orderTotal(page), total, "سفارش تکراری ساخته نشد");
  assert.match(await page.textContent("#odTitle"), new RegExp(before.id));
  assert.match(await page.textContent("#orderDetailBody"), /دوخت ویرایش‌شده/);
});

test("ویرایش ناموفق: سفارش و مشتری تازه به حالت قبل برمی‌گردند و فرم با مقدارها باز می‌ماند", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "ذخیره‌ناموفق", desc: "دوخت", price: "100000" });
  const before = await orderByCustomer(page, "ذخیره‌ناموفق");
  const customersBefore = await page.evaluate(() => state.customers.length);
  await openDetailFor(page, before.id);
  await openEditFromDetail(page);
  await page.fill('#orderForm [name=customer]', "مشتری تازه‌ی آزمون");
  await page.fill('#orderForm [name=price]', "555555");
  await page.fill('#orderForm [name=description]', "شرح جدید");
  await page.evaluate(() => { window.__realSave = saveState; saveState = async () => false; });
  await page.click('#orderForm button[type=submit]');
  await page.waitForTimeout(300);
  await page.evaluate(() => { saveState = window.__realSave; });
  assert.ok(await page.evaluate(() => document.getElementById("orderForm").classList.contains("show")), "فرم باز می‌ماند");
  assert.equal(await page.inputValue("#orderForm [name=customer]"), "مشتری تازه‌ی آزمون");
  assert.equal(await page.inputValue("#orderForm [name=price]"), "555555");
  assert.equal(await page.inputValue("#orderForm [name=description]"), "شرح جدید");
  const after = await orderByCustomer(page, "ذخیره‌ناموفق");
  assert.deepEqual(after, before, "سفارش دست‌نخورده است");
  assert.equal(await page.evaluate(() => state.customers.length), customersBefore, "مشتری تازه‌ساخته‌شده حذف شد");
  // تلاش دوباره موفق است
  await submitEdit(page);
  const retried = await orderByCustomer(page, "مشتری تازه‌ی آزمون");
  assert.equal(retried.id, before.id);
  assert.equal(retried.price, 555555);
});

test("ویرایش با اعداد نامعتبر ذخیره نمی‌شود و خطای فارسی زیر فیلد نشان داده می‌شود", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "اعداد-نامعتبر", desc: "دوخت", price: "100000", measures: { m_bust: "۹۰" } });
  const before = await orderByCustomer(page, "اعداد-نامعتبر");
  await openDetailFor(page, before.id);
  await openEditFromDetail(page);
  await ensureMeasurePanel(page);
  await page.fill('#orderForm [name=m_bust]', "abc");
  await ensureMeasurePanel(page);
  await page.fill('#orderForm [name=m_hip]', "۳۰۱");
  await page.click('#orderForm button[type=submit]');
  assert.match(await page.textContent('#orderForm [data-err-for="m_bust"]'), /فقط عدد/);
  assert.match(await page.textContent('#orderForm [data-err-for="m_hip"]'), /بین 1 تا 300/);
  assert.deepEqual(await orderByCustomer(page, "اعداد-نامعتبر"), before);
});

test("تغییر دوخت به تعمیر: اندازه‌ها حذف نمی‌شوند، در تعمیر پنهان‌اند و با برگشت به دوخت دوباره دیده می‌شوند", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "تغییر-نوع", desc: "دوخت کت", price: "100000", measures: { m_bust: "۹۴", m_hip: "۱۰۰" } });
  const before = await orderByCustomer(page, "تغییر-نوع");
  await openDetailFor(page, before.id);
  await openEditFromDetail(page);
  await page.selectOption("#orderForm [name=type]", "repair");
  assert.equal(await page.isVisible("#orderMeasureInputs"), false, "در تعمیر ورودی‌های اندازه پنهان‌اند");
  assert.equal(await page.isVisible("#orderMeasureNote"), true, "یادداشت حفظ اندازه‌ها دیده می‌شود");
  await submitEdit(page);
  const repaired = await orderByCustomer(page, "تغییر-نوع");
  assert.equal(repaired.type, "repair");
  assert.deepEqual(repaired.measures, { bust: 94, hip: 100 }, "هیچ اندازه‌ای حذف نشده است");
  await openDetailFor(page, before.id);
  assert.equal(await page.locator(".od-measures").count(), 0, "تعمیر اندازه‌ی دوخت را نشان نمی‌دهد");
  await openEditFromDetail(page);
  await page.selectOption("#orderForm [name=type]", "sewing");
  assert.equal(await page.inputValue("#orderForm [name=m_bust]"), "۹۴", "با برگشت به دوخت، اندازه‌ها برمی‌گردند");
  await page.click('#orderForm button[type=submit]');
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
  assert.deepEqual((await orderByCustomer(page, "تغییر-نوع")).measures, { bust: 94, hip: 100 });
});

test("ویرایش دوبار ارسال‌شده فقط یک‌بار ذخیره می‌شود و تعداد سفارش‌ها ثابت است", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "دوبار-ارسال", desc: "دوخت", price: "100000" });
  const before = await orderByCustomer(page, "دوبار-ارسال");
  const total = await orderTotal(page);
  await openDetailFor(page, before.id);
  await openEditFromDetail(page);
  await page.fill('#orderForm [name=price]', "300000");
  await page.evaluate(() => {
    const f = document.getElementById("orderForm");
    f.requestSubmit();
    f.requestSubmit();
  });
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
  assert.equal(await orderTotal(page), total);
  assert.equal((await orderByCustomer(page, "دوبار-ارسال")).price, 300000);
});

test("ویرایش سفارش دارای عکس: عکس‌ها و شناسه‌ی عکس دست‌نخورده می‌مانند", async () => {
  const page = await openApp();
  await createOrder(page, { customer: "با-عکس", desc: "دوخت", price: "100000" });
  const order = await orderByCustomer(page, "با-عکس");
  // دو عکس نمونه از مسیر واقعی ذخیره‌ی عکس
  const seeded = await page.evaluate(async (uid) => {
    const photos = [1, 2].map((n) => new Uint8Array(Array.from({ length: 64 }, (_, i) => (i * 7 + n) & 255)));
    const res = await OrderPhotos.saveOrderPhotos({
      LocalStore, PhotoStore, ownerUid: uid, photos,
      applyState: async () => {},
    });
    return res.ok === true;
  }, order.orderUid);
  if (!seeded) return; // موتوری که کلید ماندگار ندارد: این مسیر مربوط به عکس نیست و در آزمون عکس پوشش داده شده است
  await openDetailFor(page, order.id);
  await page.waitForFunction(() => !document.querySelector("#odPhotoBody")?.textContent.includes("در حال بارگذاری"), null, { timeout: 15000 });
  const imgsBefore = await page.locator("#odPhotoBody img").count();
  await openEditFromDetail(page);
  await page.fill('#orderForm [name=description]', "دوخت با عکس ویرایش‌شده");
  await submitEdit(page);
  const after = await orderByCustomer(page, "با-عکس");
  assert.equal(after.orderUid, order.orderUid, "orderUid ثابت است");
  await openDetailFor(page, order.id);
  await page.waitForFunction(() => !document.querySelector("#odPhotoBody")?.textContent.includes("در حال بارگذاری"), null, { timeout: 15000 });
  assert.equal(await page.locator("#odPhotoBody img").count(), imgsBefore, "عکس‌ها بعد از ویرایش همان‌اند");
});

test("فرم ویرایش در تلفن بدون سرریز افقی است", async () => {
  const page = await openApp({ width: 390, height: 844 });
  await createOrder(page, { customer: "موبایل", desc: "دوخت", price: "100000", measures: { m_bust: "۹۰" } });
  const order = await orderByCustomer(page, "موبایل");
  await openDetailFor(page, order.id);
  await openEditFromDetail(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.equal(overflow, 0, "بدون سرریز افقی");
});

test("هیچ خطای صفحه‌ای در طول آزمون‌ها نبوده است", () => {
  assert.deepEqual(pageErrors, []);
});
