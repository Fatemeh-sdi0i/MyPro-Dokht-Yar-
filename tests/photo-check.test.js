// آزمون‌های واحد پنل بررسی عکس‌ها (R4): طبقه‌بندی A–F، حذف و وصل با تأیید، CAS بین تب‌ها، rollback و بایگانی دفتر.
// داده‌ی نمونه است. LocalStore و PhotoStore واقعی (حافظه‌ای) هستند.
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
  const hooks = { fail: null };
  return {
    map,
    hooks,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem(k, v) {
      if (hooks.fail && hooks.fail(k)) throw new Error("نوشتن شکست خورد (آزمون)");
      map.set(k, String(v));
    },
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

async function commitOrder(uid, number) {
  state.orders.unshift(order(uid, number));
  await LS.runExclusive(async (tx) => tx.commit(state));
}

async function saveOrder(uid, n, number) {
  const res = await OP.saveOrderPhotos({ LocalStore: LS, PhotoStore: PS, ownerUid: uid, photos: Array.from({ length: n }, (_, i) => bytesOf(3 + i, i + 1)), applyState: applyFor(order(uid, number)) });
  assert.equal(res.ok, true);
  return res.photoIds;
}

async function setRefs(entries) {
  await LS.runExclusive(async (tx) => {
    const cur = await tx.readRefs();
    await tx.writeRefs({ entries }, cur.refsRev);
  });
}

const classify = () => OP.classify({ LocalStore: LS, PhotoStore: PS });
const rowsOf = async (uid) => (await PS.scanRows()).filter((r) => r.ownerUid === uid);

beforeEach(async () => {
  LS.testing.reset();
  LS.testing.setLocks(fakeLocks());
  PS.testing.reset();
  PS.testing.setMode("memory");
  await boot();
});

test("طبقه‌بندی: سالم A، ارجاع بی‌سفارش B، معلق C، بی‌ردیف D، مالک نادرست E، یتیم F", async () => {
  await saveOrder(UID, 1, "1405-001");
  const pending = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: pending, ownerUid: UID2, bytes: bytesOf(2) });
  const missing = PS.newPhotoId();
  const wrong = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: wrong, ownerUid: UID3, bytes: bytesOf(2) });
  const orphan = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: orphan, ownerUid: UID3, bytes: bytesOf(2) });
  const good = (await PS.scanRows()).find((r) => r.ownerUid === UID).id;
  await setRefs({
    [UID2]: { photos: [{ id: pending, attempt: ATT }] },
    [UID]: { photos: [{ id: good, attempt: null }, { id: missing, attempt: null }] },
    [UID3]: { photos: [{ id: wrong, attempt: null }] },
  });
  const c = await classify();
  assert.equal(c.ok, true);
  const cls = Object.fromEntries(c.items.map((i) => [i.id, i.class]));
  assert.equal(cls[good], "A", "سفارش سالم");
  assert.equal(cls[pending], "C");
  assert.equal(cls[missing], "D");
  assert.equal(cls[wrong], "B", "سفارش UID3 در state نیست");
  assert.equal(c.orphans.length, 1);
  assert.equal(c.orphans[0].id, orphan);
  assert.equal(c.orphans[0].class, "F");
  assert.equal(c.counts.F, 1);
});

test("طبقه‌بندی E: رمزگشایی ناموفق و مالک نادرست", async () => {
  const [id] = await saveOrder(UID, 1, "1405-002");
  PS.testing.tamper(id, (r) => { const ct = new Uint8Array(r.ct); ct[0] ^= 1; return { ...r, ct }; });
  const c = await classify();
  assert.equal(c.items.find((i) => i.id === id).class, "E");
  assert.equal(c.counts.A, 0);
});

test("حذف بدون تأیید رد می‌شود و هیچ‌چیز تغییر نمی‌کند", async () => {
  const id = PS.newPhotoId();
  await PS.putOwnedPhoto({ id, ownerUid: UID3, bytes: bytesOf(2) });
  const c = await classify();
  const r = await OP.deleteItem({ LocalStore: LS, PhotoStore: PS, id, expectedRefsRev: c.refsRev, confirmed: false });
  assert.equal(r.code, "confirm_required");
  assert.ok(await PS.getRow(id));
});

test("حذف عکس سالم (A) یا در حال ثبت (C) ممکن نیست", async () => {
  const [good] = await saveOrder(UID, 1, "1405-003");
  const pending = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: pending, ownerUid: UID2, bytes: bytesOf(2) });
  await setRefs({ [UID]: { photos: [{ id: good, attempt: null }] }, [UID2]: { photos: [{ id: pending, attempt: ATT }] } });
  const c = await classify();
  assert.equal((await OP.deleteItem({ LocalStore: LS, PhotoStore: PS, id: good, expectedRefsRev: c.refsRev, confirmed: true })).code, "not_deletable");
  assert.equal((await OP.deleteItem({ LocalStore: LS, PhotoStore: PS, id: pending, expectedRefsRev: c.refsRev, confirmed: true })).code, "not_deletable");
  assert.ok(await PS.getRow(good));
  assert.ok(await PS.getRow(pending));
});

test("حذف یتیم F با تأیید: فقط همان ردیف حذف می‌شود", async () => {
  const [keep] = await saveOrder(UID, 1, "1405-004");
  const orphan = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: orphan, ownerUid: UID3, bytes: bytesOf(2) });
  const c = await classify();
  const r = await OP.deleteItem({ LocalStore: LS, PhotoStore: PS, id: orphan, expectedRefsRev: c.refsRev, confirmed: true });
  assert.equal(r.ok, true);
  assert.equal(await PS.getRow(orphan), null);
  assert.ok(await PS.getRow(keep), "عکس سفارش سالم دست‌نخورده است");
});

test("حذف ارجاع بی‌ردیف (D) فقط ارجاع را برمی‌دارد و بقیه‌ی ارجاع‌ها می‌مانند", async () => {
  const [ok] = await saveOrder(UID, 1, "1405-005");
  const ghost = PS.newPhotoId();
  await setRefs({ [UID]: { photos: [{ id: ok, attempt: null }, { id: ghost, attempt: null }] } });
  const c = await classify();
  const r = await OP.deleteItem({ LocalStore: LS, PhotoStore: PS, id: ghost, expectedRefsRev: c.refsRev, confirmed: true });
  assert.equal(r.ok, true);
  const c2 = await classify();
  assert.equal(c2.items.length, 1);
  assert.equal(c2.items[0].id, ok);
  assert.equal(c2.items[0].class, "A");
});

test("حذف عکس سفارش حذف‌شده (B) با تأیید", async () => {
  const id = PS.newPhotoId();
  await PS.putOwnedPhoto({ id, ownerUid: UID2, bytes: bytesOf(2) });
  await setRefs({ [UID2]: { photos: [{ id, attempt: null }] } });
  const c = await classify();
  const r = await OP.deleteItem({ LocalStore: LS, PhotoStore: PS, id, expectedRefsRev: c.refsRev, confirmed: true });
  assert.equal(r.ok, true);
  assert.equal(await PS.getRow(id), null);
  assert.equal((await classify()).items.length, 0);
});

test("CAS بین دو تب: فهرست قدیمی حذف را رد می‌کند", async () => {
  const orphan = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: orphan, ownerUid: UID3, bytes: bytesOf(2) });
  const other = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: other, ownerUid: UID3, bytes: bytesOf(2) });
  await commitOrder(UID2, "1405-006");
  const stale = await classify();
  // تب دیگر یک عکس را به سفارش وصل می‌کند؛ refs تغییر می‌کند و revision جلو می‌رود
  const fresh = await classify();
  const att = await OP.attachItem({ LocalStore: LS, PhotoStore: PS, id: other, toUid: UID2, expectedRefsRev: fresh.refsRev, confirmed: true });
  assert.equal(att.ok, true);
  // تب قدیمی با revision قدیمی حذف می‌کند: باید رد شود
  const r = await OP.deleteItem({ LocalStore: LS, PhotoStore: PS, id: orphan, expectedRefsRev: stale.refsRev, confirmed: true });
  assert.equal(r.code, "stale_view");
  assert.ok(await PS.getRow(orphan), "با فهرست قدیمی چیزی حذف نشد");
  // با revision تازه همان حذف مجاز است
  const again = await OP.deleteItem({ LocalStore: LS, PhotoStore: PS, id: orphan, expectedRefsRev: (await classify()).refsRev, confirmed: true });
  assert.equal(again.ok, true);
});

test("شناسه‌ی ناموجود: not_found", async () => {
  const c = await classify();
  const r = await OP.deleteItem({ LocalStore: LS, PhotoStore: PS, id: PS.newPhotoId(), expectedRefsRev: c.refsRev, confirmed: true });
  assert.equal(r.code, "not_found");
});

test("وصل یتیم F به سفارش تثبیت‌شده: بایت‌ها با مالک جدید رمزگشایی می‌شوند، ردیف قدیم می‌رود، سفارش‌های دیگر دست‌نخورده‌اند", async () => {
  const [a1] = await saveOrder(UID, 1, "1405-007");
  await commitOrder(UID2, "1405-008");
  const orphan = PS.newPhotoId();
  const original = bytesOf(11, 9);
  await PS.putOwnedPhoto({ id: orphan, ownerUid: UID3, bytes: original });
  const c = await classify();
  const r = await OP.attachItem({ LocalStore: LS, PhotoStore: PS, id: orphan, toUid: UID2, expectedRefsRev: c.refsRev, confirmed: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.cleanup, "done");
  assert.equal(await PS.getRow(orphan), null, "ردیف قدیم حذف شد");
  const rows2 = await rowsOf(UID2);
  assert.equal(rows2.length, 1);
  assert.equal(rows2[0].id, r.newId);
  assert.deepEqual(new Uint8Array(await PS.decryptRow(await PS.getRow(r.newId))), original);
  assert.ok(await PS.getRow(a1), "عکس سفارش UID دست‌نخورده است");
  const m = await OP.readModel({ LocalStore: LS, PhotoStore: PS });
  assert.equal(OP.photoCount(m, UID2), 1);
  assert.equal(OP.photoCount(m, UID), 1);
});

test("وصل عکس سفارش حذف‌شده (B) به سفارش دیگر: ارجاع قدیم برداشته و جدید اضافه می‌شود", async () => {
  await commitOrder(UID2, "1405-009");
  const id = PS.newPhotoId();
  await PS.putOwnedPhoto({ id, ownerUid: UID3, bytes: bytesOf(5, 4) });
  await setRefs({ [UID3]: { photos: [{ id, attempt: null }] } });
  const c = await classify();
  assert.equal(c.items[0].class, "B");
  const r = await OP.attachItem({ LocalStore: LS, PhotoStore: PS, id, toUid: UID2, expectedRefsRev: c.refsRev, confirmed: true });
  assert.equal(r.ok, true);
  const after = await classify();
  assert.equal(after.items.length, 1);
  assert.equal(after.items[0].uid, UID2);
  assert.equal(after.items[0].class, "A");
  assert.equal(await PS.getRow(id), null);
});

test("وصل عکس نسخه‌ی ۱ (legacy) به سفارش: بایت‌ها حفظ می‌شوند", async () => {
  await commitOrder(UID2, "1405-010");
  const legacy = await PS.testing.putLegacy("1405-old", bytesOf(6, 3));
  const c = await classify();
  assert.equal(c.orphans[0].id, legacy);
  const r = await OP.attachItem({ LocalStore: LS, PhotoStore: PS, id: legacy, toUid: UID2, expectedRefsRev: c.refsRev, confirmed: true });
  assert.equal(r.ok, true);
  assert.equal(await PS.getRow(legacy), null);
  assert.deepEqual(new Uint8Array(await PS.decryptRow(await PS.getRow(r.newId))), bytesOf(6, 3));
});

test("وصل به سفارش نامعلوم، سفارش پرشده، یا عکس E: رد می‌شود", async () => {
  await saveOrder(UID, 5, "1405-011");
  const orphan = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: orphan, ownerUid: UID3, bytes: bytesOf(2) });
  let c = await classify();
  assert.equal((await OP.attachItem({ LocalStore: LS, PhotoStore: PS, id: orphan, toUid: UID2, expectedRefsRev: c.refsRev, confirmed: true })).code, "target_missing");
  await commitOrder(UID2, "1405-012");
  const ids = [];
  for (let i = 0; i < 5; i += 1) { const id = PS.newPhotoId(); await PS.putOwnedPhoto({ id, ownerUid: UID2, bytes: bytesOf(2) }); ids.push({ id, attempt: null }); }
  await setRefs({ [UID2]: { photos: ids } });
  c = await classify();
  assert.equal((await OP.attachItem({ LocalStore: LS, PhotoStore: PS, id: orphan, toUid: UID2, expectedRefsRev: c.refsRev, confirmed: true })).code, "too_many");
  assert.ok(await PS.getRow(orphan), "عکس یتیم دست‌نخورده ماند");
});

test("وصل با تأیید نشده رد می‌شود", async () => {
  await commitOrder(UID2, "1405-013");
  const orphan = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: orphan, ownerUid: UID3, bytes: bytesOf(2) });
  const c = await classify();
  const r = await OP.attachItem({ LocalStore: LS, PhotoStore: PS, id: orphan, toUid: UID2, expectedRefsRev: c.refsRev, confirmed: false });
  assert.equal(r.code, "confirm_required");
  assert.equal((await rowsOf(UID2)).length, 0);
});

test("شکست نوشتن refs هنگام وصل: ردیف جدید برمی‌گردد، ردیف قدیم می‌ماند و سفارش تغییر نمی‌کند", async () => {
  await commitOrder(UID2, "1405-014");
  const orphan = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: orphan, ownerUid: UID3, bytes: bytesOf(2) });
  const c = await classify();
  storage.hooks.fail = (k) => k === LS.REFS_KEY;
  const r = await OP.attachItem({ LocalStore: LS, PhotoStore: PS, id: orphan, toUid: UID2, expectedRefsRev: c.refsRev, confirmed: true });
  storage.hooks.fail = null;
  assert.equal(r.ok, false);
  assert.equal((await rowsOf(UID2)).length, 0, "ردیف جدید حذف شد");
  assert.ok(await PS.getRow(orphan), "ردیف قدیم دست‌نخورده است");
});

test("بایگانی دفتر: دفتر قابل‌خواندن با attempt معلق بایگانی نمی‌شود", async () => {
  await LS.runExclusive(async (tx) => {
    const j = await tx.readJournal();
    j.attempts[ATT] = { ownerUid: UID, photoIds: [PS.newPhotoId()], createdAt: 1 };
    await tx.writeJournal(j);
  });
  const r = await OP.archiveJournal({ LocalStore: LS, confirmed: true });
  assert.equal(r.code, "journal_not_unreadable");
  assert.ok(storage.getItem(LS.JOURNAL_KEY) !== null);
});

test("بایگانی بدون تأیید رد می‌شود؛ دفتر خراب با تأیید بایگانی می‌شود و کلید اصلی آزاد می‌شود", async () => {
  storage.setItem(LS.JOURNAL_KEY, "این دفتر خراب است");
  const bad = await OP.archiveJournal({ LocalStore: LS, confirmed: false });
  assert.equal(bad.code, "confirm_required");
  assert.equal(storage.getItem(LS.JOURNAL_KEY), "این دفتر خراب است");

  const r = await OP.archiveJournal({ LocalStore: LS, confirmed: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(storage.getItem(LS.JOURNAL_KEY), null);
  assert.equal(storage.getItem(r.key), "این دفتر خراب است", "محتوا کپی شده و بازنویسی نشده");
  assert.ok(r.key.startsWith(LS.JOURNAL_KEY + ".archive."));
});

test("بایگانی دوباره: دفتری نیست و کلید بایگانی قبلی بازنویسی نمی‌شود", async () => {
  storage.setItem(LS.JOURNAL_KEY, "نخست");
  await OP.archiveJournal({ LocalStore: LS, confirmed: true });
  const none = await OP.archiveJournal({ LocalStore: LS, confirmed: true });
  assert.equal(none.archived, false);
  storage.setItem(LS.JOURNAL_KEY, "دوم");
  const second = await OP.archiveJournal({ LocalStore: LS, confirmed: true });
  assert.notEqual(second.key, undefined);
  const keys = [...storage.map.keys()].filter((k) => k.startsWith(LS.JOURNAL_KEY + ".archive."));
  assert.equal(keys.length, 2, "هیچ بایگانی قبلی بازنویسی نشد");
});

test("پس از بایگانی، بازگردانی پشتیبان دیگر به دفتر خراب مسدود نیست", async () => {
  const baseline = await LS.restoreGate();
  storage.setItem(LS.JOURNAL_KEY, "خراب");
  assert.notEqual(await LS.restoreGate(), baseline, "قبل از بایگانی مسدود است");
  await OP.archiveJournal({ LocalStore: LS, confirmed: true });
  assert.equal(await LS.restoreGate(), baseline);
});

test("بدون Web Locks: هیچ طبقه‌بندی یا اقدامی انجام نمی‌شود", async () => {
  LS.testing.setLocks(null);
  const c = await classify();
  assert.equal(c.ok, false);
  const r = await OP.deleteItem({ LocalStore: LS, PhotoStore: PS, id: PS.newPhotoId(), expectedRefsRev: 0, confirmed: true });
  assert.equal(r.ok, false);
});

// ---- ممیزی R4 (ریسک‌های A–F): هم‌پوشانی، شمارش یکتا، محدوده‌ی تغییر، و مسیر خطای حذف ردیف ----

const refsSnapshot = async () => JSON.parse(JSON.stringify((await refsNow()) || { entries: {} }));
async function refsNow() {
  const env = storage.getItem(LS.REFS_KEY);
  if (env === null) return null;
  return JSON.parse(await LS.testing.openAny(env, LS.REFS_AAD));
}

test("ممیزی: ردیف با مالک واقعی دیگر (E) حذف می‌شود؛ ردیف مالک واقعی و سفارش‌های دیگر دست‌نخورده‌اند", async () => {
  await commitOrder(UID, "1405-020");
  const [keep] = await saveOrder(UID2, 1, "1405-021");
  const wrongOwner = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: wrongOwner, ownerUid: UID3, bytes: bytesOf(2) });
  // ارجاع UID به ردیفی که مالک واقعی‌اش UID3 است → E (owner_mismatch)
  await setRefs({ [UID]: { photos: [{ id: wrongOwner, attempt: null }] }, [UID2]: { photos: (await refsNow()).entries[UID2].photos } });
  const c = await classify();
  assert.equal(c.items.find((i) => i.id === wrongOwner).class, "E");
  const before = await refsSnapshot();
  const r = await OP.deleteItem({ LocalStore: LS, PhotoStore: PS, id: wrongOwner, expectedRefsRev: c.refsRev, confirmed: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(await PS.getRow(wrongOwner), null, "ردیف با مالک واقعی‌اش حذف شد");
  const after = await refsSnapshot();
  assert.equal(after.entries[UID], undefined, "ورودی خالی سفارش UID نمی‌ماند");
  assert.deepEqual(after.entries[UID2], before.entries[UID2], "ارجاع‌های سفارش دیگر دست‌نخورده‌اند");
  assert.ok(await PS.getRow(keep));
});

test("ممیزی: حذف آخرین عکس سفارش حذف‌شده، ورودی آن را از refs برمی‌دارد (ورودی شبح نمی‌ماند)", async () => {
  const id = PS.newPhotoId();
  await PS.putOwnedPhoto({ id, ownerUid: UID2, bytes: bytesOf(2) });
  await setRefs({ [UID2]: { photos: [{ id, attempt: null }] } });
  const c = await classify();
  assert.equal((await OP.deleteItem({ LocalStore: LS, PhotoStore: PS, id, expectedRefsRev: c.refsRev, confirmed: true })).ok, true);
  assert.equal((await refsSnapshot()).entries[UID2], undefined);
  const m = await OP.readModel({ LocalStore: LS, PhotoStore: PS });
  assert.deepEqual(m.orders, {}, "سفارش شبح در مدل نیست");
});

test("ممیزی: شمارش یکتا؛ ردیف‌های واقعی = ارجاع‌های دارای ردیف + یتیم‌ها، و D در شمارش ردیف نمی‌آید", async () => {
  await saveOrder(UID, 2, "1405-022");
  const ghost = PS.newPhotoId();
  const wrong = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: wrong, ownerUid: UID3, bytes: bytesOf(2) });
  const orphan = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: orphan, ownerUid: UID3, bytes: bytesOf(2) });
  const pending = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: pending, ownerUid: UID2, bytes: bytesOf(2) });
  const good = (await refsNow()).entries[UID].photos;
  await setRefs({
    [UID]: { photos: [...good, { id: ghost, attempt: null }] },
    [UID3]: { photos: [{ id: wrong, attempt: null }] },
    [UID2]: { photos: [{ id: pending, attempt: ATT }] },
  });
  const c = await classify();
  assert.equal(c.counts.A, 2);
  assert.equal(c.counts.D, 1);
  assert.equal(c.counts.B, 1, "UID3 در state نیست");
  assert.equal(c.counts.C, 1);
  assert.equal(c.counts.F, 1);
  // ردیف‌های واقعی در پایگاه: ۲ سالم + ۱ مالک نادرست (B) + ۱ معلق (C) + ۱ یتیم = ۵ (ghost ردیف ندارد)
  assert.equal(c.rows, 5);
  assert.equal(c.rows, (await PS.scanRows()).length, "شمارش ردیف‌ها با پایگاه یکی است");
  // هیچ شناسه‌ای دو بار شمرده نمی‌شود
  const ids = [...c.items.map((i) => i.id), ...c.orphans.map((o) => o.id)];
  assert.equal(new Set(ids).size, ids.length);
});

test("ممیزی: حذف یک ارجاع فقط همان ارجاع را تغییر می‌دهد؛ سفارش‌های دیگر و عکس‌های سالم دست‌نخورده", async () => {
  const [a, b] = await saveOrder(UID, 2, "1405-023");
  await commitOrder(UID2, "1405-024");
  const other = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: other, ownerUid: UID2, bytes: bytesOf(2) });
  const ghost = PS.newPhotoId(); // ارجاع بی‌ردیف (D) در همان سفارش UID
  await setRefs({
    [UID]: { photos: [{ id: a, attempt: null }, { id: b, attempt: null }, { id: ghost, attempt: null }] },
    [UID2]: { photos: [{ id: other, attempt: null }] },
  });
  const before = await refsSnapshot();
  const c = await classify();
  assert.equal(c.items.find((i) => i.id === ghost).class, "D");
  const rowsBefore = (await PS.scanRows()).length;
  const r = await OP.deleteItem({ LocalStore: LS, PhotoStore: PS, id: ghost, expectedRefsRev: c.refsRev, confirmed: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  const after = await refsSnapshot();
  assert.deepEqual(after.entries[UID2], before.entries[UID2], "سفارش دیگر ارجاعش دست‌نخورده");
  assert.deepEqual(after.entries[UID].photos, before.entries[UID].photos.filter((p) => p.id !== ghost), "فقط ارجاع ghost رفت");
  assert.equal((await PS.scanRows()).length, rowsBefore, "هیچ ردیفی حذف نشد");
  assert.ok(await PS.getRow(a));
  assert.ok(await PS.getRow(other));
  // عکس سالم را نمی‌شود حذف کرد، حتی با فهرست تازه
  const fresh = await classify();
  assert.equal((await OP.deleteItem({ LocalStore: LS, PhotoStore: PS, id: a, expectedRefsRev: fresh.refsRev, confirmed: true })).code, "not_deletable");
});

test("ممیزی: شکست حذف ردیف پس از تغییر ارجاع، cleanup_failed با partial و ردیف یتیم گزارش می‌شود", async () => {
  const id = PS.newPhotoId();
  await PS.putOwnedPhoto({ id, ownerUid: UID2, bytes: bytesOf(2) });
  await setRefs({ [UID2]: { photos: [{ id, attempt: null }] } });
  const c = await classify();
  const original = PS.deleteRows;
  PS.deleteRows = async () => { throw Object.assign(new Error("آزمون"), { code: "storage_error" }); };
  let r;
  try {
    r = await OP.deleteItem({ LocalStore: LS, PhotoStore: PS, id, expectedRefsRev: c.refsRev, confirmed: true });
  } finally {
    PS.deleteRows = original;
  }
  assert.equal(r.ok, false);
  assert.equal(r.code, "cleanup_failed");
  assert.equal(r.partial, true, "ارجاع رفته است");
  assert.ok(await PS.getRow(id), "ردیف مانده و یتیم است");
  const after = await classify();
  assert.equal(after.counts.F, 1, "در پنل به‌صورت یتیم دیده می‌شود");
});

test("ممیزی: وصل از B، ورودی سفارش حذف‌شده را پاک می‌کند و مقصد را به‌روز می‌کند", async () => {
  await commitOrder(UID2, "1405-025");
  const id = PS.newPhotoId();
  await PS.putOwnedPhoto({ id, ownerUid: UID3, bytes: bytesOf(3, 5) });
  await setRefs({ [UID3]: { photos: [{ id, attempt: null }] } });
  const c = await classify();
  const r = await OP.attachItem({ LocalStore: LS, PhotoStore: PS, id, toUid: UID2, expectedRefsRev: c.refsRev, confirmed: true });
  assert.equal(r.ok, true);
  const snap = await refsSnapshot();
  assert.equal(snap.entries[UID3], undefined);
  assert.deepEqual(snap.entries[UID2].photos.map((p) => p.attempt), [null]);
});

// ---- وصل به سفارش قدیمی (بدون uid): uid تازه، تثبیت state، و مسیرهای شکست ----

// شبیه‌سازی app.js: uid را روی سفارش قدیمی می‌گذارد و state را داخل همان قفل تثبیت می‌کند
function legacyAssign(legacyId) {
  return async (tx, id, uid) => {
    const matches = state.orders.filter((o) => o.id === id && !o.deletedAt);
    if (matches.length !== 1 || matches[0].orderUid) return { ok: false, code: "target_missing" };
    matches[0].orderUid = uid;
    try { await tx.commit(state); } catch (err) { delete matches[0].orderUid; throw err; }
    return { ok: true };
  };
}

test("وصل به سفارش قدیمی: uid تازه روی سفارش می‌نشیند، عکس با همان مالک و بایت‌های یکسان", async () => {
  const LEG = "1405-900";
  state.orders.unshift({ id: LEG, customer: "قدیمی", type: "sewing", desc: "د", status: "new", price: 1, created: "۱۴۰۴/۰۱/۰۱", due: "۱۴۰۴/۰۱/۰۲", customerId: "c1" });
  await LS.runExclusive(async (tx) => tx.commit(state));
  const legacy = await PS.testing.putLegacy(LEG, bytesOf(9, 4));
  const c = await classify();
  assert.equal(c.orphans[0].id, legacy);
  const r = await OP.attachItem({ LocalStore: LS, PhotoStore: PS, id: legacy, toLegacyId: LEG, assignUid: legacyAssign(LEG), expectedRefsRev: c.refsRev, confirmed: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  const order = state.orders.find((o) => o.id === LEG);
  assert.ok(OP.isUid(order.orderUid), "سفارش قدیمی uid گرفت");
  assert.equal(r.toUid, order.orderUid);
  assert.equal(await PS.getRow(legacy), null);
  assert.deepEqual(new Uint8Array(await PS.decryptRow(await PS.getRow(r.newId))), bytesOf(9, 4));
  const m = await OP.readModel({ LocalStore: LS, PhotoStore: PS });
  assert.equal(OP.photoCount(m, order.orderUid), 1);
});

test("وصل به سفارش قدیمی: اگر سفارش هدف نامعتبر باشد، هیچ ردیف یا ارجاعی تغییر نمی‌کند", async () => {
  const LEG = "1405-901";
  state.orders.unshift({ id: LEG, customer: "قدیمی", type: "sewing", desc: "د", status: "new", price: 1, created: "۱۴۰۴/۰۱/۰۱", due: "۱۴۰۴/۰۱/۰۲", customerId: "c1" });
  await LS.runExclusive(async (tx) => tx.commit(state));
  const legacy = await PS.testing.putLegacy(LEG, bytesOf(3));
  const c = await classify();
  const refsBefore = storage.getItem(LS.REFS_KEY);
  const rowsBefore = (await PS.scanRows()).length;
  const r = await OP.attachItem({ LocalStore: LS, PhotoStore: PS, id: legacy, toLegacyId: "شماره-نامعلوم", assignUid: legacyAssign("شماره-نامعلوم"), expectedRefsRev: c.refsRev, confirmed: true });
  assert.equal(r.code, "target_missing");
  assert.equal((await PS.scanRows()).length, rowsBefore, "ردیف جدیدی نماند");
  assert.ok(await PS.getRow(legacy), "ردیف قدیمی دست‌نخورده");
  assert.equal(storage.getItem(LS.REFS_KEY), refsBefore);
  assert.equal(state.orders.find((o) => o.id === LEG).orderUid, undefined);
});

test("وصل به سفارش قدیمی: اگر تثبیت uid خطا بدهد، ردیف جدید حذف و سفارش بدون uid می‌ماند", async () => {
  const LEG = "1405-902";
  state.orders.unshift({ id: LEG, customer: "قدیمی", type: "sewing", desc: "د", status: "new", price: 1, created: "۱۴۰۴/۰۱/۰۱", due: "۱۴۰۴/۰۱/۰۲", customerId: "c1" });
  await LS.runExclusive(async (tx) => tx.commit(state));
  const legacy = await PS.testing.putLegacy(LEG, bytesOf(3));
  const c = await classify();
  storage.hooks.fail = (k) => k === "dokhtyar.v3";
  const r = await OP.attachItem({ LocalStore: LS, PhotoStore: PS, id: legacy, toLegacyId: LEG, assignUid: legacyAssign(LEG), expectedRefsRev: c.refsRev, confirmed: true });
  storage.hooks.fail = null;
  assert.equal(r.ok, false);
  assert.equal(state.orders.find((o) => o.id === LEG).orderUid, undefined, "uid برگشت");
  assert.equal((await PS.scanRows()).filter((x) => x.v === 2).length, 0, "ردیف جدیدی نماند");
  assert.ok(await PS.getRow(legacy));
});

test("وصل به سفارش قدیمی: اگر refs شکست بخورد، ردیف جدید حذف می‌شود، ردیف قدیم می‌ماند و uid بی‌ضرر است", async () => {
  const LEG = "1405-903";
  state.orders.unshift({ id: LEG, customer: "قدیمی", type: "sewing", desc: "د", status: "new", price: 1, created: "۱۴۰۴/۰۱/۰۱", due: "۱۴۰۴/۰۱/۰۲", customerId: "c1" });
  await LS.runExclusive(async (tx) => tx.commit(state));
  const legacy = await PS.testing.putLegacy(LEG, bytesOf(3));
  const c = await classify();
  storage.hooks.fail = (k) => k === LS.REFS_KEY;
  const r = await OP.attachItem({ LocalStore: LS, PhotoStore: PS, id: legacy, toLegacyId: LEG, assignUid: legacyAssign(LEG), expectedRefsRev: c.refsRev, confirmed: true });
  storage.hooks.fail = null;
  assert.equal(r.ok, false);
  assert.ok(await PS.getRow(legacy), "ردیف قدیم مانده");
  assert.equal((await PS.scanRows()).filter((x) => x.v === 2).length, 0, "ردیف جدید برگشت");
  const order = state.orders.find((o) => o.id === LEG);
  assert.ok(OP.isUid(order.orderUid), "uid ماند؛ بدون عکس و بی‌ضرر");
  const m = await OP.readModel({ LocalStore: LS, PhotoStore: PS });
  assert.equal(OP.photoCount(m, order.orderUid), 0, "سفارش معتبر ثبت‌شده که هیچ عکسی ندارد: شمارش صفر است (R3b)");
});

// ممیزی (R4): هم‌پوشانی. یک شناسه‌ی عکس نباید در دو ارجاع (بین سفارش‌ها یا داخل یک سفارش) باشد.
// این بار invariant در validRefs هم هنگام نوشتن و هم هنگام خواندن اعمال می‌شود؛ پس حذف هرگز روی شناسه‌ی مشترک
// تصمیم نمی‌گیرد و شمارش هر ارجاع = یک عکس یکتا است. این تست همان invariant را بررسی می‌کند.
test("ممیزی هم‌پوشانی: نوشتن ارجاع تکراری (بین دو سفارش یا داخل یک سفارش) رد می‌شود و refs تغییر نمی‌کند", async () => {
  const [p] = await saveOrder(UID, 1, "1405-040");
  await commitOrder(UID2, "1405-041");
  const before = await refsSnapshot();
  for (const entries of [
    { [UID]: { photos: [{ id: p, attempt: null }] }, [UID2]: { photos: [{ id: p, attempt: null }] } },
    { [UID]: { photos: [{ id: p, attempt: null }, { id: p, attempt: null }] } },
  ]) {
    await assert.rejects(setRefs(entries), (e) => e.code === "aux_invalid");
    assert.deepEqual(await refsSnapshot(), before, 'refs بدون تغییر');
  }
  assert.ok(await PS.getRow(p), 'ردیف عکس دست‌نخورده است');
});

test("ممیزی شمارش یکتا: هر ارجاع یک عکس یکتا است؛ حذف یک ارجاع فقط ردیف همان عکس را می‌برد", async () => {
  const [p, q] = await saveOrder(UID, 2, "1405-043");
  await commitOrder(UID2, "1405-044");
  const r2 = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: r2, ownerUid: UID2, bytes: bytesOf(2) });
  await setRefs({
    [UID]: { photos: [{ id: p, attempt: null }, { id: q, attempt: null }] },
    [UID2]: { photos: [{ id: r2, attempt: null }] },
  });
  const c = await classify();
  assert.equal(c.counts.A, 3);
  assert.equal(c.rows, 3, 'سه ردیف واقعی و یکتا');
  const ok = await OP.deleteItem({ LocalStore: LS, PhotoStore: PS, id: q, expectedRefsRev: c.refsRev, confirmed: true });
  assert.equal(ok.code, "not_deletable", 'عکس سالم حذف نمی‌شود');
  const orphanRow = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: orphanRow, ownerUid: UID2, bytes: bytesOf(2) });
  const c2 = await classify();
  const del = await OP.deleteItem({ LocalStore: LS, PhotoStore: PS, id: orphanRow, expectedRefsRev: c2.refsRev, confirmed: true });
  assert.equal(del.ok, true);
  assert.ok(await PS.getRow(p) && await PS.getRow(q) && await PS.getRow(r2), 'عکس‌های سالم دیگر ماندند');
});
