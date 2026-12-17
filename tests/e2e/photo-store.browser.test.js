// تست مرورگری لایه‌ی ذخیره‌ی عکس (R3a): IndexedDB واقعی، ردیف‌های نسخه‌ی ۲ با مالک uid، ارتقای پایگاه نسخه‌ی ۱،
// حذف با شرط مالک، سقف‌ها، ماندگاری پس از بارگذاری مجدد، و دست‌نخوردگی داده‌ی سفارش‌ها (localStorage).
// داده‌ها نمونه‌اند و هیچ عکس واقعی در کار نیست.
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

const U1 = "u" + "1".repeat(32);
const U2 = "u" + "2".repeat(32);

async function rawRow(page, id) {
  return page.evaluate((photoId) => new Promise((resolve, reject) => {
    const req = indexedDB.open("dokhtyar-photos");
    req.onsuccess = () => {
      const db = req.result;
      const g = db.transaction("photos", "readonly").objectStore("photos").get(photoId);
      g.onsuccess = () => {
        const r = g.result;
        db.close();
        resolve(r ? { v: r.v, ownerUid: r.ownerUid ?? null, orderId: r.orderId ?? null, size: r.size, ctLen: r.ct.length, ivLen: r.iv.length, ct: Array.from(r.ct) } : null);
      };
      g.onerror = () => reject(g.error);
    };
    req.onerror = () => reject(req.error);
  }), id);
}

// قابلیت‌های موتور: اگر نباشد، آزمون انتظار امن را اجرا می‌کند (skip نمی‌شود)
let CAPS = { cryptoKeyIdb: false, jpegCanvas: false };
function photoGated(name, needs, durable) {
  test(name, () => runGated(name, needs, durable, { caps: CAPS, browser, base }));
}

photoGated("عکس نسخه‌ی ۲ رمزشده ذخیره می‌شود، مالک uid دارد، پس از بارگذاری مجدد می‌ماند و داده‌ی سفارش‌ها دست‌نخورده است", ["key"], async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  contexts.push(ctx);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await boot(page);

  const plain = Array.from({ length: 300 }, (_, i) => (i * 37) % 256);
  const before = await page.evaluate(() => localStorage.getItem("dokhtyar.v3"));
  const id = await page.evaluate(() => PhotoStore.newPhotoId());
  await page.evaluate(async ({ photoId, bytes, owner }) => PhotoStore.putOwnedPhoto({ id: photoId, ownerUid: owner, bytes: new Uint8Array(bytes) }), { photoId: id, bytes: plain, owner: U1 });
  assert.equal(await page.evaluate(() => localStorage.getItem("dokhtyar.v3")), before);

  const raw = await rawRow(page, id);
  assert.equal(raw.v, 2);
  assert.equal(raw.ownerUid, U1);
  assert.equal(raw.orderId, null, "ردیف نسخه‌ی ۲ به شماره‌ی سفارش وصل نیست");
  assert.equal(raw.size, 300);
  assert.equal(raw.ctLen, 300 + 16);
  assert.equal(raw.ivLen, 12);
  assert.notDeepEqual(raw.ct.slice(0, 300), plain);

  await page.reload();
  await waitFor(() => page.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady())), "آماده شدن پس از بارگذاری مجدد");
  await page.addScriptTag({ path: path.join(ROOT, "js/photo-store.js") });
  const back = await page.evaluate(async (photoId) => Array.from(await PhotoStore.decryptRow(await PhotoStore.getRow(photoId))), id);
  assert.deepEqual(back, plain);
  const rows = await page.evaluate(() => PhotoStore.scanRows());
  assert.equal(rows.filter((r) => r.ownerUid === U1).length, 1);
  assert.deepEqual(errors, []);
});

test("پایگاه نسخه‌ی ۱ ارتقا می‌یابد: ردیف‌های قبلی دست‌نخورده می‌مانند و شاخص ownerUid اضافه می‌شود", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  contexts.push(ctx);
  const page = await ctx.newPage();
  await page.goto(base + "/index.html");
  await waitFor(() => page.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady())), "آماده شدن");
  // پایگاه نسخه‌ی ۱ با یک ردیف نسخه‌ی ۱ (بایت‌های نمونه؛ رمزگشایی لازم نیست تا ارتقا بررسی شود)
  await page.evaluate(() => new Promise((resolve, reject) => {
    const del = indexedDB.deleteDatabase("dokhtyar-photos");
    del.onsuccess = () => {
      const req = indexedDB.open("dokhtyar-photos", 1);
      req.onupgradeneeded = () => {
        const s = req.result.createObjectStore("photos", { keyPath: "id" });
        s.createIndex("orderId", "orderId", { unique: false });
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction("photos", "readwrite");
        tx.objectStore("photos").put({ id: "a".repeat(32), orderId: "order-old", v: 1, iv: new Uint8Array(12), ct: new Uint8Array([1, 2, 3, 4]), size: 4, createdAt: 5 });
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    };
    del.onerror = () => reject(del.error);
  }));
  await page.addScriptTag({ path: path.join(ROOT, "js/photo-store.js") });
  const rows = await page.evaluate(() => PhotoStore.scanRows());
  assert.equal(rows.length, 1);
  assert.equal(rows[0].v, 1);
  assert.equal(rows[0].orderId, "order-old");
  const schema = await page.evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open("dokhtyar-photos");
    req.onsuccess = () => {
      const db = req.result;
      const names = Array.from(db.transaction("photos").objectStore("photos").indexNames);
      const version = db.version;
      db.close();
      resolve({ names, version });
    };
    req.onerror = () => reject(req.error);
  }));
  assert.equal(schema.version, 2);
  assert.ok(schema.names.includes("ownerUid"));
  assert.ok(schema.names.includes("orderId"));
  const raw = await rawRow(page, "a".repeat(32));
  assert.deepEqual(raw.ct, [1, 2, 3, 4], "بایت‌های ردیف قدیمی تغییر نکرد");
});

photoGated("سقف ۵ عکس برای هر مالک در IndexedDB واقعی؛ حذف با شرط مالک فضا را آزاد می‌کند و مالک دیگر حذف نمی‌کند", ["key"], async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  contexts.push(ctx);
  const page = await ctx.newPage();
  await boot(page);

  const ids = [];
  for (let i = 0; i < 5; i += 1) {
    const id = await page.evaluate(() => PhotoStore.newPhotoId());
    ids.push(id);
    await page.evaluate(({ photoId, n }) => PhotoStore.putOwnedPhoto({ id: photoId, ownerUid: "u" + "1".repeat(32), bytes: new Uint8Array(64).fill(n) }), { photoId: id, n: i });
  }
  const sixthId = await page.evaluate(() => PhotoStore.newPhotoId());
  const sixth = await page.evaluate(({ photoId, owner }) => PhotoStore.putOwnedPhoto({ id: photoId, ownerUid: owner, bytes: new Uint8Array(8) }).then(() => null, (e) => e.code), { photoId: sixthId, owner: U1 });
  assert.equal(sixth, "too_many");
  const other = await page.evaluate(({ photoId, owner }) => PhotoStore.putOwnedPhoto({ id: photoId, ownerUid: owner, bytes: new Uint8Array(8) }).then(() => "ok", (e) => e.code), { photoId: await page.evaluate(() => PhotoStore.newPhotoId()), owner: U2 });
  assert.equal(other, "ok", "مالک دیگر جای خودش را دارد");

  // مالک اشتباه برای یکی از موارد: کل دسته لغو می‌شود و عکس صاحب‌دار دست‌نخورده می‌ماند
  const mismatch = await page.evaluate(({ a, missing }) => PhotoStore.deleteRows([{ id: a, ownerUid: "u" + "2".repeat(32) }, { id: missing, ownerUid: "u" + "1".repeat(32) }]).then(() => null, (e) => e.code), { a: ids[0], missing: "f".repeat(32) });
  assert.equal(mismatch, "owner_mismatch");
  assert.ok(await page.evaluate((a) => PhotoStore.getRow(a), ids[0]), "عکس مالک دیگر حذف نشد");
  // شناسه‌ی غایب به‌تنهایی خطا نیست و چیزی حذف نمی‌کند
  const absent = await page.evaluate(({ missing }) => PhotoStore.deleteRows([{ id: missing, ownerUid: "u" + "1".repeat(32) }]), { missing: "f".repeat(32) });
  assert.deepEqual(absent.deleted, []);
  assert.equal(absent.absent.length, 1);

  const del = await page.evaluate(({ a }) => PhotoStore.deleteRows([{ id: a, ownerUid: "u" + "1".repeat(32) }]), { a: ids[0] });
  assert.deepEqual(del.deleted, [ids[0]]);
  const retry = await page.evaluate(({ photoId, owner }) => PhotoStore.putOwnedPhoto({ id: photoId, ownerUid: owner, bytes: new Uint8Array(8) }).then(() => "ok", (e) => e.code), { photoId: sixthId, owner: U1 });
  assert.equal(retry, "ok");
});

photoGated("فایل بزرگ‌تر از ۵ مگابایت در مرورگر هم رد می‌شود و چیزی ذخیره نمی‌شود", ["key"], async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  contexts.push(ctx);
  const page = await ctx.newPage();
  await boot(page);
  const id = await page.evaluate(() => PhotoStore.newPhotoId());
  const code = await page.evaluate(({ photoId }) => PhotoStore.putOwnedPhoto({ id: photoId, ownerUid: "u" + "1".repeat(32), bytes: new Uint8Array(5 * 1024 * 1024 + 1) }).then(() => null, (e) => e.code), { photoId: id });
  assert.equal(code, "too_large");
  assert.equal(await page.evaluate((photoId) => PhotoStore.getRow(photoId), id), null);
});

photoGated("ردیف نسخه‌ی ۱ خوانده می‌شود، بازنویسی نمی‌شود و با شماره‌ی دیگر رمزگشایی نمی‌شود", ["key"], async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  contexts.push(ctx);
  const page = await ctx.newPage();
  await boot(page);
  const id = await page.evaluate(() => PhotoStore.testing.putLegacy("order-legacy", new Uint8Array([9, 8, 7])));
  const before = await rawRow(page, id);
  const back = await page.evaluate(async (photoId) => Array.from(await PhotoStore.decryptRow(await PhotoStore.getRow(photoId))), id);
  assert.deepEqual(back, [9, 8, 7]);
  assert.deepEqual(await rawRow(page, id), before, "خواندن ردیف نسخه‌ی ۱ آن را تغییر نمی‌دهد");
  const moved = await page.evaluate(async (photoId) => {
    const row = await PhotoStore.getRow(photoId);
    return PhotoStore.decryptRow({ ...row, orderId: "order-other" }).then(() => null, (e) => e.code);
  }, id);
  assert.equal(moved, "decrypt_failed");
});
