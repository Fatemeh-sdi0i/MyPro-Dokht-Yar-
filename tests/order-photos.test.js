// آزمون‌های واحد PR C: ترتیب ثبت سفارش همراه عکس، جلوگیری از یتیم، برگرداندن ثبت شکست‌خورده،
// سقف تعداد، و پیام‌های فارسی.
const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../js/order-photos.js");

const OP = globalThis.OrderPhotos;

// PhotoStore ساختگی با نگهداری داده در حافظه و امکان خطادهی در یک فراخوانی مشخص
function fakePhotoStore({ failPutAt = -1, putError = null, failDelete = false } = {}) {
  const rows = new Map();
  let puts = 0;
  const store = {
    rows,
    get puts() { return puts; },
    async listPhotos(orderId) { return [...rows.values()].filter((r) => r.orderId === orderId); },
    async putPhoto(orderId, bytes) {
      const n = puts; puts += 1;
      if (n === failPutAt) { const e = new Error("x"); e.code = putError || "storage_error"; throw e; }
      const id = "p" + n + "-" + orderId;
      rows.set(id, { id, orderId, bytes });
      return id;
    },
    async deletePhoto(id) {
      if (failDelete) throw new Error("delete failed");
      return rows.delete(id);
    },
  };
  return store;
}

const photos = (n) => Array.from({ length: n }, (_, i) => new Uint8Array([i + 1, 2, 3]));

test("ثبت سفارش بدون عکس: فقط commit صدا زده می‌شود", async () => {
  const store = fakePhotoStore();
  let commits = 0;
  const res = await OP.saveOrderWithPhotos({ orderId: "۱۴۰۵-۰۲۱", photos: [], PhotoStore: store, commitOrder: async () => { commits += 1; return true; } });
  assert.equal(res.ok, true);
  assert.equal(commits, 1);
  assert.equal(store.puts, 0);
});

test("ثبت با یک عکس و با چند عکس: همه ذخیره و شناسه‌ها برگردانده می‌شوند", async () => {
  for (const n of [1, 3]) {
    const store = fakePhotoStore();
    const res = await OP.saveOrderWithPhotos({ orderId: "O-" + n, photos: photos(n), PhotoStore: store, commitOrder: async () => true });
    assert.equal(res.ok, true);
    assert.equal(res.photoIds.length, n);
    assert.equal((await store.listPhotos("O-" + n)).length, n);
  }
});

test("بیش از ۵ عکس: رد می‌شود و هیچ عکسی ذخیره یا سفارشی نوشته نمی‌شود", async () => {
  const store = fakePhotoStore();
  let commits = 0;
  const res = await OP.saveOrderWithPhotos({ orderId: "O", photos: photos(6), PhotoStore: store, commitOrder: async () => { commits += 1; return true; } });
  assert.equal(res.ok, false);
  assert.equal(res.code, "too_many");
  assert.equal(store.puts, 0);
  assert.equal(commits, 0);
});

test("یتیم از ثبت قبلی: ثبت متوقف و عکس موجود دست‌نخورده می‌ماند", async () => {
  const store = fakePhotoStore();
  await store.putPhoto("O", new Uint8Array([9]));
  let commits = 0;
  const res = await OP.saveOrderWithPhotos({ orderId: "O", photos: photos(2), PhotoStore: store, commitOrder: async () => { commits += 1; return true; } });
  assert.equal(res.ok, false);
  assert.equal(res.code, "leftover");
  assert.equal(commits, 0);
  assert.equal((await store.listPhotos("O")).length, 1, "عکس یتیم نباید حذف شود");
  assert.equal(store.puts, 1, "هیچ عکس جدیدی نباید ذخیره شود");
});

test("شکست ذخیره‌ی عکس دوم: عکس اول همین ثبت حذف می‌شود و سفارش نوشته نمی‌شود", async () => {
  const store = fakePhotoStore({ failPutAt: 1, putError: "storage_error" });
  let commits = 0;
  const res = await OP.saveOrderWithPhotos({ orderId: "O", photos: photos(3), PhotoStore: store, commitOrder: async () => { commits += 1; return true; } });
  assert.equal(res.ok, false);
  assert.equal(res.code, "photo_failed");
  assert.equal(commits, 0);
  assert.equal((await store.listPhotos("O")).length, 0, "عکس یتیم نباید بماند");
});

test("شکست ذخیره‌ی عکس به‌خاطر سقف حجم: کد total_exceeded و پیام مخصوص", async () => {
  const store = fakePhotoStore({ failPutAt: 0, putError: "total_exceeded" });
  const res = await OP.saveOrderWithPhotos({ orderId: "O", photos: photos(1), PhotoStore: store, commitOrder: async () => true });
  assert.equal(res.code, "total_exceeded");
  assert.match(res.message, /پر است/);
});

test("commit برگردانده false: عکس‌های همین ثبت حذف می‌شوند و نتیجه save_failed است", async () => {
  const store = fakePhotoStore();
  const res = await OP.saveOrderWithPhotos({ orderId: "O", photos: photos(2), PhotoStore: store, commitOrder: async () => false });
  assert.equal(res.ok, false);
  assert.equal(res.code, "save_failed");
  assert.equal((await store.listPhotos("O")).length, 0);
});

test("commit خطا بدهد: همان رفتار برگرداندن (بدون یتیم)", async () => {
  const store = fakePhotoStore();
  const res = await OP.saveOrderWithPhotos({ orderId: "O", photos: photos(2), PhotoStore: store, commitOrder: async () => { throw new Error("boom"); } });
  assert.equal(res.code, "save_failed");
  assert.equal((await store.listPhotos("O")).length, 0);
});

test("حذف جبرانی شکست بخورد: پیام اخطار بازبینی و فهرست عکس‌های باقی‌مانده", async () => {
  const store = fakePhotoStore({ failPutAt: 1, putError: "storage_error", failDelete: true });
  const res = await OP.saveOrderWithPhotos({ orderId: "O", photos: photos(2), PhotoStore: store, commitOrder: async () => true });
  assert.equal(res.ok, false);
  assert.equal(res.cleanupFailed.length, 1);
  assert.match(res.message, /بررسی/);
});

test("ظرفیت و پیام‌های فارسی", () => {
  assert.equal(OP.LIMIT, 5);
  assert.equal(OP.capacity(0), 5);
  assert.equal(OP.capacity(4), 1);
  assert.equal(OP.capacity(5), 0);
  assert.equal(OP.capacity(9), 0);
  assert.equal(OP.messageFor("too_many"), "حداکثر ۵ عکس برای هر سفارش مجاز است");
  assert.equal(OP.messageFor("key_missing"), OP.MESSAGES.storage_unavailable);
  assert.equal(OP.messageFor("unknown_code"), OP.MESSAGES.default);
  assert.equal(OP.messageFor("unsupported_format", { unsupported_format: "فرمت نامعتبر" }), "فرمت نامعتبر");
});
