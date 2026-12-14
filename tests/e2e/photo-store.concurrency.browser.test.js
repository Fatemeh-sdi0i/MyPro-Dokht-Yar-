// آزمون‌های مرورگری PR A: همزمانی دو تب (سقف تعداد و حجم)، شکست رمزنگاری بدون رکورد ناقص،
// AAD نامطابق بدون تغییر رکورد، و اینکه عکس هرگز کلید Vault جدید نمی‌سازد.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http"), fs = require("fs"), path = require("path");
const { chromium } = require("playwright");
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
  browser = await chromium.launch();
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

test("دو تب هم‌زمان: سقف ۵ عکس برای یک سفارش حفظ می‌شود", async () => {
  const ctx = await newCtx();
  const a = await ctx.newPage(), b = await ctx.newPage();
  await boot(a); await boot(b);
  const put = (p, n) => p.evaluate((n) => PhotoStore.putPhoto("order-race", new Uint8Array(32).fill(n)).then(() => "ok", (e) => e.code), n);
  const results = await Promise.all([...Array(4).keys()].flatMap((i) => [put(a, i), put(b, i + 10)]));
  const ok = results.filter((r) => r === "ok").length;
  const tooMany = results.filter((r) => r === "too_many").length;
  assert.equal(ok, 5, "پذیرفته‌شده‌ها: " + JSON.stringify(results));
  assert.equal(tooMany, 3);
  assert.equal((await a.evaluate(() => PhotoStore.listPhotos("order-race"))).length, 5);
});

test("دو تب هم‌زمان: سقف ۱۰۰ مگابایت کل پابرجاست", async () => {
  const ctx = await newCtx();
  const a = await ctx.newPage(), b = await ctx.newPage();
  await boot(a); await boot(b);
  const MB5 = 5 * 1024 * 1024;
  // ۱۹ عکس ۵ مگابایتی (۹۵ مگابایت) روی چهار سفارش
  for (let i = 0; i < 19; i += 1) {
    await a.evaluate(async ([o, n]) => PhotoStore.putPhoto(o, new Uint8Array(n).fill(1)), [`o${Math.floor(i / 5)}`, MB5]);
  }
  const st = await a.evaluate(() => PhotoStore.stats());
  assert.equal(st.totalBytes, 19 * MB5);
  const res = await Promise.all([
    a.evaluate(async (n) => PhotoStore.putPhoto("x1", new Uint8Array(n)).then(() => "ok", (e) => e.code), MB5),
    b.evaluate(async (n) => PhotoStore.putPhoto("x2", new Uint8Array(n)).then(() => "ok", (e) => e.code), MB5),
  ]);
  assert.deepEqual(res.sort(), ["ok", "total_exceeded"], "نتیجه: " + JSON.stringify(res));
  assert.equal((await a.evaluate(() => PhotoStore.stats())).totalBytes, 100 * 1024 * 1024);
});

test("شکست رمزنگاری: هیچ رکورد ناقصی نوشته نمی‌شود", async () => {
  const ctx = await newCtx(); const p = await ctx.newPage(); await boot(p);
  await p.evaluate(() => PhotoStore.putPhoto("o-ok", new Uint8Array(10)));
  const before = await p.evaluate(() => PhotoStore.stats());
  const code = await p.evaluate(async () => {
    const orig = LocalStore.sealBytes;
    LocalStore.sealBytes = () => Promise.reject(new Error("خطای رمزنگاری (آزمون)"));
    try { await PhotoStore.putPhoto("o-fail", new Uint8Array(10)); return "ok"; }
    catch (e) { return e.message; } finally { LocalStore.sealBytes = orig; }
  });
  assert.equal(code, "خطای رمزنگاری (آزمون)");
  assert.deepEqual(await p.evaluate(() => PhotoStore.stats()), before);
  assert.equal((await p.evaluate(() => PhotoStore.listPhotos("o-fail"))).length, 0);
});

test("شکست رمزگشایی یا AAD نامطابق: رکورد اصلی دست‌نخورده می‌ماند", async () => {
  const ctx = await newCtx(); const p = await ctx.newPage(); await boot(p);
  const id = await p.evaluate(() => PhotoStore.putPhoto("order-d", new Uint8Array([1, 2, 3, 4, 5])));
  // دستکاری مستقیم رکورد در IndexedDB: تغییر orderId (AAD نامطابق)
  await p.evaluate((photoId) => new Promise((resolve, reject) => {
    const r = indexedDB.open("dokhtyar-photos", 1);
    r.onsuccess = () => { const db = r.result; const tx = db.transaction("photos", "readwrite"); const s = tx.objectStore("photos");
      const g = s.get(photoId); g.onsuccess = () => { const rec = g.result; rec.orderId = "order-other"; s.put(rec); }; tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = () => reject(tx.error); };
  }), id);
  const code = await p.evaluate((photoId) => PhotoStore.getPhoto(photoId).then(() => "ok", (e) => e.code), id);
  assert.equal(code, "decrypt_failed");
  const still = await p.evaluate((photoId) => new Promise((resolve) => {
    const r = indexedDB.open("dokhtyar-photos", 1);
    r.onsuccess = () => { const db = r.result; const g = db.transaction("photos").objectStore("photos").get(photoId); g.onsuccess = () => { db.close(); resolve(g.result ? g.result.orderId : null); }; };
  }), id);
  assert.equal(still, "order-other", "رکورد نباید بازنویسی یا حذف شده باشد");
});

test("خواندن و نوشتن عکس هرگز کلید Vault جدید نمی‌سازد", async () => {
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
  const code = await p.evaluate(() => PhotoStore.putPhoto("order-nokey", new Uint8Array(4)).then(() => "ok", (e) => e.code));
  const after = await countKeys();
  assert.equal(code, "ok", "کلید از بوت برنامه موجود است و نوشتن باید انجام شود");
  assert.equal(after, before, "عکس نباید کلید جدید بسازد");
});
