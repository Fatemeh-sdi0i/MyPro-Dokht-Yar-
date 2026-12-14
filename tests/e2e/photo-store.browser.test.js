// تست مرورگری لایه‌ی ذخیره‌ی عکس (PR A): IndexedDB واقعی، رمزنگاری با کلید Vault،
// ماندگاری پس از بارگذاری مجدد، سقف‌ها، و اینکه دادهٔ سفارش‌ها (localStorage) دست‌نخورده می‌ماند.
// این PR رابط کاربری ندارد؛ photo-store.js فقط برای این آزمون در صفحه بارگذاری می‌شود.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = process.env.DOKHTYAR_ROOT || path.resolve(__dirname, "../..");
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json" };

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
  browser = await chromium.launch();
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close();
  server?.close();
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(150);
  }
  throw new Error("زمان انتظار تمام شد: " + label);
}

async function boot(page) {
  await page.goto(base + "/index.html");
  await waitFor(() => page.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady())), "آماده شدن حالت محلی");
  // بوت برنامه کلید Vault را می‌سازد، اما پاکت حالت (dokhtyar.v3) فقط با ذخیره‌ی وضعیت نوشته می‌شود؛
  // این همان ذخیره‌ای است که کاربر با هر تغییر انجام می‌دهد
  await page.evaluate(async () => { LocalStore.save(state); await LocalStore.flush(); });
  await waitFor(() => page.evaluate(() => Boolean(localStorage.getItem("dokhtyar.v3"))), "ذخیره‌ی اولیه‌ی حالت محلی");
  await page.addScriptTag({ path: path.join(ROOT, "js/photo-store.js") });
}

test("عکس در IndexedDB رمزشده ذخیره می‌شود، پس از بارگذاری مجدد می‌ماند و سفارش‌ها دست‌نخورده‌اند", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  contexts.push(ctx);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await boot(page);

  const plain = Array.from({ length: 300 }, (_, i) => (i * 37) % 256);
  const before = await page.evaluate(() => localStorage.getItem("dokhtyar.v3"));

  const id = await page.evaluate(async (bytes) => PhotoStore.putPhoto("order-browser-1", new Uint8Array(bytes)), plain);
  assert.equal(typeof id, "string");

  // دادهٔ سفارش‌ها (localStorage) نباید تغییر کرده باشد
  assert.equal(await page.evaluate(() => localStorage.getItem("dokhtyar.v3")), before);

  // در IndexedDB فقط ciphertext است: متن ساده در رکورد خام نیست
  const raw = await page.evaluate((photoId) => new Promise((resolve, reject) => {
    const req = indexedDB.open("dokhtyar-photos", 1);
    req.onsuccess = () => {
      const db = req.result;
      const g = db.transaction("photos", "readonly").objectStore("photos").get(photoId);
      g.onsuccess = () => { const r = g.result; db.close(); resolve({ size: r.size, ctLen: r.ct.length, ct: Array.from(r.ct.slice(0, 300)), iv: r.iv.length, orderId: r.orderId }); };
      g.onerror = () => reject(g.error);
    };
    req.onerror = () => reject(req.error);
  }), id);
  assert.equal(raw.size, 300);
  assert.equal(raw.ctLen, 300 + 16);
  assert.equal(raw.iv, 12);
  assert.equal(raw.orderId, "order-browser-1");
  assert.notDeepEqual(raw.ct.slice(0, 300), plain);

  // بارگذاری مجدد صفحه: عکس همچنان قابل خواندن است
  await page.reload();
  await waitFor(() => page.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady())), "آماده شدن پس از بارگذاری مجدد");
  await page.addScriptTag({ path: path.join(ROOT, "js/photo-store.js") });
  const back = await page.evaluate((photoId) => PhotoStore.getPhoto(photoId).then((b) => Array.from(b)), id);
  assert.deepEqual(back, plain);

  const list = await page.evaluate(() => PhotoStore.listPhotos("order-browser-1"));
  assert.equal(list.length, 1);
  assert.equal(list[0].size, 300);

  assert.deepEqual(errors, []);
});

test("سقف ۵ عکس در IndexedDB واقعی اعمال می‌شود و حذف فضای آن را آزاد می‌کند", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  contexts.push(ctx);
  const page = await ctx.newPage();
  await boot(page);

  const ids = [];
  for (let i = 0; i < 5; i += 1) {
    ids.push(await page.evaluate((n) => PhotoStore.putPhoto("order-cap", new Uint8Array(64).fill(n)), i));
  }
  const sixth = await page.evaluate(() => PhotoStore.putPhoto("order-cap", new Uint8Array(8)).then(() => null, (e) => e.code));
  assert.equal(sixth, "too_many");
  assert.deepEqual(await page.evaluate(() => PhotoStore.stats()), { count: 5, totalBytes: 320 });

  assert.equal(await page.evaluate((photoId) => PhotoStore.deletePhoto(photoId), ids[0]), true);
  await page.evaluate(() => PhotoStore.putPhoto("order-cap", new Uint8Array(8)));
  assert.deepEqual(await page.evaluate(() => PhotoStore.stats()), { count: 5, totalBytes: 264 });

  assert.equal(await page.evaluate(() => PhotoStore.deleteOrderPhotos("order-cap")), 5);
  assert.deepEqual(await page.evaluate(() => PhotoStore.stats()), { count: 0, totalBytes: 0 });
});

test("فایل بزرگ‌تر از ۵ مگابایت در مرورگر هم رد می‌شود و چیزی ذخیره نمی‌شود", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  contexts.push(ctx);
  const page = await ctx.newPage();
  await boot(page);
  const code = await page.evaluate(() => PhotoStore.putPhoto("order-big", new Uint8Array(5 * 1024 * 1024 + 1)).then(() => null, (e) => e.code));
  assert.equal(code, "too_large");
  assert.deepEqual(await page.evaluate(() => PhotoStore.stats()), { count: 0, totalBytes: 0 });
});
