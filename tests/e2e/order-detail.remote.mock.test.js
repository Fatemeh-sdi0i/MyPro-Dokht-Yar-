// تست مرورگری جزئیات سفارش در حالت سرور با API ساختگی (بدون PostgreSQL).
// بررسی می‌کند: سه‌نقطه با شناسه‌ی پایدار (uuid) همان سفارش را باز می‌کند، مشتری از شناسه‌ی مشتری
// پیوندخورده نشان داده می‌شود، تغییر وضعیت از صفحه‌ی جزئیات با نسخه‌ی دیده‌شده (version) ارسال می‌شود،
// و سفارش مشتری حذف‌شده قفل است.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "../..");
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const C1 = "11111111-1111-4111-8111-111111111111";
const C2 = "22222222-2222-4222-8222-222222222222";
const O1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const O2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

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

function freshData() {
  const customers = [
    { id: C1, name: "مریم احمدی", phone: "09123456789", tier: "active", note: "", order_count: 1, version: 1, deleted_at: null },
    { id: C2, name: "نگار رضایی", phone: "09358765432", tier: "vip", note: "", order_count: 1, version: 1, deleted_at: null },
  ];
  const orders = [
    { id: O1, order_no: 21, customer_id: C1, customer_name: "مریم احمدی", customer_deleted: false, type: "sewing", description: "دوخت لباس مجلسی", status: "progress", price: 8500000, created_on: "2026-11-10", due_on: "2026-11-14", version: 1, deleted_at: null },
    { id: O2, order_no: 20, customer_id: C2, customer_name: "نگار رضایی", customer_deleted: false, type: "repair", description: "تعمیر و اصلاح مانتو", status: "waiting", price: 450000, created_on: "2026-11-09", due_on: "2026-11-12", version: 1, deleted_at: null },
  ];
  return { customers, orders, statusPosts: [] };
}

async function openRemote(data) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: "allow" });
  contexts.push(ctx);
  await ctx.route("**/js/config.js", (r) => r.fulfill({ contentType: "application/javascript", body: 'window.DOKHTYAR_CONFIG = { remote: true, apiBase: "" };' }));
  await ctx.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    const p = u.pathname.replace(/^\/api\/v1/, "");
    const json = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (p === "/auth/me") return json({ user: { id: "u1", role: "admin", email: "a@b.c", full_name: "مدیر" } });
    if (p === "/customers") return json({ items: data.customers.filter((c) => !c.deleted_at) });
    if (p === "/customers/deleted") return json({ items: data.customers.filter((c) => c.deleted_at) });
    if (p === "/orders") return json({ items: data.orders.filter((o) => !o.deleted_at).map((o) => ({ ...o, customer_deleted: !!data.customers.find((c) => c.id === o.customer_id)?.deleted_at })) });
    if (p === "/orders/deleted" || p === "/staff/deleted" || p === "/transactions/deleted") return json({ items: [] });
    if (p === "/staff" || p === "/transactions") return json({ items: [] });
    if (p === "/settings") return json({ shop_name: "دوخت‌یار", owner_name: "فاطمه", phone: "", address: "", currency: "تومان" });
    const m = p.match(/^\/orders\/([^/]+)\/status$/);
    if (m && req.method() === "POST") {
      const body = req.postDataJSON();
      data.statusPosts.push({ id: m[1], ...body });
      const o = data.orders.find((x) => x.id === m[1]);
      if (!o) return json({ error: "not_found" }, 404);
      o.status = body.to;
      o.version += 1;
      return json({ ...o, customer_deleted: false });
    }
    return json({ error: "not_mocked", path: p }, 404);
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("dialog", (d) => d.accept());
  await page.goto(base + "/index.html");
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector("#ordersBody tr[data-order-key]"), null, { timeout: 15000 });
  return page;
}

async function nav(page, name) {
  await page.evaluate((n) => (document.querySelector(`.nav-item[data-page="${n}"]`) || document.querySelector(`.more-item[data-page="${n}"]`)).click(), name);
  await page.waitForFunction((n) => document.querySelector(".page.active")?.id === n, name);
}

const detailText = (page) => page.$eval("#orderDetailBody", (e) => e.textContent);

test("سرور: سه‌نقطه با uuid همان سفارش را باز می‌کند و مشتری از شناسه‌ی مشتری پیوند می‌خورد", async () => {
  const data = freshData();
  const page = await openRemote(data);
  await nav(page, "orders");
  assert.equal(await page.locator(`#ordersBody tr[data-order-key="${O2}"] [data-order-detail]`).getAttribute("data-order-detail"), O2, "کلید سه‌نقطه uuid است");
  await page.locator(`#ordersBody tr[data-order-key="${O2}"] [data-order-detail]`).click();
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail");
  const text = await detailText(page);
  assert.ok(text.includes("نگار رضایی"), "مشتری سفارش دوم");
  assert.ok(text.includes("تعمیر و اصلاح مانتو"), "توضیح سفارش دوم");
  assert.ok(!text.includes("مریم احمدی"), "اطلاعات سفارش اول نمایش داده نشود");
  assert.equal(data.statusPosts.length, 0, "باز کردن جزئیات وضعیت را تغییر نمی‌دهد");
});

test("سرور: تغییر وضعیت از جزئیات با نسخه‌ی دیده‌شده ارسال می‌شود و فهرست به‌روز می‌شود", async () => {
  const data = freshData();
  const page = await openRemote(data);
  await nav(page, "orders");
  await page.locator(`#ordersBody tr[data-order-key="${O1}"] [data-order-detail]`).click();
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail");
  await page.click("#orderDetailStatusBtn");
  await page.waitForFunction((id) => document.querySelector(`#ordersBody tr[data-order-key="${id}"]`)?.textContent.includes("آماده تحویل"), O1);
  assert.deepEqual(data.statusPosts, [{ id: O1, to: "ready", version: 1 }], "POST با uuid درست، وضعیت مقصد و نسخه‌ی دیده‌شده");
  const row2 = await page.textContent(`#ordersBody tr[data-order-key="${O2}"]`);
  assert.match(row2, /در انتظار شروع/, "سفارش دیگر تغییر نکرده است");
});

test("سرور: سفارش مشتری حذف‌شده در جزئیات قفل است", async () => {
  const data = freshData();
  data.customers[1].deleted_at = "2026-11-20T00:00:00Z";
  const page = await openRemote(data);
  await nav(page, "orders");
  await page.locator(`#ordersBody tr[data-order-key="${O2}"] [data-order-detail]`).click();
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail");
  assert.match(await detailText(page), /مشتری این سفارش حذف شده است/);
  assert.equal(await page.locator("#orderDetailStatusBtn").count(), 0);
});

test("سرور: بدون خطای صفحه", () => {
  assert.deepEqual(pageErrors, []);
});

test("سرور: صفحه‌ی جزئیات هیچ کارت عکسی ندارد و هیچ فراخوانی PhotoStore یا readModel انجام نمی‌شود", async () => {
  const data = freshData();
  const page = await openRemote(data);
  await page.evaluate(() => {
    window.__photoCalls = 0;
    const spy = (obj, name) => {
      if (!obj || typeof obj[name] !== "function") return;
      const orig = obj[name];
      obj[name] = (...a) => { window.__photoCalls++; return orig.apply(obj, a); };
    };
    for (const n of ["scanRows", "getRow", "decryptRow", "putOwnedPhoto", "deleteRows"]) spy(window.PhotoStore, n);
    for (const n of ["readModel", "orderPhotoView", "classify", "photoCount"]) spy(window.OrderPhotos, n);
  });
  await nav(page, "orders");
  await page.locator(`#ordersBody tr[data-order-key="${O2}"] [data-order-detail]`).click();
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail");
  assert.equal(await page.locator("#odPhotoBody").count(), 0, "کارت عکس در حالت سرور نمایش داده نمی‌شود");
  assert.equal(await page.evaluate(() => window.__photoCalls), 0, "هیچ فراخوانی عکس محلی در حالت سرور نیست");
});
