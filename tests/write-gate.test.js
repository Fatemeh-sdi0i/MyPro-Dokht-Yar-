// آزمون‌های R2: دروازه‌ی نوشتن (revision، CAS، نگهبان W1..W3، برگشت، fail-closed بدون قفل، ثبات uid).
// داده‌ی واقعی نیست؛ همه‌چیز نمونه و در حافظه است. «تب دوم» با یک انبار ساختگی دیگر شبیه‌سازی می‌شود.
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
require("../js/local-store.js");
const { fakeLocks } = require("./helpers/fake-locks.js");

const LS = globalThis.LocalStore;
LS.testing.setLocks(fakeLocks());

// انبار ساختگی با قلاب خطا روی setItem: "before" یعنی شکست بی‌نوشتن، "after" یعنی نوشتن و سپس خطا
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

const withCustomer = (name) => ({ ...seed(), customers: [{ name }] });

async function start(storage) {
  return LS.init({ storage, target: {}, seed });
}

// revision و متن داده‌ی فعلی در V3 (با رمزگشایی واقعی)
async function currentRev(storage) {
  const text = await LS.testing.openAny(storage.map.get(LS.V3_KEY));
  return JSON.parse(text).rev;
}
async function currentText(storage) {
  return LS.testing.openAny(storage.map.get(LS.V3_KEY));
}
async function guardOf(storage) {
  const env = storage.map.get(LS.GUARD_KEY);
  if (env === undefined) return null;
  return JSON.parse(await LS.testing.openAny(env, LS.GUARD_AAD));
}

beforeEach(() => {
  LS.testing.reset();
  LS.testing.setLocks(fakeLocks());
});

/* ---------- بدون Web Locks: فقط‌خواندنی و fail-closed ---------- */

test("بدون Web Locks: وضعیت فقط‌خواندنی است و هیچ نوشتنی انجام نمی‌شود", async () => {
  LS.testing.setLocks(null);
  const storage = fakeStorage();
  const st = await start(storage);
  assert.equal(st.persistent, false);
  assert.equal(storage.map.size, 0, "هیچ کلیدی نوشته نشده");
  // حالت فقط‌نشست: تغییر فقط در حافظه می‌ماند و تأیید دائمی نمی‌دهد؛ روی دیسک چیزی نیست
  assert.equal(await LS.saveConfirmed(withCustomer("الف")), false);
  assert.equal(storage.map.size, 0);
});

/* ---------- revision و CAS ---------- */

test("هر ذخیره‌ی موفق revision را یک واحد جلو می‌برد و نگهبان هم همان را دارد", async () => {
  const storage = fakeStorage();
  await start(storage);
  assert.equal(await LS.saveAsync(withCustomer("یک")), true);
  assert.equal(await LS.saveAsync(withCustomer("دو")), true);
  assert.equal(await currentRev(storage), 2);
  assert.equal(LS.testing.knownRev(), 2);
  const g = await guardOf(storage);
  assert.equal(g.rev, 2);
  assert.equal(g.phase, "final");
});

test("دو تب: تب قدیمی با revision عوض‌شده تعارض می‌دهد و داده‌ی تب دیگر را بازنویسی نمی‌کند", async () => {
  // تب A دو بار ذخیره می‌کند؛ تب B از همان نقطه شروع و دو بار ذخیره می‌کند (revision بالاتر)
  const a = fakeStorage();
  await start(a);
  await LS.saveAsync(withCustomer("A1"));

  const b = fakeStorage();
  b.map.set(LS.V3_KEY, a.map.get(LS.V3_KEY));
  b.map.set(LS.GUARD_KEY, a.map.get(LS.GUARD_KEY));
  await start(b);
  await LS.saveAsync(withCustomer("B1"));
  await LS.saveAsync(withCustomer("B2"));
  const bRecord = b.map.get(LS.V3_KEY);
  const bGuard = b.map.get(LS.GUARD_KEY);

  // وقتی تب B داده‌اش را به انبار تب A می‌رساند، تب A هنوز revision قدیمی دارد
  await start(a);
  assert.equal(LS.testing.knownRev(), 1, "تب A فقط یک بار نوشته؛ revision آن ۱ است");
  a.map.set(LS.V3_KEY, bRecord);
  a.map.set(LS.GUARD_KEY, bGuard);
  // A پیش از این revision 2 داشت؛ اکنون روی دیسک revision 3 است
  assert.equal(await LS.saveAsync(withCustomer("A-stale")), false);
  assert.equal(LS.getStatus().conflict, true);
  assert.match(await currentText(a), /B2/, "داده‌ی تب B دست‌نخورده است");
});

/* ---------- نقاط خطای W1 و W2 و W3 ---------- */

test("W1 شکست بخورد: چیزی نوشته نمی‌شود، ذخیره false است و revision تغییر نمی‌کند", async () => {
  const storage = fakeStorage();
  await start(storage);
  await LS.saveAsync(withCustomer("پایه"));
  const before = storage.map.get(LS.V3_KEY);
  storage.hooks.setItem = (k) => (k === LS.GUARD_KEY ? "before" : null);
  assert.equal(await LS.saveAsync(withCustomer("جدید")), false);
  storage.hooks.setItem = null;
  assert.equal(storage.map.get(LS.V3_KEY), before);
  assert.equal(LS.testing.knownRev(), 1);
  assert.match(LS.getWriteStatus().error, /ذخیره نشد/);
});

test("W2 شکست بخورد بی‌نوشتن: V3 و نگهبان قبلی بایت‌به‌بایت برمی‌گردند", async () => {
  const storage = fakeStorage();
  await start(storage);
  await LS.saveAsync(withCustomer("پایه"));
  const v3Before = storage.map.get(LS.V3_KEY);
  const guardParsed = await guardOf(storage); // نگهبان دوباره رمز می‌شود (IV تازه)؛ مقایسه روی محتواست
  storage.hooks.setItem = (k) => (k === LS.V3_KEY ? "before" : null);
  assert.equal(await LS.saveAsync(withCustomer("جدید")), false);
  storage.hooks.setItem = null;
  assert.equal(storage.map.get(LS.V3_KEY), v3Before);
  // نگهبان برگشتی همان revision و فاز و هشِ وضعیت را دارد (prevRev/prevHash ممکن است فرق کند، و IV تازه است)
  const guardNow = await guardOf(storage);
  assert.equal(guardNow.rev, guardParsed.rev);
  assert.equal(guardNow.phase, "final");
  assert.equal(guardNow.stateHash, guardParsed.stateHash);
  assert.equal(LS.getStatus().conflict, false);
  // ذخیره‌ی بعدی هنوز کار می‌کند
  assert.equal(await LS.saveAsync(withCustomer("بعدی")), true);
  assert.equal(await currentRev(storage), 2);
});

test("W2 نوشته و سپس قطع شد با تطابق بایت‌به‌بایت: نوشته پذیرفته می‌شود (A6)", async () => {
  const storage = fakeStorage();
  await start(storage);
  await LS.saveAsync(withCustomer("پایه"));
  let fired = false;
  storage.hooks.setItem = (k) => {
    if (k !== LS.V3_KEY || fired) return null;
    fired = true;
    return "after";
  };
  assert.equal(await LS.saveAsync(withCustomer("تأییدشده")), true);
  storage.hooks.setItem = null;
  assert.match(await currentText(storage), /تأییدشده/);
  assert.equal(await currentRev(storage), 2);
  assert.equal((await guardOf(storage)).phase, "final");
});

test("W3 شکست بخورد: ذخیره موفق است و نگهبان pending می‌ماند؛ ذخیره‌ی بعدی آن را نهایی می‌کند", async () => {
  const storage = fakeStorage();
  await start(storage);
  await LS.saveAsync(withCustomer("پایه"));
  // نوشتن‌های نگهبان در هر ذخیره: W1 (pending) و W3 (final). در ذخیره‌ی بعدی، W3 را شکست بده.
  let guardWrites = 0;
  storage.hooks.setItem = (k) => {
    if (k !== LS.GUARD_KEY) return null;
    guardWrites += 1;
    return guardWrites === 2 ? "before" : null;
  };
  assert.equal(await LS.saveAsync(withCustomer("ماندگار")), true, "W3 شکست را تحمل می‌کند");
  storage.hooks.setItem = null;
  assert.match(await currentText(storage), /ماندگار/);
  assert.equal((await guardOf(storage)).phase, "pending");
  // ذخیره‌ی بعدی reconcile می‌کند و نگهبان را نهایی می‌کند
  assert.equal(await LS.saveAsync(withCustomer("بعدی")), true);
  assert.equal((await guardOf(storage)).phase, "final");
  assert.equal(await currentRev(storage), 3);
});

test("برگشت ممکن نشد: این تب تعارض می‌گیرد و دیگر نمی‌نویسد", async () => {
  const storage = fakeStorage();
  await start(storage);
  await LS.saveAsync(withCustomer("پایه"));
  let guardWrites = 0;
  storage.hooks.setItem = (k) => {
    if (k === LS.GUARD_KEY) {
      guardWrites += 1;
      return guardWrites === 1 ? null : "before"; // فقط W1 موفق است؛ بقیه‌ی نگهبان‌ها شکست می‌خورند
    }
    if (k === LS.V3_KEY) return "before";
    return null;
  };
  assert.equal(await LS.saveAsync(withCustomer("شکست")), false);
  storage.hooks.setItem = null;
  assert.equal(LS.getStatus().conflict, true);
  assert.equal(await LS.saveAsync(withCustomer("بعد از تعارض")), false, "بدون بارگذاری مجدد نمی‌نویسد");
});

/* ---------- ثبات uid سفارش ---------- */

test("دو سفارش با uid یکسان نوشته نمی‌شوند", async () => {
  const storage = fakeStorage();
  await start(storage);
  const order = (uid, number) => ({ orderUid: uid, number, customer: "x", items: [], status: "new" });
  await LS.saveAsync({ ...seed(), orders: [order("u" + "e".repeat(32), 1)] });
  const before = storage.map.get(LS.V3_KEY);
  assert.equal(await LS.saveAsync({ ...seed(), orders: [order("u" + "f".repeat(32), 2), order("u" + "f".repeat(32), 3)] }), false);
  assert.equal(storage.map.get(LS.V3_KEY), before);
});

test("حذف uid از یک سفارش موجود نوشته نمی‌شود، مگر در مسیر صریح بازیابی", async () => {
  const storage = fakeStorage();
  await start(storage);
  const order = { orderUid: "u" + "c".repeat(32), number: 1, customer: "x", items: [], status: "new" };
  await LS.saveAsync({ ...seed(), orders: [order] });
  const before = storage.map.get(LS.V3_KEY);
  const without = { ...order };
  delete without.orderUid;
  assert.equal(await LS.saveAsync({ ...seed(), orders: [without] }), false);
  assert.equal(storage.map.get(LS.V3_KEY), before);
});

test("بازیابی بکاپ با uid تکراری رد می‌شود و داده‌ی فعلی دست‌نخورده می‌ماند", async () => {
  const storage = fakeStorage();
  await start(storage);
  await LS.saveAsync(withCustomer("فعلی"));
  const before = storage.map.get(LS.V3_KEY);
  const dupOrder = (n) => ({ orderUid: "u" + "d".repeat(32), number: n, customer: "x", items: [], status: "new" });
  await assert.rejects(LS.restoreBackup({ ...seed(), orders: [dupOrder(1), dupOrder(2)] }));
  assert.equal(storage.map.get(LS.V3_KEY), before);
});

/* ---------- بازیابی revision جدید می‌گیرد ---------- */

test("بازیابی موفق برای داده‌ی بازگردانی‌شده revision تازه می‌گیرد و پشتیبان revision خود را نگه می‌دارد", async () => {
  const storage = fakeStorage();
  await start(storage);
  await LS.saveAsync(withCustomer("یک"));
  await LS.saveAsync(withCustomer("دو"));
  assert.equal(await currentRev(storage), 2);
  await LS.restoreBackup(withCustomer("بازیابی"));
  assert.equal(await currentRev(storage), 3);
  assert.equal(LS.testing.knownRev(), 3);
  const bak = await LS.testing.openAny(storage.map.get(LS.BACKUP_KEY), "dokhtyar.local.backup"); // AAD پشتیبان
  assert.equal(JSON.parse(bak).rev, 2, "revision پشتیبان با بازیابی عوض نمی‌شود");
});

test("مهاجرت v2 روی مرورگری که هنوز کلید ندارد: کلید ساخته می‌شود و داده رمزشده نوشته می‌شود", async () => {
  // دستگاه تازه‌ای که هنوز کلید Vault ندارد؛ نسخه‌ی ساده‌ی قدیمی روی انبار است
  LS.testing.dropKey();
  const storage = fakeStorage();
  const legacy = JSON.stringify({ ...seed(), customers: [{ name: "قدیمی" }] });
  storage.map.set(LS.V2_KEY, legacy);
  const st = await start(storage);
  assert.equal(st.migrationPending, false);
  assert.equal(storage.map.has(LS.V2_KEY), false, "نسخه‌ی ساده پس از مهاجرت موفق حذف می‌شود");
  assert.match(await currentText(storage), /قدیمی/);
  assert.equal(await currentRev(storage), 1);
});
