// تست مرورگری PR B: رمزگشایی و رمزگذاری واقعی (canvas و createImageBitmap)، حذف EXIF/GPS،
// پس‌زمینه‌ی شفاف، فرمت و حجم نامعتبر، و سازگاری خروجی با PhotoStore (PR A) روی IndexedDB واقعی.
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

// قابلیت‌های موتور: اگر نباشد، آزمون انتظار امن را اجرا می‌کند (skip نمی‌شود)
let CAPS = { cryptoKeyIdb: false, jpegCanvas: false };
function photoGated(name, needs, durable) {
  test(name, () => runGated(name, needs, durable, { caps: CAPS, browser, base }));
}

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
  while (Date.now() < end) { if (await fn()) return; await sleep(150); }
  throw new Error("زمان انتظار تمام شد: " + label);
}

// صفحه‌ی خالی با image-prep.js (و photo-store.js و کلید Vault برای آزمون سازگاری)
async function openPage({ withStore = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  contexts.push(ctx);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(base + "/index.html");
  await waitFor(() => page.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady())), "آماده شدن برنامه");
  if (withStore) {
    await page.evaluate(async () => { LocalStore.save(state); await LocalStore.flush(); });
    await waitFor(() => page.evaluate(() => Boolean(localStorage.getItem("dokhtyar.v3"))), "کلید و حالت محلی");
    await page.addScriptTag({ path: path.join(ROOT, "js/photo-store.js") });
  }
  await page.addScriptTag({ path: path.join(ROOT, "js/image-prep.js") });
  return { page, errors };
}

// ورودی‌های آزمون را داخل صفحه می‌سازیم تا واقعی باشند (canvas واقعی)
const MAKE_INPUTS = `
  window.makeCanvasBlob = (w, h, type, fill) => new Promise((resolve) => {
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const x = c.getContext("2d");
    if (fill) { x.fillStyle = fill; x.fillRect(0, 0, w, h); }
    x.fillStyle = "#ff0000"; x.fillRect(0, 0, Math.min(w, 40), Math.min(h, 40));
    c.toBlob((b) => resolve(b), type, 0.95);
  });
  window.bytesOf = async (blob) => Array.from(new Uint8Array(await blob.arrayBuffer()));
  // بررسی خروجی: ابعاد واقعی و قطعه‌های JPEG
  window.inspect = async (bytes) => {
    const blob = new Blob([new Uint8Array(bytes)], { type: "image/jpeg" });
    const bm = await createImageBitmap(blob);
    const info = { width: bm.width, height: bm.height };
    bm.close();
    let pos = 2; const markers = [];
    while (pos + 3 < bytes.length && bytes[pos] === 0xFF) {
      const m = bytes[pos + 1];
      if (m === 0xD9 || m === 0xDA) break;
      if (m >= 0xD0 && m <= 0xD7) { pos += 2; continue; }
      const len = (bytes[pos + 2] << 8) | bytes[pos + 3];
      markers.push(m); pos += 2 + len;
    }
    info.markers = markers;
    info.hasGpsText = Array.from(bytes).some((_, i) => i + 7 < bytes.length && bytes[i] === 0x47 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x53 && bytes[i + 3] === 0x2D);
    return info;
  };
`;

photoGated("عکس کوچک بدون تغییر اندازه و خروجی JPEG واقعی", ["jpeg"], async () => {
  const { page, errors } = await openPage();
  await page.evaluate(MAKE_INPUTS);
  const r = await page.evaluate(async () => {
    const blob = await makeCanvasBlob(300, 200, "image/png");
    const out = await ImagePrep.prepareImage(blob);
    return { mime: out.mime, width: out.width, height: out.height, info: await inspect(Array.from(out.bytes)) };
  });
  assert.equal(r.mime, "image/jpeg");
  assert.equal(r.width, 300);
  assert.equal(r.height, 200);
  assert.equal(r.info.width, 300);
  assert.deepEqual(errors, []);
});

photoGated("عکس بزرگ (2600×1300) به ۱۲۸۰×۶۴۰ کوچک می‌شود و نسبت حفظ می‌شود", ["jpeg"], async () => {
  const { page } = await openPage();
  await page.evaluate(MAKE_INPUTS);
  const r = await page.evaluate(async () => {
    const out = await ImagePrep.prepareImage(await makeCanvasBlob(2600, 1300, "image/png"));
    return { w: out.width, h: out.height, decoded: (await inspect(Array.from(out.bytes))).width };
  });
  assert.equal(r.w, 1280);
  assert.equal(r.h, 640); // 1300 × 1280 / 2600 = 640
  assert.equal(r.decoded, 1280);
});

photoGated("PNG شفاف: پس‌زمینه‌ی خروجی سفید است (JPEG آلفا ندارد)", ["jpeg"], async () => {
  const { page } = await openPage();
  await page.evaluate(MAKE_INPUTS);
  const corner = await page.evaluate(async () => {
    const out = await ImagePrep.prepareImage(await makeCanvasBlob(200, 200, "image/png")); // بدون fill: شفاف
    const bm = await createImageBitmap(new Blob([out.bytes], { type: "image/jpeg" }));
    const c = document.createElement("canvas"); c.width = bm.width; c.height = bm.height;
    const x = c.getContext("2d"); x.drawImage(bm, 0, 0);
    const px = x.getImageData(bm.width - 3, bm.height - 3, 1, 1).data;
    return Array.from(px.slice(0, 3));
  });
  // گوشه‌ی مقابل ناحیه‌ی قرمز است؛ باید تقریباً سفید باشد (با اغماض فشرده‌سازی JPEG)
  assert.ok(corner.every((v) => v > 230), "گوشه‌ی خروجی: " + corner.join(","));
});

photoGated("حذف EXIF و GPS: قطعه‌های APP1 و COM و متن موقعیت از خروجی حذف می‌شوند", ["jpeg"], async () => {
  const { page } = await openPage();
  await page.evaluate(MAKE_INPUTS);
  const r = await page.evaluate(async () => {
    // JPEG واقعی، سپس قطعه‌ی APP1 با GPS و COM با متن شخصی بعد از SOI درج می‌شود
    const base = new Uint8Array(await (await makeCanvasBlob(640, 480, "image/jpeg")).arrayBuffer());
    const payload = new TextEncoder().encode("Exif\0\0GPS-LAT:35.6892;GPS-LON:51.3890");
    const app1 = new Uint8Array([0xFF, 0xE1, (payload.length + 2) >> 8, (payload.length + 2) & 0xFF, ...payload]);
    const note = new TextEncoder().encode("secret note");
    const com = new Uint8Array([0xFF, 0xFE, (note.length + 2) >> 8, (note.length + 2) & 0xFF, ...note]);
    const dirty = new Uint8Array(base.length + app1.length + com.length);
    dirty.set(base.subarray(0, 2), 0);
    dirty.set(app1, 2);
    dirty.set(com, 2 + app1.length);
    dirty.set(base.subarray(2), 2 + app1.length + com.length);
    const dirtyBlob = new Blob([dirty], { type: "image/jpeg" });
    const ourDirtyCheck = await inspect(Array.from(dirty));
    const out = await ImagePrep.prepareImage(dirtyBlob);
    return { dirtyHasApp1: ourDirtyCheck.markers.includes(0xE1), outInfo: await inspect(Array.from(out.bytes)) };
  });
  assert.equal(r.dirtyHasApp1, true, "ورودی باید واقعاً متادیتا داشته باشد");
  // مجاز: JFIF (E0) و پروفایل ICC (E2)؛ هیچ APP1 (EXIF/XMP) یا COM (FE) نباید باشد
  const forbidden = r.outInfo.markers.filter((m) => (m >= 0xE0 && m <= 0xEF && m !== 0xE0 && m !== 0xE2) || m === 0xFE);
  assert.deepEqual(forbidden, [], "متادیتای باقی‌مانده؛ مارکرها: " + r.outInfo.markers.join(","));
  assert.equal(r.outInfo.hasGpsText, false);
});

photoGated("جهت EXIF (Orientation=6) اعمال می‌شود: عکس ۳۰۰×۲۰۰ راست‌چین به ۲۰۰×۳۰۰ تبدیل می‌شود", ["jpeg"], async () => {
  const { page } = await openPage();
  await page.evaluate(MAKE_INPUTS);
  const r = await page.evaluate(async () => {
    const base = new Uint8Array(await (await makeCanvasBlob(300, 200, "image/jpeg")).arrayBuffer());
    // TIFF little-endian با یک ورودی IFD: Orientation (0x0112)، نوع SHORT، مقدار 6 (۹۰ درجه)
    const tiff = [0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00];
    const payload = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff];
    const app1 = new Uint8Array([0xFF, 0xE1, (payload.length + 2) >> 8, (payload.length + 2) & 0xFF, ...payload]);
    const withExif = new Uint8Array(base.length + app1.length);
    withExif.set(base.subarray(0, 2), 0);
    withExif.set(app1, 2);
    withExif.set(base.subarray(2), 2 + app1.length);
    const direct = await createImageBitmap(new Blob([withExif], { type: "image/jpeg" }), { imageOrientation: "from-image" });
    const orient = { w: direct.width, h: direct.height };
    direct.close();
    const out = await ImagePrep.prepareImage(new Blob([withExif], { type: "image/jpeg" }));
    return { orient, out: { w: out.width, h: out.height }, outHasApp1: (await inspect(Array.from(out.bytes))).markers.includes(0xE1) };
  });
  // مرجع مرورگر: اگر مرورگر جهت را اعمال کند، ابعاد باید ۲۰۰×۳۰۰ باشد
  assert.deepEqual(r.orient, { w: 200, h: 300 }, "مرورگر باید جهت EXIF را اعمال کند: " + JSON.stringify(r.orient));
  assert.deepEqual(r.out, { w: r.orient.w, h: r.orient.h }, "ابعاد خروجی باید با ابعاد اعمال‌شدهٔ مرورگر یکی باشد: " + JSON.stringify(r));
  assert.equal(r.outHasApp1, false);
});

test("فایل متنی یا فرمت نامعتبر: unsupported_format", async () => {
  const { page } = await openPage();
  const code = await page.evaluate(() => ImagePrep.prepareImage(new Blob(["hello world"], { type: "image/jpeg" })).then(() => "ok", (e) => e.code));
  assert.equal(code, "unsupported_format");
});

test("فایل خراب با امضای درست: corrupt", async () => {
  const { page } = await openPage();
  const code = await page.evaluate(() => {
    const junk = new Uint8Array(400); junk.set([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]); for (let i = 6; i < 400; i += 1) junk[i] = (i * 31) & 0xFF;
    return ImagePrep.prepareImage(new Blob([junk], { type: "image/jpeg" })).then(() => "ok", (e) => e.code);
  });
  assert.equal(code, "corrupt");
});

test("فایل بزرگ‌تر از ۵ مگابایت: too_large", async () => {
  const { page } = await openPage();
  const code = await page.evaluate(() => ImagePrep.prepareImage(new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: "image/jpeg" })).then(() => "ok", (e) => e.code));
  assert.equal(code, "too_large");
});

photoGated("سازگاری با PhotoStore (R3a): خروجی پردازش روی IndexedDB ذخیره و بی‌کم‌وکاست خوانده می‌شود", ["key", "jpeg"], async () => {
  const { page, errors } = await openPage({ withStore: true });
  await page.evaluate(MAKE_INPUTS);
  const r = await page.evaluate(async () => {
    const out = await ImagePrep.prepareImage(await makeCanvasBlob(900, 600, "image/png"));
    const owner = "u" + "6".repeat(32);
    const id = PhotoStore.newPhotoId();
    await PhotoStore.putOwnedPhoto({ id, ownerUid: owner, bytes: out.bytes });
    const back = await PhotoStore.decryptRow(await PhotoStore.getRow(id));
    const same = back.length === out.bytes.length && back.every((v, i) => v === out.bytes[i]);
    const rows = (await PhotoStore.scanRows()).filter((x) => x.ownerUid === owner);
    return { same, size: rows[0].size, outSize: out.size };
  });
  assert.equal(r.same, true);
  assert.equal(r.size, r.outSize);
  assert.deepEqual(errors, []);
});
