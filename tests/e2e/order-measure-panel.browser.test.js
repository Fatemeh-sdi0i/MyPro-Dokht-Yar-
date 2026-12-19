// تست مرورگری: بخش اندازه‌ها در فرم ثبت سفارش باید واقعاً باز و قابل ورود باشد (نه فقط ویژگی hidden).
// هر بار با نمایش واقعی (ابعاد و قابل‌مشاهده بودن) بررسی می‌شود. داده‌ی نمونه است؛ حالت محلی.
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

// وضعیت واقعی بخش: آیا پنل دیده می‌شود، ارتفاع دارد، و اولین ورودی قابل مشاهده و قابل نوشتن است؟
const panelState = (page) => page.evaluate(() => {
  const panel = document.getElementById("orderMeasurePanel");
  const btn = document.getElementById("orderMeasureOpen");
  const visibleInputs = [...document.querySelectorAll("#orderMeasureInputs input")].filter((i) => i.getBoundingClientRect().height > 0);
  return {
    visible: panel.getBoundingClientRect().height > 0 && getComputedStyle(panel).display !== "none",
    expanded: btn.getAttribute("aria-expanded"),
    chevron: btn.querySelector(".measure-card-chev").textContent,
    visibleInputs: visibleInputs.length,
  };
});

async function openNewOrder(page) {
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
}

// مشتری نمونه‌ای با اندازه‌ی پروفایل، بدون تغییر در سفارش‌های دیگر
async function seedMeasuredCustomer(page, name) {
  await page.evaluate((n) => {
    const c = { id: "mp-" + Date.now(), name: n, phone: "", measures: { bust: 90, waist: 70 }, measureNotes: {}, customMeasures: [] };
    state.customers.push(c);
    return persist();
  }, name);
  await page.evaluate(() => refreshCustomerOptions());
}

test("کارت اندازه‌ها در فرم سفارش جدید واقعاً پنل را باز می‌کند و ورودی‌ها قابل نوشتن‌اند", async () => {
  const page = await openApp();
  await openNewOrder(page);
  assert.deepEqual(await panelState(page), { visible: false, expanded: "false", chevron: "‹", visibleInputs: 0 }, "در ابتدا بسته است");

  await page.click("#orderMeasureOpen");
  let s = await panelState(page);
  assert.equal(s.visible, true, "پنل پس از کلیک دیده می‌شود");
  assert.equal(s.expanded, "true");
  assert.equal(s.chevron, "⌄");
  assert.ok(s.visibleInputs >= 9, "ورودی‌های اندازه دیده می‌شوند");

  await page.fill("#orderMeasureInputs [name=m_bust]", "۸۸");
  assert.equal(await page.inputValue("#orderMeasureInputs [name=m_bust]"), "۸۸", "می‌توان عدد وارد کرد");
  assert.equal(await page.textContent("#orderMeasureSummary"), "۱ اندازه ثبت شده", "خلاصه‌ی کارت به‌روز می‌شود");

  await page.click("#orderMeasureOpen");
  assert.equal((await panelState(page)).visible, false, "کلیک دوباره پنل را می‌بندد");
  assert.equal(pageErrors.length, 0, "خطای صفحه‌ای نباشد");
});

test("مشتری دارای اندازه: پس از انتخاب مشتری و کلیک، اندازه‌های پروفایل دیده و قابل ویرایش‌اند", async () => {
  const page = await openApp();
  await seedMeasuredCustomer(page, "اندازه-پنل تست");
  await openNewOrder(page);
  await page.fill("#orderForm [name=customer]", "اندازه-پنل تست");
  await page.waitForFunction(() => !document.getElementById("orderCustomerInfo").hidden);
  await page.click("#orderMeasureOpen");
  const s = await panelState(page);
  assert.equal(s.visible, true, "پنل پس از انتخاب مشتری باز می‌شود");
  assert.ok(s.visibleInputs >= 9);
  assert.equal(await page.inputValue("#orderMeasureInputs [name=m_bust]"), "۹۰", "اندازه‌ی پروفایل نمایش داده می‌شود");
  assert.equal(await page.inputValue("#orderMeasureInputs [name=m_waist]"), "۷۰");
  await page.fill("#orderMeasureInputs [name=m_hip]", "۹۸");
  assert.equal(await page.inputValue("#orderMeasureInputs [name=m_hip]"), "۹۸");
  assert.equal(pageErrors.length, 0);
});

test("بار دوم باز کردن فرم: پنل از حالت قبلی درست بازنشانی می‌شود و کلیک همچنان کار می‌کند", async () => {
  const page = await openApp();
  await openNewOrder(page);
  await page.click("#orderMeasureOpen");
  await page.evaluate(() => document.querySelector("#orderForm [data-close]").click());
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"));
  await openNewOrder(page);
  assert.equal((await panelState(page)).visible, false, "پنل بسته‌ی فرم جدید باز نیست");
  await page.click("#orderMeasureOpen");
  assert.equal((await panelState(page)).visible, true, "بعد از بازگشایی هم باز می‌شود");
  assert.equal(pageErrors.length, 0);
});

test("در تلفن (viewport کوچک) پنل باز می‌شود، ورودی قابل نوشتن است و بدون سرریز افقی است", async () => {
  const page = await openApp({ width: 390, height: 844 });
  await openNewOrder(page);
  await page.tap("#orderMeasureOpen").catch(async () => page.click("#orderMeasureOpen"));
  const s = await panelState(page);
  assert.equal(s.visible, true, "پنل در تلفن دیده می‌شود");
  assert.ok(s.visibleInputs >= 9);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
  assert.equal(overflow, false, "بدون سرریز افقی");
  assert.equal(pageErrors.length, 0);
});

// مسیر کامل کاربر با کلیک واقعی: مشتری دارای پروفایل، باز کردن کارت، ورود اندازه، ثبت، باز کردن سفارش و ویرایش دوباره
test("مسیر کامل با کلیک واقعی: انتخاب مشتری، ورود و ثبت اندازه، و دیدن مجدد آن در ویرایش سفارش", async () => {
  const page = await openApp({ width: 1366, height: 768 });
  await seedMeasuredCustomer(page, "مسیر-کامل تست");
  await page.click("nav [data-page='orders'], [data-go='orders']").catch(() => page.evaluate(() => go("orders")));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.click("#orderForm [name=customer]");
  await page.keyboard.type("مسیر-کامل تست");
  await page.waitForFunction(() => !document.getElementById("orderCustomerInfo").hidden);
  await page.click("#orderForm [name=description]");
  await page.keyboard.type("دوخت مانتو");
  await page.click("#orderForm [name=price]");
  await page.keyboard.type("1500000");

  await page.click("#orderMeasureOpen");
  assert.equal((await panelState(page)).visible, true, "پنل با کلیک واقعی دیده می‌شود");
  await page.click("#orderMeasureInputs [name=m_hip]");
  await page.keyboard.type("۹۹");
  assert.equal(await page.inputValue("#orderMeasureInputs [name=m_bust]"), "۹۰", "اندازه‌ی پروفایل سر جایش است");
  await page.click("#orderForm button[type=submit]");
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });

  const saved = await page.evaluate(() => {
    const o = state.orders.filter((x) => x.customer === "مسیر-کامل تست" && !x.deletedAt).at(-1);
    return o ? o.measures : null;
  });
  assert.ok(saved, "سفارش ذخیره شد");
  assert.equal(String(saved.hip), "99", "اندازه‌ی واردشده در سفارش ذخیره شد");
  assert.equal(String(saved.bust), "90", "اندازه‌ی پروفایل در سفارش ذخیره شد");

  await page.evaluate(() => { const o = state.orders.filter((x) => x.customer === "مسیر-کامل تست" && !x.deletedAt).at(-1); openOrderDetail(orderKey(o)); });
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail", null, { timeout: 15000 });
  await page.click("[data-od-edit]");
  await page.waitForSelector("#orderForm.show");
  await page.click("#orderMeasureOpen");
  assert.equal((await panelState(page)).visible, true, "در ویرایش هم پنل باز می‌شود");
  assert.equal(await page.inputValue("#orderMeasureInputs [name=m_hip]"), "۹۹", "اندازه‌ی ذخیره‌شده دوباره دیده می‌شود");
  assert.equal(pageErrors.length, 0, "خطای صفحه‌ای نباشد");
});

// کارت‌های داشبورد «ثبت سفارش جدید» (نه دکمه‌ی «سفارش جدید») باید فیلدهای اندازه را بسازند
test("کارت داشبورد «دوخت لباس»: فرم تازه با فیلدهای اندازه باز می‌شود و ثبت می‌شود", async () => {
  const page = await openApp({ width: 1366, height: 768 });
  await page.click('[data-new-order="sewing"]');
  await page.waitForSelector("#orderForm.show");
  await page.fill("#orderForm [name=customer]", "کارت-داشبورد تست");
  await page.fill("#orderForm [name=description]", "دوخت شلوار");
  await page.fill("#orderForm [name=price]", "900000");
  assert.equal(await page.locator("#orderMeasureInputs input").count(), 18, "فیلدهای اندازه ساخته شده‌اند");
  await page.click("#orderMeasureOpen");
  const s = await panelState(page);
  assert.equal(s.visible, true, "پنل باز و دیده می‌شود");
  assert.ok(s.visibleInputs >= 9, "ورودی‌ها دیده می‌شوند");
  await page.click("#orderMeasureInputs [name=m_waist]");
  await page.keyboard.type("۶۸");
  await page.click("#orderForm button[type=submit]");
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
  const saved = await page.evaluate(() => state.orders.filter((x) => x.customer === "کارت-داشبورد تست" && !x.deletedAt).at(-1)?.measures);
  assert.equal(String(saved?.waist), "68", "اندازه‌ی واردشده ذخیره شد");
  assert.equal(pageErrors.length, 0);
});

test("کارت داشبورد پس از ویرایش سفارش دیگر: اندازه‌های سفارش قبلی به سفارش تازه نشت نمی‌کنند", async () => {
  const page = await openApp({ width: 1366, height: 768 });
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.fill("#orderForm [name=customer]", "نشت-قبلی تست");
  await page.fill("#orderForm [name=description]", "دوخت اول");
  await page.fill("#orderForm [name=price]", "100000");
  await page.click("#orderMeasureOpen");
  await page.fill("#orderMeasureInputs [name=m_bust]", "۹۱");
  await page.click("#orderForm button[type=submit]");
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
  await page.evaluate(() => { const o = state.orders.filter((x) => x.customer === "نشت-قبلی تست" && !x.deletedAt).at(-1); openOrderDetail(orderKey(o)); });
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail", null, { timeout: 15000 });
  await page.click("[data-od-edit]");
  await page.waitForSelector("#orderForm.show");
  await page.evaluate(() => document.querySelector("#orderForm [data-close]").click());
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"));
  await page.evaluate(() => go("dashboard"));
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "dashboard");
  await page.click('[data-new-order="sewing"]');
  await page.waitForSelector("#orderForm.show");
  await page.click("#orderMeasureOpen");
  assert.equal(await page.inputValue("#orderMeasureInputs [name=m_bust]"), "", "اندازه‌ی سفارش قبلی در فرم تازه نیست");
  assert.equal(await page.textContent("#orderMeasureSummary"), "اندازه‌ای ثبت نشده");
  assert.equal(pageErrors.length, 0);
});

// توضیح‌های اندازه بدون نمایش در UI: هیچ فیلد یا عنوانی برای توضیح دیده نمی‌شود
test("توضیح اندازه‌گیری در هیچ بخشی از UI دیده نمی‌شود (فرم سفارش، ویرایش و پروفایل)", async () => {
  const page = await openApp({ width: 1366, height: 768 });
  await seedMeasuredCustomer(page, "بدون-توضیح تست");
  await page.evaluate(() => { const c = state.customers.find((x) => x.name === "بدون-توضیح تست"); c.measureNotes = { bust: "نمونه‌ی پنهان" }; return persist(); });
  await page.evaluate(() => go("dashboard"));
  await page.click('[data-new-order="sewing"]');
  await page.waitForSelector("#orderForm.show");
  await page.click("#orderMeasureOpen");
  assert.doesNotMatch(await page.textContent("#orderMeasurePanel"), /توضیح/, "پنل فرم سفارش توضیح ندارد");
  assert.equal(await page.locator("#orderMeasurePanel input:visible").count(), 9, "فقط ۹ ورودی اندازه دیده می‌شوند");
  assert.equal(await page.locator("#orderMeasurePanel input[type=hidden]").count() > 0, true, "توضیح‌های پنهان برای ذخیره نگه داشته می‌شوند");
  await page.evaluate(() => document.querySelector("#orderForm [data-close]").click());
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"));

  await page.evaluate(() => go("customers"));
  const idx = await page.evaluate(() => state.customers.findIndex((c) => c.name === "بدون-توضیح تست"));
  await page.evaluate((i) => showCustomer(i), idx);
  await page.click("[data-edit-measures]");
  await page.waitForSelector("#customerMeasuresForm.show");
  assert.doesNotMatch(await page.textContent("#customerMeasureEditor"), /توضیح/, "پروفایل توضیح ندارد");
  assert.equal(pageErrors.length, 0);
});

// داده‌ی توضیح قبلی بدون تغییر ماندن و در پشتیبان و بازگردانی سازگار بودن
test("توضیح‌های قبلی پس از ثبت سفارش و در پشتیبان حفظ می‌شوند؛ بازگردانی نسخه‌ی قدیمی با توضیح کار می‌کند", async () => {
  const page = await openApp({ width: 1366, height: 768 });
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.fill("#orderForm [name=customer]", "پشتیبان-توضیح تست");
  await page.fill("#orderForm [name=description]", "دوخت کت");
  await page.fill("#orderForm [name=price]", "700000");
  await page.click("#orderForm button[type=submit]");
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
  await page.evaluate(() => { const o = state.orders.filter((x) => x.customer === "پشتیبان-توضیح تست").at(-1); o.measures = { hip: 96 }; o.measureNotes = { hip: "نوشته‌ی قدیمی" }; return persist(); });

  // ویرایش بدون تغییر اندازه: توضیح باید بماند
  await page.evaluate(() => { const o = state.orders.filter((x) => x.customer === "پشتیبان-توضیح تست").at(-1); openOrderDetail(orderKey(o)); });
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail", null, { timeout: 15000 });
  await page.click("[data-od-edit]");
  await page.waitForSelector("#orderForm.show");
  await page.fill("#orderForm [name=price]", "750000");
  await page.click("#orderForm button[type=submit]");
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
  const o = await page.evaluate(() => state.orders.filter((x) => x.customer === "پشتیبان-توضیح تست").at(-1));
  assert.deepEqual(o.measureNotes, { hip: "نوشته‌ی قدیمی" }, "توضیح پس از ویرایش حفظ شد");
  assert.equal(o.measures.hip, 96);

  // پشتیبان فعلی همچنان توضیح را دارد
  const payload = await page.evaluate(() => backupPayload());
  const saved = payload.orders.find((x) => x.customer === "پشتیبان-توضیح تست");
  assert.deepEqual(saved.measureNotes, { hip: "نوشته‌ی قدیمی" }, "پشتیبان توضیح را دارد");

  // نسخه‌ی قدیمی با توضیح: پیش از بازگردانی بررسی و آماده‌سازی بدون خطا و با حفظ توضیح
  const restored = await page.evaluate((p) => CustomerLink.prepareRestore(p, () => Sync.uuid()), payload);
  assert.equal(restored.ok, true, "نسخه‌ی قدیمی قابل بازگردانی است");
  const r = restored.data.orders.find((x) => x.customer === "پشتیبان-توضیح تست");
  assert.deepEqual(r.measureNotes, { hip: "نوشته‌ی قدیمی" }, "توضیح در بازگردانی حفظ می‌شود");
  assert.equal(pageErrors.length, 0);
});

// اندازه‌ی سفارشی جدید: فقط نام و مقدار؛ واحد پیش‌فرض سانتی‌متر است و در UI دیده نمی‌شود
test("اندازه‌ی سفارشی جدید بدون انتخاب واحد ثبت می‌شود و سانتی‌متر نمایش داده می‌شود", async () => {
  const page = await openApp({ width: 1366, height: 768 });
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.fill("#orderForm [name=customer]", "واحد-جدید تست");
  await page.fill("#orderForm [name=description]", "دوخت دامن");
  await page.fill("#orderForm [name=price]", "500000");
  await page.click("#orderMeasureOpen");
  assert.equal(await page.locator("#orderMeasureInputs select").count(), 0, "انتخاب واحد نیست");
  assert.doesNotMatch(await page.textContent("#orderMeasureInputs"), /واحد/, "عنوان واحد نیست");
  await page.click("#orderMeasureInputs [data-m-add]");
  const id = await page.locator("#orderMeasureInputs [data-custom]").first().getAttribute("data-custom");
  await page.click(`#orderMeasureInputs [name=cn_${id}]`);
  await page.keyboard.type("قد دامن");
  await page.click(`#orderMeasureInputs [name=cv_${id}]`);
  await page.keyboard.type("۶۰");
  await page.click("#orderForm button[type=submit]");
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
  const saved = await page.evaluate(() => state.orders.filter((x) => x.customer === "واحد-جدید تست" && !x.deletedAt).at(-1).customMeasures);
  assert.deepEqual(saved.map((m) => [m.name, m.value, m.unit]), [["قد دامن", 60, "cm"]], "واحد پیش‌فرض سانتی‌متر ذخیره شد");
  const o = await page.evaluate(() => state.orders.filter((x) => x.customer === "واحد-جدید تست" && !x.deletedAt).at(-1));
  await page.evaluate(() => { const x = state.orders.filter((y) => y.customer === "واحد-جدید تست" && !y.deletedAt).at(-1); openOrderDetail(orderKey(x)); });
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail", null, { timeout: 15000 });
  assert.match(await page.textContent(".od-measures"), /قد دامن[\s\S]*۶۰ سانتی‌متر/, "نمایش با سانتی‌متر");
  assert.equal(pageErrors.length, 0);
});

// اندازه‌ی قدیمی با واحد اینچ: داده نباید تغییر کند؛ نمایش و ذخیره‌ی مجدد همان واحد را نگه می‌دارد
test("اندازه‌ی سفارشی قدیمی با واحد اینچ: واحد در نمایش و پشتیبان حفظ می‌شود و بازگردانی سازگار است", async () => {
  const page = await openApp({ width: 1366, height: 768 });
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.fill("#orderForm [name=customer]", "اینچ-قدیمی تست");
  await page.fill("#orderForm [name=description]", "دوخت شلوار");
  await page.fill("#orderForm [name=price]", "400000");
  await page.click("#orderForm button[type=submit]");
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
  await page.evaluate(() => { const o = state.orders.filter((x) => x.customer === "اینچ-قدیمی تست").at(-1); o.customMeasures = [{ id: "legacy-1", name: "قد دامن", value: 24, unit: "inch", note: "" }]; return persist(); });
  await page.evaluate(() => { const o = state.orders.filter((x) => x.customer === "اینچ-قدیمی تست").at(-1); openOrderDetail(orderKey(o)); });
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail", null, { timeout: 15000 });
  assert.match(await page.textContent(".od-measures"), /اینچ/, "واحد قدیمی نمایش داده می‌شود");
  await page.click("[data-od-edit]");
  await page.waitForSelector("#orderForm.show");
  await page.click("#orderMeasureOpen");
  assert.equal(await page.locator("#orderMeasureInputs select").count(), 0, "انتخاب واحد نیست");
  await page.fill("#orderForm [name=price]", "450000");
  await page.click("#orderForm button[type=submit]");
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
  const o = await page.evaluate(() => state.orders.filter((x) => x.customer === "اینچ-قدیمی تست").at(-1));
  assert.deepEqual(o.customMeasures, [{ id: "legacy-1", name: "قد دامن", value: 24, unit: "inch", note: "" }], "واحد و مقدار قدیمی تغییر نکرد");
  const payload = await page.evaluate(() => backupPayload());
  const saved = payload.orders.find((x) => x.customer === "اینچ-قدیمی تست");
  assert.equal(saved.customMeasures[0].unit, "inch", "پشتیبان واحد قدیمی را دارد");
  const restored = await page.evaluate((p) => CustomerLink.prepareRestore(p, () => Sync.uuid()), payload);
  assert.equal(restored.ok, true);
  assert.equal(restored.data.orders.find((x) => x.customer === "اینچ-قدیمی تست").customMeasures[0].unit, "inch", "بازگردانی واحد قدیمی را نگه می‌دارد");
  assert.equal(pageErrors.length, 0);
});
