// تشخیص (نه تست پذیرش): علت دقیق ناتوانی مرورگر در نگهداری CryptoKey غیرقابل‌استخراج در IndexedDB.
// نتیجه را چاپ می‌کند؛ هیچ انتظار امنیتی را برآورده یا رد نمی‌کند و هیچ تست دیگری را تغییر نمی‌دهد.
const { test, before, after } = require("node:test");
const http = require("http");
const fs = require("fs");
const path = require("path");
const playwright = require("playwright");
const ENGINE = process.env.BROWSER || "chromium";
const ROOT = process.env.DOKHTYAR_ROOT || path.resolve(__dirname, "../..");
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png" };

let server, base, browser, ctx;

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
  ctx = await browser.newContext();
});

after(async () => {
  await ctx?.close().catch(() => {});
  await browser?.close();
  server?.close();
});

// اجرا در صفحه: هر مرحله نتیجه‌ی ساده‌ی خودش را دارد؛ خطای واقعی مرورگر (نام و پیام) ثبت می‌شود
const PROBE = async (phase) => {
  const out = { phase, ua: navigator.userAgent, hasIDB: !!self.indexedDB, hasSubtle: !!(self.crypto && crypto.subtle) };
  const err = (e) => ({ ok: false, name: e && e.name, message: String(e && e.message || e), code: e && e.code });
  const openDb = (name) => new Promise((res, rej) => {
    const r = indexedDB.open(name, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("keys", { keyPath: "id" });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  const put = (db, value) => new Promise((res, rej) => {
    const tx = db.transaction("keys", "readwrite");
    try { tx.objectStore("keys").put(value); } catch (e) { try { tx.abort(); } catch (_) {} return rej(e); }
    tx.oncomplete = () => res(true); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error("abort"));
  });
  const get = (db, id) => new Promise((res, rej) => {
    const r = db.transaction("keys", "readonly").objectStore("keys").get(id);
    r.onsuccess = () => res(r.result || null); r.onerror = () => rej(r.error);
  });
  const name = "probe-keys";
  try {
    const db = await openDb(name);
    out.idbOpen = { ok: true, version: db.version };
    if (phase === "write") {
      const k = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      out.genNonExtractable = { ok: true, extractable: k.extractable, type: k.type };
      try { await put(db, { id: "nonext", key: k }); out.putNonExtractable = { ok: true }; }
      catch (e) { out.putNonExtractable = err(e); }
      const ke = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
      try { await put(db, { id: "ext", key: ke }); out.putExtractable = { ok: true }; }
      catch (e) { out.putExtractable = err(e); }
      try { await put(db, { id: "bytes", data: new Uint8Array([1, 2, 3]).buffer }); out.putBytes = { ok: true }; }
      catch (e) { out.putBytes = err(e); }
      // کلید غیرقابل‌استخراج را از ذخیره‌ی دیگری (بدون IDB) تولید کنیم تا ببینیم خود subtle کار می‌کند
      const enc = await crypto.subtle.encrypt({ name: "AES-GCM", iv: new Uint8Array(12) }, k, new Uint8Array([9]));
      out.subtleEncryptNonExtractable = { ok: enc.byteLength > 0 };
    } else {
      const rows = {};
      for (const id of ["nonext", "ext", "bytes"]) {
        try { const r = await get(db, id); rows[id] = r ? { found: true, keyIsCryptoKey: !!(r.key && r.key.algorithm) } : { found: false }; }
        catch (e) { rows[id] = err(e); }
      }
      out.readBack = rows;
    }
    db.close();
  } catch (e) { out.fatal = err(e); }
  return out;
};

test("تشخیص: CryptoKey در IndexedDB روی این مرورگر", { timeout: 120000 }, async () => {
  const page = await ctx.newPage();
  await page.goto(base + "/css/styles.css"); // صفحه‌ی مبدأ بدون اسکریپت برنامه
  await page.goto(base + "/manifest.webmanifest").catch(() => {});
  const w = await page.evaluate(PROBE, "write");
  await page.reload().catch(() => {});
  const r = await page.evaluate(PROBE, "read").catch((e) => ({ readPhaseError: String(e) }));
  fs.writeFileSync(process.env.PROBE_OUT || path.join(__dirname, "probe-result.json"), JSON.stringify({ engine: ENGINE, write: w, read: r }, null, 2));
  await page.close();
});
