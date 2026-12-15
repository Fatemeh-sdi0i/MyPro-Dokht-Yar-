// آزمون‌های واحد PR C: ترتیب ثبت سفارش همراه عکس، جلوگیری از یتیم، برگرداندن ثبت شکست‌خورده،
// سقف تعداد، و پیام‌های فارسی.
const { test } = require("node:test");
const assert = require("node:assert/strict");
require("../js/order-photos.js");

const OP = globalThis.OrderPhotos;

// PhotoStore ساختگی با نگهداری داده در حافظه و امکان خطادهی در یک فراخوانی مشخص
function fakePhotoStore({ failPutAt = -1, putError = null, failDelete = false, failDeleteOrder = false, failList = null } = {}) {
  const rows = new Map();
  let puts = 0;
  const store = {
    rows,
    get puts() { return puts; },
    async listPhotos(orderId) {
      if (failList) { const e = new Error("list"); e.code = failList; throw e; }
      return [...rows.values()].filter((r) => r.orderId === orderId).map((r) => ({ id: r.id, orderId: r.orderId, size: r.bytes.length }));
    },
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
    // مثل PhotoStore واقعی: همه‌ی عکس‌های یک سفارش در یک عملیات، یا هیچ
    async deleteOrderPhotos(orderId) {
      if (failDeleteOrder) throw new Error("transaction aborted");
      let n = 0;
      for (const [k, r] of [...rows.entries()]) if (r.orderId === orderId) { rows.delete(k); n += 1; }
      return n;
    },
  };
  return store;
}

// قفل ساختگی شبیه navigator.locks: ifAvailable، و صف برای درخواست‌های معمولی
function fakeLocks() {
  let held = false;
  const queue = [];
  const release = () => { held = false; const next = queue.shift(); if (next) next(); };
  return {
    request(name, opts, cb) {
      if (typeof opts === "function") { cb = opts; opts = {}; }
      if (held) {
        if (opts && opts.ifAvailable) return Promise.resolve().then(() => cb(null));
        return new Promise((resolve, reject) => queue.push(() => {
          held = true;
          Promise.resolve().then(() => cb({ name })).then(resolve, reject).finally(release);
        }));
      }
      held = true;
      return Promise.resolve().then(() => cb({ name })).finally(release);
    },
  };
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

/* ---------- پاک‌سازی عکس باقی‌مانده و قفل مشترک ---------- */
const ORDER = "۱۴۰۵-۰۰۴";
const OTHER = "۱۴۰۵-۰۹۹";
const known = (...ids) => async () => new Set(ids);

test("سفارش بدون عکس هم با عکس باقی‌مانده متوقف می‌شود و عکس به سفارش جدید وصل نمی‌شود", async () => {
  const store = fakePhotoStore();
  await store.putPhoto(ORDER, new Uint8Array([1]));
  let commits = 0;
  const res = await OP.saveOrderWithPhotos({ orderId: ORDER, photos: [], PhotoStore: store, commitOrder: async () => { commits += 1; return true; } });
  assert.equal(res.ok, false);
  assert.equal(res.code, "leftover");
  assert.equal(commits, 0);
  assert.equal(store.rows.size, 1, "عکس باقی‌مانده نباید حذف شود");
});

test("سفارش بدون عکس: اگر ذخیره‌ساز در دسترس نباشد، ثبت بدون عکس ادامه می‌یابد", async () => {
  const store = fakePhotoStore({ failList: "storage_unavailable" });
  let commits = 0;
  const res = await OP.saveOrderWithPhotos({ orderId: ORDER, photos: [], PhotoStore: store, commitOrder: async () => { commits += 1; return true; } });
  assert.equal(res.ok, true);
  assert.equal(commits, 1);
});

test("سفارش بدون عکس: خطای خواندن غیر از نبود ذخیره‌ساز، ثبت را متوقف می‌کند", async () => {
  const store = fakePhotoStore({ failList: "storage_error" });
  let commits = 0;
  const res = await OP.saveOrderWithPhotos({ orderId: ORDER, photos: [], PhotoStore: store, commitOrder: async () => { commits += 1; return true; } });
  assert.equal(res.ok, false);
  assert.equal(commits, 0);
});

test("بررسی فقط‌خواندنی: سفارش حذف‌شده‌ی نرم (در فهرست شماره‌ها) هرگز یتیم شناخته نمی‌شود و عکسش حذف نمی‌شود", async () => {
  const store = fakePhotoStore();
  await store.putPhoto(ORDER, new Uint8Array([1, 2]));
  const r = await OP.inspectLeftover({ orderId: ORDER, PhotoStore: store, loadKnownIds: known(ORDER) });
  assert.equal(r.ok, false);
  assert.equal(r.code, "order_exists");
  const c = await OP.clearLeftover({ orderId: ORDER, PhotoStore: store, locks: fakeLocks(), loadKnownIds: known(ORDER) });
  assert.equal(c.ok, false);
  assert.equal(c.code, "order_exists");
  assert.equal(store.rows.size, 1);
});

test("state نامعتبر: پاک‌سازی و حتی نمایش تعداد انجام نمی‌شود", async () => {
  const store = fakePhotoStore();
  await store.putPhoto(ORDER, new Uint8Array([1]));
  const nullIds = async () => null;
  const r = await OP.inspectLeftover({ orderId: ORDER, PhotoStore: store, loadKnownIds: nullIds });
  assert.equal(r.code, "state_unverified");
  const c = await OP.clearLeftover({ orderId: ORDER, PhotoStore: store, locks: fakeLocks(), loadKnownIds: nullIds });
  assert.equal(c.ok, false);
  assert.equal(c.code, "state_unverified");
  assert.equal(store.rows.size, 1);
});

test("نمایش پیش از تأیید: تعداد و حجم را برمی‌گرداند و چیزی حذف نمی‌کند", async () => {
  const store = fakePhotoStore();
  await store.putPhoto(ORDER, new Uint8Array([1, 2, 3]));
  await store.putPhoto(ORDER, new Uint8Array([4, 5]));
  const r = await OP.inspectLeftover({ orderId: ORDER, PhotoStore: store, loadKnownIds: known("۱۴۰۵-۰۰۱") });
  assert.equal(r.ok, true);
  assert.equal(r.count, 2);
  assert.equal(r.bytes, 5);
  assert.equal(store.rows.size, 2);
});

test("بدون Web Locks: پاک‌سازی انجام نمی‌شود و عکس‌ها دست‌نخورده می‌مانند", async () => {
  const store = fakePhotoStore();
  await store.putPhoto(ORDER, new Uint8Array([1]));
  const c = await OP.clearLeftover({ orderId: ORDER, PhotoStore: store, locks: undefined, loadKnownIds: known() });
  assert.equal(c.ok, false);
  assert.equal(c.code, "no_lock");
  assert.equal(store.rows.size, 1);
});

test("قفل در دسترس نیست (در تب دیگر در جریان): پاک‌سازی انجام نمی‌شود و پیام busy داده می‌شود", async () => {
  const store = fakePhotoStore();
  await store.putPhoto(ORDER, new Uint8Array([1]));
  const locks = fakeLocks();
  let release;
  const gate = new Promise((r) => { release = r; });
  const holder = OP.withLock(locks, async () => { await gate; return "done"; });
  const c = await OP.clearLeftover({ orderId: ORDER, PhotoStore: store, locks, loadKnownIds: known() });
  assert.equal(c.ok, false);
  assert.equal(c.code, "busy");
  assert.equal(store.rows.size, 1);
  release();
  assert.equal(await holder, "done");
});

test("ثبت در حال اجرا زیر قفل: پاک‌سازی همزمان busy است و عکس‌های در حال ثبت حذف نمی‌شوند", async () => {
  const store = fakePhotoStore();
  const locks = fakeLocks();
  let release;
  const gate = new Promise((r) => { release = r; });
  const submit = OP.withLock(locks, async () => {
    const res = await OP.saveOrderWithPhotos({
      orderId: ORDER, photos: [new Uint8Array([9])], PhotoStore: store,
      commitOrder: async () => { await gate; return true; },
    });
    return res;
  });
  // تا وقتی ثبت در حال اجراست، پاک‌سازی باید بی‌صدا کنار برود
  await new Promise((r) => setTimeout(r, 10));
  const c = await OP.clearLeftover({ orderId: ORDER, PhotoStore: store, locks, loadKnownIds: known() });
  assert.equal(c.code, "busy");
  assert.equal(store.rows.size, 1, "عکس ثبت‌شده‌ی همان ثبت باید بماند");
  release();
  const res = await submit;
  assert.equal(res.ok, true);
  assert.equal(store.rows.size, 1);
});

test("پاک‌سازی موفق: فقط عکس‌های همان شماره حذف می‌شوند و عکس شماره‌ی دیگر می‌ماند", async () => {
  const store = fakePhotoStore();
  await store.putPhoto(ORDER, new Uint8Array([1, 2]));
  await store.putPhoto(ORDER, new Uint8Array([3]));
  await store.putPhoto(OTHER, new Uint8Array([4]));
  const c = await OP.clearLeftover({ orderId: ORDER, PhotoStore: store, locks: fakeLocks(), loadKnownIds: known(OTHER) });
  assert.equal(c.ok, true);
  assert.equal(c.count, 2);
  assert.equal(c.bytes, 3);
  assert.equal([...store.rows.values()].filter((r) => r.orderId === ORDER).length, 0);
  assert.equal([...store.rows.values()].filter((r) => r.orderId === OTHER).length, 1);
});

test("خطای حذف در تراکنش: هیچ عکسی حذف نمی‌شود و پیام روشن داده می‌شود", async () => {
  const store = fakePhotoStore({ failDeleteOrder: true });
  await store.putPhoto(ORDER, new Uint8Array([1]));
  await store.putPhoto(ORDER, new Uint8Array([2]));
  const c = await OP.clearLeftover({ orderId: ORDER, PhotoStore: store, locks: fakeLocks(), loadKnownIds: known() });
  assert.equal(c.ok, false);
  assert.equal(c.code, "cleanup_delete_failed");
  assert.equal(store.rows.size, 2);
  assert.match(c.message, /هیچ عکسی حذف نشد/);
});

test("بعد از پاک‌سازی موفق، ثبت سفارش با عکس جدید انجام می‌شود", async () => {
  const store = fakePhotoStore();
  const locks = fakeLocks();
  await store.putPhoto(ORDER, new Uint8Array([1]));
  const c = await OP.clearLeftover({ orderId: ORDER, PhotoStore: store, locks, loadKnownIds: known() });
  assert.equal(c.ok, true);
  const res = await OP.withLock(locks, () => OP.saveOrderWithPhotos({
    orderId: ORDER, photos: [new Uint8Array([7])], PhotoStore: store, commitOrder: async () => true,
  }));
  assert.equal(res.ok, true);
  assert.equal(store.rows.size, 1);
});

test("withLock بدون Web Locks همان تابع را بدون قفل اجرا می‌کند", async () => {
  assert.equal(await OP.withLock(undefined, () => "ok"), "ok");
});

/* ---------- توضیح توقف leftover: شماره‌ی سفارش معتبر یا عکس یتیم ---------- */
test("explainLeftover: شماره‌ای که سفارش معتبر دارد، پیام تازه‌سازی می‌گیرد و پیام یتیم نمی‌گیرد", async () => {
  const store = fakePhotoStore();
  await store.putPhoto(ORDER, new Uint8Array([1]));
  const ex = await OP.explainLeftover({ orderId: ORDER, PhotoStore: store, loadKnownIds: known(ORDER) });
  assert.equal(ex.kind, "id_taken");
  assert.match(ex.message, /صفحه را تازه کنید/);
  assert.doesNotMatch(ex.message, /از ثبت قبلی عکس مانده/);
  assert.equal(store.rows.size, 1, "عکس سفارش معتبر نباید تغییر کند");
});

test("explainLeftover: عکس واقعاً یتیم، پیام پاک‌سازی می‌گیرد", async () => {
  const store = fakePhotoStore();
  await store.putPhoto(ORDER, new Uint8Array([1]));
  const ex = await OP.explainLeftover({ orderId: ORDER, PhotoStore: store, loadKnownIds: known("۱۴۰۵-۰۰۱") });
  assert.equal(ex.kind, "orphan");
  assert.match(ex.message, /از ثبت قبلی عکس مانده است/);
});

test("explainLeftover: state نامعتبر یعنی وضعیت نامشخص، نه شماره‌ی تکراری", async () => {
  const store = fakePhotoStore();
  await store.putPhoto(ORDER, new Uint8Array([1]));
  const ex = await OP.explainLeftover({ orderId: ORDER, PhotoStore: store, loadKnownIds: async () => null });
  assert.equal(ex.kind, "unknown");
});
