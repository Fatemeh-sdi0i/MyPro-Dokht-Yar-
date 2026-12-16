// آزمون‌های واحد ثبت سفارش با عکس و بازیابی (R3a) با LocalStore واقعی (runExclusive، refs، journal) و PhotoStore حافظه‌ای.
// شکست‌ها با نوشتن مستقیم وضعیت میانی شبیه‌سازی می‌شوند. داده‌ی نمونه است.
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
require("../js/local-store.js");
require("../js/photo-store.js");
require("../js/order-photos.js");

const LS = globalThis.LocalStore;
const PS = globalThis.PhotoStore;
const OP = globalThis.OrderPhotos;
const { fakeLocks } = require("./helpers/fake-locks.js");

const bytesOf = (n, fill = 7) => new Uint8Array(n).fill(fill);
const UID = "u" + "a".repeat(32);
const UID2 = "u" + "b".repeat(32);

// انبار ساختگی localStorage؛ hooks.setItem مثل آزمون‌های R2: "before" یا "after"
function fakeStorage() {
  const map = new Map();
  const hooks = { setItem: null };
  return {
    map,
    hooks,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem(k, v) {
      const mode = hooks.setItem ? hooks.setItem(k) : null;
      if (mode === "before") throw new Error("ذخیره شکست خورد (آزمون)");
      map.set(k, String(v));
      if (mode === "after") throw new Error("قطع پس از ذخیره (آزمون)");
    },
    removeItem(k) { map.delete(k); },
    get length() { return map.size; },
    key(i) { const ks = [...map.keys()]; return i < ks.length ? ks[i] : null; },
  };
}

const seed = () => ({
  orders: [],
  customers: [],
  staff: [],
  transactions: [],
  settings: { shopName: "مزون نمونه", ownerName: "", phone: "", address: "", currency: "تومان" },
});

let storage;
let state;

async function boot() {
  storage = fakeStorage();
  state = seed();
  await LS.init({ storage, target: state, seed });
}

const order = (uid, number = "1405-001") => ({ orderUid: uid, id: number, customer: "نمونه", type: "sewing", desc: "د", status: "new", price: 1, created: "۱۴۰۵/۰۸/۱۰", due: "۱۴۰۵/۰۸/۱۴", customerId: "c1" });

// applyState مثل app.js: سفارش را در state می‌گذارد و نوشتن را تثبیت می‌کند
function applyFor(o) {
  return async (tx) => {
    state.orders.unshift(o);
    try {
      await tx.commit(state);
    } catch (err) {
      const i = state.orders.indexOf(o);
      if (i >= 0) state.orders.splice(i, 1);
      throw err;
    }
  };
}

async function refsNow() {
  const env = storage.getItem(LS.REFS_KEY);
  if (env === null) return null;
  return JSON.parse(await LS.testing.openAny(env, LS.REFS_AAD));
}
async function journalNow() {
  const env = storage.getItem(LS.JOURNAL_KEY);
  if (env === null) return null;
  return JSON.parse(await LS.testing.openAny(env, LS.JOURNAL_AAD));
}
async function rowsOf(uid) {
  return (await PS.scanRows()).filter((r) => r.ownerUid === uid);
}

beforeEach(async () => {
  LS.testing.reset();
  LS.testing.setLocks(fakeLocks());
  PS.testing.reset();
  PS.testing.setMode("memory");
  await boot();
});

test("ثبت با دو عکس: سفارش و refs و ردیف‌های مالک همگی نوشته می‌شوند و journal خالی است", async () => {
  const res = await OP.saveOrderPhotos({ LocalStore: LS, PhotoStore: PS, ownerUid: UID, photos: [bytesOf(3, 1), bytesOf(4, 2)], applyState: applyFor(order(UID)) });
  assert.equal(res.ok, true);
  assert.equal(res.photoIds.length, 2);
  assert.equal(state.orders.length, 1);
  const refs = await refsNow();
  assert.equal(refs.entries[UID].photos.length, 2);
  assert.ok(refs.entries[UID].photos.every((p) => p.attempt === null), "ثبت تثبیت شده، attempt باقی نمانده");
  assert.equal((await rowsOf(UID)).length, 2);
  assert.equal(await journalNow(), null, "دفتر ثبت خالی است و کلید آن نمی‌ماند");
});

test("عکس‌های بیش از حد و ثبت بدون عکس: هیچ‌چیز نوشته نمی‌شود", async () => {
  const many = await OP.saveOrderPhotos({ LocalStore: LS, PhotoStore: PS, ownerUid: UID, photos: Array.from({ length: 6 }, () => bytesOf(2)), applyState: applyFor(order(UID)) });
  assert.equal(many.code, "too_many");
  const none = await OP.saveOrderPhotos({ LocalStore: LS, PhotoStore: PS, ownerUid: UID, photos: [], applyState: applyFor(order(UID)) });
  assert.equal(none.code, "bad_input");
  assert.equal(state.orders.length, 0);
  assert.equal(await refsNow(), null);
  assert.equal(await journalNow(), null);
  assert.equal((await PS.scanRows()).length, 0);
});

test("uid نامعتبر یا تکراری: ثبت انجام نمی‌شود", async () => {
  const bad = await OP.saveOrderPhotos({ LocalStore: LS, PhotoStore: PS, ownerUid: "order-1", photos: [bytesOf(2)], applyState: applyFor(order("order-1")) });
  assert.equal(bad.code, "bad_input");
  await OP.saveOrderPhotos({ LocalStore: LS, PhotoStore: PS, ownerUid: UID, photos: [bytesOf(2)], applyState: applyFor(order(UID)) });
  const again = await OP.saveOrderPhotos({ LocalStore: LS, PhotoStore: PS, ownerUid: UID, photos: [bytesOf(2)], applyState: applyFor(order(UID, "1405-002")) });
  assert.equal(again.code, "uid_has_photos");
  assert.equal(state.orders.length, 1);
});

test("شکست ذخیره‌ی عکس دوم: عکس اول همین ثبت حذف می‌شود، refs و journal برمی‌گردند و سفارش نیست", async () => {
  let n = 0;
  const flaky = { ...PS, putOwnedPhoto: async (args) => { n += 1; if (n === 2) { const e = new Error("x"); e.code = "storage_error"; throw e; } return PS.putOwnedPhoto(args); } };
  const res = await OP.saveOrderPhotos({ LocalStore: LS, PhotoStore: flaky, ownerUid: UID, photos: [bytesOf(2, 1), bytesOf(2, 2)], applyState: applyFor(order(UID)) });
  assert.equal(res.code, "photo_failed");
  assert.equal(state.orders.length, 0);
  assert.equal((await rowsOf(UID)).length, 0);
  assert.equal(await refsNow(), null);
  assert.equal(await journalNow(), null);
});

test("سقف حجم در ذخیره: کد total_exceeded و پیام مخصوص", async () => {
  const capped = { ...PS, putOwnedPhoto: async () => { const e = new Error("t"); e.code = "total_exceeded"; throw e; } };
  const res = await OP.saveOrderPhotos({ LocalStore: LS, PhotoStore: capped, ownerUid: UID, photos: [bytesOf(2)], applyState: applyFor(order(UID)) });
  assert.equal(res.code, "total_exceeded");
  assert.match(res.message, /پر است/);
});

test("commit برگردانده/خطا داده: سفارش نیست، ردیف‌ها و refs و journal برمی‌گردند", async () => {
  const res = await OP.saveOrderPhotos({
    LocalStore: LS, PhotoStore: PS, ownerUid: UID, photos: [bytesOf(3)],
    applyState: async () => { throw new Error("commit fails (آزمون)"); },
  });
  assert.equal(res.code, "save_failed");
  assert.equal((await rowsOf(UID)).length, 0);
  assert.equal((await refsNow()).entries[UID], undefined, "ورودی این سفارش در refs برگشت");
  assert.equal(await journalNow(), null);
});

test("شکست نوشتن refs: refs نوشته نمی‌شود، عکس‌ها برمی‌گردند و سفارش نیست", async () => {
  // نوشتن کلید refs شکست می‌خورد؛ journal و ردیف‌ها طبیعی‌اند
  storage.hooks.setItem = (k) => (k === LS.REFS_KEY ? "before" : null);
  const res = await OP.saveOrderPhotos({ LocalStore: LS, PhotoStore: PS, ownerUid: UID, photos: [bytesOf(3)], applyState: applyFor(order(UID)) });
  storage.hooks.setItem = null;
  assert.equal(res.code, "save_failed");
  assert.equal((await rowsOf(UID)).length, 0);
  assert.equal(state.orders.length, 0);
  assert.equal(await journalNow(), null);
});

test("journal ثبت نیمه‌کاره دارد: ثبت جدید متوقف می‌شود و چیزی نوشته نمی‌شود", async () => {
  await LS.runExclusive(async (tx) => {
    const j = await tx.readJournal();
    j.attempts["a".repeat(32)] = { ownerUid: UID2, photoIds: ["c".repeat(32)], createdAt: 1 };
    await tx.writeJournal(j);
  });
  const res = await OP.saveOrderPhotos({ LocalStore: LS, PhotoStore: PS, ownerUid: UID, photos: [bytesOf(2)], applyState: applyFor(order(UID)) });
  assert.equal(res.code, "journal_pending");
  assert.equal(state.orders.length, 0);
  assert.equal((await PS.scanRows()).length, 0);
});

test("بدون Web Locks: ثبت عکس انجام نمی‌شود و هیچ کلیدی نوشته نمی‌شود", async () => {
  LS.testing.setLocks(null);
  const res = await OP.saveOrderPhotos({ LocalStore: LS, PhotoStore: PS, ownerUid: UID, photos: [bytesOf(2)], applyState: applyFor(order(UID)) });
  LS.testing.setLocks(fakeLocks());
  assert.equal(res.code, "no_locks");
  assert.equal(state.orders.length, 0);
  assert.equal(await refsNow(), null);
});

test("بازیابی: ثبت ناتمام (سفارش تثبیت نشده) فقط ردیف‌های همان مالک و همان attempt را برمی‌گرداند", async () => {
  const attempt = "d".repeat(32);
  const ids = [PS.newPhotoId(), PS.newPhotoId()];
  // شبیه‌سازی: journal نوشته شد، دو ردیف نوشته شد، refs و state نوشته نشد، برنامه بسته شد
  await LS.runExclusive(async (tx) => {
    const j = await tx.readJournal();
    j.attempts[attempt] = { ownerUid: UID, photoIds: ids, createdAt: 1 };
    await tx.writeJournal(j);
  });
  for (const id of ids) await PS.putOwnedPhoto({ id, ownerUid: UID, bytes: bytesOf(2) });
  // یک عکس دیگر که مالکش دیگری است و در attempt نیست: نباید لمس شود
  const other = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: other, ownerUid: UID2, bytes: bytesOf(2) });

  const report = await OP.recoverPending({ LocalStore: LS, PhotoStore: PS });
  assert.equal(report.ok, true);
  assert.equal(report.rolledBack, 1);
  assert.equal((await rowsOf(UID)).length, 0);
  assert.ok(await PS.getRow(other), "عکس مالک دیگر دست‌نخورده است");
  assert.equal(await journalNow(), null);
  assert.equal(await refsNow(), null);
});

test("بازیابی: اگر سفارش تثبیت شده باشد، attempt فقط نهایی می‌شود و عکس‌ها می‌مانند", async () => {
  const attempt = "e".repeat(32);
  const ids = [PS.newPhotoId()];
  await LS.runExclusive(async (tx) => {
    const j = await tx.readJournal();
    j.attempts[attempt] = { ownerUid: UID, photoIds: ids, createdAt: 1 };
    await tx.writeJournal(j);
    await tx.writeRefs({ entries: { [UID]: { photos: [{ id: ids[0], attempt }] } } }, 0);
  });
  await PS.putOwnedPhoto({ id: ids[0], ownerUid: UID, bytes: bytesOf(2) });
  // سفارش تثبیت شده است
  await LS.runExclusive(async (tx) => { state.orders.unshift(order(UID)); await tx.commit(state); });

  const report = await OP.recoverPending({ LocalStore: LS, PhotoStore: PS });
  assert.equal(report.finalized, 1);
  assert.equal((await rowsOf(UID)).length, 1, "عکس نباید حذف شود");
  assert.equal((await refsNow()).entries[UID].photos[0].attempt, null);
  assert.equal(await journalNow(), null);
});

test("بازیابی: اگر عکس متعلق به مالک دیگر باشد، هیچ حذفی انجام نمی‌شود و ثبت باقی می‌ماند", async () => {
  const attempt = "f".repeat(32);
  const id = PS.newPhotoId();
  await LS.runExclusive(async (tx) => {
    const j = await tx.readJournal();
    j.attempts[attempt] = { ownerUid: UID, photoIds: [id], createdAt: 1 };
    await tx.writeJournal(j);
  });
  await PS.putOwnedPhoto({ id, ownerUid: UID2, bytes: bytesOf(2) }); // ناهمخوان با دفتر
  const report = await OP.recoverPending({ LocalStore: LS, PhotoStore: PS });
  assert.equal(report.ok, false);
  assert.deepEqual(report.failed, [attempt]);
  assert.ok(await PS.getRow(id), "عکس مالک دیگر حذف نشد");
  assert.ok((await journalNow()).attempts[attempt], "ثبت برای بررسی بعدی باقی است");
});

test("دفتر ثبت غیرقابل‌خواندن: ثبت و بازگردانی متوقف، و وضعیت unreadable است", async () => {
  storage.map.set(LS.JOURNAL_KEY, JSON.stringify({ v: 3, iv: "AAAA", ct: "AAAA" }));
  assert.equal(await LS.photoJournalState(), "unreadable");
  const res = await OP.saveOrderPhotos({ LocalStore: LS, PhotoStore: PS, ownerUid: UID, photos: [bytesOf(2)], applyState: applyFor(order(UID)) });
  assert.equal(res.ok, false);
  assert.equal(state.orders.length, 0);
  const rec = await OP.recoverPending({ LocalStore: LS, PhotoStore: PS });
  assert.equal(rec.ok, false);
  assert.equal(rec.code, "aux_unreadable");
  assert.match(await LS.restoreGate(), /دفتر ثبت عکس‌ها قابل خواندن نیست/);
});

test("ثبت pending در دفتر: بازگردانی پشتیبان مسدود است", async () => {
  await LS.runExclusive(async (tx) => {
    const j = await tx.readJournal();
    j.attempts["9".repeat(32)] = { ownerUid: UID, photoIds: ["8".repeat(32)], createdAt: 1 };
    await tx.writeJournal(j);
  });
  assert.equal(await LS.photoJournalState(), "pending");
  assert.match(await LS.restoreGate(), /ثبت عکس نیمه‌کاره/);
});

test("CAS روی refs: revision قدیمی نوشته را رد می‌کند", async () => {
  await LS.runExclusive(async (tx) => { await tx.writeRefs({ entries: {} }, 0); });
  const code = await LS.runExclusive(async (tx) => {
    try { await tx.writeRefs({ entries: {} }, 0); return null; } catch (e) { return e.code; }
  });
  assert.equal(code, "refs_conflict");
  assert.equal((await refsNow()).refsRev, 1);
});

test("refs با uid نامعتبر یا عکس تکراری پذیرفته نمی‌شود", async () => {
  const badUid = await LS.runExclusive(async (tx) => { try { await tx.writeRefs({ entries: { order1: { photos: [] } } }, 0); return null; } catch (e) { return e.code; } });
  assert.equal(badUid, "aux_invalid");
  const dup = "7".repeat(32);
  const dupPhotos = await LS.runExclusive(async (tx) => { try { await tx.writeRefs({ entries: { [UID]: { photos: [{ id: dup, attempt: null }, { id: dup, attempt: null }] } } }, 0); return null; } catch (e) { return e.code; } });
  assert.equal(dupPhotos, "aux_invalid");
});

test("uid نامعتبر در state تثبیت نمی‌شود", async () => {
  const bad = { ...order("x"), orderUid: "not-a-uid" };
  await assert.rejects(LS.runExclusive(async (tx) => { state.orders.unshift(bad); await tx.commit(state); }));
  state.orders.length = 0;
});

test("بازیابی پشتیبان با uid نامعتبر رد می‌شود و داده‌ی فعلی دست‌نخورده است", async () => {
  await LS.runExclusive(async (tx) => { state.orders.unshift(order(UID)); await tx.commit(state); });
  const before = storage.getItem(LS.V3_KEY);
  const bad = { ...seed(), orders: [{ ...order("x"), orderUid: "not-a-uid" }] };
  await assert.rejects(LS.restoreBackup(bad));
  assert.equal(storage.getItem(LS.V3_KEY), before);
});
