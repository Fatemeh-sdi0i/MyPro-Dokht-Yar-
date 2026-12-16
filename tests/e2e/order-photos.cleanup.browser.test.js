// تست مرورگری بازیابی عکس‌های سفارش (R3a) روی IndexedDB و localStorage واقعی.
// نام فایل برای سازگاری با اسکریپت CI حفظ شده است؛ محتوا: بازیابی ثبت‌های نیمه‌کاره در راه‌اندازی،
// تکمیل ثبت تثبیت‌شده، دفتر غیرقابل‌خواندن، و نبود Web Locks. دادهٔ نمونه؛ عکس واقعی نیست.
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
const OWNER = "u" + "7".repeat(32);
const OTHER = "u" + "8".repeat(32);
const ATTEMPT = "e".repeat(32);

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

async function openLocal(init) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  contexts.push(ctx);
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  await page.goto(base + "/index.html");
  await waitFor(() => page.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady())), "آماده شدن حالت محلی");
  await page.evaluate(async () => { LocalStore.save(state); await LocalStore.flush(); });
  await waitFor(() => page.evaluate(() => Boolean(localStorage.getItem("dokhtyar.v3"))), "ذخیره‌ی حالت");
  return { ctx, page };
}

async function rowsOf(page, owner) {
  return page.evaluate((o) => PhotoStore.scanRows().then((r) => r.filter((x) => x.ownerUid === o).length), owner);
}

// ثبت نیمه‌کاره: دفتر attempt نوشته شده، دو ردیف مالک وجود دارد، refs و state نوشته نشده‌اند
async function seedInterrupted(page) {
  const ids = await page.evaluate(async ({ owner, attempt }) => {
    const ids = [PhotoStore.newPhotoId(), PhotoStore.newPhotoId()];
    await LocalStore.runExclusive(async (tx) => {
      const j = await tx.readJournal();
      j.attempts[attempt] = { ownerUid: owner, photoIds: ids, createdAt: 1 };
      await tx.writeJournal(j);
    });
    for (const id of ids) await PhotoStore.putOwnedPhoto({ id, ownerUid: owner, bytes: new Uint8Array([1, 2, 3]) });
    return ids;
  }, { owner: OWNER, attempt: ATTEMPT });
  return ids;
}

// قابلیت‌های موتور: اگر نباشد، آزمون انتظار امن را اجرا می‌کند (skip نمی‌شود)
let CAPS = { cryptoKeyIdb: false, jpegCanvas: false };
function photoGated(name, needs, durable) {
  test(name, () => runGated(name, needs, durable, { caps: CAPS, browser, base }));
}

photoGated("راه‌اندازی مجدد: ثبت نیمه‌کاره‌ی سفارش تثبیت‌نشده برمی‌گردد؛ عکس مالک دیگر می‌ماند", ["key"], async () => {
  const { ctx, page } = await openLocal();
  await seedInterrupted(page);
  await page.evaluate(async (other) => PhotoStore.putOwnedPhoto({ id: PhotoStore.newPhotoId(), ownerUid: other, bytes: new Uint8Array([9]) }), OTHER);
  assert.equal(await rowsOf(page, OWNER), 2);
  await page.reload();
  await waitFor(() => page.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady())), "بارگذاری مجدد");
  await waitFor(async () => (await rowsOf(page, OWNER)) === 0, "بازیابی ثبت ناتمام");
  assert.equal(await rowsOf(page, OTHER), 1, "عکس مالک دیگر دست‌نخورده است");
  assert.equal(await page.evaluate(() => LocalStore.photoJournalState()), "none");
  await ctx.close();
});

photoGated("راه‌اندازی مجدد: سفارشی که تثبیت شده ولی نهایی نشده، فقط نهایی می‌شود و عکس‌هایش می‌مانند", ["key"], async () => {
  const { ctx, page } = await openLocal();
  const ids = await seedInterrupted(page);
  // سفارش با همان uid در state تثبیت می‌شود و refs هم با attempt نوشته می‌شود (نهایی‌سازی انجام نشده)
  await page.evaluate(async ({ owner, attempt, ids }) => {
    await LocalStore.runExclusive(async (tx) => {
      await tx.writeRefs({ entries: { [owner]: { photos: ids.map((id) => ({ id, attempt })) } } }, 0);
      state.orders.unshift({ orderUid: owner, id: "1405-901", customer: "نمونه", status: "new", price: 1, type: "sewing", desc: "د", created: "۱۴۰۵/۰۸/۱۰", due: "۱۴۰۵/۰۸/۱۴", customerId: "c1" });
      await tx.commit(state);
    });
  }, { owner: OWNER, attempt: ATTEMPT, ids });
  await page.reload();
  await waitFor(() => page.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady())), "بارگذاری مجدد");
  await waitFor(async () => (await page.evaluate(() => LocalStore.photoJournalState())) === "none", "نهایی‌شدن دفتر");
  assert.equal(await rowsOf(page, OWNER), 2, "عکس‌های سفارش تثبیت‌شده حذف نمی‌شوند");
  const refs = await page.evaluate(() => LocalStore.runExclusive(async (tx) => tx.readRefs()));
  assert.ok(refs.entries[OWNER].photos.every((p) => p.attempt === null));
  await ctx.close();
});

photoGated("دفتر ثبت غیرقابل‌خواندن: ثبت عکس و بازگردانی متوقف می‌شود و چیزی حذف نمی‌شود", ["key"], async () => {
  const { ctx, page } = await openLocal();
  await seedInterrupted(page);
  await page.evaluate(() => localStorage.setItem("dokhtyar.photoJournal.v1", JSON.stringify({ v: 3, iv: "AAAA", ct: "AAAA" })));
  await page.reload();
  await waitFor(() => page.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady())), "بارگذاری مجدد");
  assert.equal(await page.evaluate(() => LocalStore.photoJournalState()), "unreadable");
  const save = await page.evaluate(() => OrderPhotos.saveOrderPhotos({
    LocalStore, PhotoStore, ownerUid: "u" + "9".repeat(32), photos: [new Uint8Array([1])],
    applyState: async () => {},
  }));
  assert.equal(save.ok, false);
  assert.equal(save.code, "aux_unreadable");
  assert.match(await page.evaluate(() => LocalStore.restoreGate()), /دفتر ثبت عکس‌ها قابل خواندن نیست/);
  assert.equal(await rowsOf(page, OWNER), 2, "بازیابی در این حالت انجام نمی‌شود؛ ردیف‌ها دست‌نخورده‌اند");
  await ctx.close();
});

photoGated("بدون Web Locks: ثبت عکس انجام نمی‌شود و هیچ ردیفی نوشته نمی‌شود", ["key"], async () => {
  // ابتدا با قفل عادی داده ذخیره می‌شود؛ سپس صفحه بدون Web Locks باز می‌شود
  const { ctx, page } = await openLocal();
  await ctx.addInitScript(() => { Object.defineProperty(navigator, "locks", { value: undefined, configurable: true }); });
  await page.reload();
  await waitFor(() => page.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady())), "بارگذاری بدون قفل");
  const res = await page.evaluate(() => OrderPhotos.saveOrderPhotos({
    LocalStore, PhotoStore, ownerUid: "u" + "9".repeat(32), photos: [new Uint8Array([1])],
    applyState: async () => {},
  }));
  assert.equal(res.ok, false);
  assert.ok(["no_locks", "not_persistent"].includes(res.code), "کد: " + res.code);
  assert.equal(await page.evaluate(async () => (await PhotoStore.scanRows()).length), 0);
  await ctx.close();
});
