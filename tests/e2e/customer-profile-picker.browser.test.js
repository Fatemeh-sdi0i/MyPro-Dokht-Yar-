// تست مرورگری: پروفایل اندازه‌ی مشتری و انتخاب مشتری موجود در ثبت سفارش (حالت محلی). داده‌ی نمونه است.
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

const liveCount = (page, name) => page.evaluate((n) => state.customers.filter((c) => !c.deletedAt && c.name === n).length, name);

async function submitOrderForm(page, { customer, desc = "دوخت مانتو", price = "1000000" }) {
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.fill("#orderForm [name=customer]", customer);
  await page.fill("#orderForm [name=description]", desc);
  await page.fill("#orderForm [name=price]", price);
  await page.click("#orderForm button[type=submit]");
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
}

async function editProfile(page, customerName, values) {
  await page.evaluate((n) => { go("customers"); showCustomer(state.customers.findIndex((c) => c.name === n)); }, customerName);
  await page.click("[data-edit-measures]");
  await page.waitForSelector("#customerMeasuresForm.show");
  for (const [field, v] of Object.entries(values)) await page.fill(`#customerMeasuresForm [name=${field}]`, v);
  await page.click("#customerMeasuresForm button[type=submit]");
  await page.waitForFunction(() => !document.getElementById("customerMeasuresForm").classList.contains("show"), null, { timeout: 15000 });
}

test("پروفایل اندازه‌ی مشتری ذخیره و ویرایش می‌شود و اندازه‌ی سفارش قبلی را تغییر نمی‌دهد", async () => {
  const page = await openApp();
  await submitOrderForm(page, { customer: "مریم احمدی تست" });
  await editProfile(page, "مریم احمدی تست", { m_bust: "۹۰", m_waist: "۷۰" });

  let profile = await page.evaluate(() => state.customers.find((c) => c.name === "مریم احمدی تست").measures);
  assert.deepEqual(profile, { bust: 90, waist: 70 });
  assert.match(await page.textContent("#customerDetail"), /۲ اندازه ثبت شده/, "کارت خلاصه‌ی اندازه‌ها نشان داده می‌شود");
  assert.equal(await page.locator("#customerDetail input").count(), 0, "فرم اندازه‌ها در اطلاعات مشتری همیشه باز نیست");

  // سفارش قبلی: اندازه‌ی ثبت‌شده‌ی خودش را دارد (با پروفایل جدید تغییر نمی‌کند)
  await submitOrderForm(page, { customer: "مریم احمدی تست", desc: "دوخت شلوار" });
  const ordersBefore = await page.evaluate(() => state.orders.filter((o) => o.customer === "مریم احمدی تست").map((o) => ({ id: o.id, measures: o.measures ?? null })));
  assert.equal(ordersBefore.length, 2);
  assert.equal(ordersBefore[1].measures, null, "سفارش بدون اندازه‌ی ورودی نباید اندازه بگیرد");

  await editProfile(page, "مریم احمدی تست", { m_bust: "۹۵" });
  profile = await page.evaluate(() => state.customers.find((c) => c.name === "مریم احمدی تست").measures);
  assert.deepEqual(profile, { bust: 95, waist: 70 }, "فرم ویرایش با مقادیر قبلی پر است؛ فقط دورسینه عوض شد");
  const after1 = await page.evaluate(() => state.orders.filter((o) => o.customer === "مریم احمدی تست").map((o) => ({ id: o.id, measures: o.measures ?? null })));
  assert.deepEqual(after1, ordersBefore, "اندازه‌های سفارش‌ها دست‌نخورده‌اند");
  assert.ok(pageErrors.length === 0, "هیچ خطای صفحه‌ای نیست: " + pageErrors.join(" | "));
});

test("سفارش جدید با نام متفاوت از نظر فاصله و حروف عربی به همان مشتری وصل می‌شود و اندازه‌ها از پروفایل پر می‌شوند", async () => {
  const page = await openApp();
  await submitOrderForm(page, { customer: "کیمیا رضایی تست" });
  await editProfile(page, "کیمیا رضایی تست", { m_bust: "۸۸", m_hip: "۹۴", m_length: "۱۰۹" });
  const id = await page.evaluate(() => state.customers.find((c) => c.name === "کیمیا رضایی تست").id);

  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.fill("#orderForm [name=customer]", "  كيميا   رضايي تست ");
  await page.waitForFunction(() => !document.getElementById("orderCustomerInfo").hidden);
  assert.match(await page.textContent("#orderCustomerInfo"), /مشتری موجود: کیمیا رضایی تست/);
  assert.equal(await page.inputValue('#orderForm [name=customerId]'), id, "مشتری موجود انتخاب شده است");
  assert.equal(await page.inputValue('#orderForm [name=m_bust]'), "۸۸", "اندازه‌ها از پروفایل پر شده‌اند");
  assert.equal(await page.inputValue('#orderForm [name=m_waist]'), "", "اندازه‌ی خالی در پروفایل خالی می‌ماند");

  await page.fill("#orderForm [name=description]", "دوخت کت");
  await page.fill("#orderForm [name=price]", "2000000");
  await page.click("#orderForm button[type=submit]");
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });

  const res = await page.evaluate(() => {
    const cs = state.customers.filter((c) => !c.deletedAt && c.name === "کیمیا رضایی تست");
    const o = state.orders.find((x) => x.desc === "دوخت کت");
    return { customers: cs.length, customerId: o.customerId, orderCustomer: o.customer, measures: o.measures };
  });
  assert.equal(res.customers, 1, "مشتری تکراری ساخته نشد");
  assert.equal(res.customerId, id, "سفارش به شناسه‌ی مشتری موجود وصل شد");
  assert.equal(res.orderCustomer, "کیمیا رضایی تست");
  assert.deepEqual(res.measures, { bust: 88, hip: 94, length: 109 }, "اندازه‌ها روی خود سفارش ذخیره شدند");
  assert.equal(pageErrors.length, 0, pageErrors.join(" | "));
});

test("ثبت مشتری جدید با همان نام (با تفاوت فاصله یا حروف عربی) مشتری تکراری نمی‌سازد؛ مشتری تازه همچنان ممکن است", async () => {
  const page = await openApp();
  await submitOrderForm(page, { customer: "نیلوفر صادقی تست" });
  const before = await page.evaluate(() => state.customers.length);

  await page.evaluate(() => go("customers"));
  await page.click("#addCustomerBtn");
  await page.waitForSelector("#customerForm.show");
  await page.fill("#customerForm [name=name]", "نیلوفر   صادقی تست");
  await page.fill("#customerForm [name=phone]", "09121234567");
  await page.click("#customerForm button[type=submit]");
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("همین نام"), null, { timeout: 15000 });
  assert.equal(await page.evaluate(() => state.customers.length), before, "مشتری تکراری ثبت نشد");

  await page.fill("#customerForm [name=name]", "نازنین رستمی");
  await page.click("#customerForm button[type=submit]");
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("مشتری جدید اضافه شد"), null, { timeout: 15000 });
  assert.equal(await page.evaluate(() => state.customers.length), before + 1, "مشتری تازه ثبت شد");
  assert.equal(pageErrors.length, 0, pageErrors.join(" | "));
});

test("اندازه‌ی پروفایل پیش از ثبت، خالی‌کردن همه‌ی فیلدها پروفایل را پاک می‌کند و سفارش‌ها را دست نمی‌زند", async () => {
  const page = await openApp();
  await submitOrderForm(page, { customer: "سارا محمدی تست" });
  await editProfile(page, "سارا محمدی تست", { m_length: "۱۱۰" });
  await submitOrderForm(page, { customer: "سارا محمدی تست", desc: "تعمیر زیپ" });
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.fill("#orderForm [name=customer]", "سارا محمدی تست");
  await page.waitForFunction(() => !document.getElementById("orderCustomerInfo").hidden);
  assert.equal(await page.inputValue("#orderForm [name=m_length]"), "۱۱۰", "قد لباس از پروفایل آمده");
  await page.click("#orderForm [data-close]");
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });

  await editProfile(page, "سارا محمدی تست", { m_length: "" });
  const profile = await page.evaluate(() => state.customers.find((c) => c.name === "سارا محمدی تست").measures);
  assert.equal(profile, undefined, "پروفایل خالی شد");
  assert.equal(await page.evaluate(() => state.orders.filter((o) => o.customer === "سارا محمدی تست" && !o.deletedAt).length), 2);
  assert.equal(pageErrors.length, 0, pageErrors.join(" | "));
});

test("اندازه‌ی نامعتبر در پروفایل ذخیره نمی‌شود و خطا زیر فیلد نشان داده می‌شود", async () => {
  const page = await openApp();
  await submitOrderForm(page, { customer: "پریسا امینی تست" });
  await page.evaluate(() => { go("customers"); showCustomer(state.customers.findIndex((c) => c.name === "پریسا امینی تست")); });
  await page.click("[data-edit-measures]");
  await page.waitForSelector("#customerMeasuresForm.show");
  await page.fill("#customerMeasuresForm [name=m_bust]", "abc");
  await page.click("#customerMeasuresForm button[type=submit]");
  await page.waitForTimeout(200);
  assert.ok(await page.evaluate(() => document.getElementById("customerMeasuresForm").classList.contains("show")), "فرم باز می‌ماند");
  assert.match(await page.textContent('#customerMeasuresForm [data-err-for="m_bust"]'), /فقط عدد/);
  assert.equal(await page.evaluate(() => state.customers.find((c) => c.name === "پریسا امینی تست").measures), undefined);
  assert.equal(pageErrors.length, 0, pageErrors.join(" | "));
});
