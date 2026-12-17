// آزمون‌های واحد نمای عکس‌های سفارش (OrderPhotos.orderPhotoView): فقط خواندنی؛ داده‌ی نمونه.
// قانون اعتبار باید با readModel یکی باشد: سفارش معتبر فقط عکس‌های همان uid را برمی‌گرداند.
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
require("../js/local-store.js");
require("../js/photo-store.js");
require("../js/order-photos.js");
const { fakeLocks } = require("./helpers/fake-locks.js");

const LS = globalThis.LocalStore;
const PS = globalThis.PhotoStore;
const OP = globalThis.OrderPhotos;

const bytesOf = (n, fill = 7) => new Uint8Array(n).fill(fill);
const UID = "u" + "a".repeat(32);
const UID2 = "u" + "b".repeat(32);
const UID3 = "u" + "c".repeat(32);
const ATT = "e".repeat(32);

function fakeStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    get length() { return map.size; },
    key(i) { const ks = [...map.keys()]; return i < ks.length ? ks[i] : null; },
  };
}
const seed = () => ({ orders: [], customers: [], staff: [], transactions: [], settings: { shopName: "مزون نمونه", ownerName: "", phone: "", address: "", currency: "تومان" } });

let storage;
let state;

async function boot() {
  storage = fakeStorage();
  state = seed();
  await LS.init({ storage, target: state, seed });
}

const order = (uid, number) => ({ orderUid: uid, id: number, customer: "نمونه", type: "sewing", desc: "د", status: "new", price: 1, created: "۱۴۰۵/۰۸/۱۰", due: "۱۴۰۵/۰۸/۱۴", customerId: "c1" });

function applyFor(o) {
  return async (tx) => {
    state.orders.unshift(o);
    try { await tx.commit(state); } catch (err) { state.orders.splice(state.orders.indexOf(o), 1); throw err; }
  };
}

async function saveOrder(uid, photos, number) {
  const res = await OP.saveOrderPhotos({ LocalStore: LS, PhotoStore: PS, ownerUid: uid, photos, applyState: applyFor(order(uid, number)) });
  assert.equal(res.ok, true);
  return res.photoIds;
}

async function commitOrderWithoutPhotos(uid, number) {
  await LS.runExclusive(applyFor(order(uid, number)));
}

async function setRefs(entries) {
  await LS.runExclusive(async (tx) => {
    const cur = await tx.readRefs();
    await tx.writeRefs({ entries }, cur.refsRev);
  });
}

const view = (uid) => OP.orderPhotoView({ LocalStore: LS, PhotoStore: PS }, uid);
const model = () => OP.readModel({ LocalStore: LS, PhotoStore: PS });

beforeEach(async () => {
  LS.testing.reset();
  LS.testing.setLocks(fakeLocks());
  PS.testing.reset();
  PS.testing.setMode("memory");
  await boot();
});

test("سفارش معتبر با عکس: همان بایت‌های ذخیره‌شده، به ترتیب ارجاع، و شمارش همسان با readModel", async () => {
  const a = bytesOf(5, 1);
  const b = bytesOf(6, 2);
  await saveOrder(UID, [a, b], "1405-001");
  const v = await view(UID);
  assert.equal(v.ok, true);
  assert.equal(v.state, "ok");
  assert.equal(v.photos.length, 2);
  assert.deepEqual([...v.photos[0].bytes], [...a]);
  assert.deepEqual([...v.photos[1].bytes], [...b]);
  assert.equal(OP.photoCount(await model(), UID), v.photos.length);
});

test("سفارش ثبت‌شده‌ی بدون عکس: ok و بدون عکس (همان شمارش صفر readModel)", async () => {
  await commitOrderWithoutPhotos(UID, "1405-010");
  const v = await view(UID);
  assert.equal(v.ok, true);
  assert.equal(v.state, "ok");
  assert.deepEqual(v.photos, []);
  assert.equal(OP.photoCount(await model(), UID), 0);
});

test("عکس سفارش دیگر و ردیف یتیم هرگز در نمای این سفارش نمی‌آیند", async () => {
  await saveOrder(UID, [bytesOf(3, 1)], "1405-020");
  const other = await saveOrder(UID2, [bytesOf(3, 9)], "1405-021");
  const orphan = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: orphan, ownerUid: UID3, bytes: bytesOf(3, 4) });
  const v = await view(UID);
  assert.equal(v.state, "ok");
  assert.equal(v.photos.length, 1);
  assert.ok(!v.photos.some((p) => p.id === other[0]), "عکس سفارش دیگر نیست");
  assert.ok(!v.photos.some((p) => p.id === orphan), "ردیف یتیم نیست");
});

test("ارجاع معلق (attempt): سفارش invalid است و هیچ بایتی برنمی‌گردد", async () => {
  const id = PS.newPhotoId();
  await PS.putOwnedPhoto({ id, ownerUid: UID, bytes: bytesOf(2, 5) });
  await commitOrderWithoutPhotos(UID, "1405-030");
  await setRefs({ [UID]: { photos: [{ id, attempt: ATT }] } });
  const v = await view(UID);
  assert.equal(v.ok, true);
  assert.equal(v.state, "invalid");
  assert.deepEqual(v.photos, []);
  assert.ok(v.reasons.includes("not_final"));
  assert.equal(OP.photoCount(await model(), UID), null, "شمارش هم null است");
});

test("ردیف با مالک دیگر: invalid و هیچ بایتی نمایش داده نمی‌شود", async () => {
  const ids = await saveOrder(UID, [bytesOf(2, 1), bytesOf(2, 2)], "1405-040");
  const other = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: other, ownerUid: UID2, bytes: bytesOf(2, 3) });
  await setRefs({ [UID]: { photos: [{ id: ids[0], attempt: null }, { id: other, attempt: null }] } });
  const v = await view(UID);
  assert.equal(v.state, "invalid");
  assert.deepEqual(v.photos, []);
  assert.ok(v.reasons.includes("owner_mismatch"));
});

test("ارجاع به ردیف حذف‌شده: invalid (row_missing) و بدون بایت", async () => {
  await commitOrderWithoutPhotos(UID, "1405-050");
  await setRefs({ [UID]: { photos: [{ id: PS.newPhotoId(), attempt: null }] } });
  const v = await view(UID);
  assert.equal(v.state, "invalid");
  assert.deepEqual(v.photos, []);
  assert.ok(v.reasons.includes("row_missing"));
});

test("سفارش تثبیت‌نشده (فقط ارجاع): ok=false با order_missing، نه نمای خالی", async () => {
  const id = PS.newPhotoId();
  await PS.putOwnedPhoto({ id, ownerUid: UID, bytes: bytesOf(2) });
  await setRefs({ [UID]: { photos: [{ id, attempt: null }] } });
  const v = await view(UID);
  assert.equal(v.ok, false);
  assert.equal(v.code, "order_missing");
  assert.equal(v.photos, undefined);
});

test("uid نامعتبر یا ناموجود: ok=false و بدون بایت", async () => {
  await saveOrder(UID, [bytesOf(2)], "1405-060");
  for (const u of ["uBAD", undefined, null, "", UID3]) {
    const v = await view(u);
    assert.equal(v.ok, false, "uid=" + u);
    assert.equal(v.photos, undefined);
  }
});

test("state غیرقابل‌خواندن: ok=false و هیچ عکسی برنمی‌گردد", async () => {
  const fake = {
    runExclusive: (job) => job({
      state: async () => ({ text: "{ناقص", rev: 1 }),
      readRefs: async () => ({ entries: {}, refsRev: 0 }),
      committedUids: async () => new Set([UID]),
    }),
  };
  const v = await OP.orderPhotoView({ LocalStore: fake, PhotoStore: PS }, UID);
  assert.equal(v.ok, false);
  assert.equal(v.code, "state_unreadable");
});

test("بدون Web Locks: ok=false و چیزی خوانده یا نوشته نمی‌شود", async () => {
  await saveOrder(UID, [bytesOf(2)], "1405-070");
  LS.testing.setLocks(null);
  const v = await view(UID);
  assert.equal(v.ok, false);
  assert.equal(v.photos, undefined);
});
