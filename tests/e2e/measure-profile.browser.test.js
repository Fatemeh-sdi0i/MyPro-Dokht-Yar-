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

// بخش اندازه‌ها در فرم سفارش بسته است؛ اگر بسته باشد باز می‌شود
async function ensureMeasurePanel(page) {
  if (await page.locator("#orderMeasurePanel").isHidden() && await page.locator("#orderMeasureOpen").isVisible()) {
    await page.click("#orderMeasureOpen");
    await page.waitForSelector("#orderMeasurePanel:not([hidden])");
  }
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
  // توضیح‌های قبلی (داده‌ی ذخیره‌شده) بدون نمایش در UI باید پس از ذخیره حفظ شوند
  await page.evaluate(() => { const c = state.customers.find((x) => x.name === "اندازه-الف تست"); c.measureNotes = { bust: "دور سینه از برجسته‌ترین قسمت سینه", arm: "از شانه تا آرنج" }; return persist(); });
  await openProfileEditor(page, "اندازه-الف تست");
  assert.equal(await page.locator("#customerMeasureEditor .m-row").count(), 9, "نه اندازه‌ی پیش‌فرض");
  assert.equal(await page.inputValue("#customerMeasuresForm [name=m_sleeve]"), "", "خالی یعنی ثبت‌نشده، بدون عدد فرضی");
  assert.equal(await page.locator("#customerMeasureEditor input[name=n_bust]").isVisible(), false, "فیلد توضیح دیده نمی‌شود");
  assert.doesNotMatch(await page.textContent("#customerMeasureEditor"), /توضیح اندازه‌گیری/, "عنوان توضیح نشان داده نمی‌شود");
  await page.fill("#customerMeasuresForm [name=m_bust]", "۹۰");
  await saveProfileEditor(page);

  const c = await customerOf(page, "اندازه-الف تست");
  assert.deepEqual(c.measures, { bust: 90 }, "فقط عدد واردشده ذخیره شده");
  assert.deepEqual(c.measureNotes, { bust: "دور سینه از برجسته‌ترین قسمت سینه", arm: "از شانه تا آرنج" }, "توضیح‌های قبلی حذف نشده‌اند");
  assert.match(await page.textContent("#customerDetail"), /۱ اندازه ثبت شده/, "کارت خلاصه‌ی اندازه‌ها نشان داده می‌شود");
  assert.equal(pageErrors.length, 0, pageErrors.join(" | "));
});

test("اندازه‌ی سفارشی در پروفایل: افزودن، ویرایش، حذف؛ و خطای ردیف ناقص", async () => {
  const page = await openApp();
  await createCustomerWithOrder(page, "سفارشی-ب تست");
  await openProfileEditor(page, "سفارشی-ب تست");
  const id = await addCustomRow(page, "#customerMeasureEditor");
  await page.fill(`#customerMeasuresForm [name=cn_${id}]`, "قد فاق");
  await page.fill(`#customerMeasuresForm [name=cv_${id}]`, "۲۵");
  await saveProfileEditor(page);
  let c = await customerOf(page, "سفارشی-ب تست");
  assert.deepEqual(c.customMeasures, [{ id, name: "قد فاق", value: 25, unit: "cm", note: "" }]);

  // توضیح ذخیره‌شده‌ی اندازه‌ی سفارشی (بدون نمایش در UI) پس از ویرایش حفظ می‌شود
  // واحد قدیمی (اینچ) بدون انتخاب‌گر در UI حفظ می‌شود؛ فقط مقدار تغییر می‌کند
  await page.evaluate(() => { const x = state.customers.find((m) => m.name === "سفارشی-ب تست"); x.customMeasures[0].note = "از کمر تا روی باسن"; x.customMeasures[0].unit = "inch"; return persist(); });
  await openProfileEditor(page, "سفارشی-ب تست");
  assert.equal(await page.locator(`#customerMeasuresForm [name=cnote_${id}]`).isVisible(), false, "فیلد توضیح دیده نمی‌شود");
  assert.equal(await page.locator("#customerMeasureEditor select").count(), 0, "انتخاب واحد در UI نیست");
  await page.fill(`#customerMeasuresForm [name=cv_${id}]`, "۲۶");
  await saveProfileEditor(page);
  c = await customerOf(page, "سفارشی-ب تست");
  assert.deepEqual(c.customMeasures.map((m) => [m.value, m.unit, m.note]), [[26, "inch", "از کمر تا روی باسن"]], "مقدار ذخیره شد؛ واحد قدیمی و توضیح ماندند");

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
  await ensureMeasurePanel(page);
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
  // توضیح قبلی سفارش (داده‌ی ذخیره‌شده، بدون نمایش در UI)
  await page.evaluate((id) => { const o = state.orders.find((x) => x.id === id); o.measureNotes = { hip: "از برجستگی باسن" }; return persist(); }, order.id);
  await page.evaluate((id) => { go("orders"); openOrderEdit(state.orders.find((o) => o.id === id)); }, order.id);
  await page.waitForSelector("#orderForm.show");
  await ensureMeasurePanel(page);
  await page.fill("#orderForm [name=m_hip]", "۱۰۰");
  const cid = await addCustomRow(page, "#orderMeasureInputs");
  await page.fill(`#orderForm [name=cn_${cid}]`, "فاصله سینه");
  await page.fill(`#orderForm [name=cv_${cid}]`, "۱۸");
  await page.click("#orderForm button[type=submit]");
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
  const saved = (await ordersOf(page, "ویرایش-د تست"))[0];
  assert.deepEqual(saved.measures, { hip: 100 });
  assert.deepEqual(saved.measureNotes, { hip: "از برجستگی باسن" }, "توضیح قبلی سفارش حفظ شده");
  assert.equal(saved.customMeasures[0].name, "فاصله سینه");
  await page.evaluate((id) => openOrderDetail(id), order.id);
  await page.waitForSelector("#odTitle");
  const card = await page.textContent(".od-measures");
  assert.match(card, /فاصله سینه/, "کارت سفارش اندازه‌ی سفارشی را نشان می‌دهد");
  assert.doesNotMatch(card, /از برجستگی باسن/, "کارت سفارش توضیح را نشان نمی‌دهد");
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
  await ensureMeasurePanel(page);
  const a = await addCustomRow(page, "#orderMeasureInputs");
  await page.fill(`#orderForm [name=cn_${a}]`, "دور کمر");
  await page.fill(`#orderForm [name=cv_${a}]`, "70");
  await page.click("#orderForm button[type=submit]");
  await page.waitForSelector(`#orderForm [data-err-for="cn_${a}"]:not(:empty)`, { timeout: 5000 });
  assert.match(await page.textContent(`#orderForm [data-err-for="cn_${a}"]`), /پیش‌فرض/);
  assert.equal(await page.evaluate(() => state.customers.some((c) => c.name === "خطا-ه تست")), false, "مشتری ثبت نشد");
  assert.equal(pageErrors.length, 0, pageErrors.join(" | "));
});

test("کارت اندازه‌ها در اطلاعات مشتری: خلاصه نشان داده می‌شود، فرم همیشه باز نیست و با کلیک پنل باز می‌شود", async () => {
  const page = await openApp();
  await createCustomerWithOrder(page, "کارت-و تست");
  await page.evaluate(() => { go("customers"); showCustomer(state.customers.findIndex((c) => c.name === "کارت-و تست")); });
  assert.match(await page.textContent("#customerDetail"), /اندازه‌ها/);
  assert.match(await page.textContent("#customerDetail"), /اندازه‌ای ثبت نشده/, "خلاصه برای مشتری بدون اندازه");
  assert.equal(await page.locator("#customerDetail input").count(), 0, "فرم اندازه‌ها در اطلاعات مشتری باز نیست");

  await page.click("[data-edit-measures]");
  await page.waitForSelector("#customerMeasuresForm.show");
  await page.fill("#customerMeasuresForm [name=m_bust]", "۸۵");
  const id = await addCustomRow(page, "#customerMeasureEditor");
  await page.fill(`#customerMeasuresForm [name=cn_${id}]`, "قد فاق");
  await page.fill(`#customerMeasuresForm [name=cv_${id}]`, "۲۰");
  await saveProfileEditor(page);
  let detail = await page.textContent("#customerDetail");
  assert.match(detail, /۲ اندازه ثبت شده/);
  assert.match(detail, /دورسینه، قد فاق/, "نام اندازه‌های ثبت‌شده در کارت دیده می‌شود");
  assert.equal(await page.locator("#customerDetail input").count(), 0);

  await page.click("[data-edit-measures]");
  await page.waitForSelector("#customerMeasuresForm.show");
  assert.equal(await page.inputValue("#customerMeasuresForm [name=m_bust]"), "۸۵", "مقادیر قبلی در پنل هستند");
  await page.fill("#customerMeasuresForm [name=m_bust]", "۸۶");
  await page.click(`#customerMeasuresForm [data-m-remove="${id}"]`);
  await page.waitForFunction((x) => !document.querySelector(`#customerMeasureEditor [data-custom="${x}"]`), id, { timeout: 5000 });
  await page.fill("#customerMeasuresForm [name=m_bust]", "");
  await saveProfileEditor(page);
  detail = await page.textContent("#customerDetail");
  assert.match(detail, /اندازه‌ای ثبت نشده/, "پس از پاک‌کردن همه، خلاصه به حالت خالی برمی‌گردد");
  assert.equal(await page.evaluate(() => state.customers.find((c) => c.name === "کارت-و تست").measures), undefined);
  assert.equal(pageErrors.length, 0, pageErrors.join(" | "));
});

test("فرم سفارش: بخش اندازه‌ها بسته است؛ با انتخاب مشتری دارای پروفایل خلاصه نشان داده می‌شود و کلیک، اندازه‌ها را باز می‌کند", async () => {
  const page = await openApp();
  await createCustomerWithOrder(page, "پنل-ز تست");
  await openProfileEditor(page, "پنل-ز تست");
  await page.fill("#customerMeasuresForm [name=m_bust]", "۹۰");
  await saveProfileEditor(page);

  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  assert.equal(await page.isHidden("#orderMeasurePanel"), true, "پنل اندازه‌ها در ابتدا بسته است");
  assert.equal(await page.getAttribute("#orderMeasureOpen", "aria-expanded"), "false");
  assert.equal(await page.isVisible("#orderMeasureOpen"), true, "کارت اندازه‌ها دیده می‌شود");

  await page.fill("#orderForm [name=customer]", "پنل-ز تست");
  await page.waitForFunction(() => !document.getElementById("orderCustomerInfo").hidden);
  assert.match(await page.textContent("#orderMeasureSummary"), /۱ اندازه ثبت شده/, "خلاصه‌ی پروفایل بعد از انتخاب مشتری");
  assert.equal(await page.isHidden("#orderMeasurePanel"), true, "انتخاب مشتری پنل را خودکار باز نمی‌کند");

  await page.click("#orderMeasureOpen");
  await page.waitForSelector("#orderMeasurePanel:not([hidden])");
  assert.equal(await page.getAttribute("#orderMeasureOpen", "aria-expanded"), "true");
  assert.equal(await page.inputValue("#orderForm [name=m_bust]"), "۹۰", "اندازه‌ی پروفایل در پنل است");
  await page.click("#orderMeasureOpen");
  await page.waitForFunction(() => document.getElementById("orderMeasurePanel").hidden, null, { timeout: 5000 });
  assert.equal(await page.isHidden("#orderMeasurePanel"), true, "کلیک دوباره پنل را می‌بندد");
  assert.equal(pageErrors.length, 0, pageErrors.join(" | "));
});

test("مشتری بدون اندازه: در سفارش جدید می‌توان اندازه ثبت کرد و سفارش با همان اندازه‌ها ذخیره می‌شود", async () => {
  const page = await openApp();
  await createCustomerWithOrder(page, "بی‌اندازه-ح تست");
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.fill("#orderForm [name=customer]", "بی‌اندازه-ح تست");
  await page.waitForFunction(() => !document.getElementById("orderCustomerInfo").hidden);
  assert.match(await page.textContent("#orderMeasureSummary"), /اندازه‌ای ثبت نشده/);
  await page.click("#orderMeasureOpen");
  await page.waitForSelector("#orderMeasurePanel:not([hidden])");
  await page.fill("#orderForm [name=m_hip]", "۹۹");
  assert.match(await page.textContent("#orderMeasureSummary"), /۱ اندازه ثبت شده/, "خلاصه با تایپ به‌روز می‌شود");
  await page.fill("#orderForm [name=description]", "دوخت دامن");
  await page.fill("#orderForm [name=price]", "900000");
  await page.click("#orderForm button[type=submit]");
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
  const o = (await ordersOf(page, "بی‌اندازه-ح تست")).find((x) => x.desc === "دوخت دامن");
  assert.deepEqual(o.measures, { hip: 99 });
  assert.equal(await page.evaluate(() => state.customers.find((c) => c.name === "بی‌اندازه-ح تست").measures), undefined, "پروفایل دست نخورد");
  assert.equal(pageErrors.length, 0, pageErrors.join(" | "));
});

test("ویرایش سفارش: اندازه‌های همان سفارش نشان داده می‌شوند و تغییر پروفایل روی آن اثر نمی‌گذارد", async () => {
  const page = await openApp();
  await createCustomerWithOrder(page, "ط-پروفایل تست");
  const order = (await ordersOf(page, "ط-پروفایل تست"))[0];
  await page.evaluate((id) => { go("orders"); openOrderEdit(state.orders.find((o) => o.id === id)); }, order.id);
  await page.waitForSelector("#orderForm.show");
  await page.click("#orderMeasureOpen");
  await page.waitForSelector("#orderMeasurePanel:not([hidden])");
  await page.fill("#orderForm [name=m_bust]", "۸۰");
  await page.click("#orderForm button[type=submit]");
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });

  await openProfileEditor(page, "ط-پروفایل تست");
  await page.fill("#customerMeasuresForm [name=m_bust]", "۹۵");
  await saveProfileEditor(page);

  await page.evaluate((id) => { go("orders"); openOrderEdit(state.orders.find((o) => o.id === id)); }, order.id);
  await page.waitForSelector("#orderForm.show");
  assert.match(await page.textContent("#orderMeasureSummary"), /۱ اندازه ثبت شده/);
  await page.click("#orderMeasureOpen");
  await page.waitForSelector("#orderMeasurePanel:not([hidden])");
  assert.equal(await page.inputValue("#orderForm [name=m_bust]"), "۸۰", "اندازه‌ی سفارش، نه پروفایل");
  await page.click("#orderForm [data-close]");
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
  assert.deepEqual((await ordersOf(page, "ط-پروفایل تست"))[0].measures, { bust: 80 }, "سفارش قبلی دست نخورده ماند");
  assert.equal(pageErrors.length, 0, pageErrors.join(" | "));
});
