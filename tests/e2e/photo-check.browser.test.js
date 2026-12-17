// تست مرورگری پنل بررسی عکس‌ها (R4) با رابط واقعی تنظیمات. داده‌ی نمونه؛ عکس واقعی نیست.
// حذف و وصل فقط با تأیید دو مرحله‌ای انجام می‌شود؛ تب دوم فهرست قدیمی را رد می‌کند؛ دفتر خراب فقط با تأیید بایگانی می‌شود.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const playwright = require("playwright");
const { probeCapabilities, runGated } = require("./engine-capabilities.js");
const ENGINE = process.env.BROWSER || "chromium"; // chromium | firefox | webkit (CI: browser-compat)

const ROOT = process.env.DOKHTYAR_ROOT || path.resolve(__dirname, "../..");
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json" };
const ORDER_UID = "u" + "5".repeat(32);
const ORPHAN_OWNER = "u" + "6".repeat(32);

let server, base, browser;
const contexts = [];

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
  browser = await playwright[ENGINE].launch();
  CAPS = await probeCapabilities(browser, base);
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close();
  server?.close();
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(120); }
  throw new Error("زمان انتظار تمام شد: " + label);
}

// یک زمینه‌ی مشترک (دو تب با localStorage و IndexedDB یکسان)
async function openContext() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  contexts.push(ctx);
  const page = await ctx.newPage();
  await page.goto(base + "/index.html");
  await waitFor(() => page.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady())), "آماده شدن حالت محلی");
  return { ctx, page };
}

// سفارش تثبیت‌شده با uid مشخص و یک عکس یتیم (بدون ارجاع)
async function seedOrderAndOrphans(page, orphanCount) {
  return page.evaluate(async ({ uid, owner, n }) => {
    state.orders.unshift({ orderUid: uid, id: "1405-031", customer: "نمونه", type: "sewing", desc: "د", status: "new", price: 1, created: "۱۴۰۵/۰۸/۱۰", due: "۱۴۰۵/۰۸/۱۴", customerId: "c1" });
    LocalStore.save(state);
    await LocalStore.flush();
    const ids = [];
    for (let i = 0; i < n; i += 1) {
      const id = PhotoStore.newPhotoId();
      await PhotoStore.putOwnedPhoto({ id, ownerUid: owner, bytes: new Uint8Array([i + 1, 2, 3]) });
      ids.push(id);
    }
    return ids;
  }, { uid: ORDER_UID, owner: ORPHAN_OWNER, n: orphanCount });
}

const openSettings = (page) => page.evaluate(() => go("settings"));
const listText = (page) => page.$eval("#photoCheckList", (el) => el.textContent);
const summary = (page) => page.$eval("#photoCheckSummary", (el) => el.textContent);
const rowCount = (page, owner) => page.evaluate((o) => PhotoStore.scanRows().then((r) => r.filter((x) => x.ownerUid === o).length), owner);

// قابلیت‌های موتور: اگر نباشد، آزمون انتظار امن را اجرا می‌کند (skip نمی‌شود)
let CAPS = { cryptoKeyIdb: false, jpegCanvas: false };
function photoGated(name, needs, durable) {
  test(name, () => runGated(name, needs, durable, { caps: CAPS, browser, base }));
}

photoGated("پنل: عکس یتیم نمایش داده می‌شود؛ حذف دو مرحله‌ای و با تأیید انجام می‌شود", ['key'], async () => {
  const { page } = await openContext();
  const [orphan] = await seedOrderAndOrphans(page, 1);
  await openSettings(page);
  await waitFor(() => page.evaluate(() => !document.querySelector("#photoCheckCard").hidden), "نمایش پنل");
  await waitFor(async () => (await summary(page)).includes("نیاز به بررسی: ۱"), "خلاصه");
  assert.match(await listText(page), /عکس بدون سفارش/);
  await page.click('#photoCheckList [data-act="delete"]');
  await page.waitForSelector('#photoCheckList [data-act="confirm-delete"]', { timeout: 10000 });
  assert.equal(await rowCount(page, ORPHAN_OWNER), 1, "هنوز حذف نشده");
  await page.click('#photoCheckList [data-act="confirm-delete"]');
  await waitFor(async () => (await rowCount(page, ORPHAN_OWNER)) === 0, "حذف عکس");
  assert.equal(await page.evaluate((id) => PhotoStore.getRow(id), orphan), null);
});

photoGated("پنل: وصل یتیم به سفارش فقط با تأیید؛ عکس با مالک جدید و بایت‌های همان عکس", ['key'], async () => {
  const { page } = await openContext();
  await seedOrderAndOrphans(page, 1);
  await openSettings(page);
  await waitFor(async () => (await summary(page)).includes("نیاز به بررسی: ۱"), "خلاصه");
  await page.click('#photoCheckList [data-act="attach"]');
  await page.selectOption("#photoCheckList select[data-target]", ORDER_UID);
  assert.equal(await rowCount(page, ORDER_UID), 0, "قبل از تأیید وصلی نیست");
  await page.click('#photoCheckList [data-act="confirm-attach"]');
  await waitFor(async () => (await rowCount(page, ORDER_UID)) === 1, "وصل عکس");
  assert.equal(await rowCount(page, ORPHAN_OWNER), 0, "ردیف قدیمی رفت");
  const bytes = await page.evaluate(async (uid) => {
    const r = (await PhotoStore.scanRows()).find((x) => x.ownerUid === uid);
    return Array.from(await PhotoStore.decryptRow(await PhotoStore.getRow(r.id)));
  }, ORDER_UID);
  assert.deepEqual(bytes, [1, 2, 3]);
  await waitFor(async () => (await summary(page)).includes("سالم: ۱"), "خلاصه پس از وصل");
});

photoGated("دو تب: تأیید حذف با فهرست قدیمی (تب دیگر refs را تغییر داده) رد می‌شود؛ پس از تازه‌سازی انجام می‌شود", ['key'], async () => {
  const { ctx, page: tabA } = await openContext();
  const [first, second] = await seedOrderAndOrphans(tabA, 2);
  await openSettings(tabA);
  await waitFor(async () => (await summary(tabA)).includes("نیاز به بررسی: ۲"), "خلاصه تب A");

  // تب A: کلیک حذف؛ تأیید نشان داده می‌شود
  await tabA.click('#photoCheckList [data-act="delete"]');
  await tabA.waitForSelector('#photoCheckList [data-act="confirm-delete"]', { timeout: 10000 });
  const pendingId = await tabA.$eval('#photoCheckList [data-act="confirm-delete"]', (el) => el.dataset.id);
  const other = pendingId === first ? second : first;

  // تب B: وصل عکس دیگر به سفارش؛ refs تغییر می‌کند و revision تب A کهنه می‌شود
  const tabB = await ctx.newPage();
  await tabB.goto(base + "/index.html");
  await waitFor(() => tabB.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady())), "تب B آماده");
  await tabB.evaluate(async ({ id, uid }) => {
    const cls = await OrderPhotos.classify({ LocalStore, PhotoStore });
    const r = await OrderPhotos.attachItem({ LocalStore, PhotoStore, id, toUid: uid, expectedRefsRev: cls.refsRev, confirmed: true });
    if (!r.ok) throw new Error(r.code);
  }, { id: other, uid: ORDER_UID });

  // تب A تأیید می‌کند با فهرست قدیمی؛ باید رد شود
  await tabA.click('#photoCheckList [data-act="confirm-delete"]');
  await waitFor(() => tabA.evaluate(() => document.querySelector("#toast").textContent.includes("تازه کنید")), "پیام فهرست قدیمی");
  assert.equal(await tabA.evaluate((id) => PhotoStore.getRow(id).then((r) => r !== null), pendingId), true, "با فهرست قدیمی چیزی حذف نشد");

  // تازه‌سازی و حذف دوباره
  await tabA.click("#photoCheckRefresh");
  await waitFor(async () => (await summary(tabA)).includes("نیاز به بررسی: ۱"), "خلاصه تازه");
  await tabA.click('#photoCheckList [data-act="delete"]');
  await tabA.waitForSelector('#photoCheckList [data-act="confirm-delete"]', { timeout: 10000 });
  await tabA.click('#photoCheckList [data-act="confirm-delete"]');
  await waitFor(async () => (await rowCount(tabA, ORPHAN_OWNER)) === 0, "حذف پس از تازه‌سازی");
  assert.equal(await rowCount(tabA, ORDER_UID), 1, "عکسی که تب B وصل کرد دست‌نخورده است");
});

photoGated("دفتر خراب: بایگانی فقط با تأیید؛ کلید اصلی پاک و کپی نگه داشته می‌شود", ['key'], async () => {
  const { page } = await openContext();
  await page.evaluate(() => localStorage.setItem("dokhtyar.photoJournal.v1", "دفتر خراب آزمون"));
  await openSettings(page);
  await waitFor(() => page.evaluate(() => !document.querySelector("#photoJournalBox").hidden), "نمایش جعبه‌ی دفتر");
  await page.click('#photoJournalBox [data-act="archive"]');
  await page.waitForSelector('#photoJournalBox [data-act="confirm-archive"]', { timeout: 10000 });
  assert.equal(await page.evaluate(() => localStorage.getItem("dokhtyar.photoJournal.v1")), "دفتر خراب آزمون");
  await page.click('#photoJournalBox [data-act="confirm-archive"]');
  await waitFor(() => page.evaluate(() => localStorage.getItem("dokhtyar.photoJournal.v1") === null), "حذف کلید اصلی");
  const archives = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("dokhtyar.photoJournal.v1.archive.")));
  assert.equal(archives.length, 1);
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), archives[0]), "دفتر خراب آزمون");
});
