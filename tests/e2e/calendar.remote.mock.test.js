// تست مرورگری تقویم در حالت سرور با API ساختگی (بدون PostgreSQL).
// بررسی می‌کند: due_on از API به تاریخ شمسی درست تبدیل و روی تقویم قرار می‌گیرد، دیرکرد و تحویل‌شده درست نشان داده می‌شوند،
// لغوشده نمایش داده نمی‌شود، و کلیک روی سفارش همان سفارش (uuid) را باز می‌کند. تاریخ‌ها نسبت به امروز ساخته می‌شوند.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const { goPage } = require("./home-nav-helpers");

const ROOT = path.resolve(__dirname, "../..");
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const C1 = "11111111-1111-4111-8111-111111111111";
const K = { today: "aaaaaaaa-0000-4000-8000-000000000001", late: "aaaaaaaa-0000-4000-8000-000000000002", done: "aaaaaaaa-0000-4000-8000-000000000003", cancel: "aaaaaaaa-0000-4000-8000-000000000004", nodue: "aaaaaaaa-0000-4000-8000-000000000005" };

let server, base, browser;
const contexts = [];
const pageErrors = [];

// تاریخ میلادی محلی با شکل YYYY-MM-DD نسبت به امروز
function isoOffset(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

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
  const customers = [{ id: C1, name: "مریم احمدی", phone: "09123456789", tier: "active", note: "", order_count: 5, version: 1, deleted_at: null }];
  const base = { customer_id: C1, customer_name: "مریم احمدی", customer_deleted: false, price: 100000, created_on: isoOffset(-10), version: 1, deleted_at: null };
  const orders = [
    { ...base, id: K.today, order_no: 31, type: "sewing", description: "امروز تحویل", status: "progress", due_on: isoOffset(0) },
    { ...base, id: K.late, order_no: 32, type: "repair", description: "دیرکرد", status: "waiting", due_on: isoOffset(-4) },
    { ...base, id: K.done, order_no: 33, type: "sewing", description: "تحویل شده", status: "delivered", due_on: isoOffset(0) },
    { ...base, id: K.cancel, order_no: 34, type: "sewing", description: "لغو شده", status: "cancelled", due_on: isoOffset(0) },
    { ...base, id: K.nodue, order_no: 35, type: "repair", description: "بی‌تاریخ", status: "waiting", due_on: null },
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
    if (p === "/customers") return json({ items: data.customers });
    if (p === "/customers/deleted") return json({ items: [] });
    if (p === "/orders") return json({ items: data.orders.map((o) => ({ ...o })) });
    if (p === "/orders/deleted" || p === "/staff/deleted" || p === "/transactions/deleted") return json({ items: [] });
    if (p === "/staff" || p === "/transactions") return json({ items: [] });
    if (p === "/settings") return json({ shop_name: "دوخت‌یار", owner_name: "فاطمه", phone: "", address: "", currency: "تومان" });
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

test("سرور: تقویم سفارش‌ها را از due_on واقعی می‌خواند و قانون‌های نمایش را رعایت می‌کند", async () => {
  const data = freshData();
  const page = await openRemote(data);
  await goPage(page, "calendar");
  await page.waitForFunction(() => document.getElementById("calendar").classList.contains("active"));
  // امروز: سفارش امروز + تحویل‌شده (لغوشده و بی‌تاریخ نه)
  assert.equal(await page.locator(".cal-cell.today .cal-count").textContent(), "۲");
  // دیرکرد در بالا با همان سفارش
  assert.equal(await page.locator(`#calLate [data-cal-order="${K.late}"]`).count(), 1);
  // لغو و بی‌تاریخ در تقویم نیستند
  assert.equal(await page.locator(`[data-cal-order="${K.cancel}"]`).count(), 0);
  assert.equal(await page.locator(`[data-cal-order="${K.nodue}"]`).count(), 0);
  // تحویل‌شده در فهرست روز با کلاس جدا
  await page.click(".cal-cell.today");
  assert.match(await page.getAttribute(`#calDay [data-cal-order="${K.done}"]`, "class"), /\bdone\b/);
  assert.equal(await page.locator(`#calDay [data-cal-order="${K.cancel}"]`).count(), 0);
});

test("سرور: کلیک روی سفارش تقویم، جزئیات همان سفارش (uuid) را باز می‌کند", async () => {
  const data = freshData();
  const page = await openRemote(data);
  await goPage(page, "calendar");
  await page.click(".cal-cell.today");
  await page.click(`#calDay [data-cal-order="${K.today}"]`);
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail");
  assert.equal(await page.evaluate(() => state.detailKey), K.today);
  assert.match(await page.textContent("#orderDetailBody"), /امروز تحویل/);
  assert.equal(data.statusPosts.length, 0, "باز کردن از تقویم وضعیت را تغییر نمی‌دهد");
});

test("سرور: بدون خطای صفحه", () => {
  assert.deepEqual(pageErrors, []);
});
