// آزمون‌های واحد مدل خواندن معتبر عکس (R3b): فقط OrderPhotos.readModel و photoCount شمارش می‌کنند.
// داده‌ی نمونه است؛ هیچ داده‌ی واقعی یا عکس واقعی وجود ندارد. LocalStore و PhotoStore واقعی (حافظه‌ای) هستند.
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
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

async function saveOrder(uid, n, number) {
  const res = await OP.saveOrderPhotos({ LocalStore: LS, PhotoStore: PS, ownerUid: uid, photos: Array.from({ length: n }, (_, i) => bytesOf(3 + i, i + 1)), applyState: applyFor(order(uid, number)) });
  assert.equal(res.ok, true);
  return res.photoIds;
}

// نوشتن refs با CAS مثل ثبت واقعی؛ برای شبیه‌سازی ارجاع‌های نامعتبر در آزمون
async function setRefs(entries) {
  await LS.runExclusive(async (tx) => {
    const cur = await tx.readRefs();
    await tx.writeRefs({ entries }, cur.refsRev);
  });
}

const model = () => OP.readModel({ LocalStore: LS, PhotoStore: PS });

beforeEach(async () => {
  LS.testing.reset();
  LS.testing.setLocks(fakeLocks());
  PS.testing.reset();
  PS.testing.setMode("memory");
  await boot();
});

test("سفارش ثبت‌شده: مدل ok است و شمارش از همان مدل می‌آید", async () => {
  await saveOrder(UID, 2, "1405-001");
  const m = await model();
  assert.equal(m.ok, true);
  assert.equal(m.orders[UID].state, "ok");
  assert.equal(OP.photoCount(m, UID), 2);
  assert.deepEqual(m.orphanIds, []);
});

// یک سفارش ثبت‌شده بدون هیچ ارجاع عکس (همان چیزی که بعد از ثبت سفارش بدون عکس در state می‌ماند)
async function commitOrderWithoutPhotos(uid, number) {
  await LS.runExclusive(applyFor(order(uid, number)));
}

// LocalStore جعلی فقط برای مسیر state خراب: refs خالی، committed خالی و متن state دلخواه
function fakeLocalStore(text, committedSet = new Set()) {
  return {
    runExclusive: (job) => job({
      readRefs: async () => ({ entries: {}, refsRev: 0 }),
      committedUids: async () => committedSet,
      state: async () => ({ text, rev: 1 }),
    }),
  };
}

test("سفارش ثبت‌شده‌ی معتبر بدون عکس: مدل ok و شمارش صفر است (نه null)", async () => {
  await commitOrderWithoutPhotos(UID, "1405-000");
  const m = await model();
  assert.equal(m.ok, true);
  assert.deepEqual(m.orders[UID], { state: "ok", count: 0, reasons: [] });
  assert.equal(OP.photoCount(m, UID), 0);
  assert.deepEqual(m.orphanIds, []);
});

test("سفارش بدون عکس کنار سفارش با عکس: هر کدام شمارش درست خودشان را دارند", async () => {
  await commitOrderWithoutPhotos(UID2, "1405-010");
  await saveOrder(UID, 3, "1405-011");
  const m = await model();
  assert.equal(OP.photoCount(m, UID), 3);
  assert.equal(OP.photoCount(m, UID2), 0);
});

test("سفارش ثبت‌نشده در state (فقط ارجاع): شمارش null است و سفارش ok نمی‌شود", async () => {
  const id = PS.newPhotoId();
  await PS.putOwnedPhoto({ id, ownerUid: UID, bytes: bytesOf(2) });
  await setRefs({ [UID]: { photos: [{ id, attempt: null }] } });
  const m = await model();
  assert.equal(m.orders[UID].state, "invalid");
  assert.ok(m.orders[UID].reasons.includes("order_missing"));
  assert.equal(OP.photoCount(m, UID), null);
});

test("سفارش بدون uid معتبر یا سفارش ناشناخته: شمارش null است، نه صفر", async () => {
  await commitOrderWithoutPhotos(UID, "1405-020");
  const m = await model();
  assert.equal(OP.photoCount(m, UID3), null);
  assert.equal(OP.photoCount(m, "uBAD"), null);
  assert.equal(OP.photoCount(m, undefined), null);
});

test("state خراب یا بدون آرایه‌ی orders: مدل ok=false و هیچ «صفر» ساخته نمی‌شود", async () => {
  for (const text of ["{ناقص", JSON.stringify({ orders: {} })]) {
    const m = await OP.readModel({ LocalStore: fakeLocalStore(text, new Set([UID])), PhotoStore: PS });
    assert.equal(m.ok, false, "text=" + text);
    assert.equal(m.code, "state_unreadable");
    assert.equal(OP.photoCount(m, UID), null);
  }
});

test("state خالی (هنوز ذخیره نشده): مدل ok است، سفارشی ندارد و شمارش null است", async () => {
  const m = await OP.readModel({ LocalStore: fakeLocalStore(null), PhotoStore: PS });
  assert.equal(m.ok, true);
  assert.deepEqual(m.orders, {});
  assert.equal(OP.photoCount(m, UID), null);
});

test("ردیف معلق یا ردیف مالک‌نامعتبر: سفارش invalid، شمارش null و ردیف‌ها در شمارش نیستند", async () => {
  await saveOrder(UID, 2, "1405-030");
  const extra = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: extra, ownerUid: UID2, bytes: bytesOf(2) });
  const ids = (await PS.scanRows()).map((r) => r.id);
  const first = ids.find((id) => id !== extra);
  await setRefs({ [UID]: { photos: [{ id: first, attempt: null }, { id: extra, attempt: null }] } });
  const m = await model();
  assert.equal(m.orders[UID].state, "invalid");
  assert.ok(m.orders[UID].reasons.includes("owner_mismatch"));
  assert.equal(OP.photoCount(m, UID), null);
  // ردیف یتیمی که دیگر ارجاع ندارد فقط در orphanIds می‌آید و در شمارش هیچ سفارشی نیست
  assert.ok(!m.orphanIds.some((r) => r.id === first));
});

test("ردیف یتیم: در شمارش هیچ سفارشی نمی‌آید؛ سفارش بدون عکس همچنان صفر است", async () => {
  await commitOrderWithoutPhotos(UID2, "1405-040");
  const orphan = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: orphan, ownerUid: UID3, bytes: bytesOf(2) });
  const m = await model();
  assert.equal(OP.photoCount(m, UID2), 0);
  assert.equal(OP.photoCount(m, UID3), null);
  assert.deepEqual(m.orphanIds.map((r) => r.id), [orphan]);
  assert.equal(Object.prototype.hasOwnProperty.call(m.orders, UID3), false);
});

test("ارجاع با attempt معلق: شمارش نمی‌شود و دلیل not_final ثبت می‌شود", async () => {
  const id = PS.newPhotoId();
  await PS.putOwnedPhoto({ id, ownerUid: UID, bytes: bytesOf(2) });
  await setRefs({ [UID]: { photos: [{ id, attempt: ATT }] } });
  const m = await model();
  assert.equal(m.orders[UID].state, "invalid");
  assert.ok(m.orders[UID].reasons.includes("not_final"));
  assert.equal(OP.photoCount(m, UID), null);
});

test("ارجاع به سفارشی که در state تثبیت نشده: order_missing و شمارش null", async () => {
  const id = PS.newPhotoId();
  await PS.putOwnedPhoto({ id, ownerUid: UID2, bytes: bytesOf(2) });
  await setRefs({ [UID2]: { photos: [{ id, attempt: null }] } });
  const m = await model();
  assert.ok(m.orders[UID2].reasons.includes("order_missing"));
  assert.equal(OP.photoCount(m, UID2), null);
});

test("ردیف عکس حذف شده: row_missing و سفارش نامعتبر", async () => {
  const [id] = await saveOrder(UID, 1, "1405-002");
  await PS.deleteRows([{ id, ownerUid: UID }]);
  const m = await model();
  assert.ok(m.orders[UID].reasons.includes("row_missing"));
  assert.equal(OP.photoCount(m, UID), null);
});

test("ردیف با مالک دیگر: owner_mismatch و شمارش نمی‌شود", async () => {
  const id = PS.newPhotoId();
  await PS.putOwnedPhoto({ id, ownerUid: UID2, bytes: bytesOf(2) });
  await setRefs({ [UID]: { photos: [{ id, attempt: null }] } });
  state.orders.unshift(order(UID, "1405-003"));
  await LS.runExclusive(async (tx) => tx.commit(state));
  const m = await model();
  assert.ok(m.orders[UID].reasons.includes("owner_mismatch"));
  assert.equal(OP.photoCount(m, UID), null);
});

test("رمزگشایی ناموفق: decrypt_failed و شمارش نمی‌شود", async () => {
  const [id] = await saveOrder(UID, 2, "1405-004");
  PS.testing.tamper(id, (r) => { const ct = new Uint8Array(r.ct); ct[0] ^= 1; return { ...r, ct: ct }; });
  const m = await model();
  assert.ok(m.orders[UID].reasons.includes("decrypt_failed"));
  assert.equal(OP.photoCount(m, UID), null);
});

test("ردیف یتیم و ردیف نسخه‌ی ۱ در شمارش نمی‌آیند و فقط گزارش می‌شوند", async () => {
  await saveOrder(UID, 1, "1405-005");
  const orphan = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: orphan, ownerUid: UID3, bytes: bytesOf(2) });
  const legacy = await PS.testing.putLegacy("1405-old", bytesOf(4));
  const m = await model();
  assert.equal(OP.photoCount(m, UID), 1);
  const ids = m.orphanIds.map((r) => r.id).sort();
  assert.deepEqual(ids, [orphan, legacy].sort());
  assert.ok(m.orphanIds.some((r) => r.id === legacy && r.v === 1));
});

test("مدل فقط خواندنی است: هیچ کلیدی تغییر نمی‌کند", async () => {
  await saveOrder(UID, 2, "1405-006");
  const before = new Map(storage.map);
  const rowsBefore = (await PS.scanRows()).length;
  await model();
  assert.deepEqual(new Map(storage.map), before);
  assert.equal((await PS.scanRows()).length, rowsBefore);
});

test("بدون Web Locks: مدل ok=false است و چیزی خوانده یا نوشته نمی‌شود", async () => {
  await saveOrder(UID, 1, "1405-007");
  LS.testing.setLocks(null);
  const m = await model();
  assert.equal(m.ok, false);
  assert.equal(OP.photoCount(m, UID), null);
});

test("photoCount با مدل نامعتبر یا uid نامعتبر null برمی‌گرداند", () => {
  assert.equal(OP.photoCount(null, UID), null);
  assert.equal(OP.photoCount({ ok: true, orders: { [UID]: { state: "ok", count: 3 } } }, "uBAD"), null);
  assert.equal(OP.photoCount({ ok: false, orders: {} }, UID), null);
});

test("مسدودکننده: هیچ ماژول برنامه جز photo-store و order-photos به ردیف‌های خام دسترسی ندارد", () => {
  const root = path.join(__dirname, "..");
  const files = fs.readdirSync(path.join(root, "js")).filter((f) => f.endsWith(".js"));
  const raw = /\b(scanRows|getRow|decryptRow|listLegacyByOrderIdIndex|rawRecord)\s*\(/;
  const offenders = [];
  for (const f of files) {
    if (f === "photo-store.js" || f === "order-photos.js") continue;
    const src = fs.readFileSync(path.join(root, "js", f), "utf8");
    if (raw.test(src)) offenders.push(f);
  }
  assert.deepEqual(offenders, [], "شمارش یا نمایش فقط از OrderPhotos.readModel/photoCount");
  const op = fs.readFileSync(path.join(root, "js", "order-photos.js"), "utf8");
  const rawUses = op.split("\n").filter((l) => raw.test(l));
  assert.ok(rawUses.every((l) => !/listLegacyByOrderIdIndex/.test(l)), "order-photos نباید شاخص orderId را بخواند");
});
