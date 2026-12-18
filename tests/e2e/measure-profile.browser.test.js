// تست مرورگری: اندازه‌های پیش‌فرض، سفارشی و توضیح در پروفایل مشتری و سفارش (حالت محلی). داده‌ی نمونه است.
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

const customerOf = (page, name) => page.evaluate((n) => state.customers.find((c) => c.name === n), name);
const ordersOf = (page, name) => page.evaluate((n) => state.orders.filter((o) => o.customer === n && !o.deletedAt), name);

async function createCustomerWithOrder(page, name) {
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.fill("#orderForm [name=customer]", name);
  await page.fill("#orderForm [name=description]", "دوخت اولیه");
  await page.fill("#orderForm [name=price]", "1000000");
  await page.click("#orderForm button[type=submit]");
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
}

// افزودن یک اندازه‌ی سفارشی در ویرایشگر و برگرداندن شناسه‌ی ردیف
async function addCustomRow(page, containerSel) {
  const before = await page.locator(`${containerSel} [data-custom]`).count();
  await page.click(`${containerSel} [data-m-add]`);
  await page.waitForFunction(([s, n]) => document.querySelectorAll(`${s} [data-custom]`).length === n + 1, [containerSel, before], { timeout: 5000 });
  return page.locator(`${containerSel} [data-custom]`).nth(before).getAttribute("data-custom");
}

async function openProfileEditor(page, name) {
  await page.evaluate((n) => { go("customers"); showCustomer(state.customers.findIndex((c) => c.name === n)); }, name);
  await page.click("[data-edit-measures]");
  await page.waitForSelector("#customerMeasuresForm.show");
}

async function saveProfileEditor(page) {
  await page.click("#customerMeasuresForm button[type=submit]");
  await page.waitForFunction(() => !document.getElementById("customerMeasuresForm").classList.contains("show"), null, { timeout: 15000 });
}

test("ویرایشگر پروفایل: ۹ اندازه‌ی پیش‌فرض خالی است؛ فقط مقدار واردشده و توضیح ذخیره می‌شود", async () => {
  const page = await openApp();
  await createCustomerWithOrder(page, "اندازه-الف تست");
  await openProfileEditor(page, "اندازه-الف تست");
  assert.equal(await page.locator("#customerMeasureEditor .m-row").count(), 9, "نه اندازه‌ی پیش‌فرض");
  assert.equal(await page.inputValue("#customerMeasuresForm [name=m_sleeve]"), "", "خالی یعنی ثبت‌نشده، بدون عدد فرضی");
  await page.fill("#customerMeasuresForm [name=m_bust]", "۹۰");
  await page.fill("#customerMeasuresForm [name=n_bust]", "دور سینه از برجسته‌ترین قسمت سینه اندازه‌گیری شود.");
  await page.fill("#customerMeasuresForm [name=n_arm]", "از شانه تا آرنج");
  await saveProfileEditor(page);

  const c = await customerOf(page, "اندازه-الف تست");
  assert.deepEqual(c.measures, { bust: 90 }, "فقط عدد واردشده ذخیره شده");
  assert.deepEqual(c.measureNotes, { bust: "دور سینه از برجسته‌ترین قسمت سینه اندازه‌گیری شود.", arm: "از شانه تا آرنج" });
  assert.match(await page.textContent("#customerDetail"), /دور سینه از برجسته‌ترین/, "توضیح در پنل مشتری دیده می‌شود");
  assert.equal(pageErrors.length, 0, pageErrors.join(" | "));
});

test("اندازه‌ی سفارشی در پروفایل: افزودن، ویرایش، حذف؛ و خطای ردیف ناقص", async () => {
  const page = await openApp();
  await createCustomerWithOrder(page, "سفارشی-ب تست");
  await openProfileEditor(page, "سفارشی-ب تست");
  const id = await addCustomRow(page, "#customerMeasureEditor");
  await page.fill(`#customerMeasuresForm [name=cn_${id}]`, "قد فاق");
  await page.fill(`#customerMeasuresForm [name=cv_${id}]`, "۲۵");
  await page.fill(`#customerMeasuresForm [name=cnote_${id}]`, "از کمر تا روی باسن");
  await saveProfileEditor(page);
  let c = await customerOf(page, "سفارشی-ب تست");
  assert.deepEqual(c.customMeasures, [{ id, name: "قد فاق", value: 25, unit: "cm", note: "از کمر تا روی باسن" }]);

  await openProfileEditor(page, "سفارشی-ب تست");
  await page.fill(`#customerMeasuresForm [name=cv_${id}]`, "۲۶");
  await page.selectOption(`#customerMeasuresForm [name=cu_${id}]`, "inch");
  await saveProfileEditor(page);
  c = await customerOf(page, "سفارشی-ب تست");
  assert.deepEqual(c.customMeasures.map((m) => [m.value, m.unit]), [[26, "inch"]], "ویرایش واحد و مقدار ذخیره شد");

  await openProfileEditor(page, "سفارشی-ب تست");
  const id2 = await addCustomRow(page, "#customerMeasureEditor");
  await page.fill(`#customerMeasuresForm [name=cn_${id2}]`, "قد دامن");
  await page.click("#customerMeasuresForm button[type=submit]");
  await page.waitForSelector(`#customerMeasuresForm [data-err-for="cv_${id2}"]:not(:empty)`, { timeout: 5000 });
  assert.match(await page.textContent(`#customerMeasuresForm [data-err-for="cv_${id2}"]`), /مقدار اندازه را وارد کنید/);
  assert.ok(await page.evaluate(() => document.getElementById("customerMeasuresForm").classList.contains("show")), "فرم باز می‌ماند");
  await page.click(`#customerMeasuresForm [data-m-remove="${id2}"]`);
  await page.waitForFunction((x) => !document.querySelector(`#customerMeasureEditor [data-custom="${x}"]`), id2, { timeout: 5000 });
  await page.click(`#customerMeasuresForm [data-m-remove="${id}"]`);
  await saveProfileEditor(page);
  c = await customerOf(page, "سفارشی-ب تست");
  assert.equal("customMeasures" in c, false, "حذف اندازه‌ی سفارشی پروفایل را پاک می‌کند");
  assert.equal(pageErrors.length, 0, pageErrors.join(" | "));
});

test("سفارش جدید: اندازه‌های پروفایل پر می‌شوند؛ تغییر سفارش پروفایل را عوض نمی‌کند و سفارش قبلی دست نمی‌خورد", async () => {
  const page = await openApp();
  await createCustomerWithOrder(page, "پروفایل-ج تست");
  const oldOrder = (await ordersOf(page, "پروفایل-ج تست"))[0];
  await openProfileEditor(page, "پروفایل-ج تست");
  await page.fill("#customerMeasuresForm [name=m_bust]", "۹۰");
  const cid = await addCustomRow(page, "#customerMeasureEditor");
  await page.fill(`#customerMeasuresForm [name=cn_${cid}]`, "قد فاق");
  await page.fill(`#customerMeasuresForm [name=cv_${cid}]`, "۲۵");
  await saveProfileEditor(page);

  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.fill("#orderForm [name=customer]", "پروفایل-ج تست");
  await page.waitForFunction(() => !document.getElementById("orderCustomerInfo").hidden);
  assert.equal(await page.inputValue("#orderForm [name=m_bust]"), "۹۰", "اندازه‌ی پیش‌فرض از پروفایل آمد");
  assert.equal(await page.locator("#orderMeasureInputs [data-custom]").count(), 1, "اندازه‌ی سفارشی هم آمد");

  // تغییر اندازه‌ی همین سفارش؛ پروفایل نباید عوض شود
  await page.fill("#orderForm [name=m_bust]", "۹۴");
  await page.fill("#orderForm [name=description]", "دوخت مانتو");
  await page.fill("#orderForm [name=price]", "2000000");
  await page.click("#orderForm button[type=submit]");
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });

  const c = await customerOf(page, "پروفایل-ج تست");
  assert.deepEqual(c.measures, { bust: 90 }, "پروفایل بدون تغییر ماند");
  assert.equal(c.customMeasures[0].name, "قد فاق");
  const newOrder = (await ordersOf(page, "پروفایل-ج تست")).find((o) => o.desc === "دوخت مانتو");
  assert.deepEqual(newOrder.measures, { bust: 94 }, "سفارش جدید اندازه‌ی خودش را دارد");
  assert.equal(newOrder.customMeasures[0].name, "قد فاق", "اندازه‌ی سفارشی روی سفارش ذخیره شد");
  const old = (await ordersOf(page, "پروفایل-ج تست")).find((o) => o.id === oldOrder.id);
  assert.equal(old.measures, undefined, "سفارش قبلی بدون اندازه ماند؛ پروفایل روی آن اثر نگذاشت");
  assert.equal(pageErrors.length, 0, pageErrors.join(" | "));
});

test("ویرایش سفارش: اندازه‌های همان سفارش نشان داده و تغییر داده می‌شوند؛ توضیح و سفارشی حفظ می‌شوند", async () => {
  const page = await openApp();
  await createCustomerWithOrder(page, "ویرایش-د تست");
  const order = (await ordersOf(page, "ویرایش-د تست"))[0];
  await page.evaluate((id) => { go("orders"); openOrderEdit(state.orders.find((o) => o.id === id)); }, order.id);
  await page.waitForSelector("#orderForm.show");
  await page.fill("#orderForm [name=m_hip]", "۱۰۰");
  await page.fill("#orderForm [name=n_hip]", "از برجستگی باسن");
  const cid = await addCustomRow(page, "#orderMeasureInputs");
  await page.fill(`#orderForm [name=cn_${cid}]`, "فاصله سینه");
  await page.fill(`#orderForm [name=cv_${cid}]`, "۱۸");
  await page.click("#orderForm button[type=submit]");
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
  const saved = (await ordersOf(page, "ویرایش-د تست"))[0];
  assert.deepEqual(saved.measures, { hip: 100 });
  assert.deepEqual(saved.measureNotes, { hip: "از برجستگی باسن" });
  assert.equal(saved.customMeasures[0].name, "فاصله سینه");
  await page.evaluate((id) => openOrderDetail(id), order.id);
  await page.waitForSelector("#odTitle");
  const card = await page.textContent(".od-measures");
  assert.match(card, /فاصله سینه/, "کارت سفارش اندازه‌ی سفارشی را نشان می‌دهد");
  assert.match(card, /از برجستگی باسن/, "کارت سفارش توضیح را نشان می‌دهد");
  assert.equal(pageErrors.length, 0, pageErrors.join(" | "));
});

test("اندازه‌ی سفارشی تکراری و نام پیش‌فرض در سفارش خطا می‌دهند؛ هیچ داده‌ای ذخیره نمی‌شود", async () => {
  const page = await openApp();
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.fill("#orderForm [name=customer]", "خطا-ه تست");
  await page.fill("#orderForm [name=description]", "دوخت");
  await page.fill("#orderForm [name=price]", "100000");
  const a = await addCustomRow(page, "#orderMeasureInputs");
  await page.fill(`#orderForm [name=cn_${a}]`, "دور کمر");
  await page.fill(`#orderForm [name=cv_${a}]`, "70");
  await page.click("#orderForm button[type=submit]");
  await page.waitForSelector(`#orderForm [data-err-for="cn_${a}"]:not(:empty)`, { timeout: 5000 });
  assert.match(await page.textContent(`#orderForm [data-err-for="cn_${a}"]`), /پیش‌فرض/);
  assert.equal(await page.evaluate(() => state.customers.some((c) => c.name === "خطا-ه تست")), false, "مشتری ثبت نشد");
  assert.equal(pageErrors.length, 0, pageErrors.join(" | "));
});
