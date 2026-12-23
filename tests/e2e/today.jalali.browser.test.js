// تست مرورگری: تاریخ امروز شمسی از ساعت دستگاه (ساعت ثابت با page.clock).
// سفارش و تراکنش جدید تاریخ امروز را می‌گیرند، نمودار ماه و سال واقعی را نشان می‌دهد و تاریخ‌های قبلی تغییر نمی‌کنند.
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
const contexts = [];
const pageErrors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

// داده‌ی قدیمی با تاریخ ثابت؛ نباید پس از بارگذاری تغییر کند
const OLD_CREATED = "۱۴۰۵/۰۱/۰۱";
function seed() {
  return {
    customers: [{ name: "مشتری قدیمی", phone: "", count: 1, last: "—", state: "فعال", note: "" }],
    orders: [{ id: "۱۴۰۵-۰۰۱", customer: "مشتری قدیمی", type: "sewing", desc: "قدیمی", created: OLD_CREATED, due: "۱۴۰۵/۰۲/۱۰", status: "delivered", price: 100000 }],
    staff: [],
    transactions: [{ id: 1, date: "۱۴۰۵/۰۱/۰۱", kind: "income", category: "سایر", amount: 1000, note: "قدیمی" }],
    settings: {},
  };
}

async function openAt(now) {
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
  page.on("dialog", (d) => d.accept());
  await page.clock.setFixedTime(now);
  await page.goto(base + "/index.html");
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  return page;
}

const lastHalfLabel = (page) => page.evaluate(() => {
  document.querySelector("#monthlyRange").value = "half";
  document.querySelector("#monthlyRange").dispatchEvent(new Event("change"));
  const spans = [...document.querySelectorAll("#monthlyLabels span")];
  return spans[spans.length - 1]?.textContent.trim();
});

test("نمودار ماهانه ماه و سال واقعی ساعت دستگاه را نشان می‌دهد (تغییر ماه و سال)", async () => {
  // ۱۷ آبان ۱۴۰۵ → آخرین ماه بازه‌ی شش‌ماهه آبان است
  let page = await openAt(new Date(2026, 10, 17, 10, 0));
  assert.equal(await lastHalfLabel(page), "آبان");
  // ۶ آذر ۱۴۰۵ → آذر
  page = await openAt(new Date(2026, 11, 6, 10, 0));
  assert.equal(await lastHalfLabel(page), "آذر");
  // ۲۱ مارس ۲۰۲۶ = نوروز ۱۴۰۵ → سال ۱۴۰۵، فروردین
  page = await openAt(new Date(2026, 2, 21, 10, 0));
  assert.equal(await lastHalfLabel(page), "فروردین");
  // ۲۰ مارس ۲۰۲۶ = ۱۴۰۴/۱۲/۲۹ → سال ۱۴۰۴، اسفند
  page = await openAt(new Date(2026, 2, 20, 10, 0));
  assert.equal(await lastHalfLabel(page), "اسفند");
  assert.deepEqual(pageErrors, []);
});

test("سفارش و تراکنش جدید تاریخ امروز ساعت دستگاه را می‌گیرند و داده‌ی قبلی تغییر نمی‌کند", async () => {
  const page = await openAt(new Date(2026, 10, 17, 10, 0));
  // سفارش جدید
  await goPage(page, "orders");
  await page.click("#addOrderBtn");
  await page.fill('#orderForm input[name="customer"]', "مشتری امروز");
  await page.fill('#orderForm input[name="description"]', "دوخت آزمون");
  await page.fill('#orderForm input[name="price"]', "1000");
  await page.click('#orderForm button[type="submit"]');
  await sleep(250);
  const created = await page.evaluate(() => state.orders.find((o) => o.customer === "مشتری امروز")?.created);
  assert.equal(created, "۱۴۰۵/۰۸/۲۶", "تاریخ ثبت سفارش جدید امروز شمسی دستگاه است");

  // تراکنش جدید با تاریخ خالی
  await goPage(page, "finance");
  await page.click("#addTxBtn");
  await page.fill('#txForm input[name="amount"]', "5000");
  await page.click('#txForm button[type="submit"]');
  await sleep(250);
  const txDate = await page.evaluate(() => state.transactions.at(-1)?.date);
  assert.equal(txDate, "۱۴۰۵/۰۸/۲۶", "تاریخ پیش‌فرض تراکنش امروز شمسی دستگاه است");

  // داده‌ی قدیمی دست‌نخورده
  const old = await page.evaluate(() => ({ o: state.orders.find((x) => x.id === "۱۴۰۵-۰۰۱").created, t: state.transactions.find((x) => x.id === 1).date }));
  assert.equal(old.o, OLD_CREATED);
  assert.equal(old.t, "۱۴۰۵/۰۱/۰۱");
  assert.deepEqual(pageErrors, []);
});
