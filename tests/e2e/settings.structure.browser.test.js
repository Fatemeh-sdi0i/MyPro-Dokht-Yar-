// تست مرورگری ساختار گروه‌بندی صفحه‌ی تنظیمات (حالت محلی).
// بررسی می‌کند: هر کنترل در گروه درست خودش است، منطقه‌ی خطر فقط کارهای خطرناک دارد،
// فهرست بالای صفحه به بخش‌های واقعی اشاره می‌کند، و چیدمان در ۱۲۸۰ و ۳۹۰ سرریز ندارد.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "../..");
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };

// گروه => شناسه‌هایی که باید داخل آن باشند
const GROUPS = {
  "#set-profile": ["settingsForm"],
  "#set-backup": ["dataCopyLocal", "backupReminder", "exportBtn", "logoutBtn", "importBtn"],
  "#set-restore": ["recoveryPanel", "backupCheckFile", "backupCheckBtn", "backupRestoreBtn"],
  "#set-security": ["backupPassword", "backupPassword2", "exportEncryptedBtn", "snapshotList", "downloadSnapshotBtn"],
  "#set-danger": ["resetBtn"],
  "#set-about": ["appVersion"],
};
// کارهای خطرناک نباید خارج از منطقه‌ی خطر باشند (نمونه‌ی داده‌ی تازه فقط در منطقه‌ی خطر)
const DANGER_ONLY = ["resetBtn"];
const ANCHORS = ["#set-profile", "#set-backup", "#set-restore", "#set-security", "#set-danger", "#set-about"];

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

async function openSettings(viewport, mobile) {
  const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, serviceWorkers: "allow" });
  contexts.push(ctx);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  await page.goto(base + "/index.html");
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  await page.evaluate(() => (document.querySelector('.nav-item[data-page="settings"]') || document.querySelector('.more-item[data-page="settings"]')).click());
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "settings");
  return page;
}

const overflowPx = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("هر کنترل در گروه درست خودش قرار دارد", async () => {
  const page = await openSettings({ width: 1280, height: 900 }, false);
  for (const [group, ids] of Object.entries(GROUPS)) {
    for (const id of ids) {
      const inside = await page.$$eval(`${group} #${id}`, (els) => els.length);
      assert.equal(inside, 1, `#${id} باید داخل ${group} باشد`);
    }
  }
});

test("کارهای خطرناک فقط در منطقه‌ی خطر هستند", async () => {
  const page = await openSettings({ width: 1280, height: 900 }, false);
  for (const id of DANGER_ONLY) {
    const outside = await page.$$eval(`#settings #${id}`, (els) => els.filter((e) => !e.closest("#set-danger")).length);
    assert.equal(outside, 0, `#${id} خارج از منطقه‌ی خطر نباشد`);
  }
  // بازیابی و گذرواژه‌ی رمزدار نباید در منطقه‌ی خطر باشند
  for (const id of ["backupRestoreBtn", "exportEncryptedBtn"]) {
    assert.equal(await page.$$eval(`#set-danger #${id}`, (els) => els.length), 0, `#${id} در منطقه‌ی خطر نیست`);
  }
});

test("فهرست بالای صفحه به هر شش بخش اشاره می‌کند و هدف‌ها وجود دارند", async () => {
  const page = await openSettings({ width: 1280, height: 900 }, false);
  const hrefs = await page.$$eval("#settings .set-index a", (els) => els.map((a) => a.getAttribute("href")));
  assert.deepEqual(hrefs, ANCHORS);
  for (const href of hrefs) {
    assert.equal(await page.$$eval(href, (els) => els.length), 1, `هدف ${href} یک‌بار وجود دارد`);
  }
});

test("ترتیب کارت‌ها در حالت محلی: مزون، پشتیبان، بازیابی، امنیت، خطر، درباره", async () => {
  const page = await openSettings({ width: 1280, height: 900 }, false);
  const ids = await page.$$eval("#settings .set-card", (els) => els.filter((e) => e.getClientRects().length > 0).map((e) => e.id));
  assert.deepEqual(ids, ["set-profile", "set-backup", "set-restore", "set-security", "set-danger", "set-about"]);
});

test("چیدمان دسکتاپ و موبایل بدون سرریز افقی است", async () => {
  for (const [viewport, mobile] of [[{ width: 1280, height: 900 }, false], [{ width: 390, height: 844 }, true]]) {
    const page = await openSettings(viewport, mobile);
    assert.equal(await overflowPx(page), 0, `سرریز در عرض ${viewport.width}`);
  }
});

test("بدون خطای صفحه (pageerror) در طول تست‌های ساختار", () => {
  assert.deepEqual(pageErrors, []);
});
