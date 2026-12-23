// تست مرورگری ناوبری موبایل و پنل «بیشتر» (عرض ۳۹۰) و بررسی دسکتاپ (عرض ۱۲۸۰).
// فقط نمایش و رفتار ناوبری را بررسی می‌کند؛ هیچ داده یا منطق برنامه را تغییر نمی‌دهد.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const { goPage } = require("./home-nav-helpers");

const ROOT = path.resolve(__dirname, "../..");
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const MOBILE_BAR = ["dashboard", "orders", "customers"];
const MORE_PAGES = ["calendar", "coworkers", "finance", "reports", "settings"];
const HIDDEN_IN_BAR = ["calendar", "coworkers", "finance", "reports", "settings"];
// دسکتاپ: تقویم و همکاران در نوار کناری‌اند؛ در موبایل هر دو در پنل «بیشتر» هستند
const DESKTOP_PAGES = ["dashboard", "orders", "calendar", "customers", "coworkers", "finance", "reports", "settings"];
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

async function openApp(viewport, mobile) {
  const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, serviceWorkers: "allow" });
  contexts.push(ctx);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  await page.goto(base + "/index.html");
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  // نوار پایین و منوی «بیشتر» در صفحه‌ی خانه نیستند (خانه منوی بالای خودش را دارد)
  await page.evaluate(() => go("orders"));
  return page;
}

const visiblePages = (page) => page.$$eval(".nav-item", (els) => els.filter((e) => getComputedStyle(e).display !== "none").map((e) => e.dataset.page));
const sheetHidden = (page) => page.$eval("#moreSheet", (e) => e.hidden);
const ariaExpanded = (page) => page.$eval("#navMore", (e) => e.getAttribute("aria-expanded"));
const overflowPx = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const activePage = (page) => page.$eval(".page.active", (e) => e.id);

test("موبایل ۳۹۰: نوار پایین دقیقاً چهار آیتم دارد و «بیشتر» آخرین آن است", async () => {
  const page = await openApp({ width: 390, height: 844 }, true);
  assert.deepEqual(await visiblePages(page), MOBILE_BAR);
  assert.equal(await page.$eval("#navMore", (e) => getComputedStyle(e).display !== "none"), true, "دکمه‌ی «بیشتر» دیده می‌شود");
  assert.equal(await ariaExpanded(page), "false", "در ابتدا پنل بسته است");
  assert.equal(await sheetHidden(page), true);
  assert.deepEqual(pageErrors, []);
});

test("موبایل ۳۹۰: تقویم، همکاران، امور مالی، گزارش‌ها و تنظیمات در پنل «بیشتر» هستند", async () => {
  const page = await openApp({ width: 390, height: 844 }, true);
  const inBar = await page.$$eval(".nav-item", (els) => els.filter((e) => getComputedStyle(e).display === "none").map((e) => e.dataset.page));
  assert.deepEqual(inBar.sort(), [...HIDDEN_IN_BAR].sort(), "این چهار صفحه در نوار پنهان‌اند");
  await page.click("#navMore");
  const items = await page.$$eval(".more-item", (els) => els.map((e) => e.dataset.page));
  assert.deepEqual(items, MORE_PAGES);
  assert.deepEqual(pageErrors, []);
});

test("موبایل ۳۹۰: «بیشتر» پنل را باز می‌کند و aria-expanded متناسب با وضعیت تغییر می‌کند", async () => {
  const page = await openApp({ width: 390, height: 844 }, true);
  await page.click("#navMore");
  assert.equal(await sheetHidden(page), false, "پنل باز شده است");
  assert.equal(await ariaExpanded(page), "true");
  await page.keyboard.press("Escape");
  assert.equal(await sheetHidden(page), true);
  assert.equal(await ariaExpanded(page), "false", "با بسته‌شدن، aria-expanded برمی‌گردد");
  assert.deepEqual(pageErrors, []);
});

test("موبایل ۳۹۰: انتخاب گزینه‌ی پنل، صفحه را باز و پنل را می‌بندد", async () => {
  const page = await openApp({ width: 390, height: 844 }, true);
  await page.click("#navMore");
  await page.click('.more-item[data-page="finance"]');
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "finance");
  assert.equal(await activePage(page), "finance");
  assert.equal(await sheetHidden(page), true, "پنل بسته شد");
  assert.equal(await ariaExpanded(page), "false");
  assert.equal(await page.$eval("#navMore", (e) => e.classList.contains("active")), true, "«بیشتر» برای صفحه‌ی داخل پنل فعال است");
  assert.deepEqual(pageErrors, []);
});

test("موبایل ۳۹۰: Escape پنل را می‌بندد", async () => {
  const page = await openApp({ width: 390, height: 844 }, true);
  await page.click("#navMore");
  await page.keyboard.press("Escape");
  assert.equal(await sheetHidden(page), true);
  assert.deepEqual(pageErrors, []);
});

test("موبایل ۳۹۰: کلیک روی پس‌زمینه پنل را می‌بندد", async () => {
  const page = await openApp({ width: 390, height: 844 }, true);
  await page.click("#navMore");
  // گوشه‌ی بالا-چپ پس‌زمینه است؛ پنل پایین صفحه قرار دارد
  await page.click(".more-backdrop", { position: { x: 8, y: 8 } });
  assert.equal(await sheetHidden(page), true, "پنل با کلیک روی پس‌زمینه بسته شد");
  assert.equal(await ariaExpanded(page), "false");
  assert.deepEqual(pageErrors, []);
});

test("موبایل ۳۹۰: هنگام باز بودن پنل، اسکرول صفحه تغییر نمی‌کند و پنل کل صفحه را می‌پوشاند", async () => {
  const page = await openApp({ width: 390, height: 844 }, true);
  const before = await page.evaluate(() => window.scrollY);
  await page.click("#navMore");
  const after = await page.evaluate(() => window.scrollY);
  assert.equal(after, before, "اسکرول صفحه بعد از باز شدن پنل تغییری نکرده است");
  const cover = await page.$eval(".more-sheet", (e) => {
    const r = e.getBoundingClientRect();
    return { position: getComputedStyle(e).position, top: r.top, left: r.left, width: r.width, height: r.height, w: innerWidth, h: innerHeight };
  });
  assert.equal(cover.position, "fixed");
  assert.ok(cover.top <= 0 && cover.left <= 0 && cover.width >= cover.w && cover.height >= cover.h, "پنل تمام صفحه را می‌پوشاند");
  assert.deepEqual(pageErrors, []);
});

test("موبایل ۳۹۰: هیچ سرریز افقی در صفحه‌ها و در حالت باز بودن پنل نیست", async () => {
  const page = await openApp({ width: 390, height: 844 }, true);
  assert.equal(await overflowPx(page), 0, "داشبورد بدون سرریز افقی است");
  await page.click("#navMore");
  assert.equal(await overflowPx(page), 0, "با پنل باز سرریز افقی نیست");
  await page.keyboard.press("Escape");
  await goPage(page, "orders");
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orders");
  assert.equal(await overflowPx(page), 0, "صفحه‌ی سفارش‌ها بدون سرریز افقی است");
  assert.deepEqual(pageErrors, []);
});

test("دسکتاپ ۱۲۸۰: دکمه‌ی «بیشتر» نمایش داده نمی‌شود و هر هفت گزینه‌ی ناوبری دیده می‌شوند", async () => {
  const page = await openApp({ width: 1280, height: 900 }, false);
  assert.equal(await page.$eval("#navMore", (e) => getComputedStyle(e).display), "none", "«بیشتر» در دسکتاپ پنهان است");
  assert.deepEqual(await visiblePages(page), DESKTOP_PAGES);
  assert.equal(await sheetHidden(page), true);
  assert.deepEqual(pageErrors, []);
});

test("دسکتاپ ۱۲۸۰: کلیک مستقیم روی گزینه‌های ناوبری همچنان کار می‌کند", async () => {
  const page = await openApp({ width: 1280, height: 900 }, false);
  await goPage(page, "finance");
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "finance");
  assert.equal(await activePage(page), "finance");
  assert.equal(await overflowPx(page), 0);
  assert.deepEqual(pageErrors, []);
});
