// تست مرورگری: انتقال داده‌ی حالت محلی از یک origin به origin دیگر با پشتیبان رمزشده.
// هر origin (از جمله دامنه و پورت) انبار localStorage و کلید IndexedDB جدا دارد؛ پس تنها راه انتقال، فایل پشتیبان است.
// این تست مدل انتقال از GitHub Pages به Vercel را شبیه‌سازی می‌کند (دو پورت مختلف = دو origin).
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const playwright = require("playwright");
const { installSimulation, assertFallbackAllowed } = require("./engine-capabilities.js");

const ROOT = path.resolve(__dirname, "../..");
const ENGINE = process.env.BROWSER || "chromium";
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const PASS = "گذرواژه‌ی-آزمون-۱۴۰۵";

let servers = [];
let browser;
const contexts = [];
const pageErrors = [];
let baseA, baseB;

function makeServer() {
  return http.createServer((req, res) => {
    const clean = decodeURIComponent(req.url.split("?")[0]);
    const p = path.join(ROOT, clean === "/" ? "index.html" : clean);
    fs.readFile(p, (err, data) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] || "application/octet-stream", "Cache-Control": "no-store" });
      res.end(data);
    });
  });
}

before(async () => {
  // دو سرور روی دو پورت = دو origin جدا؛ همان مدل GitHub Pages و Vercel
  const a = makeServer();
  const b = makeServer();
  servers = [a, b];
  await new Promise((r) => a.listen(0, "127.0.0.1", r));
  await new Promise((r) => b.listen(0, "127.0.0.1", r));
  baseA = `http://127.0.0.1:${a.address().port}`;
  baseB = `http://127.0.0.1:${b.address().port}`;
  browser = await playwright[ENGINE].launch();
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close();
  servers.forEach((s) => s.close());
});

async function openApp(base) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  contexts.push(ctx);
  await installSimulation(ctx);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("dialog", (d) => (d.type() === "prompt" ? d.accept("بازگردانی") : d.accept()));
  await page.goto(base + "/index.html");
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  await page.waitForFunction(() => LocalStore.isReady(), null, { timeout: 15000 });
  return page;
}

async function createOrder(page, { customer, desc, price, deposit }) {
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.fill('#orderForm [name=customer]', customer);
  await page.fill('#orderForm [name=description]', desc);
  await page.fill('#orderForm [name=price]', price);
  if (deposit) await page.fill('#orderForm [name=deposit]', deposit);
  await page.click('#orderForm button[type=submit]');
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
}

// وضعیت قابل مقایسه‌ی داده (شناسه‌ها، نام‌ها، مبلغ‌ها و پیوندها)
const snapshot = (page) => page.evaluate(() => ({
  customers: state.customers.map((c) => ({ id: c.id, name: c.name, phone: c.phone, deletedAt: c.deletedAt || null })),
  orders: state.orders.map((o) => ({ id: o.id, customer: o.customer, customerId: o.customerId, price: o.price, deposit: o.deposit ?? null, payments: (o.payments || []).length })),
  staff: state.staff.map((s) => ({ id: s.id, name: s.name })),
  transactions: state.transactions.length,
}));

async function seedOriginA() {
  const page = await openApp(baseA);
  await createOrder(page, { customer: "انتقال-الف", desc: "کت", price: "3000000", deposit: "1000000" });
  await createOrder(page, { customer: "انتقال-الف", desc: "شلوار", price: "800000" });
  await createOrder(page, { customer: "انتقال-ب", desc: "پیراهن", price: "500000" });
  return page;
}

async function exportEncryptedFromA(page) {
  await page.evaluate(() => { go("settings"); document.querySelectorAll("details").forEach((d) => { d.open = true; }); });
  await page.fill("#backupPassword", PASS);
  await page.fill("#backupPassword2", PASS);
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 15000 }),
    page.click("#exportEncryptedBtn"),
  ]);
  const file = path.join(os.tmpdir(), `dokhtyar-transfer-${process.pid}-${Date.now()}.json`);
  await download.saveAs(file);
  return file;
}

async function verifyAndRestoreOnB(page, file, password) {
  await page.evaluate(() => { go("settings"); document.querySelectorAll("details").forEach((d) => { d.open = true; }); });
  await page.setInputFiles("#backupCheckFile", file);
  await page.fill("#backupCheckPassword", password);
  await page.click("#backupCheckBtn");
  await page.waitForFunction(() => {
    const t = document.getElementById("backupMsg").textContent.trim();
    return t !== "" && t !== "در حال بررسی…";
  }, null, { timeout: 20000 });
  return page.textContent("#backupMsg");
}

test("پشتیبان رمزشده از origin قدیمی به origin جدید منتقل می‌شود و همه‌ی داده‌ها یکسان می‌مانند", async () => {
  const pageA = await seedOriginA();
  const before = await snapshot(pageA);
  const file = await exportEncryptedFromA(pageA);
  try {
    const raw = fs.readFileSync(file, "utf8");
    assert.equal(raw.includes("انتقال-الف"), false, "فایل رمزشده متن ساده ندارد");

    const pageB = await openApp(baseB);
    const empty = await snapshot(pageB);
    assert.notDeepEqual(empty, before, "origin جدید داده‌ی نمونه‌ی خودش را دارد و داده‌ی قدیمی خودکار منتقل نشده است");

    const durable = await pageB.evaluate(() => LocalStore.getStatus().persistent === true);
    if (!durable) {
      // WebKit در CI کلید را نگه نمی‌دارد: بازگردانی باید غیرفعال و fail-closed بماند؛ انتقال کامل فقط روی موتورهای دارای کلید تأیید می‌شود
      assertFallbackAllowed("ذخیره‌ی رمزشده‌ی دائمی (CryptoKey در IndexedDB)", "انتقال پشتیبان بین origin");
      await verifyAndRestoreOnB(pageB, file, PASS);
      assert.equal(await pageB.isDisabled("#backupRestoreBtn"), true, "در حالت فقط‌نشست بازگردانی غیرفعال است");
      assert.deepEqual(await snapshot(pageB), empty, "هیچ داده‌ای نوشته یا بازگردانی نشد");
      return;
    }

    const msg = await verifyAndRestoreOnB(pageB, file, PASS);
    assert.match(msg, /فایل رمزشده معتبر است/);
    await pageB.click("#backupRestoreBtn");
    await pageB.waitForFunction(() => document.getElementById("backupMsg").textContent.includes("بازگردانی شد"), null, { timeout: 20000 });
    await pageB.reload();
    await pageB.waitForSelector("body[data-ready]", { timeout: 15000 });
    await pageB.waitForFunction(() => LocalStore.isReady(), null, { timeout: 15000 });

    assert.deepEqual(await snapshot(pageB), before, "داده‌ها بعد از انتقال و بارگذاری مجدد یکسان‌اند");
    assert.deepEqual(await snapshot(pageA), before, "origin قدیمی دست‌نخورده است");
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test("گذرواژه‌ی اشتباه فایل را رد می‌کند و origin جدید هیچ داده‌ای نمی‌گیرد", async () => {
  const pageA = await seedOriginA();
  const file = await exportEncryptedFromA(pageA);
  try {
    const pageB = await openApp(baseB);
    const msg = await verifyAndRestoreOnB(pageB, file, "گذرواژه‌ی-اشتباه");
    assert.match(msg, /گذرواژه|رمزگشایی|نامعتبر|نشد/);
    assert.equal(await pageB.isVisible("#backupRestoreBtn"), false, "دکمه‌ی بازگردانی نمی‌آید");
    assert.notDeepEqual((await snapshot(pageB)).customers.map((c) => c.name), ["انتقال-الف", "انتقال-ب"]);
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test("هیچ خطای صفحه‌ای در طول انتقال نبوده است", () => {
  assert.deepEqual(pageErrors, []);
});
