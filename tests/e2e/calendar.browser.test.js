// تست مرورگری تقویم کاری (حالت محلی): جای‌گذاری سفارش روی روز تحویل، دیرکرد، تحویل‌شده/لغوشده/بدون تاریخ،
// فیلترها، ناوبری ماه/هفته، انتخاب روز، باز شدن جزئیات سفارش، و نبود سرریز افقی در موبایل.
// داده‌ها ساختگی‌اند و تاریخ‌ها نسبت به امروز ساخته می‌شوند؛ هیچ داده‌ی واقعی یا تاریخ ثابتی استفاده نمی‌شود.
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

// سفارش‌های ساختگی با تاریخ نسبت به امروز. شناسه‌ها در حالت محلی همان کلیدند.
async function seedOrders(page) {
  await page.evaluate(() => {
    const today = DueStatus.todayIso();
    const at = (n) => Jalali.isoToJalaliString(Calendar.addDaysIso(today, n));
    const base = { price: 0, paid: 0, measures: {}, created: "۱۴۰۵/۰۱/۰۱", customer_deleted: false };
    state.orders = [
      { ...base, id: "T-LATE", customer: "دیرکرد نمونه", type: "sewing", desc: "کت", status: "progress", due: at(-3) },
      { ...base, id: "T-TODAY-1", customer: "امروز یک", type: "sewing", desc: "پیراهن", status: "waiting", due: at(0) },
      { ...base, id: "T-TODAY-2", customer: "امروز دو", type: "repair", desc: "زیپ", status: "ready", due: at(0) },
      { ...base, id: "T-TODAY-3", customer: "امروز سه", type: "sewing", desc: "دامن", status: "progress", due: at(0) },
      { ...base, id: "T-NEAR", customer: "نزدیک", type: "repair", desc: "شلوار", status: "waiting", due: at(2) },
      { ...base, id: "T-DONE", customer: "تحویل شده", type: "sewing", desc: "مانتو", status: "delivered", due: at(0) },
      { ...base, id: "T-CANCEL", customer: "لغو شده", type: "sewing", desc: "لغو", status: "cancelled", due: at(0) },
      { ...base, id: "T-NODUE", customer: "بدون تاریخ", type: "repair", desc: "بی‌تاریخ", status: "waiting", due: "تعیین نشده" },
    ];
    renderAll();
  });
}

test("تقویم از منوی اصلی باز می‌شود و امروز را نشان می‌دهد", async () => {
  const page = await openApp();
  await seedOrders(page);
  await page.click('.nav-item[data-page="calendar"]');
  assert.equal(await page.evaluate(() => document.getElementById("calendar").classList.contains("active")), true);
  const range = await page.textContent("#calRange");
  assert.ok(range.length > 0, "عنوان بازه نمایش داده شود");
  assert.equal(await page.locator(".cal-cell.today").count(), 1, "یک روز امروز علامت خورده باشد");
});

test("سفارش روی روز تحویلش قرار می‌گیرد؛ دیرکرد در بالا نمایش داده می‌شود", async () => {
  const page = await openApp();
  await seedOrders(page);
  await page.click('.nav-item[data-page="calendar"]');
  // امروز: سه سفارش فعال + یکی تحویل‌شده = ۴؛ لغوشده و بدون‌تاریخ نباید شمرده شوند
  assert.equal(await page.locator(".cal-cell.today .cal-count").textContent(), "۴");
  assert.equal(await page.locator("#calLate").isVisible(), true);
  assert.equal(await page.locator("#calLate [data-cal-order]").count(), 1);
  assert.match(await page.textContent("#calLate"), /دیرکرد/);
  assert.equal(await page.locator('[data-cal-order="T-CANCEL"]').count(), 0, "سفارش لغوشده در تقویم نیست");
  assert.equal(await page.locator('[data-cal-order="T-NODUE"]').count(), 0, "سفارش بدون تاریخ در شبکه نیست");
  // سفارش‌های بدون تاریخ هنوز در داده‌ها هستند
  assert.equal(await page.evaluate(() => state.orders.some((o) => o.id === "T-NODUE")), true);
});

test("تحویل‌شده با کلاس جدا و بدون وضعیت فعال نمایش داده می‌شود", async () => {
  const page = await openApp();
  await seedOrders(page);
  await page.click('.nav-item[data-page="calendar"]');
  await page.click('.cal-cell.today');
  const done = page.locator('#calDay [data-cal-order="T-DONE"]');
  assert.equal(await done.count(), 1);
  assert.match(await done.getAttribute("class"), /\bdone\b/);
});

test("فیلتر تعمیر فقط سفارش‌های تعمیر را نشان می‌دهد", async () => {
  const page = await openApp();
  await seedOrders(page);
  await page.click('.nav-item[data-page="calendar"]');
  await page.click('[data-cal-kind="repair"]');
  assert.equal(await page.getAttribute('[data-cal-kind="repair"]', "aria-pressed"), "true");
  // امروز فقط یک سفارش تعمیر دارد (T-TODAY-2)؛ شمارش روز و فهرست روز باید همین را نشان دهند
  assert.equal(await page.locator(".cal-cell.today .cal-count").textContent(), "۱");
  await page.click(".cal-cell.today");
  const keys = await page.$$eval("#calDay [data-cal-order]", (els) => els.map((e) => e.dataset.calOrder));
  assert.deepEqual(keys, ["T-TODAY-2"]);
});

test("فیلتر باز/تحویل‌شده کار می‌کند", async () => {
  const page = await openApp();
  await seedOrders(page);
  await page.click('.nav-item[data-page="calendar"]');
  await page.click('[data-cal-state="delivered"]');
  await page.click(".cal-cell.today");
  const keys = await page.$$eval("#calDay [data-cal-order]", (els) => els.map((e) => e.dataset.calOrder));
  assert.deepEqual(keys, ["T-DONE"]);
});

test("ناوبری ماه: قبل/بعد و امروز", async () => {
  const page = await openApp();
  await seedOrders(page);
  await page.click('.nav-item[data-page="calendar"]');
  const initial = await page.textContent("#calRange");
  await page.click('[data-cal="next"]');
  const next = await page.textContent("#calRange");
  assert.notEqual(next, initial);
  await page.click('[data-cal="prev"]');
  assert.equal(await page.textContent("#calRange"), initial);
  await page.click('[data-cal="next"]');
  await page.click('[data-cal="today"]');
  assert.equal(await page.textContent("#calRange"), initial);
  assert.equal(await page.locator(".cal-cell.today .cal-count").textContent(), "۴");
});

test("نمای هفته ۷ روز را نشان می‌دهد و امروز همچنان شمارش درست دارد", async () => {
  const page = await openApp();
  await seedOrders(page);
  await page.click('.nav-item[data-page="calendar"]');
  await page.click('[data-cal-view="week"]');
  assert.equal(await page.locator(".cal-wday").count(), 7);
  assert.equal(await page.locator(".cal-wday.today .cal-count").textContent(), "۴");
  await page.click('[data-cal="next"]');
  assert.equal(await page.locator(".cal-wday").count(), 7);
});

test("کلیک روی سفارش، جزئیات همان سفارش را باز می‌کند", async () => {
  const page = await openApp();
  await seedOrders(page);
  await page.click('.nav-item[data-page="calendar"]');
  await page.click('#calDay [data-cal-order="T-TODAY-1"]');
  assert.equal(await page.evaluate(() => document.getElementById("orderDetail").classList.contains("active")), true);
  assert.equal(await page.evaluate(() => state.detailKey), "T-TODAY-1");
});

test("موبایل: بدون سرریز افقی و با فهرست روز انتخابی", async () => {
  const page = await openApp({ width: 390, height: 844 });
  await seedOrders(page);
  // در موبایل دکمه‌ی تقویم در نوار پایین نیست؛ از دکمه‌ی بالای صفحه باز می‌شود
  await page.click('.round-btn[data-page="calendar"]');
  assert.equal(await page.evaluate(() => document.getElementById("calendar").classList.contains("active")), true);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, `سرریز افقی: ${overflow}px`);
  await page.click('[data-cal-view="week"]');
  const overflowWeek = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflowWeek <= 0, `سرریز افقی هفته: ${overflowWeek}px`);
  assert.ok(await page.locator("#calDay").isVisible());
});

test("بدون خطای صفحه", () => {
  assert.deepEqual(pageErrors, []);
});
