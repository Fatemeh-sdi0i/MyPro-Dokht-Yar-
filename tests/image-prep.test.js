// آزمون‌های واحد PR B: بررسی فرمت و حجم، ابعاد و نسبت تصویر، خروجی JPEG، تشخیص متادیتا،
// و مسیرهای خطا. رمزگشایی و رمزگذاری مرورگر با جایگزین تزریق می‌شوند.
const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../js/image-prep.js");

const IP = globalThis.ImagePrep;
const MB = 1024 * 1024;

// بلاب ساختگی با اندازه‌ی مشخص و امضای داده‌شده
function blobWith(head, size = head.length) {
  const bytes = new Uint8Array(size);
  bytes.set(head.slice(0, Math.min(head.length, size)));
  return {
    size,
    type: "",
    slice(a, b) { const part = bytes.slice(a, b); return { arrayBuffer: async () => part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength) }; },
  };
}
const JPEG_HEAD = [0xFF, 0xD8, 0xFF, 0xE0, 0, 16];
const PNG_HEAD = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0x0D];
const WEBP_HEAD = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];

// JPEG کوچک معتبر از قطعه‌ها: SOI + قطعه‌ها + SOS
function seg(marker, payload) {
  const len = payload.length + 2;
  return [0xFF, marker, len >> 8, len & 0xFF, ...payload];
}
function jpegWith(...segments) {
  return new Uint8Array([0xFF, 0xD8, ...segments.flat(), 0xFF, 0xDA, 0x00, 0x02]);
}
const JFIF = seg(0xE0, [0x4A, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
const ICC = seg(0xE2, [0x49, 0x43, 0x43, 0x5F, 0x50, 0x52, 0x4F, 0x46, 0x49, 0x4C, 0x45, 0x00, 1, 1, 0, 0]);
const EXIF_GPS = seg(0xE1, [...Buffer.from("Exif\0\0GPS-LAT:35.6892")]);
const XMP = seg(0xE1, [...Buffer.from("http://ns.adobe.com/xap/1.0/\0")]);
const COM = seg(0xFE, [...Buffer.from("secret note")]);

// رمزگذار ساختگی: خروجی JPEG تمیز با ابعاد ثبت‌شده
function fakeDeps({ width, height, encodeBytes, decodeError, encodeError, encodeNull, canvasError, closeSpy } = {}) {
  const calls = { decoded: 0, drawn: null, closed: false };
  return {
    calls,
    decode: async () => {
      calls.decoded += 1;
      if (decodeError) throw decodeError;
      return { width, height, close() { calls.closed = true; if (closeSpy) closeSpy(); } };
    },
    makeCanvas: (w, h) => {
      if (canvasError) throw canvasError;
      return {
        getContext: () => ({
          fillStyle: "", fillRect() {}, drawImage(bm, x, y, w2, h2) { calls.drawn = { w: w2, h: h2 }; },
        }),
      };
    },
    canvasToBlob: async () => {
      if (encodeError) throw encodeError;
      if (encodeNull) return null;
      const bytes = encodeBytes || jpegWith(JFIF);
      return { size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(0) };
    },
  };
}

test("عکس کوچک‌تر از ۱۲۸۰ بدون تغییر اندازه پردازش می‌شود", async () => {
  const deps = fakeDeps({ width: 800, height: 600 });
  const out = await IP.prepareImage(blobWith(JPEG_HEAD, 1000), deps);
  assert.equal(out.width, 800);
  assert.equal(out.height, 600);
  assert.deepEqual(deps.calls.drawn, { w: 800, h: 600 });
});

test("عکس بزرگ‌تر از ۱۲۸۰ به بزرگ‌ترین ضلع ۱۲۸۰ کوچک می‌شود", async () => {
  assert.deepEqual(IP.targetSize(4000, 3000), { width: 1280, height: 960 });
  const out = await IP.prepareImage(blobWith(PNG_HEAD, 1000), fakeDeps({ width: 4000, height: 3000 }));
  assert.equal(out.width, 1280);
  assert.equal(out.height, 960);
});

test("نسبت تصویر حفظ می‌شود (افقی، عمودی، مربعی و بسیار کشیده)", () => {
  assert.deepEqual(IP.targetSize(1920, 1080), { width: 1280, height: 720 });
  assert.deepEqual(IP.targetSize(3000, 4000), { width: 960, height: 1280 });
  assert.deepEqual(IP.targetSize(2000, 2000), { width: 1280, height: 1280 });
  assert.deepEqual(IP.targetSize(5000, 1), { width: 1280, height: 1 }); // کمینه ۱ پیکسل
  assert.deepEqual(IP.targetSize(100, 50), { width: 100, height: 50 }); // بزرگ‌نمایی نمی‌شود
});

test("ابعاد نامعتبر: corrupt", () => {
  assert.throws(() => IP.targetSize(0, 10), (e) => e.code === "corrupt");
  assert.throws(() => IP.targetSize(NaN, 10), (e) => e.code === "corrupt");
});

test("خروجی JPEG است، MIME درست دارد و با نوع ورودی مشخص می‌شود", async () => {
  const out = await IP.prepareImage(blobWith(PNG_HEAD, 900), fakeDeps({ width: 300, height: 200 }));
  assert.equal(out.mime, "image/jpeg");
  assert.ok(out.bytes instanceof Uint8Array);
  assert.deepEqual(Array.from(out.bytes.subarray(0, 3)), [0xFF, 0xD8, 0xFF]);
  assert.equal(out.size, out.bytes.length);
  assert.equal(out.sourceType, "image/png");
  assert.equal(out.sourceSize, 900);
});

test("فرمت‌ها از امضا تشخیص داده می‌شوند نه از نوع اعلام‌شده", () => {
  assert.equal(IP.sniffType(Uint8Array.from(JPEG_HEAD)), "image/jpeg");
  assert.equal(IP.sniffType(Uint8Array.from(PNG_HEAD)), "image/png");
  assert.equal(IP.sniffType(Uint8Array.from(WEBP_HEAD)), "image/webp");
  // GIF و HEIC (ftyp) پذیرفته نمی‌شوند
  assert.equal(IP.sniffType(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])), null);
  assert.equal(IP.sniffType(Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63])), null);
});

test("فایل بیشتر از ۵ مگابایت پیش از خواندن و رمزگشایی رد می‌شود", async () => {
  const deps = fakeDeps({ width: 10, height: 10 });
  await assert.rejects(IP.prepareImage(blobWith(JPEG_HEAD, 5 * MB + 1), deps), (e) => e.code === "too_large");
  assert.equal(deps.calls.decoded, 0);
});

test("دقیقاً ۵ مگابایت مجاز است", async () => {
  const deps = fakeDeps({ width: 10, height: 10 });
  const out = await IP.prepareImage(blobWith(JPEG_HEAD, 5 * MB), deps);
  assert.equal(deps.calls.decoded, 1);
  assert.equal(out.sourceSize, 5 * MB);
});

test("فایل خالی: empty", async () => {
  await assert.rejects(IP.prepareImage(blobWith([], 0), fakeDeps({ width: 1, height: 1 })), (e) => e.code === "empty");
});

test("فرمت غیرمجاز: unsupported_format و رمزگشایی انجام نمی‌شود", async () => {
  const deps = fakeDeps({ width: 10, height: 10 });
  await assert.rejects(IP.prepareImage(blobWith([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0]), deps), (e) => e.code === "unsupported_format");
  assert.equal(deps.calls.decoded, 0);
});

test("فایل خراب (امضای درست ولی رمزگشایی ناموفق): corrupt", async () => {
  const deps = fakeDeps({ decodeError: new Error("decode") });
  await assert.rejects(IP.prepareImage(blobWith(JPEG_HEAD, 500), deps), (e) => e.code === "corrupt");
});

test("ورودی‌های غیر Blob: corrupt", async () => {
  await assert.rejects(IP.prepareImage(null, fakeDeps({ width: 1, height: 1 })), (e) => e.code === "corrupt");
  await assert.rejects(IP.prepareImage("x", fakeDeps({ width: 1, height: 1 })), (e) => e.code === "corrupt");
});

test("خطای رمزگذاری یا canvas: processing_failed", async () => {
  await assert.rejects(IP.prepareImage(blobWith(JPEG_HEAD, 500), fakeDeps({ width: 5, height: 5, encodeError: new Error("x") })), (e) => e.code === "processing_failed");
  await assert.rejects(IP.prepareImage(blobWith(JPEG_HEAD, 500), fakeDeps({ width: 5, height: 5, encodeNull: true })), (e) => e.code === "processing_failed");
  await assert.rejects(IP.prepareImage(blobWith(JPEG_HEAD, 500), fakeDeps({ width: 5, height: 5, canvasError: new Error("canvas") })), (e) => e.code === "processing_failed");
});

test("خروجی که JPEG نیست: processing_failed", async () => {
  const deps = fakeDeps({ width: 5, height: 5, encodeBytes: Uint8Array.from([1, 2, 3, 4]) });
  await assert.rejects(IP.prepareImage(blobWith(JPEG_HEAD, 500), deps), (e) => e.code === "processing_failed");
});

test("خروجی حاوی EXIF/GPS/XMP/COM: metadata_present و خروجی تحویل نمی‌شود", async () => {
  for (const bad of [EXIF_GPS, XMP, COM]) {
    const deps = fakeDeps({ width: 5, height: 5, encodeBytes: jpegWith(JFIF, bad) });
    await assert.rejects(IP.prepareImage(blobWith(JPEG_HEAD, 500), deps), (e) => e.code === "metadata_present");
  }
});

// جدول‌های واقعی یک JPEG (DQT، SOF، DHT) متادیتا نیستند و نباید خطای metadata_present بدهند
const DQT = seg(0xDB, [0, ...new Array(64).fill(8)]);
const SOF0 = seg(0xC0, [8, 0, 8, 0, 8, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
const DHT = seg(0xC4, [0x00, ...new Array(16).fill(0), 0x00]);
test("جدول‌های تصویر (DQT/SOF/DHT) متادیتا تلقی نمی‌شوند", async () => {
  const deps = fakeDeps({ width: 5, height: 5, encodeBytes: jpegWith(JFIF, ICC, DQT, SOF0, DHT) });
  const out = await IP.prepareImage(blobWith(JPEG_HEAD, 500), deps);
  assert.equal(out.width, 5);
});

test("خروجی با JFIF و پروفایل ICC پذیرفته می‌شود", async () => {
  const deps = fakeDeps({ width: 5, height: 5, encodeBytes: jpegWith(JFIF, ICC) });
  const out = await IP.prepareImage(blobWith(JPEG_HEAD, 500), deps);
  assert.equal(out.width, 5);
});

test("بستن bitmap حتی در صورت خطای پردازش انجام می‌شود", async () => {
  let closed = 0;
  const deps = fakeDeps({ width: 5, height: 5, encodeError: new Error("x"), closeSpy: () => { closed += 1; } });
  await assert.rejects(IP.prepareImage(blobWith(JPEG_HEAD, 500), deps));
  assert.equal(closed, 1);
});

test("اطلاعات EXIF/GPS در فهرست قطعه‌ها دیده و حذف می‌شود", () => {
  const dirty = jpegWith(JFIF, EXIF_GPS, COM);
  const kinds = IP.listJpegSegments(dirty).map((s) => s.marker);
  assert.deepEqual(kinds, [0xE0, 0xE1, 0xFE]);
  const clean = jpegWith(JFIF);
  assert.deepEqual(IP.listJpegSegments(clean).map((s) => s.marker), [0xE0]);
  assert.throws(() => IP.listJpegSegments(Uint8Array.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x20])), (e) => e.code === "processing_failed");
});

test("مرورگر بدون createImageBitmap: unsupported_browser", async () => {
  const saved = globalThis.createImageBitmap;
  delete globalThis.createImageBitmap;
  try {
    await assert.rejects(IP.prepareImage(blobWith(JPEG_HEAD, 500), { makeCanvas: () => ({}), canvasToBlob: async () => null }), (e) => e.code === "unsupported_browser");
  } finally {
    if (saved) globalThis.createImageBitmap = saved;
  }
});

test("رمزگشایی مرورگر با imageOrientation=from-image صدا زده می‌شود", async () => {
  const saved = globalThis.createImageBitmap;
  let opts = null;
  globalThis.createImageBitmap = async (blob, o) => { opts = o; return { width: 5, height: 5, close() {} }; };
  try {
    await IP.prepareImage(blobWith(JPEG_HEAD, 500), {
      makeCanvas: () => ({ getContext: () => ({ fillStyle: "", fillRect() {}, drawImage() {} }) }),
      canvasToBlob: async () => ({ size: 5, arrayBuffer: async () => jpegWith(JFIF).buffer.slice(0) }),
    });
  } finally {
    globalThis.createImageBitmap = saved;
  }
  assert.deepEqual(opts, { imageOrientation: "from-image" });
});
