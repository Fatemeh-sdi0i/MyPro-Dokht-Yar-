// قابلیت‌های مرورگر برای تست‌های سرتاسری حالت محلی.
// هیچ تستی skip نمی‌شود. اگر یک قابلیت در موتور اجرا‌کننده نباشد (در CI: WebKit با CryptoKey یا JPEG)،
// همان سناریو با انتظار «امن» (fail-closed) اجرا می‌شود: هیچ داده‌ی دائمی یا ناامنی نوشته نمی‌شود و
// برنامه هشدار حالت فقط‌نشست را نشان می‌دهد. روی Chromium و Firefox این شاخه هرگز اجرا نمی‌شود:
// اگر قابلیتی آن‌جا نباشد، آزمون با خطای صریح شکست می‌خورد (هیچ انتظار دقیقی کم نمی‌شود).
const assert = require("node:assert/strict");
const ENGINE = process.env.BROWSER || "chromium";
// فقط برای اجرای محلی: شبیه‌سازی محدودیت‌های WebKit روی Chromium تا شاخه‌ی امن بررسی شود.
// nokey: ذخیره‌ی CryptoKey در IndexedDB خطای DataCloneError می‌دهد؛ nojpeg: خروجی JPEG همان PNG است.
// در CI تنظیم نمی‌شود (در CI محدودیت‌ها از خود موتور WebKit می‌آیند).
const SIMULATE = (process.env.DOKHTYAR_SIMULATE_ENGINE_LIMITS || "").split(",").filter(Boolean);
const simulated = (name) => SIMULATE.includes(name);

async function installSimulation(ctx) {
  if (simulated("nokey")) {
    await ctx.addInitScript(() => {
      const orig = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, key) {
        if (value && (value instanceof CryptoKey || value.key instanceof CryptoKey)) {
          throw new DOMException("The object can not be cloned.", "DataCloneError");
        }
        return key === undefined ? orig.call(this, value) : orig.call(this, value, key);
      };
    });
  }
  if (simulated("nojpeg")) {
    await ctx.addInitScript(() => {
      const toBlob = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (cb, type, q) {
        return toBlob.call(this, cb, type === "image/jpeg" ? "image/png" : type, q);
      };
      if (self.OffscreenCanvas) {
        const conv = OffscreenCanvas.prototype.convertToBlob;
        OffscreenCanvas.prototype.convertToBlob = function (o) {
          return conv.call(this, o && o.type === "image/jpeg" ? { ...o, type: "image/png" } : o);
        };
      }
    });
  }
}

// دو قابلیت: ذخیرهٔ CryptoKey در IndexedDB (کلید Vault) و خروجی JPEG واقعی از canvas (پردازش عکس)
async function probeCapabilities(browser, base) {
  const ctx = await browser.newContext();
  try {
    await installSimulation(ctx);
    const page = await ctx.newPage();
    await page.goto(base + "/css/styles.css");
    const result = await page.evaluate(async () => {
      const out = { engine: navigator.userAgent, cryptoKeyIdb: false, jpegCanvas: false };
      try {
        const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
        await new Promise((resolve, reject) => {
          const open = indexedDB.open("capability-probe", 1);
          open.onupgradeneeded = () => open.result.createObjectStore("k", { keyPath: "id" });
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            let tx;
            try {
              tx = db.transaction("k", "readwrite");
              tx.objectStore("k").put({ id: 1, key });
            } catch (err) { db.close(); return reject(err); }
            tx.oncomplete = () => { db.close(); indexedDB.deleteDatabase("capability-probe"); resolve(); };
            tx.onerror = () => { db.close(); reject(tx.error); };
            tx.onabort = () => { db.close(); reject(tx.error || new Error("abort")); };
          };
        });
        out.cryptoKeyIdb = true;
      } catch (err) { out.cryptoKeyIdb = false; out.cryptoKeyError = String(err && (err.name || err.message)); }
      try {
        const c = document.createElement("canvas");
        c.width = 16; c.height = 16;
        c.getContext("2d").fillRect(0, 0, 8, 8);
        const blob = await new Promise((resolve) => c.toBlob(resolve, "image/jpeg", 0.85));
        out.jpegCanvas = Boolean(blob) && blob.type === "image/jpeg";
        out.jpegType = blob ? blob.type : null;
      } catch (err) { out.jpegCanvas = false; }
      return out;
    });
    // شبیه‌سازی فقط در Node تعیین می‌شود (کد داخل page.evaluate در مرورگر است)
    if (simulated("nokey")) { result.cryptoKeyIdb = false; result.simulated = true; }
    if (simulated("nojpeg")) { result.jpegCanvas = false; result.simulated = true; }
    return result;
  } finally {
    await ctx.close();
  }
}

// اگر قابلیتی نبود و موتور Chromium یا Firefox است، این خطا رخ می‌دهد؛ شاخه‌ی امن فقط در WebKit مجاز است
function assertFallbackAllowed(capName, testName) {
  if (ENGINE !== "webkit" && SIMULATE.length === 0) {
    throw new Error(`«${testName}»: قابلیت ${capName} در ${ENGINE} موجود نیست؛ انتظار دقیق باید اجرا شود (شاخه‌ی امن فقط در WebKit مجاز است)`);
  }
}


// انتظار امن برای عکس‌ها بدون کلید یا بدون JPEG واقعی:
// - بدون کلید: هشدار حالت فقط‌نشست؛ عکس نوشته نمی‌شود؛ ارجاع و پاکت رمزشده ساخته نمی‌شود؛ سفارش ثبت نمی‌شود.
// - بدون JPEG: ImagePrep عکس را رد می‌کند (processing_failed) و ردیفی در فروشگاه عکس نمی‌ماند.
async function failClosedPhotoContract(browser, base, { missing, name }) {
  const path = require("path");
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    await installSimulation(ctx);
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(base + "/index.html");
    await page.waitForFunction(() => Boolean(window.LocalStore && LocalStore.isReady()), null, { timeout: 15000 });
    await page.waitForFunction(() => document.body.dataset.ready === "true", null, { timeout: 15000 });

    if (missing.includes("key")) {
      await page.waitForFunction(() => !document.querySelector("#sessionBanner").hidden, null, { timeout: 8000 });
      const st = await page.evaluate(() => LocalStore.getStatus());
      assert.equal(st.sessionOnly, true, "[" + name + "] حالت فقط‌نشست فعال است");
      assert.equal(st.reason, "key_unpersistable", "[" + name + "] دلیل: کلید نگه‌داشته نمی‌شود");
    }
    if (missing.includes("jpeg")) {
      const code = await page.evaluate(async () => {
        const c = document.createElement("canvas");
        c.width = 300; c.height = 200;
        const x = c.getContext("2d");
        x.fillStyle = "#c7a47d"; x.fillRect(0, 0, 300, 200);
        const blob = await new Promise((res) => c.toBlob(res, "image/png"));
        try { await ImagePrep.prepareImage(blob); return "accepted"; }
        catch (e) { return e.code || "error"; }
      });
      assert.equal(code, "processing_failed", "[" + name + "] بدون JPEG واقعی عکس رد می‌شود و چیزی ذخیره نمی‌شود");
    }
    const rows = await page.evaluate(async () => (await PhotoStore.scanRows()).length);
    assert.equal(rows, 0, "[" + name + "] هیچ ردیف عکسی نوشته نشده است");
    if (missing.includes("key")) {
      const put = await page.evaluate(async () => {
        try {
          await PhotoStore.putOwnedPhoto({ id: PhotoStore.newPhotoId(), ownerUid: "u" + "a".repeat(32), bytes: new Uint8Array([1, 2, 3]) });
          return "written";
        } catch (e) { return "refused"; }
      });
      assert.equal(put, "refused", "[" + name + "] نوشتن عکس بدون کلید رد می‌شود");
      const save = await page.evaluate(async () => {
        const before = JSON.stringify(state.orders);
        const r = await OrderPhotos.saveOrderPhotos({
          LocalStore, PhotoStore, ownerUid: "u" + "b".repeat(32), photos: [new Uint8Array([1, 2, 3])],
          applyState: async (tx) => {
            state.orders.unshift({ orderUid: "u" + "b".repeat(32), id: "امن", customer: "x", type: "sewing", desc: "", status: "new", price: 0, created: "", due: "", customerId: "" });
            await tx.commit(state);
          },
        });
        return { ok: r.ok === true, changed: JSON.stringify(state.orders) !== before };
      });
      assert.equal(save.ok, false, "[" + name + "] ثبت سفارش با عکس رد می‌شود");
      assert.equal(save.changed, false, "[" + name + "] سفارشی در حافظه یا دفتر ثبت نشد");
      assert.equal(await page.evaluate(() => localStorage.getItem("dokhtyar.v3")), null, "[" + name + "] پاکت رمزشده نوشته نشده");
      assert.equal(await page.evaluate(() => localStorage.getItem("dokhtyar.photoRefs.v1")), null, "[" + name + "] ارجاع عکس نوشته نشده");
    }
    assert.deepEqual(errors, [], "[" + name + "] خطای صفحه نباید رخ دهد");
  } finally {
    await ctx.close().catch(() => {});
  }
}

// اجرای یک آزمون عکس: اگر همه‌ی قابلیت‌های نیازی موجود باشد، انتظار دقیق (durable)؛ وگرنه انتظار امن
async function runGated(name, needs, durable, { caps, browser, base }) {
  const have = { key: caps.cryptoKeyIdb, jpeg: caps.jpegCanvas };
  const missing = needs.filter((n) => !have[n]);
  if (missing.length === 0) return durable();
  assertFallbackAllowed(missing.join(","), name);
  return failClosedPhotoContract(browser, base, { missing, name });
}

module.exports = { probeCapabilities, assertFallbackAllowed, installSimulation, runGated, ENGINE };
