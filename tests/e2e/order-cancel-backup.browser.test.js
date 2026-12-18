// تست مرورگری: سفارش لغوشده در پشتیبان ساده و رمزشده، بازیابی و بازگشت وضعیت.
// هیچ‌کدام از پرداخت‌ها، تاریخچه و اطلاعات سفارش نباید تغییر ناخواسته کنند.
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
const PASS = "گذرواژه‌ی-لغو-۱۴۰۵";
const NAME = "لغو-پشتیبان";

let servers = [];
let browser;
let baseA, baseB;
const contexts = [];
const pageErrors = [];
let dialogs = [];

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
  page.on("dialog", (d) => {
    dialogs.push(d.message());
    if (d.type() === "prompt") d.accept("بازگردانی");
    else d.accept();
  });
  await page.goto(base + "/index.html");
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  await page.waitForFunction(() => LocalStore.isReady(), null, { timeout: 15000 });
  return page;
}

async function seedCancelledOrder(page) {
  await page.evaluate(() => go("orders"));
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
  await page.fill('#orderForm [name=customer]', NAME);
  await page.fill('#orderForm [name=description]', "کت لغو و بیعانه");
  await page.fill('#orderForm [name=price]', "1000000");
  await page.fill('#orderForm [name=deposit]', "300000");
  await page.click('#orderForm button[type=submit]');
  await page.waitForFunction(() => !document.getElementById("orderForm").classList.contains("show"), null, { timeout: 15000 });
  const id = await page.evaluate((n) => state.orders.find((o) => o.customer === n && !o.deletedAt).id, NAME);
  await page.evaluate((i) => openOrderDetail(i), id);
  await page.waitForSelector("#odTitle");
  await page.click("#orderDetailStatusBtn"); // در حال دوخت
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("در حال دوخت"), null, { timeout: 15000 });
  await page.click('[data-od-status="cancel"]');
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("لغو شده"), null, { timeout: 15000 });
  return id;
}

// آنچه نباید با لغو یا بازیابی تغییر کند
const keepSnapshot = (page, id) => page.evaluate((i) => {
  const o = state.orders.find((x) => x.id === i);
  const { status, history, ...rest } = o;
  return JSON.parse(JSON.stringify(rest));
}, id);
const orderNow = (page, id) => page.evaluate((i) => {
  const o = state.orders.find((x) => x.id === i);
  return { status: o.status, payments: o.payments, history: o.history };
}, id);

async function exportFile(page, kind) {
  await page.evaluate(() => { go("settings"); document.querySelectorAll("details").forEach((d) => { d.open = true; }); });
  let download;
  if (kind === "encrypted") {
    await page.fill("#backupPassword", PASS);
    await page.fill("#backupPassword2", PASS);
    [download] = await Promise.all([page.waitForEvent("download", { timeout: 15000 }), page.click("#exportEncryptedBtn")]);
  } else {
    [download] = await Promise.all([page.waitForEvent("download", { timeout: 15000 }), page.click("#exportBtn")]);
  }
  const file = path.join(os.tmpdir(), `dokhtyar-cancel-${kind}-${process.pid}-${Date.now()}.json`);
  await download.saveAs(file);
  return file;
}

async function restoreOn(page, file, password) {
  await page.evaluate(() => { go("settings"); document.querySelectorAll("details").forEach((d) => { d.open = true; }); });
  await page.setInputFiles("#backupCheckFile", file);
  if (password) await page.fill("#backupCheckPassword", password);
  await page.click("#backupCheckBtn");
  await page.waitForFunction(() => {
    const t = document.getElementById("backupMsg").textContent.trim();
    return t !== "" && t !== "در حال بررسی…";
  }, null, { timeout: 20000 });
  return page.textContent("#backupMsg");
}

test("لغو سفارش پرداخت‌ها، تاریخچه و اطلاعات سفارش را تغییر نمی‌دهد و بازگشت به «در انتظار» همچنان سالم است", async () => {
  dialogs = [];
  const page = await openApp(baseA);
  const id = await seedCancelledOrder(page);
  const after = await orderNow(page, id);
  assert.equal(after.status, "cancelled");
  assert.equal(after.payments.length, 1, "بیعانه‌ی ثبت‌شده حذف نشده است");
  assert.equal(after.payments[0].amount, 300000);
  const last = after.history.at(-1);
  assert.equal(last.field, "status");
  assert.equal(last.from, "progress");
  assert.equal(last.to, "cancelled");
  assert.match(dialogs.at(-1), /لغو شود/);
  await page.click('[data-od-status="restore"]');
  await page.waitForFunction(() => document.getElementById("toast").textContent.includes("در انتظار شروع"), null, { timeout: 15000 });
  const restored = await orderNow(page, id);
  assert.equal(restored.status, "waiting");
  assert.deepEqual(restored.payments, after.payments, "پرداخت‌ها بعد از بازگشت هم دست‌نخورده‌اند");
  assert.equal(restored.history.length, after.history.length + 1, "بازگشت هم در تاریخچه ثبت شده است");
});

test("پشتیبان رمزشده: سفارش لغوشده با همه‌ی اطلاعات بازیابی می‌شود و وضعیت آن تغییر نمی‌کند", async () => {
  const pageA = await openApp(baseA);
  const id = await seedCancelledOrder(pageA);
  const before = { ...(await orderNow(pageA, id)), keep: await keepSnapshot(pageA, id) };
  const file = await exportFile(pageA, "encrypted");
  try {
    assert.equal(fs.readFileSync(file, "utf8").includes(NAME), false, "فایل رمزشده متن ساده ندارد");
    const pageB = await openApp(baseB);
    const durable = await pageB.evaluate(() => LocalStore.getStatus().persistent === true);
    if (!durable) {
      assertFallbackAllowed("ذخیره‌ی رمزشده‌ی دائمی (CryptoKey در IndexedDB)", "بازیابی سفارش لغوشده از پشتیبان رمزشده");
      await restoreOn(pageB, file, PASS);
      assert.equal(await pageB.isDisabled("#backupRestoreBtn"), true);
      return;
    }
    const msg = await restoreOn(pageB, file, PASS);
    assert.match(msg, /فایل رمزشده معتبر است/);
    await pageB.click("#backupRestoreBtn");
    await pageB.waitForFunction(() => document.getElementById("backupMsg").textContent.includes("بازگردانی شد"), null, { timeout: 20000 });
    await pageB.reload();
    await pageB.waitForSelector("body[data-ready]", { timeout: 15000 });
    await pageB.waitForFunction(() => LocalStore.isReady(), null, { timeout: 15000 });
    const restoredId = await pageB.evaluate((n) => state.orders.find((o) => o.customer === n && !o.deletedAt).id, NAME);
    const got = await orderNow(pageB, restoredId);
    assert.equal(got.status, "cancelled", "وضعیت لغو شده حفظ شد");
    assert.deepEqual(got.payments, before.payments);
    assert.deepEqual(got.history, before.history);
    assert.deepEqual(await keepSnapshot(pageB, restoredId), before.keep);
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test("پشتیبان ساده: سفارش لغوشده معتبر شناخته می‌شود و وضعیت آن بعد از بازیابی تغییر نمی‌کند", async () => {
  const pageA = await openApp(baseA);
  const id = await seedCancelledOrder(pageA);
  const before = { ...(await orderNow(pageA, id)), keep: await keepSnapshot(pageA, id) };
  const file = await exportFile(pageA, "plain");
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    const exported = raw.orders.find((o) => o.id === id);
    assert.equal(exported.status, "cancelled", "خروجی ساده وضعیت cancelled را دارد");

    const pageB = await openApp(baseB);
    const durable = await pageB.evaluate(() => LocalStore.getStatus().persistent === true);
    if (!durable) {
      assertFallbackAllowed("ذخیره‌ی رمزشده‌ی دائمی (CryptoKey در IndexedDB)", "بازیابی ساده");
      await restoreOn(pageB, file, "");
      assert.equal(await pageB.isDisabled("#backupRestoreBtn"), true);
      return;
    }
    const msg = await restoreOn(pageB, file, "");
    assert.match(msg, /معتبر است/);
    await pageB.click("#backupRestoreBtn");
    await pageB.waitForFunction(() => document.getElementById("backupMsg").textContent.includes("بازگردانی شد"), null, { timeout: 20000 });
    await pageB.reload();
    await pageB.waitForSelector("body[data-ready]", { timeout: 15000 });
    await pageB.waitForFunction(() => LocalStore.isReady(), null, { timeout: 15000 });
    const restoredId = await pageB.evaluate((n) => state.orders.find((o) => o.customer === n && !o.deletedAt).id, NAME);
    const got = await orderNow(pageB, restoredId);
    assert.equal(got.status, "cancelled");
    assert.deepEqual(got.payments, before.payments);
    assert.deepEqual(got.history, before.history);
    assert.deepEqual(await keepSnapshot(pageB, restoredId), before.keep);
  } finally {
    fs.rmSync(file, { force: true });
  }
});

test("هیچ خطای صفحه‌ای در طول آزمون‌ها نبوده است", () => {
  assert.deepEqual(pageErrors, []);
});
