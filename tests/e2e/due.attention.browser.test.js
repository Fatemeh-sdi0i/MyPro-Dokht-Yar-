// تست مرورگری نوار «نیاز به توجه» و برچسب‌های تحویل. تاریخ‌ها نسبت به امروزِ ساعت دستگاه ساخته می‌شوند.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const J = require("../../js/jalali.js");
const D = require("../../js/due-status.js");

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

// تاریخ شمسی به فاصله‌ی روز از امروز
function dueOffset(days) {
  const t = D.todayIso();
  const [y, m, d] = t.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d) + days * 86400000);
  const iso = dt.toISOString().slice(0, 10);
  return J.isoToJalaliString(iso);
}

function seed() {
  return {
    customers: [
      { name: "مریم نمونه", phone: "", count: 0, last: "—", state: "فعال", note: "" },
      { name: "نگار نمونه", phone: "", count: 0, last: "—", state: "فعال", note: "" },
      { name: "حذف‌شده", phone: "", count: 0, last: "—", state: "فعال", note: "", deletedAt: "2026-12-01T10:00:00.000Z" },
    ],
    orders: [
      { id: "۱۴۰۵-۰۰۱", customer: "مریم نمونه", type: "sewing", desc: "دیرکرد", created: "۱۴۰۵/۰۱/۰۱", due: dueOffset(-2), status: "progress", price: 0 },
      { id: "۱۴۰۵-۰۰۲", customer: "نگار نمونه", type: "repair", desc: "امروز", created: "۱۴۰۵/۰۱/۰۱", due: dueOffset(0), status: "ready", price: 0 },
      { id: "۱۴۰۵-۰۰۳", customer: "مریم نمونه", type: "sewing", desc: "نزدیک", created: "۱۴۰۵/۰۱/۰۱", due: dueOffset(3), status: "waiting", price: 0 },
      { id: "۱۴۰۵-۰۰۴", customer: "نگار نمونه", type: "sewing", desc: "دور", created: "۱۴۰۵/۰۱/۰۱", due: dueOffset(4), status: "progress", price: 0 },
      { id: "۱۴۰۵-۰۰۵", customer: "مریم نمونه", type: "sewing", desc: "تحویل‌شده گذشته", created: "۱۴۰۵/۰۱/۰۱", due: dueOffset(-9), status: "delivered", price: 0 },
      { id: "۱۴۰۵-۰۰۶", customer: "نگار نمونه", type: "repair", desc: "تاریخ نامعتبر", created: "۱۴۰۵/۰۱/۰۱", due: "۱۴۰۵/۱۳/۰۱", status: "progress", price: 0 },
      { id: "۱۴۰۵-۰۰۷", customer: "نگار نمونه", type: "repair", desc: "بدون تاریخ", created: "۱۴۰۵/۰۱/۰۱", due: "", status: "progress", price: 0 },
      { id: "۱۴۰۵-۰۰۸", customer: "حذف‌شده", type: "sewing", desc: "قفل‌شده", created: "۱۴۰۵/۰۱/۰۱", due: dueOffset(-5), status: "progress", price: 0 },
    ],
    staff: [],
    transactions: [],
    settings: {},
  };
}

async function openApp() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: "allow" });
  contexts.push(ctx);
  await ctx.addInitScript((payload) => {
    if (!sessionStorage.getItem("seeded")) {
      localStorage.setItem("dokhtyar.v2", payload);
      sessionStorage.setItem("seeded", "1");
    }
  }, JSON.stringify(seed()));
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.__dialog = (d) => d.accept();
  page.on("dialog", (d) => page.__dialog(d));
  await page.goto(base + "/index.html");
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  return page;
}

test("نوار نیاز به توجه: دیرکرد، امروز و نزدیک به ترتیب اولویت، بدون تحویل‌شده و بی‌تاریخ", async () => {
  const page = await openApp();
  assert.equal(await page.locator("#attentionStrip").isHidden(), false);
  const items = await page.$$eval(".attention-item", (els) => els.map((e) => e.textContent.trim()));
  assert.equal(items.length, 3);
  assert.match(items[0], /مریم نمونه.*دیرکرد ۲ روز/);
  assert.match(items[1], /نگار نمونه.*امروز/);
  assert.match(items[2], /مریم نمونه.*۳ روز مانده/);
  assert.equal(items.some((t) => t.includes("تحویل‌شده گذشته") || t.includes("دور")), false);
  assert.deepEqual(pageErrors, []);
});

test("برچسب و برجسته‌سازی ردیف‌ها در جدول سفارش‌ها؛ تحویل‌شده دیرکرد نمی‌گیرد", async () => {
  const page = await openApp();
  await page.evaluate(() => document.querySelector('.nav-item[data-page="orders"]').click());
  await page.waitForTimeout(200);
  // دو دیرکرد: سفارش مریم و سفارش مشتری حذف‌شده (قفل فقط نوار را تغییر می‌دهد، جدول را نه)
  assert.equal(await page.locator("#ordersBody tr.urg-late").count(), 2);
  assert.equal(await page.locator("#ordersBody tr.urg-today").count(), 1);
  assert.equal(await page.locator("#ordersBody tr.urg-near").count(), 1);
  // ردیف‌ها با شناسه‌ی سفارش شناسایی می‌شوند (جدول توضیح سفارش را نشان نمی‌دهد)
  const plain = await page.$$eval("#ordersBody tr:not([class])", (rows) => rows.map((r) => r.textContent));
  for (const id of ["۱۴۰۵-۰۰۴", "۱۴۰۵-۰۰۵", "۱۴۰۵-۰۰۶", "۱۴۰۵-۰۰۷"]) {
    assert.ok(plain.some((t) => t.includes(id)), `ردیف ${id} باید بدون برچسب باشد`);
  }
  const flagged = await page.$$eval("#ordersBody tr[class]", (rows) => rows.map((r) => r.textContent));
  assert.ok(flagged.some((t) => t.includes("۱۴۰۵-۰۰۱")), "ردیف دیرکرد برچسب ندارد");
  assert.ok(!flagged.some((t) => t.includes("۱۴۰۵-۰۰۵")), "سفارش تحویل‌شده نباید برچسب دیرکرد بگیرد");
  assert.deepEqual(pageErrors, []);
});

test("کلیک روی یک مورد نوار، صفحه‌ی سفارش‌ها را باز می‌کند", async () => {
  const page = await openApp();
  await page.locator(".attention-item").first().click();
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => document.querySelector(".page.active").id), "orders");
});

test("کلیک روی نوار: فیلتر تحویل‌شده و جستجوی قبلی پاک می‌شوند، ردیف مشخص و سپس آزاد می‌شود", async () => {
  const page = await openApp();
  // فیلتر و جستجوی قبلی: فقط تحویل‌شده و یک جستجوی بی‌نتیجه
  await page.evaluate(() => document.querySelector('.nav-item[data-page="orders"]').click());
  await page.evaluate(() => document.querySelector('.chip[data-filter="delivered"]').click());
  await page.fill("#orderSearch", "zzz-بدون-نتیجه");
  await page.waitForTimeout(150);
  assert.equal(await page.locator("#ordersBody tr[data-order-key]").count(), 0, "پیش از کلیک، فیلتر سفارش مریم را پنهان کرده است");

  // بازگشت به داشبورد و کلیک روی مورد دیرکرد مریم
  await page.evaluate(() => document.querySelector('.nav-item[data-page="dashboard"]').click());
  await page.locator('.attention-item', { hasText: "مریم نمونه" }).first().click();
  await page.waitForTimeout(200);

  assert.equal(await page.evaluate(() => document.querySelector(".page.active").id), "orders");
  assert.equal(await page.evaluate(() => document.querySelector('input[name="status"]:checked').value), "all");
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('input[name="kind"]')].every((x) => x.checked)), true);
  assert.equal(await page.evaluate(() => document.querySelector(".chip[data-filter].selected").dataset.filter), "all");
  assert.equal(await page.inputValue("#orderSearch"), "");
  const row = page.locator('#ordersBody tr[data-order-key="۱۴۰۵-۰۰۱"]');
  assert.equal(await row.count(), 1, "سفارش انتخاب‌شده در جدول است");
  assert.equal(await row.evaluate((r) => r.classList.contains("row-focus")), true, "ردیف مشخص شده است");

  // پس از مدت کوتاه، مشخص‌کردن ردیف برداشته می‌شود
  await page.waitForFunction(() => !document.querySelector("tr.row-focus"), null, { timeout: 6000 });
  assert.deepEqual(pageErrors, []);
});

test("مشتری حذف‌شده و سفارش قفل‌شده‌اش در نوار نیستند، ولی در جدول می‌مانند", async () => {
  const page = await openApp();
  const items = await page.$$eval(".attention-item", (els) => els.map((e) => e.textContent));
  assert.equal(items.some((t) => t.includes("قفل‌شده")), false);
  await page.evaluate(() => document.querySelector('.nav-item[data-page="orders"]').click());
  await page.waitForTimeout(150);
  assert.equal(await page.locator('#ordersBody tr[data-order-key="۱۴۰۵-۰۰۸"]').count(), 1, "سفارش قفل‌شده در جدول می‌ماند");
  assert.deepEqual(pageErrors, []);
});
