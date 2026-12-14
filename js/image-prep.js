/*
 * آماده‌سازی عکس پیش از ذخیره (PR B): بررسی فرمت و حجم، تغییر اندازه، تبدیل به JPEG و حذف متادیتا.
 *
 * - پردازش کاملاً در مرورگر انجام می‌شود و هیچ کتابخانه‌ی خارجی یا سرور لازم نیست.
 * - فرمت فقط از بایت‌های ابتدای فایل تشخیص داده می‌شود؛ نوع اعلام‌شده‌ی فایل معتبر نیست.
 * - حذف EXIF/GPS/XMP/IPTC و کامنت: خروجی از روی پیکسل‌های رمزگشایی‌شده دوباره رمزگذاری می‌شود،
 *   پس هیچ قطعه‌ی متادیتایی از ورودی به خروجی منتقل نمی‌شود. سپس خروجی بررسی می‌شود:
 *   هر قطعه‌ی APPn به جز JFIF (و پروفایل رنگ ICC) یا COM باعث شکست پردازش می‌شود.
 * - بزرگ‌ترین ضلع حداکثر ۱۲۸۰ پیکسل؛ نسبت تصویر حفظ می‌شود و بزرگ‌نمایی انجام نمی‌شود.
 * - خروجی: { bytes: Uint8Array (JPEG), mime, width, height, size, sourceType, sourceSize }
 *   و همان چیزی است که PhotoStore.putPhoto(orderId, bytes) انتظار دارد.
 * - فایل ورودی هرگز تغییر یا ذخیره نمی‌شود.
 */
(function (root) {
  const MAX_INPUT_BYTES = 5 * 1024 * 1024;
  const MAX_EDGE = 1280;
  const JPEG_QUALITY = 0.8;
  const MESSAGES = {
    too_large: "حجم عکس بیشتر از ۵ مگابایت است",
    empty: "فایل خالی است",
    unsupported_format: "فقط عکس‌های JPEG، PNG یا WebP پذیرفته می‌شوند",
    corrupt: "فایل عکس خراب است یا خوانده نمی‌شود",
    processing_failed: "پردازش عکس انجام نشد؛ چیزی ذخیره نشد",
    metadata_present: "حذف اطلاعات متادیتای عکس کامل نشد؛ چیزی ذخیره نشد",
    unsupported_browser: "این مرورگر پردازش عکس را پشتیبانی نمی‌کند",
  };
  const ICC_SIGNATURE = [0x49, 0x43, 0x43, 0x5F, 0x50, 0x52, 0x4F, 0x46, 0x49, 0x4C, 0x45, 0x00]; // "ICC_PROFILE\0"

  function coded(code) {
    const e = new Error(MESSAGES[code] || code);
    e.code = code;
    return e;
  }

  function startsWith(bytes, sig) {
    if (bytes.length < sig.length) return false;
    for (let i = 0; i < sig.length; i += 1) if (bytes[i] !== sig[i]) return false;
    return true;
  }

  // تشخیص فرمت از امضای فایل. HEIC/GIF/هر چیز دیگر null است.
  function sniffType(head) {
    if (head.length >= 3 && head[0] === 0xFF && head[1] === 0xD8 && head[2] === 0xFF) return "image/jpeg";
    if (startsWith(head, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])) return "image/png";
    if (head.length >= 12
      && head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46
      && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50) return "image/webp";
    return null;
  }

  // بزرگ‌ترین ضلع حداکثر MAX_EDGE؛ نسبت حفظ می‌شود؛ هرگز بزرگ‌نمایی نمی‌شود
  function targetSize(width, height) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) throw coded("corrupt");
    const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
  }

  // قطعه‌های JPEG تا SOS. ساختار خراب یعنی شکست پردازش، نه عبور بی‌صدا.
  function listJpegSegments(bytes) {
    if (!(bytes.length >= 4 && bytes[0] === 0xFF && bytes[1] === 0xD8)) throw coded("processing_failed");
    const out = [];
    let pos = 2;
    while (pos + 1 < bytes.length) {
      if (bytes[pos] !== 0xFF) throw coded("processing_failed");
      const m = bytes[pos + 1];
      if (m === 0xFF) { pos += 1; continue; } // پرشدگی
      if (m === 0xD9 || m === 0xDA) break; // EOI یا SOS: پس از آن داده‌ی تصویر است
      if (m === 0x01 || (m >= 0xD0 && m <= 0xD7)) { pos += 2; continue; } // بدون طول
      if (pos + 3 >= bytes.length) throw coded("processing_failed");
      const len = (bytes[pos + 2] << 8) | bytes[pos + 3];
      if (len < 2 || pos + 2 + len > bytes.length) throw coded("processing_failed");
      out.push({ marker: m, offset: pos, payload: bytes.subarray(pos + 4, pos + 2 + len) });
      pos += 2 + len;
    }
    return out;
  }

  // متادیتا یعنی APPn (E0 تا EF) یا COM (FE). از APP0 (JFIF) و APP2 با پروفایل ICC گذشته می‌شود،
  // و جدول‌های تصویر (DQT/SOF/DHT و غیره) متادیتا نیستند.
  function assertNoMetadata(bytes) {
    for (const s of listJpegSegments(bytes)) {
      const isApp = s.marker >= 0xE0 && s.marker <= 0xEF;
      if (s.marker === 0xFE) throw coded("metadata_present");
      if (!isApp) continue;
      if (s.marker === 0xE0) continue;
      if (s.marker === 0xE2 && startsWith(s.payload, ICC_SIGNATURE)) continue;
      throw coded("metadata_present");
    }
  }

  /* ---------- پیش‌فرض‌های مرورگر (در آزمون Node با تزریق جایگزین می‌شوند) ---------- */
  async function defaultDecode(blob) {
    if (typeof root.createImageBitmap !== "function") throw coded("unsupported_browser");
    try {
      return await root.createImageBitmap(blob, { imageOrientation: "from-image" });
    } catch (e) {
      throw coded("corrupt");
    }
  }

  function defaultMakeCanvas(width, height) {
    if (typeof root.OffscreenCanvas === "function") return new root.OffscreenCanvas(width, height);
    if (root.document && typeof root.document.createElement === "function") {
      const c = root.document.createElement("canvas");
      c.width = width;
      c.height = height;
      return c;
    }
    throw coded("unsupported_browser");
  }

  function defaultCanvasToBlob(canvas) {
    if (typeof canvas.convertToBlob === "function") return canvas.convertToBlob({ type: "image/jpeg", quality: JPEG_QUALITY });
    return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY));
  }

  /* ---------- پردازش ---------- */
  async function prepareImage(input, deps) {
    const d = Object.assign({ decode: defaultDecode, makeCanvas: defaultMakeCanvas, canvasToBlob: defaultCanvasToBlob }, deps || {});
    if (!input || typeof input.size !== "number" || typeof input.slice !== "function") throw coded("corrupt");
    if (input.size === 0) throw coded("empty");
    if (input.size > MAX_INPUT_BYTES) throw coded("too_large"); // پیش از هر خواندن یا رمزگشایی

    const head = new Uint8Array(await input.slice(0, 16).arrayBuffer());
    const sourceType = sniffType(head);
    if (!sourceType) throw coded("unsupported_format");

    let bitmap;
    try {
      bitmap = await d.decode(input);
    } catch (e) {
      if (e && e.code === "unsupported_browser") throw e;
      throw coded("corrupt"); // هر خطای رمزگشایی یعنی فایل خراب یا ناخوانا
    }
    try {
      const { width, height } = targetSize(bitmap.width, bitmap.height);
      let blob;
      try {
        const canvas = d.makeCanvas(width, height);
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("بدون context دوبعدی");
        ctx.fillStyle = "#ffffff"; // JPEG آلفا ندارد؛ پس‌زمینه‌ی شفاف سفید می‌شود
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(bitmap, 0, 0, width, height);
        blob = await d.canvasToBlob(canvas);
      } catch (e) {
        if (e && e.code) throw e;
        throw coded("processing_failed");
      }
      if (!blob || blob.size === 0) throw coded("processing_failed");
      if (blob.size > MAX_INPUT_BYTES) throw coded("too_large");

      const bytes = new Uint8Array(await blob.arrayBuffer());
      if (sniffType(bytes.subarray(0, 3)) !== "image/jpeg") throw coded("processing_failed");
      assertNoMetadata(bytes);
      return { bytes, mime: "image/jpeg", width, height, size: bytes.length, sourceType, sourceSize: input.size };
    } finally {
      if (typeof bitmap.close === "function") bitmap.close();
    }
  }

  root.ImagePrep = {
    prepareImage, targetSize, sniffType, listJpegSegments, assertNoMetadata,
    LIMITS: Object.freeze({ maxInputBytes: MAX_INPUT_BYTES, maxEdge: MAX_EDGE, jpegQuality: JPEG_QUALITY }),
    MESSAGES,
  };
})(typeof window !== "undefined" ? window : globalThis);
