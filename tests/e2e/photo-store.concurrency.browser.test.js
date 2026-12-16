// آزمون‌های مرورگری R3a: همزمانی دو تب (سقف تعداد و حجم برای مالک)، شکست رمزنگاری بدون رکورد ناقص،
// مالک یا AAD نامطابق بدون تغییر رکورد، و اینکه عکس هرگز کلید Vault جدید نمی‌سازد.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http"), fs = require("fs"), path = require("path");
const playwright = require("playwright");
const { probeCapabilities, runGated } = require("./engine-capabilities.js");
const ENGINE = process.env.BROWSER || "chromium"; // chromium | firefox | webkit (CI: browser-compat)
const ROOT = process.env.DOKHTYAR_ROOT || path.resolve(__dirname, "../..");
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css" };
let server, base, browser; const contexts = [];
before(async () => {
  server = http.createServer((req, res) => {
    const clean = req.url.split("?")[0];
    const p = path.join(ROOT, clean === "/" ? "index.html" : clean);
    fs.readFile(p, (err, data) => { if (err) { res.writeHead(404); return res.end(); } res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] || "application/octet-stream" }); res.end(data); });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await playwright[ENGINE].launch();
  CAPS = await probeCapabilities(browser, base);
});
after(async () => { for (const c of contexts) await c.close().catch(() => {}); await browser?.close(); server?.close(); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label, timeout = 20000) { const end = Date.now() + timeout; while (Date.now() < end) { if (await fn()) return; await sleep(150); } throw new Error("timeout: " + label); }
async function boot(page) {
  await page.goto(base + "/index.html");
  await waitFor(() => page.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady())), "ready");
  await page.evaluate(async () => { LocalStore.save(state); await LocalStore.flush(); });
  await waitFor(() => page.evaluate(() => Boolean(localStorage.getItem("dokhtyar.v3"))), "v3");
  await page.addScriptTag({ path: path.join(ROOT, "js/photo-store.js") });
}
async function newCtx() { const ctx = await browser.newContext(); contexts.push(ctx); return ctx; }

const OWNER = "u" + "3".repeat(32);
const OWNER_B = "u" + "4".repeat(32);
// ثبت یک عکس نسخه‌ی ۲ داخل صفحه؛ نتیجه‌ی ok یا کد خطا
const putIn = (p, owner, n, size = 32) => p.evaluate(({ owner, n, size }) => PhotoStore.putOwnedPhoto({ id: PhotoStore.newPhotoId(), ownerUid: owner, bytes: new Uint8Array(size).fill(n) }).then(() => "ok", (e) => e.code), { owner, n, size });
async function rowsFor(p, owner) { return (await p.evaluate(() => PhotoStore.scanRows())).filter((r) => r.ownerUid === owner); }

// قابلیت‌های موتور: اگر نباشد، آزمون انتظار امن را اجرا می‌کند (skip نمی‌شود)
let CAPS = { cryptoKeyIdb: false, jpegCanvas: false };
function photoGated(name, needs, durable) {
  test(name, () => runGated(name, needs, durable, { caps: CAPS, browser, base }));
}

photoGated("دو تب هم‌زمان: سقف ۵ عکس برای یک مالک حفظ می‌شود", ["key"], async () => {
  const ctx = await newCtx();
  const a = await ctx.newPage(), b = await ctx.newPage();
  await boot(a); await boot(b);
  const results = await Promise.all([...Array(4).keys()].flatMap((i) => [putIn(a, OWNER, i), putIn(b, OWNER, i + 10)]));
  assert.equal(results.filter((r) => r === "ok").length, 5, "پذیرفته‌شده‌ها: " + JSON.stringify(results));
  assert.equal(results.filter((r) => r === "too_many").length, 3);
  assert.equal((await rowsFor(a, OWNER)).length, 5);
});

photoGated("دو تب هم‌زمان: سقف ۱۰۰ مگابایت کل پابرجاست", ["key"], async () => {
  const ctx = await newCtx();
  const a = await ctx.newPage(), b = await ctx.newPage();
  await boot(a); await boot(b);
  const MB5 = 5 * 1024 * 1024;
  // ۱۹ عکس ۵ مگابایتی (۹۵ مگابایت) برای چهار مالک؛ هر مالک حداکثر ۵ عکس
  const ownerOf = (k) => "u" + k.toString(16).repeat(32);
  for (let i = 0; i < 19; i += 1) {
    assert.equal(await putIn(a, ownerOf(1 + Math.floor(i / 5)), 1, MB5), "ok", "پیش‌زمینه‌ی عکس " + i);
  }
  const total = await a.evaluate(async () => (await PhotoStore.scanRows()).reduce((s, r) => s + r.size, 0));
  assert.equal(total, 19 * MB5);
  const res = await Promise.all([putIn(a, ownerOf(9), 1, MB5), putIn(b, ownerOf(10), 2, MB5)]); // مالکان تازه: فقط سقف حجم مطرح است
  assert.deepEqual(res.sort(), ["ok", "total_exceeded"], "نتیجه: " + JSON.stringify(res));
  const after = await a.evaluate(async () => (await PhotoStore.scanRows()).reduce((s, r) => s + r.size, 0));
  assert.equal(after, 100 * 1024 * 1024);
});

photoGated("شکست رمزنگاری: هیچ ردیف ناقصی نوشته نمی‌شود", ["key"], async () => {
  const ctx = await newCtx(); const p = await ctx.newPage(); await boot(p);
  assert.equal(await putIn(p, OWNER, 1, 10), "ok");
  const before = await p.evaluate(() => PhotoStore.scanRows());
  const msg = await p.evaluate(async (owner) => {
    const orig = LocalStore.sealBytes;
    LocalStore.sealBytes = () => Promise.reject(new Error("خطای رمزنگاری (آزمون)"));
    try { await PhotoStore.putOwnedPhoto({ id: PhotoStore.newPhotoId(), ownerUid: owner, bytes: new Uint8Array(10) }); return "ok"; }
    catch (e) { return e.message; } finally { LocalStore.sealBytes = orig; }
  }, OWNER);
  assert.equal(msg, "خطای رمزنگاری (آزمون)");
  assert.deepEqual(await p.evaluate(() => PhotoStore.scanRows()), before);
});

photoGated("مالک یا AAD نامطابق: رمزگشایی شکست می‌خورد و ردیف اصلی دست‌نخورده می‌ماند", ["key"], async () => {
  const ctx = await newCtx(); const p = await ctx.newPage(); await boot(p);
  const id = await p.evaluate(({ owner }) => { window.__id = PhotoStore.newPhotoId(); return PhotoStore.putOwnedPhoto({ id: window.__id, ownerUid: owner, bytes: new Uint8Array([1, 2, 3, 4, 5]) }).then(() => window.__id); }, { owner: OWNER });
  // دستکاری مستقیم رکورد در IndexedDB: تغییر مالک (AAD نامطابق)
  await p.evaluate(({ photoId, other }) => new Promise((resolve, reject) => {
    const r = indexedDB.open("dokhtyar-photos");
    r.onsuccess = () => { const db = r.result; const tx = db.transaction("photos", "readwrite"); const s = tx.objectStore("photos");
      const g = s.get(photoId); g.onsuccess = () => { const rec = g.result; rec.ownerUid = other; s.put(rec); }; tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = () => reject(tx.error); };
  }), { photoId: id, other: OWNER_B });
  const code = await p.evaluate((photoId) => PhotoStore.getRow(photoId).then((row) => PhotoStore.decryptRow(row)).then(() => "ok", (e) => e.code), id);
  assert.equal(code, "decrypt_failed");
  const still = await p.evaluate((photoId) => PhotoStore.getRow(photoId).then((r) => r.ownerUid), id);
  assert.equal(still, OWNER_B, "رکورد نباید بازنویسی یا حذف شده باشد");
});

photoGated("خواندن و نوشتن عکس هرگز کلید Vault جدید نمی‌سازد", ["key"], async () => {
  const ctx = await newCtx(); const p = await ctx.newPage();
  await p.goto(base + "/index.html");
  await waitFor(() => p.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady())), "ready");
  await p.addScriptTag({ path: path.join(ROOT, "js/photo-store.js") });
  const countKeys = () => p.evaluate(() => new Promise((resolve) => {
    const r = indexedDB.open("dokhtyar-vault", 1);
    r.onsuccess = () => { const db = r.result; if (!db.objectStoreNames.contains("keys")) { db.close(); return resolve(0); }
      const g = db.transaction("keys").objectStore("keys").count(); g.onsuccess = () => { db.close(); resolve(g.result); }; };
    r.onerror = () => resolve(-1);
  }));
  const before = await countKeys();
  const code = await putIn(p, OWNER, 0, 4);
  assert.equal(code, "ok", "کلید از بوت برنامه موجود است و نوشتن باید انجام شود");
  assert.equal(await countKeys(), before, "عکس نباید کلید جدید بسازد");
});
