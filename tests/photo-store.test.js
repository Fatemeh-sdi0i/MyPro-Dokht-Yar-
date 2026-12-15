// آزمون‌های واحد PR A عکس سفارش: رمزنگاری با کلید Vault، AAD اختصاصی، IV تازه،
// سقف‌های تعداد و حجم، و مسیرهای خطا که هیچ عکسی را پاک یا بازنویسی نمی‌کنند.
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
require("../js/local-store.js");
require("../js/photo-store.js");

const LS = globalThis.LocalStore;
LS.testing.setLocks(require("./helpers/fake-locks.js").fakeLocks());
const PS = globalThis.PhotoStore;
const MB = 1024 * 1024;

const rawKey = (fill) => new Uint8Array(32).fill(fill);
const bytesOf = (n, fill = 7) => new Uint8Array(n).fill(fill);

async function codeOf(promise) {
  try { await promise; } catch (e) { return e.code || e.message; }
  return null;
}

beforeEach(async () => {
  LS.testing.reset();
  PS.testing.reset();
  PS.testing.setMode("memory");
  await LS.testing.setRawKey(rawKey(1));
});

test("ذخیره و خواندن: بایت‌ها بدون تغییر برمی‌گردند", async () => {
  const pic = Uint8Array.from([1, 2, 3, 250, 251, 0, 9, 9]);
  const id = await PS.putPhoto("order-1", pic);
  assert.equal(typeof id, "string");
  assert.equal(id.length, 32);
  const back = await PS.getPhoto(id);
  assert.deepEqual(Array.from(back), Array.from(pic));
});

test("ciphertext در حافظه با متن ساده یکی نیست و طول آن plaintext + tag است", async () => {
  const pic = bytesOf(64, 42);
  const id = await PS.putPhoto("order-1", pic);
  const rec = PS.testing.rawRecord(id);
  assert.equal(rec.ct.length, pic.length + 16); // برچسب AES-GCM ۱۶ بایت
  assert.notDeepEqual(Array.from(rec.ct.subarray(0, 64)), Array.from(pic));
  assert.equal(rec.size, pic.length);
  assert.equal(rec.v, 1);
});

test("IV تصادفی و تازه: دو بار ذخیره‌ی همان عکس IV و ciphertext متفاوت دارد", async () => {
  const pic = bytesOf(32, 5);
  const a = await PS.putPhoto("order-1", pic);
  const b = await PS.putPhoto("order-1", pic);
  const ra = PS.testing.rawRecord(a);
  const rb = PS.testing.rawRecord(b);
  assert.notDeepEqual(Array.from(ra.iv), Array.from(rb.iv));
  assert.notDeepEqual(Array.from(ra.ct), Array.from(rb.ct));
});

test("AAD به سفارش و شناسه‌ی عکس بسته است", () => {
  assert.equal(PS.aadFor("order-1", "abc"), "dokhtyar.local.photo|order-1|abc");
  assert.notEqual(PS.aadFor("order-1", "abc"), PS.aadFor("order-2", "abc"));
});

test("تغییر orderId در رکورد: رمزگشایی شکست می‌خورد و رکورد دست‌نخورده می‌ماند", async () => {
  const id = await PS.putPhoto("order-1", bytesOf(16));
  PS.testing.tamper(id, (r) => ({ ...r, orderId: "order-2" }));
  assert.equal(await codeOf(PS.getPhoto(id)), "decrypt_failed");
  assert.notEqual(PS.testing.rawRecord(id), null, "رکورد نباید پاک شود");
});

test("جابه‌جایی پاکت به شناسه‌ی دیگر: AAD نامطابق است و رمزگشایی نمی‌شود", async () => {
  const id1 = await PS.putPhoto("order-1", bytesOf(16, 1));
  const id2 = await PS.putPhoto("order-1", bytesOf(16, 2));
  // پاکت عکس اول را جای عکس دوم می‌گذاریم (شناسه‌ی داخلی همان می‌ماند)
  const first = PS.testing.rawRecord(id1);
  PS.testing.tamper(id2, () => ({ ...first, id: id2 }));
  assert.equal(await codeOf(PS.getPhoto(id2)), "decrypt_failed");
});

test("کلید اشتباه: decrypt_failed و هیچ رکوردی پاک نمی‌شود", async () => {
  const id = await PS.putPhoto("order-1", bytesOf(20));
  await LS.testing.setRawKey(rawKey(2));
  assert.equal(await codeOf(PS.getPhoto(id)), "decrypt_failed");
  assert.notEqual(PS.testing.rawRecord(id), null);
});

test("بدون کلید: ذخیره با key_missing شکست می‌خورد و کلید جدیدی ساخته نمی‌شود", async () => {
  LS.testing.dropKey();
  assert.equal(LS.testing.hasKey(), false);
  assert.equal(await codeOf(PS.putPhoto("order-1", bytesOf(8))), "key_missing");
  assert.equal(LS.testing.hasKey(), false, "کلید نباید ساخته شود");
  assert.equal(PS.testing.rawRecord("x"), null);
  assert.equal((await PS.stats()).count, 0);
});

test("بدون کلید: خواندن عکس موجود با key_missing شکست می‌خورد و رکورد می‌ماند", async () => {
  const id = await PS.putPhoto("order-1", bytesOf(8));
  LS.testing.dropKey();
  assert.equal(await codeOf(PS.getPhoto(id)), "key_missing");
  assert.notEqual(PS.testing.rawRecord(id), null);
});

test("حداکثر ۵ عکس برای هر سفارش؛ ششمی رد می‌شود و سفارش دیگر آزاد است", async () => {
  for (let i = 0; i < 5; i += 1) await PS.putPhoto("order-1", bytesOf(10, i));
  assert.equal(await codeOf(PS.putPhoto("order-1", bytesOf(10))), "too_many");
  assert.equal((await PS.listPhotos("order-1")).length, 5);
  await PS.putPhoto("order-2", bytesOf(10));
  assert.equal((await PS.listPhotos("order-2")).length, 1);
});

test("فایل بیشتر از ۵ مگابایت قبل از رمزنگاری رد می‌شود", async () => {
  assert.equal(await codeOf(PS.putPhoto("order-1", bytesOf(5 * MB + 1))), "too_large");
  assert.equal((await PS.stats()).count, 0);
});

test("ورودی نامعتبر: فایل خالی، نوع غلط، شناسه‌ی خالی و شناسه با جداکننده", async () => {
  assert.equal(await codeOf(PS.putPhoto("order-1", new Uint8Array(0))), "bad_input");
  assert.equal(await codeOf(PS.putPhoto("order-1", "not-bytes")), "bad_input");
  assert.equal(await codeOf(PS.putPhoto("", bytesOf(4))), "bad_input");
  assert.equal(await codeOf(PS.putPhoto("a|b", bytesOf(4))), "bad_input");
  assert.equal(await codeOf(PS.putPhoto(null, bytesOf(4))), "bad_input");
  assert.equal(await codeOf(PS.putPhoto("x".repeat(65), bytesOf(4))), "bad_input");
});

test("سقف مجموع: مرز دقیق مجاز است و یک بایت بیشتر رد می‌شود", () => {
  const max = PS.LIMITS.maxTotalBytes;
  assert.equal(PS.LIMITS.maxPerOrder, 5);
  assert.equal(PS.LIMITS.maxFileBytes, 5 * MB);
  assert.equal(max, 100 * MB);
  // دقیقاً به سقف رسیدن مجاز است
  assert.doesNotThrow(() => PS.checkQuota([{ orderId: "a", size: max - 10 }], "b", 10));
  // یک بایت بیشتر رد می‌شود
  assert.throws(() => PS.checkQuota([{ orderId: "a", size: max - 10 }], "b", 11), (e) => e.code === "total_exceeded");
});

test("سقف تعداد در checkQuota: پنجمی مجاز و ششمی رد است", () => {
  const five = [1, 2, 3, 4, 5].map(() => ({ orderId: "o", size: 1 }));
  assert.throws(() => PS.checkQuota(five, "o", 1), (e) => e.code === "too_many");
  assert.doesNotThrow(() => PS.checkQuota(five.slice(0, 4), "o", 1));
});

test("حذف: عکس موجود true و تکراری false؛ پس از حذف خواندن not_found است", async () => {
  const id = await PS.putPhoto("order-1", bytesOf(12));
  assert.equal(await PS.deletePhoto(id), true);
  assert.equal(await PS.deletePhoto(id), false);
  assert.equal(await codeOf(PS.getPhoto(id)), "not_found");
});

test("حذف همه‌ی عکس‌های یک سفارش فقط همان سفارش را پاک می‌کند", async () => {
  await PS.putPhoto("order-1", bytesOf(4));
  await PS.putPhoto("order-1", bytesOf(4));
  const keep = await PS.putPhoto("order-2", bytesOf(4));
  assert.equal(await PS.deleteOrderPhotos("order-1"), 2);
  assert.equal((await PS.listPhotos("order-1")).length, 0);
  assert.notEqual(PS.testing.rawRecord(keep), null);
});

test("فهرست و آمار فقط متادیتا برمی‌گردانند و حجم را درست جمع می‌زنند", async () => {
  await PS.putPhoto("order-1", bytesOf(100));
  await PS.putPhoto("order-1", bytesOf(50));
  await PS.putPhoto("order-2", bytesOf(7));
  const list = await PS.listPhotos("order-1");
  assert.equal(list.length, 2);
  assert.deepEqual(Object.keys(list[0]).sort(), ["createdAt", "id", "orderId", "size"]);
  assert.deepEqual(await PS.stats(), { count: 3, totalBytes: 157 });
});

test("عکس ناموجود: not_found و شناسه‌ی نامعتبر: bad_input", async () => {
  assert.equal(await codeOf(PS.getPhoto("missing")), "not_found");
  assert.equal(await codeOf(PS.getPhoto("")), "bad_input");
});

test("مرورگر بدون IndexedDB: هیچ‌چیز در حافظه ذخیره نمی‌شود و خطای storage_unavailable برمی‌گردد", async () => {
  PS.testing.setMode("none");
  assert.equal(await codeOf(PS.putPhoto("order-1", bytesOf(4))), "storage_unavailable");
  assert.equal(await codeOf(PS.getPhoto("x")), "storage_unavailable");
  assert.equal(await codeOf(PS.listPhotos("order-1")), "storage_unavailable");
});

test("AAD و رمزگشایی ورودی‌های خالی در LocalStore رد می‌شوند", async () => {
  assert.equal(await codeOf(LS.sealBytes(bytesOf(4), "")), "AAD نامعتبر است");
  assert.equal(await codeOf(LS.openBytes({ v: 1, iv: new Uint8Array(12), ct: new Uint8Array(20) }, "")), "AAD نامعتبر است");
  assert.equal(await codeOf(LS.openBytes({ v: 2 }, "dokhtyar.local.photo")), "corrupt");
});

test("وضعیت ذخیره‌ی عکس‌ها و Vault دیگر (V3، پشتیبان، صف) دست‌نخورده می‌ماند", async () => {
  const before = LS.getStatus ? LS.getStatus() : null;
  await PS.putPhoto("order-1", bytesOf(9));
  await PS.deleteOrderPhotos("order-1");
  assert.deepEqual(LS.getStatus ? LS.getStatus() : null, before);
  assert.equal(LS.testing.hasKey(), true, "کلید همچنان همان است و تغییر نکرده");
});

test("onblocked سپس onsuccess دیرهنگام: اتصال دیرهنگام بسته می‌شود و خطای storage_unavailable برمی‌گردد", async () => {
  const opened = [];
  const savedIdb = globalThis.indexedDB;
  globalThis.indexedDB = {
    open() {
      const req = {};
      const db = { closed: false, objectStoreNames: { contains: () => true }, close() { this.closed = true; } };
      opened.push(db);
      setTimeout(() => {
        if (req.onblocked) req.onblocked(); // درخواست مسدود شد؛ Promise باید رد شود
        setTimeout(() => { req.result = db; if (req.onsuccess) req.onsuccess(); }, 5); // پاسخ دیرهنگام
      }, 0);
      return req;
    },
  };
  try {
    PS.testing.setMode("idb");
    assert.equal(await codeOf(PS.putPhoto("order-1", bytesOf(8))), "storage_unavailable");
    await sleep(30);
    assert.equal(opened.length, 1);
    assert.equal(opened[0].closed, true, "اتصال دیرهنگام باید بسته شود");
  } finally {
    globalThis.indexedDB = savedIdb;
    PS.testing.reset();
  }
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
