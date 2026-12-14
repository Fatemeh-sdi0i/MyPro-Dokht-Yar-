// تست مرورگری صفحه‌ی جزئیات سفارش (مرحله ۱، حالت محلی، ۳۹۰ و ۱۲۸۰).
// بررسی می‌کند: سه‌نقطه صفحه‌ی جزئیات همان سفارش را باز می‌کند (نه تغییر وضعیت)،
// هیچ‌وقت اطلاعات سفارش دیگری نشان داده نمی‌شود، تغییر وضعیت فقط از صفحه‌ی جزئیات انجام می‌شود،
// بازگشت به فهرست کار می‌کند، سفارش مشتری حذف‌شده قفل است و چیدمان سرریز افقی ندارد.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "../..");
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
  browser = await chromium.launch();
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close();
  server?.close();
});

async function openApp(viewport = { width: 1280, height: 900 }, mobile = false) {
  const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, serviceWorkers: "allow" });
  contexts.push(ctx);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("dialog", (d) => d.accept());
  await page.goto(base + "/index.html");
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  return page;
}

async function nav(page, name) {
  await page.evaluate((n) => (document.querySelector(`.nav-item[data-page="${n}"]`) || document.querySelector(`.more-item[data-page="${n}"]`)).click(), name);
  await page.waitForFunction((n) => document.querySelector(".page.active")?.id === n, name);
}

// سه‌نقطه‌ی سفارشی که شناسه‌اش داده شده (نه اندیس)
const dotsFor = (page, orderId) => page.evaluate((id) => {
  const row = [...document.querySelectorAll("#ordersBody tr[data-order-key]")].find((tr) => tr.dataset.orderKey === id);
  return row ? row.querySelector("[data-order-detail]")?.getAttribute("data-order-detail") ?? null : null;
}, orderId);

const detailText = (page) => page.$eval("#orderDetailBody", (e) => e.textContent);
const statusOf = (page, orderId) => page.evaluate((id) => state.orders.find((o) => o.id === id)?.status, orderId);

test("سه‌نقطه صفحه‌ی جزئیات همان سفارش را باز می‌کند و وضعیت را تغییر نمی‌دهد", async () => {
  const page = await openApp();
  await nav(page, "orders");
  const first = await page.evaluate(() => state.orders[0]);
  const before = await statusOf(page, first.id);
  await page.locator(`#ordersBody tr[data-order-key="${first.id}"] [data-order-detail]`).click();
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail");
  assert.equal(await statusOf(page, first.id), before, "سه‌نقطه وضعیت را تغییر نمی‌دهد");
  assert.match(await page.textContent("#odTitle"), new RegExp(first.id));
  assert.match(await detailText(page), new RegExp(first.customer));
});

test("هر سفارش فقط اطلاعات خودش را نشان می‌دهد و کلیدهای ردیف پایدارند", async () => {
  const page = await openApp();
  await nav(page, "orders");
  const orders = await page.evaluate(() => state.orders.slice(0, 3).map((o) => ({ id: o.id, customer: o.customer, desc: o.desc, price: o.price })));
  assert.ok(orders.length >= 2, "حداقل دو سفارش در داده‌ی نمونه است");
  for (const o of orders) {
    assert.equal(await dotsFor(page, o.id), o.id, "کلید سه‌نقطه شناسه‌ی پایدار سفارش است");
    await page.locator(`#ordersBody tr[data-order-key="${o.id}"] [data-order-detail]`).click();
    await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail");
    const text = await detailText(page);
    assert.ok(text.includes(o.customer), `نام مشتری ${o.customer} نمایش داده شود`);
    assert.ok(text.includes(o.desc), "توضیح همان سفارش نمایش داده شود");
    const others = orders.filter((x) => x.id !== o.id);
    for (const x of others) assert.ok(!text.includes(x.id), `شناسه‌ی سفارش دیگر (${x.id}) نمایش داده نشود`);
    await page.click("#orderDetailBack");
    await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orders");
  }
});

test("اطلاعات کامل صفحه شامل مشتری از ارتباط واقعی، تاریخ‌ها، نوع و مبلغ است", async () => {
  const page = await openApp();
  await nav(page, "orders");
  const o = await page.evaluate(() => state.orders.find((x) => x.customerId === "cust-01") || state.orders[0]);
  await page.locator(`#ordersBody tr[data-order-key="${o.id}"] [data-order-detail]`).click();
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail");
  const text = await detailText(page);
  for (const part of [o.id, o.created, o.due, o.desc]) assert.ok(text.includes(part), `«${part}» در صفحه باشد`);
  assert.ok(text.includes(o.price.toLocaleString("en-US").replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d])), "مبلغ قالب‌بندی‌شده نمایش داده شود");
  const phone = await page.evaluate((cid) => state.customers.find((c) => c.id === cid)?.phone, o.customerId);
  if (phone) assert.ok(text.includes(phone), "شماره‌ی مشتری از همان مشتری پیوندخورده نمایش داده شود");
  assert.equal(await page.locator("#orderDetailStatusBtn").count(), 1, "دکمه‌ی تغییر وضعیت در صفحه‌ی جزئیات است");
});

test("تغییر وضعیت از صفحه‌ی جزئیات انجام می‌شود و ترتیب وضعیت‌ها حفظ می‌شود", async () => {
  const page = await openApp();
  await nav(page, "orders");
  const o = await page.evaluate(() => state.orders.find((x) => x.status === "waiting"));
  await page.locator(`#ordersBody tr[data-order-key="${o.id}"] [data-order-detail]`).click();
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail");
  await page.click("#orderDetailStatusBtn");
  assert.equal(await statusOf(page, o.id), "progress", "waiting → progress");
  assert.match(await detailText(page), /آماده تحویل|در حال دوخت/);
  await page.click("#orderDetailBack");
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orders");
  assert.match(await page.textContent(`#ordersBody tr[data-order-key="${o.id}"]`), /در حال دوخت/, "فهرست همان وضعیت جدید را نشان می‌دهد");
});

test("بازگشت به فهرست سفارش‌ها و زبانه‌ی سفارش‌ها فعال می‌ماند", async () => {
  const page = await openApp();
  await nav(page, "orders");
  const o = await page.evaluate(() => state.orders[0]);
  await page.locator(`#ordersBody tr[data-order-key="${o.id}"] [data-order-detail]`).click();
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail");
  assert.equal(await page.$eval('.nav-item[data-page="orders"]', (e) => e.classList.contains("active")), true, "زبانه‌ی سفارش‌ها در صفحه‌ی جزئیات فعال است");
  await page.click("#orderDetailBack");
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orders");
  assert.ok(await page.locator("#ordersBody tr").count() > 0, "فهرست برگشته است");
});

test("سفارش ناموجود پیام «پیدا نشد» می‌دهد و اطلاعات سفارش دیگری نشان نمی‌دهد", async () => {
  const page = await openApp();
  await page.evaluate(() => { state.detailKey = "۱۴۰۵-۹۹۹"; go("orderDetail"); });
  assert.match(await detailText(page), /پیدا نشد یا حذف شده است/);
  assert.equal(await page.locator("#orderDetailStatusBtn").count(), 0);
  await page.click('#orderDetailBody [data-od-back]');
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orders");
});

test("سفارش مشتری حذف‌شده در صفحه‌ی جزئیات قفل است و تغییر وضعیت ندارد", async () => {
  const page = await openApp();
  await nav(page, "customers");
  const cid = await page.evaluate(() => state.orders.find((x) => x.customerId === "cust-02").customerId);
  await page.locator(`#customersBody [data-delete-customer="${cid}"]`).click();
  await page.waitForFunction((c) => !document.querySelector(`#customersBody [data-delete-customer="${c}"]`), cid);
  await nav(page, "orders");
  const o = await page.evaluate((c) => state.orders.find((x) => x.customerId === c), cid);
  await page.locator(`#ordersBody tr[data-order-key="${o.id}"] [data-order-detail]`).click();
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail");
  assert.match(await detailText(page), /مشتری این سفارش حذف شده است/);
  assert.equal(await page.locator("#orderDetailStatusBtn").count(), 0, "دکمه‌ی تغییر وضعیت برای سفارش قفل‌شده نیست");
});

for (const [name, vp, mobile] of [["موبایل ۳۹۰", { width: 390, height: 844 }, true], ["دسکتاپ ۱۲۸۰", { width: 1280, height: 900 }, false]]) {
  test(`${name}: صفحه‌ی جزئیات بدون سرریز افقی و راست‌چین است`, async () => {
    const page = await openApp(vp, mobile);
    await nav(page, "orders");
    const o = await page.evaluate(() => state.orders[0]);
    await page.locator(`#ordersBody tr[data-order-key="${o.id}"] [data-order-detail]`).click();
    await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail");
    const m = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      dir: getComputedStyle(document.querySelector("#orderDetail")).direction,
    }));
    assert.equal(m.overflow, 0, "بدون سرریز افقی");
    assert.equal(m.dir, "rtl");
  });
}

test("هیچ خطای صفحه در مسیرهای جزئیات رخ نمی‌دهد", async () => {
  assert.deepEqual(pageErrors, []);
});
