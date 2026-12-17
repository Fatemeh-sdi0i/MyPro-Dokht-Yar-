// تست مرورگری: همکاران و دستمزد (حالت محلی). داده‌ی نمونه است.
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

const closed = (page, id) => page.waitForFunction((i) => !document.getElementById(i).classList.contains("show"), id, { timeout: 15000 });

async function createOrder(page, { customer, desc = "دوخت", price = "1000000" }) {
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.fill('#orderForm [name=customer]', customer);
  await page.fill('#orderForm [name=description]', desc);
  await page.fill('#orderForm [name=price]', price);
  await page.click('#orderForm button[type=submit]');
  await closed(page, "orderForm");
}

async function addStaff(page, { name, role = "", phone = "" }) {
  await page.evaluate(() => go("coworkers"));
  await page.click("#addStaffBtn");
  await page.waitForSelector("#staffForm.show");
  await page.fill('#staffForm [name=name]', name);
  if (role) await page.fill('#staffForm [name=role]', role);
  if (phone) await page.fill('#staffForm [name=phone]', phone);
  await page.click('#staffForm button[type=submit]');
  await closed(page, "staffForm");
}

const orderOf = (page, customer) => page.evaluate((c) => {
  const o = state.orders.find((x) => x.customer === c);
  return o ? JSON.parse(JSON.stringify(o)) : null;
}, customer);
const staffOf = (page, name) => page.evaluate((n) => {
  const s = state.staff.find((x) => x.name === n);
  return s ? JSON.parse(JSON.stringify(s)) : null;
}, name);
const staffIdOf = (page, name) => page.evaluate((n) => String(state.staff.find((x) => x.name === n).id), name);
const totalsOf = (page, name) => page.evaluate((n) => StaffWages.totals(state.staff.find((x) => x.name === n), state.orders), name);

async function openOrderFor(page, customer) {
  const o = await orderOf(page, customer);
  await page.evaluate((id) => openOrderDetail(id), o.id);
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail", null, { timeout: 15000 });
  return o;
}

async function openStaffPage(page, name) {
  const s = await staffOf(page, name);
  await page.evaluate((id) => openStaffDetail(id), s.id);
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "staffDetail", null, { timeout: 15000 });
}

async function assign(page, customer, staffName, wage) {
  await openOrderFor(page, customer);
  await page.click("[data-as-add]");
  await page.waitForSelector("#assignForm.show");
  await page.selectOption('#assignForm [name=staffId]', await staffIdOf(page, staffName));
  if (wage !== undefined) await page.fill('#assignForm [name=wage]', wage);
  await page.click('#assignForm button[type=submit]');
  await closed(page, "assignForm");
}

async function recordWage(page, { amount, date, note = "" }) {
  await page.click("[data-sd-pay]");
  await page.waitForSelector("#wagePayForm.show");
  if (amount !== undefined) await page.fill('#wagePayForm [name=amount]', amount);
  if (date !== undefined) await page.fill('#wagePayForm [name=date]', date);
  if (note) await page.fill('#wagePayForm [name=note]', note);
  await page.click('#wagePayForm button[type=submit]');
}

const fieldErr = (page, form, name) => page.textContent(`#${form} [data-err-for="${name}"]`);

test("همکار با نام و شماره تماس ثبت و ویرایش می‌شود؛ شماره‌ی نامعتبر رد می‌شود", async () => {
  const page = await openApp();
  await addStaff(page, { name: "خیاط-الف", role: "خیاط", phone: "09123456789" });
  let s = await staffOf(page, "خیاط-الف");
  assert.equal(s.phone, "۰۹۱۲۳۴۵۶۷۸۹");
  assert.equal(s.active, true);

  await page.evaluate(() => go("coworkers"));
  await page.click("#addStaffBtn");
  await page.waitForSelector("#staffForm.show");
  await page.fill('#staffForm [name=name]', "خیاط-ب");
  await page.fill('#staffForm [name=phone]', "0912");
  await page.click('#staffForm button[type=submit]');
  assert.ok(await page.evaluate(() => document.getElementById("staffForm").classList.contains("show")), "فرم با شماره‌ی نامعتبر بسته نمی‌شود");
  await page.evaluate(() => closeModal());
  assert.equal(await staffOf(page, "خیاط-ب"), null);

  await page.evaluate(() => go("coworkers"));
  await page.click('#staffBody tr:has-text("خیاط-الف") [data-edit-staff]');
  await page.waitForSelector("#staffForm.show");
  assert.equal(await page.inputValue('#staffForm [name=name]'), "خیاط-الف");
  await page.fill('#staffForm [name=name]', "خیاط-الف ویرایش‌شده");
  await page.click('#staffForm button[type=submit]');
  await closed(page, "staffForm");
  s = await staffOf(page, "خیاط-الف ویرایش‌شده");
  assert.ok(s, "نام ویرایش‌شده ذخیره شده است");
  assert.equal(s.phone, "۰۹۱۲۳۴۵۶۷۸۹", "شماره‌ی قبلی حفظ شده است");
  assert.deepEqual(pageErrors, []);
});

test("تخصیص سفارش، تغییر دستمزد و حذف تخصیص، مجموع‌ها را درست به‌روز می‌کنند", async () => {
  const page = await openApp();
  await addStaff(page, { name: "کار-الف" });
  await createOrder(page, { customer: "مشتری-۱", price: "1000000" });
  await createOrder(page, { customer: "مشتری-۲", price: "800000" });

  await assign(page, "مشتری-۱", "کار-الف", "300000");
  await assign(page, "مشتری-۲", "کار-الف", "");
  let t = await totalsOf(page, "کار-الف");
  assert.deepEqual({ orders: t.orders, agreed: t.agreed, unset: t.unset, paid: t.paid, remaining: t.remaining },
    { orders: 2, agreed: 300000, unset: 1, paid: 0, remaining: 300000 });

  // تکرار همان همکار روی همان سفارش پذیرفته نیست
  await openOrderFor(page, "مشتری-۱");
  await page.click("[data-as-add]");
  await page.waitForSelector("#assignForm.show");
  const offered = await page.$$eval('#assignForm select[name=staffId] option', (opts) => opts.map((o) => o.textContent));
  assert.ok(!offered.includes("کار-الف"), "همکار تخصیص‌یافته دوباره پیشنهاد نمی‌شود");
  await page.evaluate(() => closeModal());

  // تغییر دستمزد یک تخصیص
  await openOrderFor(page, "مشتری-۱");
  await page.click("[data-as-edit]");
  await page.waitForSelector("#assignForm.show");
  await page.fill('#assignForm [name=wage]', "۵۰۰۰۰۰");
  await page.click('#assignForm button[type=submit]');
  await closed(page, "assignForm");
  t = await totalsOf(page, "کار-الف");
  assert.equal(t.agreed, 500000);

  // دستمزد مشتری و دستمزد همکار جدا هستند: پرداخت مشتری تغییری در دستمزد ایجاد نمی‌کند
  const o1 = await orderOf(page, "مشتری-۱");
  assert.equal(o1.price, 1000000);
  assert.equal(o1.assignments[0].wage, 500000);

  // تغییر همکار: حذف تخصیص از سفارش دوم
  await openOrderFor(page, "مشتری-۲");
  await page.click("[data-as-remove]");
  await page.waitForFunction(() => state.orders.find((x) => x.customer === "مشتری-۲").assignments.length === 0);
  t = await totalsOf(page, "کار-الف");
  assert.deepEqual({ orders: t.orders, agreed: t.agreed, unset: t.unset }, { orders: 1, agreed: 500000, unset: 0 });

  // فهرست سفارش‌های همکار در صفحه‌ی جزئیات همان را نشان می‌دهد
  await openStaffPage(page, "کار-الف");
  const text = await page.textContent("#staffDetailBody");
  assert.match(text, /مشتری-۱/);
  assert.doesNotMatch(text, /مشتری-۲/);
  assert.deepEqual(pageErrors, []);
});

test("پرداخت دستمزد: سقف مانده، ثبت با تاریخ و یادداشت، و سابقه‌ی پرداخت", async () => {
  const page = await openApp();
  await addStaff(page, { name: "کار-ب" });
  await createOrder(page, { customer: "مشتری-۳", price: "1000000" });
  await assign(page, "مشتری-۳", "کار-ب", "400000");
  await openStaffPage(page, "کار-ب");

  await recordWage(page, { amount: "500000" });
  assert.match(await fieldErr(page, "wagePayForm", "amount"), /بیشتر از دستمزد باقی‌مانده/);
  assert.ok(await page.evaluate(() => document.getElementById("wagePayForm").classList.contains("show")));

  await page.fill('#wagePayForm [name=amount]', "150000");
  await page.fill('#wagePayForm [name=note]', "بخش اول");
  await page.click('#wagePayForm button[type=submit]');
  await closed(page, "wagePayForm");

  const s = await staffOf(page, "کار-ب");
  assert.equal(s.wagePayments.length, 1);
  assert.equal(s.wagePayments[0].amount, 150000);
  assert.equal(s.wagePayments[0].note, "بخش اول");
  assert.match(s.wagePayments[0].date, /^[۰-۹]{4}\/[۰-۹]{2}\/[۰-۹]{2}$/);
  const t = await totalsOf(page, "کار-ب");
  assert.deepEqual({ agreed: t.agreed, paid: t.paid, remaining: t.remaining }, { agreed: 400000, paid: 150000, remaining: 250000 });

  const text = await page.textContent("#staffDetailBody");
  assert.match(text, /بخش اول/);
  assert.match(text, /۱۵۰,۰۰۰ تومان/);

  // پرداخت مشتری روی سفارش، دستمزد همکار را تغییر نمی‌دهد
  const o = await orderOf(page, "مشتری-۳");
  assert.equal(o.payments, undefined);
  assert.deepEqual(pageErrors, []);
});

test("کاهش دستمزد یا حذف تخصیص که پرداخت‌ها را بیشتر از توافق کند رد می‌شود", async () => {
  const page = await openApp();
  await addStaff(page, { name: "کار-ج" });
  await createOrder(page, { customer: "مشتری-۴", price: "1000000" });
  await assign(page, "مشتری-۴", "کار-ج", "400000");
  await openStaffPage(page, "کار-ج");
  await recordWage(page, { amount: "300000" });
  await closed(page, "wagePayForm");

  await openOrderFor(page, "مشتری-۴");
  await page.click("[data-as-edit]");
  await page.waitForSelector("#assignForm.show");
  await page.fill('#assignForm [name=wage]', "200000");
  await page.click('#assignForm button[type=submit]');
  assert.match(await fieldErr(page, "assignForm", "wage"), /از دستمزد توافق‌شده .* بیشتر شود/);
  await page.evaluate(() => closeModal());
  assert.equal((await orderOf(page, "مشتری-۴")).assignments[0].wage, 400000, "دستمزد تغییری نکرده است");

  await openOrderFor(page, "مشتری-۴");
  await page.click("[data-as-remove]");
  await page.waitForTimeout(200);
  assert.equal((await orderOf(page, "مشتری-۴")).assignments.length, 1, "تخصیص حذف نشده است");
  assert.deepEqual(pageErrors, []);
});

test("غیرفعال‌کردن همکار سوابق را نگه می‌دارد؛ حذف همکار دارای سابقه ممکن نیست", async () => {
  const page = await openApp();
  await addStaff(page, { name: "کار-د" });
  await addStaff(page, { name: "کار-خالی" });
  await createOrder(page, { customer: "مشتری-۵", price: "1000000" });
  await assign(page, "مشتری-۵", "کار-د", "250000");
  await openStaffPage(page, "کار-د");
  await recordWage(page, { amount: "100000", date: undefined, note: "پیش‌پرداخت" });
  await closed(page, "wagePayForm");

  await page.click("[data-sd-toggle]");
  await page.waitForFunction(() => state.staff.find((x) => x.name === "کار-د").active === false);
  const s = await staffOf(page, "کار-د");
  assert.equal(s.active, false);
  assert.equal(s.wagePayments.length, 1, "سابقه‌ی پرداخت حفظ شده");
  const t = await totalsOf(page, "کار-د");
  assert.deepEqual({ agreed: t.agreed, paid: t.paid, remaining: t.remaining }, { agreed: 250000, paid: 100000, remaining: 150000 });
  assert.match(await page.textContent("#staffDetailBody"), /پیش‌پرداخت/);

  // همکار غیرفعال در فهرست تخصیص سفارش جدید نیست
  await createOrder(page, { customer: "مشتری-۶", price: "500000" });
  await openOrderFor(page, "مشتری-۶");
  await page.click("[data-as-add]");
  await page.waitForSelector("#assignForm.show");
  const names = await page.$$eval('#assignForm select[name=staffId] option', (opts) => opts.map((o) => o.textContent));
  assert.ok(!names.includes("کار-د"));
  await page.evaluate(() => closeModal());

  // حذف همکار با سابقه رد می‌شود و داده‌ها دست نمی‌خورند
  await page.evaluate(() => go("coworkers"));
  await page.evaluate(() => deleteStaffRecord(state.staff.find((x) => x.name === "کار-د").id));
  await page.waitForTimeout(200);
  assert.equal((await staffOf(page, "کار-د")).deletedAt, undefined);
  assert.equal((await staffOf(page, "کار-د")).wagePayments.length, 1);

  // همکار بدون سابقه حذف (نرم) می‌شود
  await page.evaluate(() => deleteStaffRecord(state.staff.find((x) => x.name === "کار-خالی").id));
  await page.waitForFunction(() => !!state.staff.find((x) => x.name === "کار-خالی").deletedAt);
  assert.deepEqual(pageErrors, []);
});

test("تخصیص و پرداخت دستمزد پس از بارگذاری مجدد (در صورت ماندگاری)", async () => {
  const page = await openApp();
  await addStaff(page, { name: "کار-ماندگار" });
  await createOrder(page, { customer: "مشتری-ماندگار", price: "900000" });
  await assign(page, "مشتری-ماندگار", "کار-ماندگار", "320000");
  await openStaffPage(page, "کار-ماندگار");
  await recordWage(page, { amount: "120000", note: "ماندگار" });
  await closed(page, "wagePayForm");

  await page.reload();
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  await page.waitForFunction(() => LocalStore.isReady(), null, { timeout: 15000 });
  const persistent = await page.evaluate(() => LocalStore.getStatus().persistent === true);
  if (!persistent) {
    assertFallbackAllowed("cryptoKeyIdb", "دستمزد و تخصیص بعد از بارگذاری مجدد");
    return;
  }
  const t = await totalsOf(page, "کار-ماندگار");
  assert.deepEqual({ agreed: t.agreed, paid: t.paid }, { agreed: 320000, paid: 120000 });
  const s = await staffOf(page, "کار-ماندگار");
  assert.equal(s.wagePayments[0].note, "ماندگار");
});

test("صفحه‌ی همکار در گوشی بدون سرریز افقی نمایش داده می‌شود", async () => {
  const page = await openApp({ width: 390, height: 844 });
  await addStaff(page, { name: "کار-گوشی" });
  await createOrder(page, { customer: "مشتری-گوشی", price: "400000" });
  await assign(page, "مشتری-گوشی", "کار-گوشی", "400000");
  await openStaffPage(page, "کار-گوشی");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  assert.equal(overflow, false);
  assert.deepEqual(pageErrors, []);
});
