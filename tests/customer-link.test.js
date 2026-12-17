// آزمون‌های واحد پیوند پایدار مشتری (js/customer-link.js) و نسخه‌ی پیش از مهاجرت (js/local-store.js).
// هیچ داده‌ی واقعی نیست؛ نام‌ها نمونه‌اند. ساعت و شناسه‌ها تزریق می‌شوند.
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
require("../js/customer-link.js");
require("../js/local-store.js");

const CL = globalThis.CustomerLink;
const LS = globalThis.LocalStore;
LS.testing.setLocks(require("./helpers/fake-locks.js").fakeLocks());

function counterIds(prefix = "id") {
  let n = 0;
  return () => `${prefix}-${++n}`;
}

const legacyData = () => ({
  customers: [{ name: "مریم نمونه", phone: "" }, { name: "سارا نمونه", phone: "" }],
  orders: [
    { id: "۱۴۰۵-۰۰۱", customer: "مریم نمونه", status: "progress" },
    { id: "۱۴۰۵-۰۰۲", customer: "سارا نمونه", status: "ready" },
    { id: "۱۴۰۵-۰۰۳", customer: "مریم نمونه", status: "delivered" },
  ],
});

// ---------- برنامه‌ریزی مهاجرت ----------

test("داده‌ی بدون شناسه بدون ابهام مهاجرت می‌شود و هر سفارش به همان مشتری نام‌برده وصل است", () => {
  const p = CL.plan(legacyData(), counterIds("c"));
  assert.equal(p.status, "legacy");
  assert.equal(p.customers.length, 2);
  const maryam = p.customers.find((c) => c.name === "مریم نمونه");
  assert.ok(maryam.id, "مشتری شناسه دارد");
  const linked = p.orders.filter((o) => o.customerId === maryam.id).map((o) => o.id);
  assert.deepEqual(linked, ["۱۴۰۵-۰۰۱", "۱۴۰۵-۰۰۳"]);
  // نام سفارش برای سازگاری با نسخه‌های قبلی نگه داشته می‌شود
  assert.equal(p.orders[0].customer, "مریم نمونه");
});

test("ورودی مهاجرت تغییر نمی‌کند (برنامه‌ریزی خالص است)", () => {
  const data = legacyData();
  const before = JSON.stringify(data);
  CL.plan(data, counterIds());
  assert.equal(JSON.stringify(data), before);
});

test("نام تکراری مهاجرت را متوقف می‌کند و هیچ ارتباطی نمی‌سازد", () => {
  const data = legacyData();
  data.customers.push({ name: "مریم نمونه", phone: "۰۹۱" });
  const p = CL.plan(data, counterIds());
  assert.equal(p.status, "blocked");
  assert.ok(p.reasons.some((r) => r.includes("نام تکراری")));
  assert.deepEqual(p.orders, []);
});

test("نام تکراری حتی وقتی یکی حذف شده باشد مهاجرت را متوقف می‌کند", () => {
  const data = legacyData();
  data.customers.push({ name: "سارا نمونه", deletedAt: "2026-11-01T00:00:00.000Z" });
  assert.equal(CL.plan(data, counterIds()).status, "blocked");
});

test("سفارشی که به مشتری ثبت‌شده وصل نیست، مهاجرت را متوقف می‌کند", () => {
  const data = legacyData();
  data.orders.push({ id: "۱۴۰۵-۰۰۹", customer: "ناشناس" });
  const p = CL.plan(data, counterIds());
  assert.equal(p.status, "blocked");
  assert.ok(p.reasons.some((r) => r.includes("۱۴۰۵-۰۰۹")));
});

test("نام با فاصله‌ی اضافه تطبیق نمی‌شود و مهاجرت را متوقف می‌کند (اتصال اشتباه ساخته نمی‌شود)", () => {
  const data = legacyData();
  data.orders[0].customer = "مریم نمونه ";
  assert.equal(CL.plan(data, counterIds()).status, "blocked");
});

test("مشتری بدون نام یا رکورد غیرشیئی مهاجرت را متوقف می‌کند", () => {
  const noName = legacyData();
  noName.customers.push({ name: "   " });
  assert.equal(CL.plan(noName, counterIds()).status, "blocked");
  const bad = legacyData();
  bad.customers.push(null);
  assert.equal(CL.plan(bad, counterIds()).status, "blocked");
});

test("مهاجرت نیمه‌کاره (برخی شناسه دارند، برخی ندارند) متوقف می‌شود", () => {
  const data = legacyData();
  data.customers[0].id = "c-1";
  const p = CL.plan(data, counterIds());
  assert.equal(p.status, "blocked");
  assert.ok(p.reasons.some((r) => r.includes("نیمه‌کاره")));
});

test("داده‌ی کاملاً پیوندخورده و سالم وضعیت migrated دارد و دست نمی‌خورد", () => {
  const data = legacyData();
  data.customers.forEach((c, i) => { c.id = `c-${i}`; });
  data.orders.forEach((o) => { o.customerId = o.customer === "مریم نمونه" ? "c-0" : "c-1"; });
  const p = CL.plan(data, counterIds());
  assert.equal(p.status, "migrated");
});

test("شناسه‌ی تکراری یا سفارش به مشتری ناموجود در داده‌ی پیوندخورده، متوقف می‌کند", () => {
  const dup = legacyData();
  dup.customers.forEach((c) => { c.id = "same"; });
  dup.orders.forEach((o) => { o.customerId = "same"; });
  assert.equal(CL.plan(dup, counterIds()).status, "blocked");
  const orphan = legacyData();
  orphan.customers.forEach((c, i) => { c.id = `c-${i}`; });
  orphan.orders.forEach((o) => { o.customerId = "c-0"; });
  orphan.orders[1].customerId = "nope";
  assert.equal(CL.plan(orphan, counterIds()).status, "blocked");
});

test("داده‌ی خالی وضعیت migrated دارد", () => {
  assert.equal(CL.plan({ customers: [], orders: [] }, counterIds()).status, "migrated");
});

// ---------- بازگردانی پشتیبان قدیمی و جدید ----------

test("فایل پشتیبان قدیمی بعد از آماده‌سازی همه‌ی سفارش‌ها را پیوند دارد و بقیه‌ی فیلدها را نگه می‌دارد", () => {
  const r = CL.prepareRestore({ ...legacyData(), settings: { shopName: "مزون" } }, counterIds());
  assert.equal(r.ok, true);
  assert.equal(r.status, "legacy");
  assert.ok(r.data.orders.every((o) => o.customerId));
  assert.equal(r.data.settings.shopName, "مزون");
});

test("فایل پشتیبان جدید بدون تغییر بازگردانده می‌شود", () => {
  const data = legacyData();
  data.customers.forEach((c, i) => { c.id = `c-${i}`; });
  data.orders.forEach((o) => { o.customerId = o.customer === "مریم نمونه" ? "c-0" : "c-1"; });
  const r = CL.prepareRestore(data, counterIds());
  assert.equal(r.ok, true);
  assert.equal(r.status, "migrated");
  assert.deepEqual(r.data.orders.map((o) => o.customerId), data.orders.map((o) => o.customerId));
});

test("فایل مبهم بازگردانی را رد می‌کند و دلیل می‌دهد", () => {
  const data = legacyData();
  data.customers.push({ name: "مریم نمونه" });
  const r = CL.prepareRestore(data, counterIds());
  assert.equal(r.ok, false);
  assert.ok(r.reasons.length > 0);
});

// ---------- قفل سفارش ----------

test("سفارش مشتری حذف‌شده قفل است و با بازگردانی مشتری باز می‌شود، سفارش‌ها خودکار برنمی‌گردند", () => {
  const p = CL.plan(legacyData(), counterIds());
  const data = { customers: p.customers, orders: p.orders };
  const maryam = data.customers.find((c) => c.name === "مریم نمونه");
  maryam.deletedAt = "2026-11-02T00:00:00.000Z";
  const locked = data.orders.map((o) => CL.isOrderLocked(data, o));
  assert.deepEqual(locked, [true, false, true]);
  delete maryam.deletedAt;
  assert.deepEqual(data.orders.map((o) => CL.isOrderLocked(data, o)), [false, false, false]);
});

test("سفارش مهاجرت‌نشده فقط با نام سنجیده می‌شود (همان قاعده‌ی قبلی)", () => {
  const data = legacyData();
  data.customers[0].deletedAt = "2026-11-02T00:00:00.000Z";
  assert.deepEqual(data.orders.map((o) => CL.isOrderLocked(data, o)), [true, false, true]);
});

// ---------- ثبت سفارش و مشتری ----------

test("ثبت سفارش برای مشتری موجود، به همان شناسه وصل می‌شود و مشتری تازه نمی‌سازد", () => {
  const p = CL.plan(legacyData(), counterIds());
  const data = { customers: p.customers, orders: p.orders };
  const r = CL.resolveCustomerForOrder(data, "  مریم نمونه  ", counterIds("new"));
  assert.equal(r.created, false);
  assert.equal(r.customer.name, "مریم نمونه");
  assert.equal(data.customers.length, 2);
});

test("ثبت سفارش برای نام ناشناس، مشتری تازه با شناسه‌ی جدید می‌سازد", () => {
  const data = { customers: [], orders: [] };
  const r = CL.resolveCustomerForOrder(data, "نگار نمونه", counterIds("new"));
  assert.equal(r.created, true);
  assert.equal(data.customers.length, 1);
  assert.equal(data.customers[0].id, "new-1");
});

test("ثبت سفارش برای مشتری حذف‌شده رد می‌شود", () => {
  const data = { customers: [{ id: "c", name: "نگار نمونه", deletedAt: "2026-11-02T00:00:00.000Z" }], orders: [] };
  const r = CL.resolveCustomerForOrder(data, "نگار نمونه", counterIds());
  assert.ok(r.error);
  assert.equal(data.customers.length, 1);
});

test("نام خالی برای ثبت سفارش رد می‌شود", () => {
  assert.ok(CL.resolveCustomerForOrder({ customers: [], orders: [] }, "  ", counterIds()).error);
});

// ---------- تغییر نام ----------

test("تغییر نام مشتری، سفارش‌هایش را گم یا اشتباه نمی‌کند", () => {
  const p = CL.plan(legacyData(), counterIds());
  const data = { customers: p.customers, orders: p.orders };
  const maryam = data.customers.find((c) => c.name === "مریم نمونه");
  const before = data.orders.filter((o) => o.customerId === maryam.id).map((o) => o.id);
  const r = CL.renameCustomer(data, maryam.id, "مریم جدید");
  assert.equal(r.ok, true);
  assert.equal(r.oldName, "مریم نمونه");
  const after = data.orders.filter((o) => o.customerId === maryam.id).map((o) => o.id);
  assert.deepEqual(after, before);
  assert.ok(data.orders.filter((o) => o.customerId === maryam.id).every((o) => o.customer === "مریم جدید"));
  // سارا دست نخورده است
  assert.equal(data.orders.filter((o) => o.customer === "سارا نمونه").length, 1);
});

test("تغییر نام به نام مشتری دیگر یا نام خالی انجام نمی‌شود", () => {
  const p = CL.plan(legacyData(), counterIds());
  const data = { customers: p.customers, orders: p.orders };
  const maryam = data.customers.find((c) => c.name === "مریم نمونه");
  assert.equal(CL.renameCustomer(data, maryam.id, "سارا نمونه").ok, false);
  assert.equal(CL.renameCustomer(data, maryam.id, "  ").ok, false);
  assert.equal(maryam.name, "مریم نمونه");
  assert.equal(data.orders[0].customer, "مریم نمونه");
});

// ---------- نسخه‌ی پیش از مهاجرت ----------

const seed = () => ({
  orders: [],
  customers: [],
  staff: [],
  transactions: [],
  settings: { shopName: "مزون نمونه", ownerName: "", phone: "", address: "", currency: "تومان" },
});

function fakeStorage(failKeyPrefix = null) {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      if (failKeyPrefix && k.startsWith(failKeyPrefix)) throw new Error("QuotaExceededError (آزمون)");
      map.set(k, String(v));
    },
    removeItem: (k) => map.delete(k),
    get length() { return map.size; },
    key: (i) => { const keys = [...map.keys()]; return i < keys.length ? keys[i] : null; },
  };
}

beforeEach(() => { LS.testing.reset(); });

test("نسخه‌ی پیش از مهاجرت رمزشده، در کلیدی جدا و قابل رمزگشایی ذخیره می‌شود", async () => {
  const storage = fakeStorage();
  await LS.init({ storage, target: {}, seed });
  const state = { ...seed(), customers: [{ name: "نمونه" }] };
  LS.save(state);
  await LS.flush();
  const info = await LS.snapshotBeforeMigration("t1");
  const key = LS.SNAP_PREFIX + "t1";
  assert.equal(info.key, key);
  const env = storage.getItem(key);
  assert.ok(env, "کلید نسخه ساخته شده");
  assert.ok(!env.includes("نمونه"), "متن ساده در نسخه نیست");
  const plain = await LS.testing.openAny(env, "dokhtyar.local.premigration");
  assert.equal(plain, await LS.testing.openAny(storage.getItem(LS.V3_KEY)));
  assert.equal(JSON.parse(plain).customers[0].name, "نمونه");
});

test("نسخه‌ی پیش از مهاجرت با همان برچسب دوبار ساخته نمی‌شود و نسخه‌ی قبلی دست نمی‌خورد", async () => {
  const storage = fakeStorage();
  await LS.init({ storage, target: {}, seed });
  LS.save(seed());
  await LS.flush();
  await LS.snapshotBeforeMigration("dup");
  const first = storage.getItem(LS.SNAP_PREFIX + "dup");
  await assert.rejects(LS.snapshotBeforeMigration("dup"), /از قبل وجود دارد/);
  assert.equal(storage.getItem(LS.SNAP_PREFIX + "dup"), first);
});

test("اگر فضای ذخیره‌سازی نباشد، نسخه نوشته نمی‌شود و خطا برمی‌گردد", async () => {
  const storage = fakeStorage(LS.SNAP_PREFIX);
  await LS.init({ storage, target: {}, seed });
  LS.save(seed());
  await LS.flush();
  await assert.rejects(LS.snapshotBeforeMigration("full"));
  assert.equal(storage.getItem(LS.SNAP_PREFIX + "full"), null);
  assert.ok(storage.getItem(LS.V3_KEY), "داده‌ی اصلی دست نخورده است");
});

test("بدون ذخیره‌ی دائمی نسخه ساخته نمی‌شود", async () => {
  const storage = fakeStorage();
  await LS.init({ storage, target: {}, seed });
  LS.save(seed());
  await LS.flush();
  // بدون داده‌ی رمزشده‌ی فعلی هم خطا می‌دهد
  const empty = fakeStorage();
  await LS.init({ storage: empty, target: {}, seed });
  await assert.rejects(LS.snapshotBeforeMigration("none"), /داده‌ی رمزشده‌ی فعلی|ذخیره‌ی دائمی/);
});

// ---------- بازیابی از نسخه‌ی پیش از مهاجرت ----------

test("بازگردانی از نسخه‌ی پیش از مهاجرت، داده‌ی قبل از مهاجرت را برمی‌گرداند و داده‌ی فعلی را محافظت می‌کند", async () => {
  LS.testing.reset();
  const storage = fakeStorage();
  const original = { ...seed(), customers: [{ name: "نمونه‌ی اول" }, { name: "نمونه‌ی دوم" }], orders: [{ id: "۱", customer: "نمونه‌ی اول" }] };
  await LS.init({ storage, target: {}, seed });
  LS.save(original);
  await LS.flush();
  const { key } = await LS.snapshotBeforeMigration("restore-test");

  // فرض کنید بعد از مهاجرت داده تغییر کرده است
  const target = {};
  await LS.init({ storage, target, seed });
  LS.save({ ...seed(), customers: [{ name: "تغییر یافته", id: "x" }] });
  await LS.flush();

  await LS.restoreFromSnapshot(key);
  assert.deepEqual(target.customers.map((c) => c.name), ["نمونه‌ی اول", "نمونه‌ی دوم"]);
  assert.ok(target.customers.every((c) => c.id === undefined), "همان نسخه‌ی قبل از مهاجرت است");
  assert.ok(storage.getItem(LS.BACKUP_KEY), "داده‌ی تغییر یافته در پشتیبان محافظت‌شده است");
  assert.ok(storage.getItem(key), "خود نسخه حذف نشده است");
});

test("کپی خام نسخه‌ی پیش از مهاجرت به جای داده‌ی فعلی باز نمی‌شود؛ بازگردانی فقط از مسیر امن است", async () => {
  LS.testing.reset();
  const storage = fakeStorage();
  await LS.init({ storage, target: {}, seed });
  LS.save({ ...seed(), customers: [{ name: "الف" }] });
  await LS.flush();
  const { key } = await LS.snapshotBeforeMigration("raw");
  storage.setItem(LS.V3_KEY, storage.getItem(key));
  const st = await LS.init({ storage, target: {}, seed });
  assert.equal(st.locked, true);
});

test("بازگردانی از کلیدی که نسخه‌ی پیش از مهاجرت نیست، انجام نمی‌شود", async () => {
  LS.testing.reset();
  const storage = fakeStorage();
  await LS.init({ storage, target: {}, seed });
  LS.save(seed());
  await LS.flush();
  await assert.rejects(LS.restoreFromSnapshot(LS.V3_KEY), /نسخه‌ی پیش از مهاجرت نیست/);
});

test("اگر نوشتن داده‌ی جدید خطا بدهد، داده‌ی قبلی سر جایش می‌ماند", async () => {
  LS.testing.reset();
  const storage = fakeStorage();
  await LS.init({ storage, target: {}, seed });
  const old = { ...seed(), customers: [{ name: "قبلی" }] };
  LS.save(old);
  await LS.flush();
  const before = storage.getItem(LS.V3_KEY);
  const failing = fakeStorage();
  failing.map.set(LS.V3_KEY, before);
  failing.setItem = (k, v) => { if (k === LS.V3_KEY) throw new Error("QuotaExceededError (آزمون)"); failing.map.set(k, String(v)); };
  await LS.init({ storage: failing, target: {}, seed });
  LS.save({ ...seed(), customers: [{ name: "جدید" }] });
  await LS.flush();
  assert.equal(failing.getItem(LS.V3_KEY), before, "متن قبلی دست نخورده است");
});

// ---------- ذخیره‌ی تأییدشده و فهرست نسخه‌ها ----------

test("saveConfirmed وقتی نوشتن تأیید شود true می‌دهد و داده را می‌نویسد", async () => {
  LS.testing.reset();
  const storage = fakeStorage();
  await LS.init({ storage, target: {}, seed });
  const ok = await LS.saveConfirmed({ ...seed(), customers: [{ name: "تأیید" }] });
  assert.equal(ok, true);
  const plain = await LS.testing.openAny(storage.getItem(LS.V3_KEY));
  assert.equal(JSON.parse(plain).customers[0].name, "تأیید");
});

test("saveConfirmed وقتی نوشتن شکست بخورد false می‌دهد و داده‌ی قبلی دست‌نخورده می‌ماند", async () => {
  LS.testing.reset();
  const storage = fakeStorage();
  await LS.init({ storage, target: {}, seed });
  LS.save({ ...seed(), customers: [{ name: "قبلی" }] });
  await LS.flush();
  const before = storage.getItem(LS.V3_KEY);
  const failing = fakeStorage();
  failing.map.set(LS.V3_KEY, before);
  failing.map.set(LS.GUARD_KEY, storage.getItem(LS.GUARD_KEY)); // نگهبان revision هم کپی می‌شود؛ بدون آن رفتار تعارض درست است (A9)
  failing.setItem = (k, v) => { if (k === LS.V3_KEY) throw new Error("QuotaExceededError (آزمون)"); failing.map.set(k, String(v)); };
  await LS.init({ storage: failing, target: {}, seed });
  const ok = await LS.saveConfirmed({ ...seed(), customers: [{ name: "جدید" }] });
  assert.equal(ok, false);
  assert.equal(failing.getItem(LS.V3_KEY), before);
  assert.match(LS.getWriteStatus().error, /ذخیره نشد/);
});

test("فهرست نسخه‌ها مرتب و با زمان است و خلاصه‌ی نسخه‌ی خراب خطا می‌دهد", async () => {
  LS.testing.reset();
  const storage = fakeStorage();
  await LS.init({ storage, target: {}, seed });
  LS.save({ ...seed(), customers: [{ name: "الف" }, { name: "ب" }] });
  await LS.flush();
  await LS.snapshotBeforeMigration("2026-11-29T08-00-00-000Z");
  await LS.snapshotBeforeMigration("2026-11-28T08-00-00-000Z");
  const list = LS.listSnapshots();
  assert.deepEqual(list.map((x) => x.when), ["2026-11-28T08:00:00.000Z", "2026-11-29T08:00:00.000Z"]);
  const summary = await LS.snapshotSummary(list[0].key);
  assert.equal(summary.customers, 2);
  storage.setItem(list[1].key, "not-an-envelope");
  await assert.rejects(LS.snapshotSummary(list[1].key));
  assert.equal(await LS.snapshotSummary(list[0].key).then((x) => x.orders), 0);
});

// ---------- محافظ نسخه: نوشتن تب قدیمی بعد از مهاجرت ----------

test("staleWriteBlocked: داده‌ی قبلاً مهاجرت‌شده با ساختار قدیمی، بدون بازیابی صریح، مهاجرت نمی‌شود", () => {
  assert.equal(CL.staleWriteBlocked("legacy", true, false), true);
  assert.equal(CL.staleWriteBlocked("legacy", true, true), false, "بازیابی صریح مجاز است");
  assert.equal(CL.staleWriteBlocked("legacy", false, false), false, "دستگاه تازه یا بدون نشانه مهاجرت می‌شود");
  assert.equal(CL.staleWriteBlocked("migrated", true, false), false);
  assert.equal(CL.staleWriteBlocked("blocked", true, false), false);
});
