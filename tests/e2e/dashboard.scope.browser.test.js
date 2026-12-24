// تست مرورگری محدوده‌ی صفحه‌ها: سه بلوک داشبورد (ثبت سفارش جدید، تحویل‌های نزدیک، پنل دوخت‌یار)
// باید فقط داخل صفحه‌ی داشبورد باشند، و هر هفت صفحه فقط محتوای خودشان را نشان دهند.
// فقط ساختار و نمایش را بررسی می‌کند؛ هیچ داده یا منطق برنامه را تغییر نمی‌دهد.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const { goPage } = require("./home-nav-helpers");

const ROOT = path.resolve(__dirname, "../..");
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const PAGES = ["dashboard", "orders", "customers", "calendar", "coworkers", "finance", "reports", "settings"];
// در موبایل سربرگ داشبورد جای خود را به سربرگ سراسری (.m-header) می‌دهد که در همه‌ی صفحه‌ها دیده می‌شود
const DASHBOARD_BLOCKS = [".dash-hero", ".dash-cta"];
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
  return page;
}

// تعداد عناصر دیده‌شده (نه داخل ancestor با display:none)
const shownCount = (page, sel) => page.$$eval(sel, (els) => els.filter((e) => e.getClientRects().length > 0).length);
const overflowPx = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
async function openPage(page, id) {
  // تقویم در موبایل در نوار پایین نیست؛ همان گزینه‌ی قابل‌مشاهده (نوار یا دکمه‌ی بالا) را می‌زنیم
  await goPage(page, id);
  await page.waitForFunction((want) => document.querySelector(".page.active")?.id === want, id);
}

test("ساختار: همه‌ی صفحه‌ها زیر <main> و بلوک‌های داشبورد داخل #dashboard", async () => {
  const page = await openApp({ width: 1280, height: 900 }, false);
  // هفت صفحه‌ی اصلی به‌علاوه‌ی جزئیات سفارش و جزئیات همکار (بدون زبانه‌ی ناوبری، با go باز می‌شوند)
  assert.equal(await page.$$eval(".page", (ps) => ps.length), PAGES.length + 2, "هفت صفحه به‌علاوه‌ی جزئیات سفارش و همکار");
  assert.equal(await page.$$eval(".page", (ps) => ps.every((p) => p.parentElement?.tagName === "MAIN")), true, "همه‌ی صفحه‌ها مستقیم زیر <main>");
  for (const sel of DASHBOARD_BLOCKS) {
    assert.equal(await page.$eval(sel, (e) => e.closest(".page")?.id), "dashboard", `${sel} داخل #dashboard است`);
  }
});

test("دسکتاپ ۱۲۸۰: هر هفت صفحه فقط محتوای خودش را نشان می‌دهد", async () => {
  const page = await openApp({ width: 1280, height: 900 }, false);
  for (const id of PAGES) {
    await openPage(page, id);
    assert.equal(await page.$$eval(".page.active", (ps) => ps.length), 1, `${id}: یک صفحه‌ی فعال`);
    assert.equal(await shownCount(page, `#${id}`), 1, `${id}: خود صفحه دیده شود`);
    for (const sel of DASHBOARD_BLOCKS) {
      const want = id === "dashboard" ? 1 : 0;
      assert.equal(await shownCount(page, sel), want, `${id}: ${sel} ${want ? "باید" : "نباید"} دیده شود`);
    }
    assert.equal(await overflowPx(page), 0, `${id}: بدون اسکرول افقی`);
  }
});

test("موبایل ۳۹۰: بلوک‌های داشبورد فقط در داشبورد و بدون سرریز افقی", async () => {
  const page = await openApp({ width: 390, height: 844 }, true);
  for (const id of ["dashboard", "orders", "customers"]) {
    await openPage(page, id);
    for (const sel of DASHBOARD_BLOCKS) {
      const want = id === "dashboard" ? 1 : 0;
      assert.equal(await shownCount(page, sel), want, `${id}: ${sel} ${want ? "باید" : "نباید"} دیده شود`);
    }
    assert.equal(await shownCount(page, ".m-header"), 1, `${id}: سربرگ موبایل دیده شود`);
    assert.equal(await overflowPx(page), 0, `${id}: بدون اسکرول افقی`);
  }
});

test("بدون خطای صفحه (pageerror) در طول تست‌ها", () => {
  assert.deepEqual(pageErrors, []);
});
