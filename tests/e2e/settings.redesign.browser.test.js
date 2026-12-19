const { openSettingsDetails } = require("./settings-helpers");
// تست مرورگری بازطراحی صفحه‌ی تنظیمات (حالت محلی، ۱۲۸۰ و ۳۹۰).
// بررسی می‌کند: همه‌ی شناسه‌ها و نام فیلدهای مورد استفاده‌ی JS و تست‌ها هنوز موجودند،
// نسخه‌ی محصول نمایش داده می‌شود، انتخاب فایل نام فایل را نشان می‌دهد، چیدمان واکنش‌گراست،
// دکمه‌های مخفی مخفی می‌مانند، و رفتار فرم‌ها (ذخیره‌ی اطلاعات مزون و عدم‌تطابق گذرواژه) تغییر نکرده است.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "../..");
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };

// همه‌ی شناسه‌هایی که در نسخه‌ی قبلی صفحه بودند، به‌علاوه‌ی شناسه‌های جدید
const REQUIRED_IDS = [
  "settingsForm", "syncPanel", "syncLocked", "syncDeleteUnreadable", "syncEncryption", "syncPending", "syncNowBtn",
  "rejectedBox", "rejectedCount", "rejectedList", "backupReminder", "migrationText", "persistText",
  "recoveryPanel", "recoveryText", "recoveryCounts", "recoveryImport", "recoveryUndo", "exportBtn", "logoutBtn",
  "importBtn", "resetBtn", "backupPassword", "backupPassword2", "exportEncryptedBtn", "backupCheckFile",
  "backupCheckPassword", "backupCheckBtn", "backupMsg", "backupRestoreBtn", "backupRestoreNote", "snapshotList",
  "downloadSnapshotBtn", "appVersion", "backupFileName",
];
const REQUIRED_NAMES = ["shopName", "ownerName", "phone", "address", "currency"];
const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
const toFa = (s) => String(s).replace(/\d/g, (d) => PERSIAN_DIGITS[d]);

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

async function openSettings(viewport, mobile, { remote = false } = {}) {
  const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, serviceWorkers: "allow" });
  contexts.push(ctx);
  if (remote) {
    await ctx.route("**/js/config.js", (r) => r.fulfill({ contentType: "application/javascript", body: 'window.DOKHTYAR_CONFIG = { remote: true, apiBase: "" };' }));
  }
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  await page.goto(base + "/index.html");
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  await page.evaluate(() => (document.querySelector('.nav-item[data-page="settings"]') || document.querySelector('.more-item[data-page="settings"]')).click());
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "settings");
  return page;
}

const shownCount = (page, sel) => page.$$eval(sel, (els) => els.filter((e) => e.getClientRects().length > 0).length);
// checkVisibility is false for controls hidden by a closed <details>; getClientRects is not.
const renderedCount = (page, sel) => page.$$eval(sel, (els) => els.filter((e) => e.checkVisibility()).length);
const overflowPx = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const gridTracks = (page) => page.$eval("#settings .set-grid", (e) => getComputedStyle(e).gridTemplateColumns.trim().split(/\s+/).length);

test("همه‌ی شناسه‌ها و نام فیلدهای قبلی حفظ شده‌اند و هر شناسه یک‌بار است", async () => {
  const page = await openSettings({ width: 1280, height: 900 }, false);
  for (const id of REQUIRED_IDS) {
    assert.equal(await page.$$eval(`#${id}`, (els) => els.length), 1, `#${id} باید یک‌بار وجود داشته باشد`);
  }
  for (const name of REQUIRED_NAMES) {
    assert.equal(await page.$$eval(`#settingsForm [name="${name}"]`, (els) => els.length), 1, `فیلد ${name}`);
  }
});

test("حالت محلی: شش کارت دیده می‌شود و بخش همگام‌سازی و دکمه‌های مخصوص سرور مخفی‌اند", async () => {
  const page = await openSettings({ width: 1280, height: 900 }, false);
  assert.equal(await shownCount(page, "#settings .set-card"), 6, "مزون، پشتیبان‌گیری، بازیابی، امنیت، منطقه‌ی خطر و درباره");
  assert.equal(await shownCount(page, "#syncPanel"), 0, "همگام‌سازی فقط در حالت سرور");
  assert.equal(await shownCount(page, "#logoutBtn"), 0, "خروج فقط در حالت سرور");
  assert.equal(await shownCount(page, "#resetBtn"), 1, "بازگردانی نمونه در حالت محلی");
  assert.equal(await shownCount(page, "#backupRestoreBtn"), 0, "بازگردانی قبل از بررسی فایل پنهان است");
});

test("نسخه‌ی محصول نمایش داده می‌شود و با شماره‌ی Service Worker یکی نیست", async () => {
  const page = await openSettings({ width: 1280, height: 900 }, false);
  const version = await page.evaluate(() => window.APP_VERSION);
  assert.match(version, /^\d+\.\d+\.\d+$/, "APP_VERSION باید semver باشد");
  assert.equal(await page.textContent("#appVersion"), toFa(version));
  const sw = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  const swVersion = sw.match(/const VERSION = "([^"]+)"/)[1];
  assert.notEqual(version, swVersion.replace(/^v/, ""), "نسخه‌ی محصول جدا از نسخه‌ی SW است");
});

test("version.js پیش از app.js بارگذاری و در پوسته‌ی آفلاین (APP_SHELL) ثبت می‌شود", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const sw = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  assert.ok(html.indexOf('src="js/version.js"') > -1, "اسکریپت نسخه در index.html");
  assert.ok(html.indexOf('src="js/version.js"') < html.indexOf('src="js/app.js"'), "ترتیب بارگذاری");
  assert.ok(sw.includes('"./js/version.js"'), "در APP_SHELL");
});

test("انتخاب فایل پشتیبان نام فایل را نشان می‌دهد و ورودی اصلی همچنان کار می‌کند", async () => {
  const page = await openSettings({ width: 1280, height: 900 }, false);
  assert.equal(await page.textContent("#backupFileName"), "هنوز فایلی انتخاب نشده است");
  await page.setInputFiles("#backupCheckFile", { name: "pishtiban-test.json", mimeType: "application/json", buffer: Buffer.from("این فایل پشتیبان نیست") });
  await page.waitForFunction(() => document.querySelector("#backupFileName").textContent === "pishtiban-test.json");
  // بررسی فایل نامعتبر باید پیام خطا بدهد و چیزی را تغییر ندهد
  await openSettingsDetails(page);
  await page.click("#backupCheckBtn");
  await page.waitForFunction(() => document.querySelector("#backupMsg").dataset.state === "error");
  assert.equal(await page.getAttribute("#backupMsg", "data-state"), "error");
  assert.equal(await shownCount(page, "#backupRestoreBtn"), 0, "بازگردانی از فایل نامعتبر فعال نمی‌شود");
});

test("عدم‌تطابق گذرواژه همچنان پیام قبلی را می‌دهد و دکمه‌ی رمزشده کاری انجام نمی‌دهد", async () => {
  const page = await openSettings({ width: 1280, height: 900 }, false);
  await page.fill("#backupPassword", "abcdefgh");
  await page.fill("#backupPassword2", "abcdefgX");
  await page.click("#exportEncryptedBtn");
  await page.waitForFunction(() => document.querySelector("#backupMsg").textContent.includes("یکی نیستند"));
  assert.equal(await page.getAttribute("#backupMsg", "data-state"), "error");
});

test("ذخیره‌ی اطلاعات مزون همچنان کار می‌کند", async () => {
  const page = await openSettings({ width: 1280, height: 900 }, false);
  await page.fill('#settingsForm [name="ownerName"]', "خانم تست");
  await page.click('#settingsForm button[type="submit"]');
  await page.waitForFunction(() => document.querySelector('[data-bind="ownerName"]').textContent === "خانم تست");
});

test("دسکتاپ ۱۲۸۰: دو ستون و بدون سرریز افقی", async () => {
  const page = await openSettings({ width: 1280, height: 900 }, false);
  assert.equal(await gridTracks(page), 2);
  assert.equal(await overflowPx(page), 0);
});

test("موبایل ۳۹۰: یک ستون، بدون سرریز افقی، نوار پایین و «بیشتر» سالم‌اند", async () => {
  const page = await openSettings({ width: 390, height: 844 }, true);
  assert.equal(await gridTracks(page), 1);
  assert.equal(await overflowPx(page), 0);
  assert.equal(await page.$$eval(".nav-item", (els) => els.filter((e) => getComputedStyle(e).display !== "none").length), 3, "سه آیتم اصلی در نوار");
  assert.equal(await shownCount(page, "#navMore"), 1, "دکمه‌ی بیشتر دیده می‌شود");
});

test("متن بخش داده‌ها در حالت محلی: ذخیره در مرورگر فعلی", async () => {
  const page = await openSettings({ width: 1280, height: 900 }, false);
  assert.equal(await shownCount(page, "#dataCopyLocal"), 1);
  assert.equal(await shownCount(page, "#dataCopyServer"), 0);
  assert.match(await page.textContent("#dataCopyLocal"), /در مرورگر فعلی ذخیره می‌شوند/);
});

test("متن بخش داده‌ها در حالت سرور: ذخیره روی سرور و همگام‌سازی با حساب", async () => {
  const page = await openSettings({ width: 1280, height: 900 }, false, { remote: true });
  assert.equal(await shownCount(page, "#dataCopyServer"), 1);
  assert.equal(await shownCount(page, "#dataCopyLocal"), 0);
  const text = await page.textContent("#dataCopyServer");
  assert.match(text, /روی سرور ذخیره می‌شوند/);
  assert.match(text, /همگام‌سازی می‌شوند/);
  assert.doesNotMatch(text, /فقط در همین مرورگر/);
});

test("متن صفحه بدون اصطلاح فنی است و هشدار گذرواژه دیده می‌شود", async () => {
  const page = await openSettings({ width: 1280, height: 900 }, false);
  const text = await page.innerText("#settings");
  assert.doesNotMatch(text, /AES|PBKDF2|GCM|SHA-?256/i, "اصطلاح فنی در رابط نباشد");
  assert.equal(await shownCount(page, "#settings .backup-warning"), 1);
  assert.match(await page.textContent("#settings .set-security"), /بدون آن قابل بازیابی نیست/);
});

test("گروه‌های اصلی به ترتیب و با عنوان قابل فهم نمایش داده می‌شوند", async () => {
  const page = await openSettings({ width: 1280, height: 900 }, false);
  const titles = await page.$$eval("#settings .set-card:not([hidden]) .set-card-title", (els) => els.map((e) => e.textContent.trim()));
  assert.deepEqual(titles, ["اطلاعات مزون", "پشتیبان‌گیری", "بازیابی اطلاعات", "امنیت و نسخه‌ی رمزدار", "منطقه‌ی خطر", "درباره‌ی دوخت‌یار"]);
});

test("دکمه‌ی داده‌ی نمونه در منطقه‌ی خطر است، توضیح روشن دارد و اطلاعات فعلی حذف نمی‌شوند", async () => {
  const page = await openSettings({ width: 1280, height: 900 }, false);
  assert.equal(await page.textContent("#resetBtn"), "بازگردانی داده‌ی نمونه");
  assert.equal(await page.$$eval("#set-danger #resetBtn", (els) => els.length), 1, "دکمه در کارت منطقه‌ی خطر");
  assert.match(await page.textContent("#set-danger"), /حذف نمی‌شوند/);
});

test("بخش‌های کم‌استفاده در حالت اولیه بسته‌اند و کنترل‌هایشان در صفحه هستند", async () => {
  const page = await openSettings({ width: 390, height: 844 }, true);
  assert.equal(await page.$$eval("#settings details", (ds) => ds.map((d) => d.open)).then((v) => v.every((o) => o === false)), true, "همه‌ی بخش‌های بازشونده بسته‌اند");
  assert.equal(await page.$$eval("#settings details", (ds) => ds.length), 2, "بازیابی از فایل و نسخه‌های خودکار");
  assert.equal(await page.$eval("#backupCheckFile", (e) => e.isConnected), true, "ورودی فایل در DOM است");
  assert.equal(await renderedCount(page, "#backupCheckBtn"), 0, "دکمه‌ی بررسی تا باز شدن بخش دیده نمی‌شود");
  await page.evaluate(() => document.querySelectorAll("#settings details").forEach((d) => { d.open = true; }));
  assert.equal(await renderedCount(page, "#backupCheckBtn"), 1, "پس از باز شدن دیده می‌شود");
});

test("بدون خطای صفحه (pageerror) در طول تست‌ها", () => {
  assert.deepEqual(pageErrors, []);
});
