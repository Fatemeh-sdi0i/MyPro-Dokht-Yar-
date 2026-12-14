// تست مرورگری آزادسازی پشتیبان داخلی (PR-0، حالت محلی): S2 → P0 (ساخت و دانلود) → P1 (بررسی) → P2 (آزادسازی).
// گزینه‌های ناموفق (فایل اشتباه، گذرواژه‌ی اشتباه، لغو، بارگذاری مجدد) هم بررسی می‌شوند.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { chromium } = require("playwright");
const { openSettingsDetails } = require("./settings-helpers");

const ROOT = process.env.DOKHTYAR_ROOT || path.resolve(__dirname, "../..");
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json" };
const V3 = "dokhtyar.v3";
const BACKUP = "dokhtyar.backup.v3";
const PENDING = "dokhtyar.pendingRelease.v1";
const PHONE = "09121234567";
const FIRST = "مشتری-اولیه-آزادسازی";
const LATER = "مشتری-بعد-از-بازگردانی";
const PASS = "گذرواژه-نگهداری-۱۲۳";

let server, base, browser;
const contexts = [];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dokhtyar-release-"));

before(async () => {
  server = http.createServer((req, res) => {
    const clean = req.url.split("?")[0];
    const p = path.join(ROOT, clean === "/" ? "index.html" : clean);
    fs.readFile(p, (err, data) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] || "application/octet-stream" });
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
  fs.rmSync(tmp, { recursive: true, force: true });
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label, timeout = 12000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(100);
  }
  throw new Error("زمان انتظار تمام شد: " + label);
}

// همه‌ی تأییدها پذیرفته می‌شوند؛ پرسش متنی «بازگردانی» است
async function openApp(storageSeed = null) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: "allow" });
  contexts.push(ctx);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("dialog", async (d) => {
    if (d.type() === "prompt") return d.accept("بازگردانی");
    return d.accept();
  });
  await page.goto(base + "/index.html");
  await waitFor(() => page.evaluate(() => document.readyState === "complete"), "بارگذاری صفحه");
  return { ctx, page, errors };
}

async function addCustomer(page, name) {
  await page.click('.nav-item[data-page="customers"]');
  await page.click("#addCustomerBtn");
  await page.fill("#customerForm input[name=name]", name);
  await page.fill("#customerForm input[name=phone]", PHONE);
  await page.click("#customerForm button[type=submit]");
  await waitFor(() => page.evaluate((n) => (document.querySelector("#customersBody")?.textContent || "").includes(n), name), "نمایش " + name);
  await page.click('.nav-item[data-page="settings"]');
}

async function downloadPlainBackup(page) {
  await openSettingsDetails(page);
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#exportBtn")]);
  const file = path.join(tmp, "plain-" + Date.now() + ".json");
  await dl.saveAs(file);
  return file;
}

async function restoreFromFile(page, file) {
  await page.setInputFiles("#backupCheckFile", file);
  await openSettingsDetails(page);
  await page.click("#backupCheckBtn");
  await waitFor(async () => page.evaluate(() => !document.querySelector("#backupRestoreBtn").hidden && !document.querySelector("#backupRestoreBtn").disabled), "دکمه‌ی بازگردانی");
  await openSettingsDetails(page);
  await page.click("#backupRestoreBtn");
  await waitFor(() => page.evaluate(() => /بازگردانی شد/.test(document.querySelector("#backupMsg").textContent)), "پیام موفقیت بازگردانی");
}

const raw = (page, key) => page.evaluate((k) => localStorage.getItem(k), key);
const releaseMsg = (page) => page.textContent("#releaseMsg");
// پیامی که بعد از یک اقدام تازه نوشته شده؛ پیام قبلی قبول نمی‌شود
async function nextMsg(page, prev) {
  await waitFor(async () => (await releaseMsg(page)) !== prev, "پیام تازه‌ی بررسی");
  return releaseMsg(page);
}

// یک بازگردانی کامل تا وضعیت S2 (داده‌ی قبلی در BACKUP، داده‌ی بازگردانی‌شده در V3)
async function reachS2(page) {
  await addCustomer(page, FIRST);
  const plain = await downloadPlainBackup(page); // فایل ساده‌ای که شامل FIRST است
  await addCustomer(page, LATER);
  await openSettingsDetails(page);
  await restoreFromFile(page, plain);
  assert.notEqual(await raw(page, BACKUP), null, "پشتیبان داخلی ساخته شد");
  return plain;
}

test("آزادسازی کامل: ساخت فایل، بررسی با فایل و گذرواژه‌ی درست، آزادسازی؛ V3 تغییری نمی‌کند", async () => {
  const { page, errors } = await openApp();
  const plain = await reachS2(page);

  await openSettingsDetails(page);
  await page.click("#internalCheckBtn");
  await waitFor(() => page.evaluate(() => /فرق دارد/.test(document.querySelector("#internalState").textContent)), "وضعیت S2");
  assert.equal(await page.isVisible("#releaseBox"), true, "بخش آزادسازی برای S2 دیده می‌شود");
  const v3Before = await raw(page, V3);

  // P0: گذرواژه‌ی ناهمخوان رد می‌شود
  await page.fill("#releasePass1", PASS);
  await page.fill("#releasePass2", PASS + "x");
  await page.click("#releasePrepareBtn");
  assert.match(await releaseMsg(page), /یکسان نیستند/);
  assert.equal(await raw(page, PENDING), null, "هیچ رکوردی نوشته نشد");

  // P0: گذرواژه‌ی درست، فایل دانلود می‌شود و رکورد پیش از دانلود ثبت شده است
  await page.fill("#releasePass2", PASS);
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#releasePrepareBtn")]);
  const release = path.join(tmp, "release-" + Date.now() + ".json");
  await dl.saveAs(release);
  assert.ok((await raw(page, PENDING)) !== null, "رکورد انتظار ثبت شده");
  assert.ok((await raw(page, BACKUP)) !== null, "پشتیبان داخلی هنوز هست");
  assert.match(await page.textContent("#releasePendingText"), /ساخته شده/);

  // P1: فایل ساده‌ی اشتباه پذیرفته نمی‌شود
  const beforeWrong = await releaseMsg(page);
  await page.setInputFiles("#releaseFile", plain);
  await page.fill("#releaseVerifyPass", PASS);
  await page.click("#releaseVerifyBtn");
  await nextMsg(page, beforeWrong);
  assert.equal(await page.getAttribute("#releaseMsg", "data-error"), "1");
  assert.equal(await page.isDisabled("#releaseReleaseBtn"), true);

  // P1: فایل درست با گذرواژه‌ی اشتباه
  const beforePass = await releaseMsg(page);
  await page.setInputFiles("#releaseFile", release);
  await page.fill("#releaseVerifyPass", PASS + "-اشتباه");
  await page.click("#releaseVerifyBtn");
  assert.match(await nextMsg(page, beforePass), /گذرواژه|نادرست|خراب/);
  assert.equal(await page.getAttribute("#releaseMsg", "data-error"), "1");

  // P1: فایل درست با گذرواژه‌ی درست
  const beforeOk = await releaseMsg(page);
  await page.fill("#releaseVerifyPass", PASS);
  await page.click("#releaseVerifyBtn");
  assert.match(await nextMsg(page, beforeOk), /تأیید شد/);
  assert.equal(await page.getAttribute("#releaseMsg", "data-error"), "0");

  // P2: بدون تیک، دکمه غیرفعال است
  assert.equal(await page.isDisabled("#releaseReleaseBtn"), true, "بدون تیک آزادسازی ممکن نیست");
  await page.check("#releaseConfirm");
  assert.equal(await page.isDisabled("#releaseReleaseBtn"), false);
  await page.click("#releaseReleaseBtn");
  await waitFor(async () => (await raw(page, BACKUP)) === null, "حذف پشتیبان داخلی");
  assert.equal(await raw(page, PENDING), null, "رکورد انتظار هم پاک شد");
  assert.equal(await raw(page, V3), v3Before, "داده‌ی فعلی تغییر نکرد");

  // بعد از آزادسازی، بازگردانی دوباره ممکن است و وضعیت پشتیبان S0 است
  const gate = await page.evaluate(() => LocalStore.restoreGate());
  assert.equal(gate, null);
  assert.equal(await page.isVisible("#releaseBox"), false);
  assert.deepEqual(errors, [], "خطای صفحه نبود");
});

test("لغو و بارگذاری مجدد: رکورد آماده‌سازی بعد از بارگذاری مجدد می‌ماند؛ پشتیبان داخلی دست‌نخورده است", async () => {
  const { page, errors } = await openApp();
  await reachS2(page);
  await openSettingsDetails(page);
  await page.click("#internalCheckBtn");
  await page.waitForSelector("#releaseBox:not([hidden])");

  await page.fill("#releasePass1", PASS);
  await page.fill("#releasePass2", PASS);
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#releasePrepareBtn")]);
  await dl.saveAs(path.join(tmp, "cancel-" + Date.now() + ".json"));
  const bakBefore = await raw(page, BACKUP);
  assert.ok(await raw(page, PENDING));

  // بارگذاری مجدد صفحه: رکورد هنوز معتبر است و همان وضعیت «ساخته شده» را نشان می‌دهد
  await page.reload();
  await waitFor(() => page.evaluate(() => document.readyState === "complete"), "بارگذاری مجدد");
  await page.click('.nav-item[data-page="settings"]'); // بعد از بارگذاری، صفحه روی داشبورد است
  await openSettingsDetails(page);
  await page.click("#internalCheckBtn");
  await waitFor(() => page.evaluate(() => /ساخته شده/.test(document.querySelector("#releasePendingText").textContent)), "نمایش رکورد بعد از بارگذاری مجدد");
  assert.equal(await page.isDisabled("#releaseReleaseBtn"), true);
  assert.equal(await raw(page, BACKUP), bakBefore, "پشتیبان داخلی دست‌نخورده است");

  // لغو: فقط رکورد پاک می‌شود
  await page.click("#releaseCancelBtn");
  await waitFor(async () => (await raw(page, PENDING)) === null, "پاک‌شدن رکورد با لغو");
  assert.equal(await raw(page, BACKUP), bakBefore, "پشتیبان داخلی بعد از لغو هم دست‌نخورده است");
  assert.deepEqual(errors, [], "خطای صفحه نبود");
});

test("تغییر فایل بعد از تأیید، تأیید را باطل می‌کند؛ بارگذاری مجدد هم تأیید نشست قبلی را معتبر نگه نمی‌دارد", async () => {
  const { page, errors } = await openApp();
  const plain = await reachS2(page);
  await openSettingsDetails(page);
  await page.click("#internalCheckBtn");
  await page.waitForSelector("#releaseBox:not([hidden])");

  await page.fill("#releasePass1", PASS);
  await page.fill("#releasePass2", PASS);
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#releasePrepareBtn")]);
  const release = path.join(tmp, "switch-" + Date.now() + ".json");
  await dl.saveAs(release);

  // تأیید درست
  const prevOk = await releaseMsg(page);
  await page.setInputFiles("#releaseFile", release);
  await page.fill("#releaseVerifyPass", PASS);
  await page.click("#releaseVerifyBtn");
  assert.match(await nextMsg(page, prevOk), /تأیید شد/);
  await page.check("#releaseConfirm");
  assert.equal(await page.isDisabled("#releaseReleaseBtn"), false, "بعد از تأیید و تیک، آزادسازی باز است");

  // تغییر فایل: تأیید باطل، تیک غیرفعال، آزادسازی بسته، رکورد به بررسی‌نشده برمی‌گردد
  const beforeSwitch = await releaseMsg(page);
  await page.setInputFiles("#releaseFile", plain);
  assert.match(await nextMsg(page, beforeSwitch), /باطل/);
  assert.equal(await page.isChecked("#releaseConfirm"), false);
  assert.equal(await page.isDisabled("#releaseConfirm"), true);
  assert.equal(await page.isDisabled("#releaseReleaseBtn"), true);
  const status = await page.evaluate(() => LocalStore.pendingReleaseStatus());
  assert.equal(status.status, "pending");

  // بررسی دوباره با فایل درست، سپس بارگذاری مجدد: تأیید نشست قبلی معتبر نیست
  const beforeAgain = await releaseMsg(page);
  await page.setInputFiles("#releaseFile", release);
  await page.fill("#releaseVerifyPass", PASS);
  await page.click("#releaseVerifyBtn");
  assert.match(await nextMsg(page, beforeAgain), /تأیید شد/);
  await page.check("#releaseConfirm");

  await page.reload();
  await waitFor(() => page.evaluate(() => document.readyState === "complete"), "بارگذاری مجدد");
  await page.click('.nav-item[data-page="settings"]');
  await openSettingsDetails(page);
  await page.click("#internalCheckBtn");
  await waitFor(() => page.evaluate(() => /ساخته شده و هنوز بررسی نشده/.test(document.querySelector("#releasePendingText").textContent)), "رکورد بعد از بارگذاری مجدد بررسی‌نشده است");
  assert.equal(await page.isDisabled("#releaseConfirm"), true);
  assert.equal(await page.isDisabled("#releaseReleaseBtn"), true, "بدون بررسی در همین نشست، آزادسازی بسته است");
  assert.deepEqual(errors, [], "خطای صفحه نبود");
});
