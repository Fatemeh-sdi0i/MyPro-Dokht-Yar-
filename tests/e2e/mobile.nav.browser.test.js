// تست مرورگری ناوبری موبایل (منوی همبرگری Stitch، عرض ۳۹۰) و بررسی دسکتاپ (عرض ۱۲۸۰).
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
let server, base, browser;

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
  await page.evaluate(() => go("orders"));
  return page;
}

const PAGES = ["dashboard", "orders", "calendar", "customers", "coworkers", "finance", "reports", "settings"];
const DESKTOP_PAGES = PAGES;
const contexts = [];
const pageErrors = [];

const visiblePages = (page) => page.$$eval(".nav-item", (els) => els.filter((e) => getComputedStyle(e).display !== "none").map((e) => e.dataset.page));
const drawerHidden = (page) => page.$eval("#mNavDrawer", (e) => e.hidden);
const ariaExpanded = (page) => page.$eval("#mNavBtn", (e) => e.getAttribute("aria-expanded"));
const overflowPx = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const activePage = (page) => page.$eval(".page.active", (e) => e.id);

test("موبایل ۳۹۰: نوار پایین پنهان است و همبرگر Stitch در بالای صفحه دیده می‌شود", async () => {
  const page = await openApp({ width: 390, height: 844 }, true);
  assert.equal(await page.$eval(".sidebar", (e) => getComputedStyle(e).display), "none", "نوار پایین پنهان است");
  assert.equal(await page.$eval("#mNavBtn", (e) => getComputedStyle(e).display !== "none"), true, "همبرگر دیده می‌شود");
  assert.equal(await page.$eval(".m-header", (e) => getComputedStyle(e).position), "sticky", "سربرگ موبایل چسبان است");
  assert.equal(await ariaExpanded(page), "false", "در ابتدا منو بسته است");
  assert.equal(await drawerHidden(page), true);
  assert.deepEqual(pageErrors, []);
});

test("موبایل ۳۹۰: با باز کردن همبرگر، هشت صفحه‌ی برنامه در منو دیده می‌شوند", async () => {
  const page = await openApp({ width: 390, height: 844 }, true);
  await page.click("#mNavBtn");
  assert.equal(await drawerHidden(page), false, "منو باز شد");
  assert.equal(await ariaExpanded(page), "true");
  const items = await page.$$eval("#mNavDrawer [data-goto]", (els) => els.filter((e) => getComputedStyle(e).display !== "none").map((e) => e.dataset.goto));
  assert.deepEqual([...items].sort(), [...PAGES].sort());
  assert.deepEqual(pageErrors, []);
});

test("موبایل ۳۹۰: انتخاب صفحه از منو، آن را باز و منو را می‌بندد و گزینه‌ی فعال را نشان می‌دهد", async () => {
  const page = await openApp({ width: 390, height: 844 }, true);
  await page.click("#mNavBtn");
  await page.click('#mNavDrawer [data-goto="finance"]');
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "finance");
  assert.equal(await activePage(page), "finance");
  assert.equal(await drawerHidden(page), true, "منو بعد از انتخاب بسته شد");
  assert.equal(await ariaExpanded(page), "false");
  const cls = await page.$eval('#mNavDrawer [data-goto="finance"]', (e) => e.className);
  assert.ok(cls.includes("bg-light-primary-container"), "گزینه‌ی صفحه‌ی فعال رنگ شراب دارد");
  assert.deepEqual(pageErrors, []);
});

test("موبایل ۳۹۰: Escape منو را می‌بندد و همبرگر دوباره آن را باز می‌کند", async () => {
  const page = await openApp({ width: 390, height: 844 }, true);
  await page.click("#mNavBtn");
  await page.keyboard.press("Escape");
  assert.equal(await drawerHidden(page), true);
  assert.equal(await ariaExpanded(page), "false", "aria-expanded برگشت");
  await page.click("#mNavBtn");
  assert.equal(await drawerHidden(page), false, "دوباره باز شد");
  assert.deepEqual(pageErrors, []);
});

test("موبایل ۳۹۰: هیچ سرریز افقی در صفحه‌ها و در حالت باز بودن منو نیست", async () => {
  const page = await openApp({ width: 390, height: 844 }, true);
  assert.equal(await overflowPx(page), 0, "صفحه‌ی سفارش‌ها بدون سرریز افقی است");
  await page.click("#mNavBtn");
  assert.equal(await overflowPx(page), 0, "با منوی باز سرریز افقی نیست");
  await page.keyboard.press("Escape");
  await goPage(page, "finance");
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "finance");
  assert.equal(await overflowPx(page), 0, "صفحه‌ی امور مالی بدون سرریز افقی است");
  assert.deepEqual(pageErrors, []);
});

test("دسکتاپ ۱۲۸۰: نوار کناری نیست؛ سربرگ Stitch با هشت گزینه‌ی افقی دیده می‌شود", async () => {
  const page = await openApp({ width: 1280, height: 900 }, false);
  assert.equal(await page.$eval(".sidebar", (e) => getComputedStyle(e).display), "none", "نوار کناری پنهان است");
  assert.equal(await page.$eval(".m-header", (e) => getComputedStyle(e).display), "block", "سربرگ Stitch دیده می‌شود");
  assert.equal(await page.$eval("#mNavBtn", (e) => getComputedStyle(e.closest(".m-header")).position), "sticky");
  const navItems = await page.$$eval(".m-header nav [data-goto]", (els) => els.filter((e) => getComputedStyle(e).display !== "none" && e.getClientRects().length).map((e) => e.dataset.goto));
  assert.deepEqual(navItems, DESKTOP_PAGES);
  assert.equal(await overflowPx(page), 0);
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
