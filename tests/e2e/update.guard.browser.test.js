// تست مرورگری محافظ نسخه (Chromium). داده‌ها نمونه‌اند؛ کانتکست موقت است و سرور لازم نیست.
// سناریوها:
//  ۱. وقتی نسخه‌ی جدید سرویس‌ورکر جایگزین می‌شود، تب باز قبلی دوباره بارگذاری می‌شود و کد قدیمی‌اش از کار می‌افتد.
//  ۲. اگر داده‌ی مهاجرت‌شده بعد از آن با ساختار قدیمی برگردد (نوشتن تب قدیمی)، مهاجرت خودکار انجام نمی‌شود و
//     داده تغییری نمی‌کند؛ بازیابی صریح از نسخه‌ی پیش از مهاجرت آن را مجاز می‌کند.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "../..");
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const SKIP = new Set([".git", ".github", "backend", "tests", "docs", "node_modules"]);

let server, base, browser, oldRoot, nextRoot, serveRoot;
const contexts = [];
const pageErrors = [];

// نسخه‌ی کپی‌شده با شماره‌ی نسخه‌ی سرویس‌ورکر مشخص. کد صفحه همان فایل‌های فعلی است؛ آزمون مکانیزم جایگزینی سرویس‌ورکر را بررسی می‌کند.
function makeCopy(version) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dokhtyar-copy-"));
  fs.cpSync(ROOT, dir, { recursive: true, filter: (src) => !SKIP.has(path.basename(src)) || src === ROOT });
  const swPath = path.join(dir, "sw.js");
  const sw = fs.readFileSync(swPath, "utf8").replace(/const VERSION = "v[^"]+";/, `const VERSION = "${version}";`);
  fs.writeFileSync(swPath, sw);
  return dir;
}
const currentVersion = () => fs.readFileSync(path.join(ROOT, "sw.js"), "utf8").match(/const VERSION = "([^"]+)"/)[1];

before(async () => {
  oldRoot = makeCopy("v3.2.18-old");
  nextRoot = makeCopy("v3.2.35-next");
  serveRoot = oldRoot;
  server = http.createServer((req, res) => {
    const clean = decodeURIComponent(req.url.split("?")[0]);
    const p = path.join(serveRoot, clean === "/" ? "index.html" : clean);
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
  fs.rmSync(oldRoot, { recursive: true, force: true });
  fs.rmSync(nextRoot, { recursive: true, force: true });
});

async function newPage(legacy = null) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: "allow" });
  contexts.push(ctx);
  if (legacy) {
    await ctx.addInitScript((payload) => {
      if (!sessionStorage.getItem("seeded")) {
        localStorage.setItem("dokhtyar.v2", payload);
        sessionStorage.setItem("seeded", "1");
      }
    }, JSON.stringify(legacy));
  }
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.__dialog = (d) => d.accept();
  page.on("dialog", (d) => page.__dialog(d));
  return page;
}

async function waitReady(page) {
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 15000 }).catch(() => {});
}

const legacy = () => ({
  customers: [{ name: "مریم نمونه", phone: "", count: 0, last: "—", state: "فعال", note: "" }, { name: "نگار نمونه", phone: "", count: 0, last: "—", state: "فعال", note: "" }],
  orders: [
    { id: "۱۴۰۵-۰۰۱", customer: "مریم نمونه", type: "sewing", desc: "دوخت", created: "۱۴۰۵/۰۸/۱۰", due: "۱۴۰۵/۰۸/۱۴", status: "progress", price: 1000 },
    { id: "۱۴۰۵-۰۰۲", customer: "نگار نمونه", type: "repair", desc: "تعمیر", created: "۱۴۰۵/۰۸/۱۱", due: "۱۴۰۵/۰۸/۱۵", status: "ready", price: 500 },
  ],
  staff: [],
  transactions: [],
  settings: {},
});

test("نسخه‌ی جدید سرویس‌ورکر تب باز را بارگذاری مجدد نمی‌کند و کش نسل قبلی برای تب‌های باز حفظ می‌شود", async () => {
  serveRoot = oldRoot;
  const page = await newPage();
  await page.goto(base + "/index.html");
  await waitReady(page);
  await page.evaluate(() => { window.__oldTab = "still-here"; });
  let navigations = 0;
  page.on("framenavigated", (f) => { if (f === page.mainFrame()) navigations += 1; });

  serveRoot = ROOT;
  await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update())).catch(() => {});
  await page.waitForFunction(() => document.querySelector("#toast")?.textContent.includes("نسخه‌ی جدید"), null, { timeout: 30000 });
  await page.waitForTimeout(800);

  assert.equal(await page.evaluate(() => window.__oldTab), "still-here", "تب بارگذاری مجدد نشده است");
  assert.equal(navigations, 0, "هیچ ناوبری خودکاری رخ نداده است");
  const keys = await page.evaluate(() => caches.keys());
  assert.ok(keys.includes(`dokhtyar-${currentVersion()}`), "کش نسخه‌ی جدید فعال است");
  assert.ok(keys.includes("dokhtyar-v3.2.18-old"), "کش نسل قبلی برای تب‌های باز حفظ شده است");
  assert.deepEqual(pageErrors, []);
  serveRoot = oldRoot;
});

test("بنر به‌روزرسانی بدون بارگذاری مجدد ظاهر می‌شود؛ تازه‌سازی با فرم باز فقط با تأیید انجام می‌شود", async () => {
  serveRoot = ROOT;
  const page = await newPage();
  const dialogs = [];
  page.__dialog = (d) => { dialogs.push(d.message()); d.dismiss(); };
  await page.goto(base + "/index.html");
  await waitReady(page);
  await page.evaluate(() => { window.__tab = "same-page"; });

  serveRoot = nextRoot;
  await page.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update())).catch(() => {});
  await page.waitForSelector("#updateBanner:not([hidden])", { timeout: 30000 });
  assert.equal(await page.evaluate(() => window.__tab), "same-page", "صفحه خودکار بارگذاری مجدد نشده است");

  // فرم باز است: رد تأیید باید صفحه را دست‌نخورده نگه دارد
  await page.evaluate(() => openModal("order"));
  await page.click("#updateRefreshBtn");
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.__tab), "same-page", "با رد تأیید، صفحه بارگذاری مجدد نمی‌شود");
  assert.equal(await page.evaluate(() => document.querySelector("#orderForm").classList.contains("show")), true, "فرم باز مانده است");
  assert.match(dialogs.at(-1) || "", /فرم باز/);

  // با تأیید، تازه‌سازی انجام می‌شود
  page.__dialog = (d) => d.accept();
  await Promise.all([page.waitForEvent("load", { timeout: 15000 }), page.click("#updateRefreshBtn")]);
  await page.waitForFunction(() => document.body && document.body.hasAttribute("data-ready"), null, { timeout: 15000 });
  assert.equal(await page.evaluate(() => window.__tab), undefined, "با تأیید کاربر صفحه تازه شده است");
  assert.deepEqual(pageErrors, []);
  serveRoot = oldRoot;
});

test("داده‌ی مهاجرت‌شده که با ساختار قدیمی برگشته، بدون بازیابی صریح مهاجرت یا بازنویسی نمی‌شود", async () => {
  serveRoot = ROOT;
  const page = await newPage(legacy());
  await page.goto(base + "/index.html");
  await waitReady(page);
  // بار اول: مهاجرت انجام می‌شود و نشانه‌ی مهاجرت ثبت می‌شود
  assert.equal(await page.evaluate(() => state.customers.every((c) => typeof c.id === "string")), true);
  const snapshotsBefore = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("dokhtyar.premigration.v1.")).length);
  assert.equal(snapshotsBefore, 1);

  // شبیه‌سازی نوشتن تب قدیمی: داده‌ی بدون شناسه با همان قالب قدیمی روی داده‌ی فعلی نوشته می‌شود
  await page.evaluate(async () => {
    const old = JSON.parse(JSON.stringify(state));
    old.customers.forEach((c) => { delete c.id; });
    old.orders.forEach((o) => { delete o.customerId; });
    await LocalStore.saveConfirmed(old);
  });

  // بارگذاری مجدد: مهاجرت خودکار نباید اجرا شود
  await page.goto(base + "/index.html");
  await waitReady(page);
  assert.equal(await page.evaluate(() => state.customers.some((c) => c.id)), false, "شناسه‌ای ساخته نشده");
  assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("dokhtyar.premigration.v1.")).length), 1, "نسخه‌ی تازه‌ای ساخته نشده");
  assert.equal(await page.evaluate(() => document.querySelector("#migrationText").hidden), false, "پیام توقف دیده می‌شود");
  assert.match(await page.evaluate(() => document.querySelector("#migrationText").textContent), /قبلاً به ساختار جدید/);

  // تغییر در این حالت ثبت نمی‌شود
  await page.evaluate(() => document.querySelector('.nav-item[data-page="customers"]').click());
  await page.locator("#customersBody tr").first().locator("[data-delete-customer]").click();
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => state.customers.some((c) => c.deletedAt)), false);

  // بازیابی صریح از نسخه‌ی پیش از مهاجرت مجاز است و دوباره به ساختار جدید می‌برد
  page.__dialog = (d) => (d.type() === "prompt" ? d.accept("بازیابی") : d.accept());
  await page.evaluate(() => document.querySelector("#snapshotList .snapshot-row button").click());
  await page.waitForTimeout(600);
  assert.equal(await page.evaluate(() => state.customers.every((c) => typeof c.id === "string")), true);
  assert.equal(await page.evaluate(() => document.querySelector("#migrationText").hidden), true);
  assert.deepEqual(pageErrors, []);
});
