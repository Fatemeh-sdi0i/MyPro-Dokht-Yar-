// تست مرورگری: چاپ رسید سفارش و رسید پرداخت (حالت محلی). window.print تقلید می‌شود و داده‌ی نمونه است.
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

async function openApp() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  contexts.push(ctx);
  await installSimulation(ctx);
  // window.print در محیط آزمایش اجرا نمی‌شود؛ فراخوانی و HTML رسید در لحظه‌ی چاپ ثبت می‌شود
  await ctx.addInitScript(() => {
    window.__printCalls = 0;
    window.__printHtml = "";
    window.print = () => {
      window.__printCalls += 1;
      window.__printHtml = document.getElementById("receiptArea").innerHTML;
    };
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("dialog", (d) => d.accept());
  await page.goto(base + "/index.html");
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  await page.waitForFunction(() => LocalStore.isReady(), null, { timeout: 15000 });
  return page;
}

async function createOrderWithPayments(page, name) {
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.fill("#orderForm [name=customer]", name);
  await page.fill("#orderForm [name=description]", "دوخت لباس مجلسی");
  await page.fill("#orderForm [name=price]", "8500000");
  await page.click("#orderForm button[type=submit]");
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
  const key = await page.evaluate((n) => orderKey(state.orders.find((o) => o.customer === n && !o.deletedAt)), name);
  for (const [amount, note] of [["2000000", "بیعانه"], ["1000000", "نقدی"]]) {
    await page.evaluate((k) => openOrderDetail(k), key);
    await page.click("[data-od-pay]");
    await page.waitForSelector("#paymentForm.show");
    await page.fill("#paymentForm [name=amount]", amount);
    await page.fill("#paymentForm [name=note]", note);
    await page.click("#paymentForm button[type=submit]");
    await page.waitForFunction(() => !document.getElementById("paymentForm").classList.contains("show"), null, { timeout: 15000 });
  }
  return key;
}

test("رسید سفارش: دکمه‌ی چاپ، HTML رسید با مبالغ و مانده، و فقط رسید در حالت چاپ دیده می‌شود", async () => {
  const page = await openApp();
  const key = await createOrderWithPayments(page, "رسید-الف تست");
  await page.evaluate((k) => openOrderDetail(k), key);
  await page.waitForSelector("[data-print-order]");

  const money = await page.evaluate(() => ({ total: formatMoney(8500000), paid: formatMoney(3000000), balance: formatMoney(5500000), first: formatMoney(2000000) }));
  await page.click("[data-print-order]");
  assert.equal(await page.evaluate(() => window.__printCalls), 1, "window.print یک بار صدا زده شد");
  const html = await page.evaluate(() => window.__printHtml);
  for (const expected of ["رسید سفارش", "مزون دوخت‌یار", "رسید-الف تست", "دوخت لباس مجلسی", money.total, money.paid, money.balance, money.first, "بیعانه", "نقدی", "مانده حساب"]) {
    assert.ok(html.includes(expected), `رسید باید شامل «${expected}» باشد`);
  }
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  assert.equal(await page.evaluate(() => document.getElementById("receiptArea").innerHTML), "", "پس از afterprint، رسید از صفحه پاک می‌شود");

  // روی صفحه رسید پنهان است
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById("receiptArea")).display), "none");
  // در حالت چاپ فقط رسید دیده می‌شود
  await page.emulateMedia({ media: "print" });
  await page.evaluate(() => { document.getElementById("receiptArea").innerHTML = "<article class=\"receipt\">x</article>"; });
  const visible = await page.evaluate(() => [...document.body.children]
    .filter((el) => getComputedStyle(el).display !== "none").map((el) => el.id || el.tagName));
  assert.deepEqual(visible, ["receiptArea"], "در چاپ فقط رسید دیده می‌شود: " + visible.join(","));
  await page.emulateMedia({ media: "screen" });
  assert.deepEqual(pageErrors, [], pageErrors.join(" | "));
});

test("رسید پرداخت: هر پرداخت دکمه‌ی چاپ دارد و رسید آن مبلغ همان پرداخت و مانده‌ی فعلی را نشان می‌دهد", async () => {
  const page = await openApp();
  const key = await createOrderWithPayments(page, "رسید-ب تست");
  await page.evaluate((k) => openOrderDetail(k), key);
  await page.waitForSelector("[data-print-payment]");
  assert.equal(await page.locator("[data-print-payment]").count(), 2, "یک دکمه برای هر پرداخت");

  const money = await page.evaluate(() => ({ second: formatMoney(1000000), balance: formatMoney(5500000) }));
  await page.locator("[data-print-payment]").nth(1).click();
  assert.equal(await page.evaluate(() => window.__printCalls), 1);
  const html = await page.evaluate(() => window.__printHtml);
  for (const expected of ["رسید پرداخت", "رسید-ب تست", money.second, "نقدی", money.balance, "شماره پرداخت:", "امضای دریافت‌کننده"]) {
    assert.ok(html.includes(expected), `رسید پرداخت باید شامل «${expected}» باشد`);
  }
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  assert.equal(await page.evaluate(() => document.getElementById("receiptArea").innerHTML), "", "پاک‌سازی پس از چاپ");
  assert.deepEqual(pageErrors, [], pageErrors.join(" | "));
});
