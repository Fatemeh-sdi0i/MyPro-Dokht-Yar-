// آزمون‌های واحد PR-0: طبقه‌بندی وضعیت پشتیبان داخلی (S0 تا S6)، قطع عملیات،
// آزادسازی امن S2 (P0 تا P2)، رکورد انتظار، جداسازی AAD، تازگی IV و فیکسچر طلایی V3.
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
require("../js/local-store.js");
require("../js/backup-crypto.js");

const LS = globalThis.LocalStore;
LS.testing.setLocks(require("./helpers/fake-locks.js").fakeLocks());
const BC = globalThis.BackupCrypto;
const { V3_KEY, BACKUP_KEY, PENDING_KEY, PENDING_AAD } = LS;
const PASS = "گذرواژه‌ی-امن-۱۴۰۳";
const WRONG = "گذرواژه‌ی-اشتباه-۱۲۳";
const FAST = { iterations: BC.MIN_ITERATIONS };
const enc = new TextEncoder();

// انبار localStorage ساختگی با قلاب خطا: hooks.setItem یعنی "before" (شکست بی‌نوشتن) یا "after" (نوشتن و سپس خطا)
function fakeStorage() {
  const map = new Map();
  const hooks = { setItem: null, removeItem: null };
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
    removeItem(k) {
      if (hooks.removeItem && hooks.removeItem(k)) throw new Error("حذف شکست خورد (آزمون)");
      map.delete(k);
    },
    get length() { return map.size; },
    key(i) { const ks = [...map.keys()]; return i < ks.length ? ks[i] : null; },
  };
}

const snap = (storage) => new Map(storage.map);
const settings = { ownerName: "", phone: "", address: "", currency: "تومان" };
const stateNamed = (name) => ({
  orders: [],
  customers: [{ name, phone: "09120000000", note: "یادداشت-" + name }],
  staff: [],
  transactions: [],
  settings: { ...settings, shopName: "مزون " + name },
});
const seedFn = () => ({ orders: [], customers: [{ name: "نمونه", phone: "", note: "" }], staff: [], transactions: [], settings: { ...settings, shopName: "مزون نمونه" } });

async function boot(storage) {
  const target = {};
  const st = await LS.init({ storage, target, seed: seedFn });
  return { st, target };
}

// V3 = B و BACKUP = A (وضعیت S2)
async function s2Store() {
  const storage = fakeStorage();
  await boot(storage);
  await LS.restoreBackup(stateNamed("مریم-محرمانه"));
  await LS.restoreBackup(stateNamed("علی-دیگر"));
  assert.equal((await LS.backupState()).state, "S2");
  return storage;
}

beforeEach(() => LS.testing.reset());

const shaNow = async () => (await LS.pendingReleaseStatus()).fileSha256;

/* ---------- طبقه‌بندی S0 تا S6 ---------- */

test("S0: بدون BACKUP_KEY؛ بازیابی مجاز است", async () => {
  const storage = fakeStorage();
  await boot(storage);
  assert.equal((await LS.backupState()).state, "S0");
  assert.equal(await LS.restoreGate(), null);
});

test("S1: V3 و BACKUP یکسان؛ بازیابی مجاز است و نوشتن کپی یکسان داده را تغییر نمی‌دهد", async () => {
  const storage = fakeStorage();
  await boot(storage);
  await LS.restoreBackup(stateNamed("مریم"));
  await LS.restoreBackup(stateNamed("مریم")); // BACKUP = همان متن V3
  assert.equal((await LS.backupState()).state, "S1");
  assert.equal(await LS.restoreGate(), null);
  await LS.restoreBackup(stateNamed("مریم")); // سومین بازیابی هم باز است
  assert.equal((await LS.backupState()).state, "S1");
});

test("S2: V3 و BACKUP معتبر اما متفاوت؛ بازیابی مسدود و هیچ‌چیز تغییر نمی‌کند", async () => {
  const storage = await s2Store();
  const before = snap(storage);
  const gate = await LS.restoreGate();
  assert.match(gate, /پشتیبان محافظت‌شده از قبل/);
  await assert.rejects(LS.restoreBackup(stateNamed("سوم")), /پشتیبان محافظت‌شده از قبل/);
  assert.deepEqual(snap(storage), before, "V3 و BACKUP دست‌نخورده‌اند");
});

test("S3: فقط BACKUP بدون V3؛ بازیابی مسدود و چیزی نوشته نمی‌شود", async () => {
  const storage = await s2Store();
  storage.map.delete(V3_KEY);
  const st = await LS.backupState();
  assert.equal(st.state, "S3");
  assert.equal(st.readable, true);
  assert.match(await LS.restoreGate(), /فقط یک پشتیبان داخلی/);
  assert.equal(storage.map.has(V3_KEY), false);
});

test("S4: BACKUP خراب با V3 سالم؛ بازیابی مسدود و BACKUP دست‌نخورده", async () => {
  const storage = await s2Store();
  const broken = JSON.parse(storage.map.get(BACKUP_KEY));
  broken.ct = broken.ct.slice(0, -4) + "AAAA";
  storage.map.set(BACKUP_KEY, JSON.stringify(broken));
  const before = snap(storage);
  assert.equal((await LS.backupState()).state, "S4");
  assert.match(await LS.restoreGate(), /قابل‌خواندن نیست/);
  assert.deepEqual(snap(storage), before);
});

test("S5: خطای موقت Vault؛ وضعیت نامشخص، هیچ تغییری و بدون قفل‌شدن برنامه", async () => {
  const storage = await s2Store();
  const before = snap(storage);
  LS.testing.setVaultFailure(true);
  assert.equal((await LS.backupState()).state, "S5");
  assert.match(await LS.restoreGate(), /قابل‌تشخیص نیست/);
  LS.testing.setVaultFailure(false);
  assert.equal(LS.isReady(), true, "خطای طبقه‌بندی برنامه را قفل نمی‌کند");
  assert.deepEqual(snap(storage), before);
});

test("S6: V3 خراب؛ بازیابی مسدود و BACKUP دست‌نخورده", async () => {
  const storage = await s2Store();
  const v3 = JSON.parse(storage.map.get(V3_KEY));
  v3.ct = v3.ct.slice(0, -4) + "AAAA";
  storage.map.set(V3_KEY, JSON.stringify(v3));
  assert.equal((await LS.backupState()).state, "S6");
  assert.match(await LS.restoreGate(), /قابل‌خواندن نیست/);
  assert.equal(storage.map.has(BACKUP_KEY), true);
});

test("طبقه‌بندی تنبل است: راه‌اندازی با BACKUP خراب فقط‌خواندنی و بدون خطا است", async () => {
  const storage = await s2Store();
  storage.map.set(BACKUP_KEY, "{خراب");
  const before = snap(storage);
  const { st } = await boot(storage);
  assert.equal(st.ready, true);
  assert.equal(st.locked, false);
  assert.deepEqual(snap(storage), before, "راه‌اندازی هیچ‌چیز را نمی‌نویسد");
});

/* ---------- قطع عملیات replaceWithBackup ---------- */

test("قطع پیش از نوشتن V3 (و شکست بازگشت): وضعیت S1، بازیابی بعدی باز است", async () => {
  const storage = fakeStorage();
  await boot(storage);
  await LS.restoreBackup(stateNamed("مریم"));
  storage.hooks.setItem = (k) => (k === V3_KEY ? "before" : null);
  storage.hooks.removeItem = (k) => k === BACKUP_KEY;
  await assert.rejects(LS.restoreBackup(stateNamed("علی")));
  storage.hooks.setItem = null;
  storage.hooks.removeItem = null;
  assert.equal((await LS.backupState()).state, "S1");
  assert.equal(await LS.restoreGate(), null);
  await LS.restoreBackup(stateNamed("علی"));
  assert.equal((await LS.backupState()).state, "S2");
});

test("قطع پس از نوشتن V3 با تطابق بایت‌به‌بایت: نوشته پذیرفته می‌شود، S2 و داده‌ی جدید سالم می‌ماند", async () => {
  const storage = fakeStorage();
  await boot(storage);
  await LS.restoreBackup(stateNamed("مریم"));
  let v3Writes = 0;
  storage.hooks.setItem = (k) => {
    if (k !== V3_KEY) return null;
    v3Writes += 1;
    return v3Writes === 1 ? "after" : "before"; // نوشتن اول انجام می‌شود و سپس قطع؛ بازگشت هم نمی‌نویسد
  };
  // نوشتن پس از قطع بایت‌به‌بایت برابر متن جدید است؛ طبق A6 همان نوشته پذیرفته می‌شود و بازگشتی انجام نمی‌شود
  await LS.restoreBackup(stateNamed("علی"));
  storage.hooks.setItem = null;
  assert.equal((await LS.backupState()).state, "S2");
  assert.match(await LS.restoreGate(), /پشتیبان محافظت‌شده از قبل/);
  const v3 = await LS.testing.openAny(storage.map.get(V3_KEY));
  assert.match(v3, /علی/, "داده‌ی جدید در V3 است");
});

/* ---------- آزادسازی امن S2 (P0 تا P2) ---------- */

async function prepareAndRegister(storage, plainText, opts = {}) {
  const prep = await LS.pendingReleasePrepare();
  const fileText = await BC.encryptBackup(prep.plainText, opts.password || PASS, FAST);
  const bytes = enc.encode(fileText);
  const fileSha256 = await LS.sha256Hex(bytes);
  await LS.registerPendingRelease({
    fileSha256, fileName: "dokhtyar-backup-internal-test.json", plainDigest: prep.plainDigest, counts: prep.counts, createdAt: new Date().toISOString(),
  });
  return { prep, fileText, bytes };
}

test("P0 تا P2: آماده‌سازی، ثبت، بررسی، آزادسازی و پاک‌شدن هر دو کلید؛ V3 دست‌نخورده", async () => {
  const storage = await s2Store();
  const v3Before = storage.map.get(V3_KEY);
  const { prep, bytes, fileText } = await prepareAndRegister(storage);
  assert.equal(prep.plainDigest, await LS.sha256Hex(enc.encode(prep.plainText)));
  assert.equal((await LS.pendingReleaseStatus()).status, "pending");

  const dec = await BC.decryptBackup(fileText, PASS);
  await LS.verifyPendingRelease({ fileBytes: bytes, plainText: dec.plainText });
  assert.equal((await LS.pendingReleaseStatus()).status, "verified");

  await LS.releasePendingBackup(await shaNow());
  assert.equal(storage.map.has(BACKUP_KEY), false);
  assert.equal(storage.map.has(PENDING_KEY), false);
  assert.equal(storage.map.get(V3_KEY), v3Before, "V3 تغییر نکرد");
  assert.equal((await LS.backupState()).state, "S0");
});

test("P0: آماده‌سازی فقط در S2 ممکن است و در S1 هیچ‌چیز نمی‌نویسد", async () => {
  const storage = fakeStorage();
  await boot(storage);
  await LS.restoreBackup(stateNamed("مریم"));
  await LS.restoreBackup(stateNamed("مریم")); // S1
  const before = snap(storage);
  await assert.rejects(LS.pendingReleasePrepare(), /فقط وقتی/);
  assert.deepEqual(snap(storage), before);
});

test("P0: اگر ثبت رکورد شکست بخورد، رکورد ناقص نمی‌ماند و فایلی دانلود نمی‌شود (خطا برای فراخواننده)", async () => {
  const storage = await s2Store();
  const prep = await LS.pendingReleasePrepare();
  storage.hooks.setItem = (k) => (k === PENDING_KEY ? "before" : null);
  await assert.rejects(LS.registerPendingRelease({
    fileSha256: "a".repeat(64), fileName: "f.json", plainDigest: prep.plainDigest, counts: prep.counts, createdAt: "x",
  }));
  storage.hooks.setItem = null;
  assert.equal(storage.map.has(PENDING_KEY), false);
  assert.equal(storage.map.has(BACKUP_KEY), true);
});

test("P0: اگر پشتیبان بین آماده‌سازی و ثبت تغییر کند، رکورد نوشته نمی‌شود", async () => {
  const storage = await s2Store();
  const prep = await LS.pendingReleasePrepare();
  await assert.rejects(LS.registerPendingRelease({
    fileSha256: "b".repeat(64), fileName: "f.json", plainDigest: "0".repeat(64), counts: prep.counts, createdAt: "x",
  }), /تغییر کرده/);
  assert.equal(storage.map.has(PENDING_KEY), false);
});

test("P1: فایل دیگر، فایل ناقص، گذرواژه‌ی اشتباه و محتوای ناهمخوان هیچ‌کدام تأیید نمی‌شوند و هیچ‌چیز تغییر نمی‌کند", async () => {
  const storage = await s2Store();
  const { prep, bytes, fileText } = await prepareAndRegister(storage);
  const before = snap(storage);
  const dec = await BC.decryptBackup(fileText, PASS);

  // فایل دیگر با همان محتوا (بایت متفاوت)
  const otherText = await BC.encryptBackup(prep.plainText, PASS, FAST);
  await assert.rejects(LS.verifyPendingRelease({ fileBytes: enc.encode(otherText), plainText: dec.plainText }), /همان فایلی نیست/);

  // دانلود ناقص: بایت‌های کوتاه‌شده
  const half = bytes.slice(0, Math.floor(bytes.length / 2));
  await assert.rejects(LS.verifyPendingRelease({ fileBytes: half, plainText: dec.plainText }), /همان فایلی نیست/);

  // گذرواژه‌ی اشتباه: رمزگشایی شکست می‌خورد و LocalStore اصلاً صدا زده نمی‌شود
  await assert.rejects(BC.decryptBackup(fileText, WRONG), (e) => e.code === "decrypt_failed");

  // محتوای ناهمخوان با همان بایت‌ها (شبیه‌سازی: متن رمزگشایی‌شده دیگری)
  await assert.rejects(LS.verifyPendingRelease({ fileBytes: bytes, plainText: '{"settings":{}}' }), /همان فایلی نیست|برابر نیست/);

  assert.equal((await LS.pendingReleaseStatus()).status, "pending", "رکورد هنوز تأییدنشده است");
  assert.deepEqual(snap(storage), before, "هیچ داده‌ای تغییر نکرد");
});

test("P1: تأیید فقط رکورد انتظار را به‌روز می‌کند و IV آن تازه است", async () => {
  const storage = await s2Store();
  const { fileText, bytes } = await prepareAndRegister(storage);
  const ivBefore = JSON.parse(storage.map.get(PENDING_KEY)).iv;
  const v3Before = storage.map.get(V3_KEY);
  const bakBefore = storage.map.get(BACKUP_KEY);
  const dec = await BC.decryptBackup(fileText, PASS);
  await LS.verifyPendingRelease({ fileBytes: bytes, plainText: dec.plainText });
  const ivAfter = JSON.parse(storage.map.get(PENDING_KEY)).iv;
  assert.notEqual(ivAfter, ivBefore, "IV تازه است");
  assert.equal(storage.map.get(V3_KEY), v3Before);
  assert.equal(storage.map.get(BACKUP_KEY), bakBefore);
});

test("P2 بدون تأیید: آزادسازی رد می‌شود و BACKUP دست‌نخورده است", async () => {
  const storage = await s2Store();
  await prepareAndRegister(storage);
  await assert.rejects(LS.releasePendingBackup(await shaNow()), /بررسی و تأیید/);
  assert.equal(storage.map.has(BACKUP_KEY), true);
});

test("P2: BACKUP خراب باشد یا تغییر کرده باشد، پیش از حذف متوقف می‌شود", async () => {
  const storage = await s2Store();
  const { fileText, bytes } = await prepareAndRegister(storage);
  const dec = await BC.decryptBackup(fileText, PASS);
  await LS.verifyPendingRelease({ fileBytes: bytes, plainText: dec.plainText });

  const bak = JSON.parse(storage.map.get(BACKUP_KEY));
  bak.ct = bak.ct.slice(0, -4) + "AAAA";
  storage.map.set(BACKUP_KEY, JSON.stringify(bak));
  const broken = snap(storage);
  await assert.rejects(LS.releasePendingBackup(await shaNow()));
  assert.deepEqual(snap(storage), broken, "هیچ‌چیز حذف نشد");
});

test("قطع بین حذف BACKUP_KEY و رکورد انتظار: رکورد تأییدشده‌ی باقی‌مانده بی‌خطر پاک می‌شود", async () => {
  const storage = await s2Store();
  const { fileText, bytes } = await prepareAndRegister(storage);
  const dec = await BC.decryptBackup(fileText, PASS);
  await LS.verifyPendingRelease({ fileBytes: bytes, plainText: dec.plainText });
  const v3Before = storage.map.get(V3_KEY);

  storage.hooks.removeItem = (k) => k === PENDING_KEY;
  await LS.releasePendingBackup(await shaNow());
  storage.hooks.removeItem = null;
  assert.equal(storage.map.has(BACKUP_KEY), false);
  assert.equal(storage.map.has(PENDING_KEY), true, "رکورد مانده است");

  const status = await LS.pendingReleaseStatus();
  assert.equal(status.status, "none");
  assert.equal(status.cleaned, true);
  assert.equal(storage.map.has(PENDING_KEY), false);
  assert.equal(storage.map.get(V3_KEY), v3Before);
});

test("حذف BACKUP_KEY تأیید نشود: خطا و هیچ حذفی از رکورد هم انجام نمی‌شود", async () => {
  const storage = await s2Store();
  const { fileText, bytes } = await prepareAndRegister(storage);
  const dec = await BC.decryptBackup(fileText, PASS);
  await LS.verifyPendingRelease({ fileBytes: bytes, plainText: dec.plainText });
  storage.hooks.removeItem = (k) => k === BACKUP_KEY;
  await assert.rejects(LS.releasePendingBackup(await shaNow()), /حذف پشتیبان تأیید نشد/);
  storage.hooks.removeItem = null;
  assert.equal(storage.map.has(BACKUP_KEY), true);
  assert.equal(storage.map.has(PENDING_KEY), true);
});

test("لغو فقط رکورد انتظار را پاک می‌کند؛ پشتیبان داخلی هرگز", async () => {
  const storage = await s2Store();
  await prepareAndRegister(storage);
  const bakBefore = storage.map.get(BACKUP_KEY);
  await LS.cancelPendingRelease();
  assert.equal(storage.map.has(PENDING_KEY), false);
  assert.equal(storage.map.get(BACKUP_KEY), bakBefore);
});

/* ---------- کلید Vault و کلیدهای ساخته‌نشده ---------- */

test("تغییر کلید Vault: رکورد انتظار نامعتبر است، BACKUP دست‌نخورده و کلید جدیدی ساخته نمی‌شود", async () => {
  const storage = await s2Store();
  await prepareAndRegister(storage);
  const bakBefore = storage.map.get(BACKUP_KEY);
  LS.testing.dropKey();
  const status = await LS.pendingReleaseStatus();
  assert.equal(status.status, "invalid");
  assert.equal(LS.testing.hasKey(), false, "هیچ کلیدی ساخته نشد");
  assert.equal(storage.map.get(BACKUP_KEY), bakBefore);
  assert.equal(storage.map.has(PENDING_KEY), true, "رکورد نامعتبر فقط نشان داده می‌شود و پاک نمی‌شود");
});

test("نبود کلید: آماده‌سازی رد می‌شود و هیچ کلیدی ساخته نمی‌شود", async () => {
  const storage = await s2Store();
  LS.testing.dropKey();
  const before = snap(storage);
  await assert.rejects(LS.pendingReleasePrepare());
  assert.equal(LS.testing.hasKey(), false);
  assert.deepEqual(snap(storage), before);
});

test("خطای موقت Vault هنگام آزادسازی: هیچ‌چیز حذف نمی‌شود", async () => {
  const storage = await s2Store();
  const { fileText, bytes } = await prepareAndRegister(storage);
  const dec = await BC.decryptBackup(fileText, PASS);
  await LS.verifyPendingRelease({ fileBytes: bytes, plainText: dec.plainText });
  LS.testing.setVaultFailure(true);
  await assert.rejects(LS.releasePendingBackup(await shaNow()), /دسترسی ندارد/);
  LS.testing.setVaultFailure(false);
  assert.equal(storage.map.has(BACKUP_KEY), true);
});

/* ---------- جداسازی AAD، ذخیره‌ی بدون متن، و فهرست نسخه‌ها ---------- */

test("جداسازی AAD: رکورد انتظار با AADهای دیگر باز نمی‌شود و برعکس", async () => {
  const storage = await s2Store();
  await prepareAndRegister(storage);
  const pendingEnv = storage.map.get(PENDING_KEY);
  for (const aad of ["dokhtyar.local.v3", "dokhtyar.local.backup", "dokhtyar.local.swap", "dokhtyar.local.premigration"]) {
    await assert.rejects(LS.testing.openAny(pendingEnv, aad));
  }
  await assert.rejects(LS.testing.openAny(storage.map.get(V3_KEY), PENDING_AAD));
  await assert.rejects(LS.testing.openAny(storage.map.get(BACKUP_KEY), PENDING_AAD));
  assert.equal(PENDING_AAD, "dokhtyar.local.pendingRelease");
});

test("کلید localStorage رکورد انتظار با پیشوند نسخه‌های پیش از مهاجرت تداخل ندارد و فهرست نسخه‌ها آن را نمی‌بیند", async () => {
  const storage = await s2Store();
  await prepareAndRegister(storage);
  assert.equal(PENDING_KEY.startsWith(LS.SNAP_PREFIX), false);
  assert.deepEqual(LS.listSnapshots(), []);
});

test("رکورد انتظار متن داده و نام مشتری را در خود ندارد", async () => {
  const storage = await s2Store();
  const { prep } = await prepareAndRegister(storage);
  const raw = storage.map.get(PENDING_KEY);
  assert.equal(raw.includes("مریم-محرمانه"), false);
  assert.equal(raw.includes(prep.plainDigest), false, "digest خام در رکورد نیست");
});

test("تازگی IV: هر رمزگذاری V3 و رکورد انتظار IV و متن رمز تازه دارد", async () => {
  const storage = fakeStorage();
  const { target } = await boot(storage);
  Object.assign(target, stateNamed("مریم"));
  LS.save(target);
  await LS.flush();
  const first = JSON.parse(storage.map.get(V3_KEY));
  LS.save(target);
  await LS.flush();
  const second = JSON.parse(storage.map.get(V3_KEY));
  assert.notEqual(first.iv, second.iv);
  assert.notEqual(first.ct, second.ct);
  assert.equal(Buffer.from(second.iv, "base64").length, 12);
});

/* ---------- سازگاری قالب V3 قدیمی ---------- */

// فیکسچر طلایی: پاکت V3 با قالب و AAD فعلی (ساخته‌شده خارج از برنامه؛ همان قالب main)
const GOLDEN = {
  rawB64: "AwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dw=",
  env: "{\"v\":3,\"iv\":\"KCkqKywtLi8wMTIz\",\"ct\":\"fPVOeUJg0n4uPH8mrzEeygvwBOVmsTkXCmASCAArZH8lFVvJWN0IMFRXIRNTAMNg0YmT81UbvX1OZXIxRjbfanMnsoUkBx6ZaOJFsdsG08wt1GnVZ4/0NCydHvXcnIsWGDbsXvy7d0RFiF+BTOg/BZ2lOs7oQyyakSCXnICSn+ClJmZE1+B564ruNkevz5wZngCBz0UyJy5mCkgYRrfaF3iF0llMNfIyp64D889SKN4zKu8SPfhyCcBcIzbSaLhIL6M/dQBW6t01NinCAdcGYDaC2aGvT1hC/5pPL+HVepdP5sDgiWxWaFrVl5pv\"}",
  plain: "{\"orders\":[],\"customers\":[{\"name\":\"فیکسچر-طلایی\",\"phone\":\"\",\"note\":\"\"}],\"staff\":[],\"transactions\":[],\"settings\":{\"shopName\":\"مزون نمونه\",\"ownerName\":\"\",\"phone\":\"\",\"address\":\"\",\"currency\":\"تومان\"}}",
};

test("فیکسچر طلایی: پاکت V3 قدیمی با کد جدید باز می‌شود", async () => {
  await LS.testing.setRawKey(Buffer.from(GOLDEN.rawB64, "base64"));
  assert.equal(await LS.testing.openAny(GOLDEN.env), GOLDEN.plain);
});

test("فیکسچر طلایی: با یک بایت دستکاری‌شده باز نمی‌شود", async () => {
  await LS.testing.setRawKey(Buffer.from(GOLDEN.rawB64, "base64"));
  const tampered = JSON.parse(GOLDEN.env);
  tampered.ct = tampered.ct.slice(0, -4) + "AAAA";
  await assert.rejects(LS.testing.openAny(JSON.stringify(tampered)));
});


test("S1 و شکست بازیابی با برگشت کامل: پشتیبان قبلی حذف نمی‌شود و به مقدار پیش از عملیات برمی‌گردد", async () => {
  const storage = fakeStorage();
  await boot(storage);
  await LS.restoreBackup(stateNamed("مریم"));
  await LS.restoreBackup(stateNamed("مریم")); // S1: BACKUP = همان متن V3
  const bakBefore = storage.map.get(BACKUP_KEY);
  assert.equal((await LS.backupState()).state, "S1");

  let v3Writes = 0;
  storage.hooks.setItem = (k) => {
    if (k !== V3_KEY) return null;
    v3Writes += 1;
    return v3Writes === 1 ? "before" : null; // فقط نوشتن اول شکست می‌خورد؛ برگشت کامل انجام می‌شود
  };
  await assert.rejects(LS.restoreBackup(stateNamed("علی")), /داده‌ی فعلی دست‌نخورده است/);
  storage.hooks.setItem = null;

  assert.equal(storage.map.has(BACKUP_KEY), true, "پشتیبان قبلی حذف نشد");
  assert.equal(storage.map.get(BACKUP_KEY), bakBefore, "به مقدار پیش از عملیات برگشت");
  assert.equal((await LS.backupState()).state, "S1");
});

/* ---------- خطاهای غیرمنتظره: همیشه کنترل‌شده، بدون قفل و بدون نوشتن ---------- */

async function verifiedStore() {
  const storage = await s2Store();
  const { fileText, bytes } = await prepareAndRegister(storage);
  const dec = await BC.decryptBackup(fileText, PASS);
  await LS.verifyPendingRelease({ fileBytes: bytes, plainText: dec.plainText });
  return { storage, fileText, bytes };
}

test("خطای storage هنگام خواندن پشتیبان: S5، بازیابی با پیام کنترل‌شده رد می‌شود و هیچ‌چیز نوشته نمی‌شود", async () => {
  const storage = await s2Store();
  const before = snap(storage);
  const realGet = storage.getItem;
  storage.getItem = (k) => { if (k === BACKUP_KEY) throw new Error("دسترسی به localStorage ممکن نیست (آزمون)"); return realGet(k); };
  try {
    assert.equal((await LS.backupState()).state, "S5");
    assert.match(await LS.restoreGate(), /قابل‌تشخیص نیست/);
    await assert.rejects(LS.restoreBackup(stateNamed("سوم")), /قابل‌تشخیص نیست/);
  } finally {
    storage.getItem = realGet;
  }
  assert.equal(LS.isReady(), true, "برنامه قفل نشد");
  assert.deepEqual(snap(storage), before);
});

test("خطای storage هنگام خواندن V3 در حضور پشتیبان: S5 و بدون قفل", async () => {
  const storage = await s2Store();
  const before = snap(storage);
  const realGet = storage.getItem;
  storage.getItem = (k) => { if (k === V3_KEY) throw new Error("خطای خواندن (آزمون)"); return realGet(k); };
  try {
    assert.equal((await LS.backupState()).state, "S5");
    assert.match(await LS.restoreGate(), /قابل‌تشخیص نیست/);
  } finally {
    storage.getItem = realGet;
  }
  assert.equal(LS.isReady(), true);
  assert.deepEqual(snap(storage), before);
});

test("خطای پردازش داده (شمارش) هنگام طبقه‌بندی: S5 و بازیابی مسدود، بدون خروج خطا و بدون نوشتن", async () => {
  const storage = await s2Store();
  const before = snap(storage);
  LS.testing.setFailProcessing(true);
  try {
    assert.equal((await LS.backupState()).state, "S5");
    assert.match(await LS.restoreGate(), /قابل‌تشخیص نیست/);
    await assert.rejects(LS.restoreBackup(stateNamed("سوم")), /قابل‌تشخیص نیست/);
    await assert.rejects(LS.pendingReleasePrepare(), /قابل‌تشخیص نیست/);
  } finally {
    LS.testing.setFailProcessing(false);
  }
  assert.equal(LS.isReady(), true);
  assert.deepEqual(snap(storage), before);
});

test("خطای storage هنگام خواندن رکورد انتظار: وضعیت unknown، بدون خروج خطا و بدون تغییر", async () => {
  const { storage } = await verifiedStore();
  const before = snap(storage);
  const realGet = storage.getItem;
  storage.getItem = (k) => { if (k === PENDING_KEY) throw new Error("خطای خواندن (آزمون)"); return realGet(k); };
  try {
    assert.equal((await LS.pendingReleaseStatus()).status, "unknown");
  } finally {
    storage.getItem = realGet;
  }
  assert.deepEqual(snap(storage), before);
});

test("خطای storage هنگام آزادسازی: پیام کنترل‌شده و هیچ‌چیز حذف نمی‌شود", async () => {
  const { storage } = await verifiedStore();
  const sha = await shaNow();
  const before = snap(storage);
  const realGet = storage.getItem;
  storage.getItem = (k) => { if (k === BACKUP_KEY) throw new Error("خطای خواندن (آزمون)"); return realGet(k); };
  try {
    await assert.rejects(LS.releasePendingBackup(sha), (e) => e.controlled === true && /چیزی حذف نشد/.test(e.message));
  } finally {
    storage.getItem = realGet;
  }
  assert.deepEqual(snap(storage), before);
});

/* ---------- باطل‌شدن تأیید با تغییر فایل و تطبیق sha ---------- */

test("باطل‌کردن تأیید: رکورد به بررسی‌نشده برمی‌گردد و آزادسازی ممکن نیست تا دوباره بررسی شود", async () => {
  const { storage, fileText, bytes } = await verifiedStore();
  const sha = await shaNow();
  assert.equal(await LS.revokePendingVerification(), true);
  assert.equal((await LS.pendingReleaseStatus()).status, "pending");
  await assert.rejects(LS.releasePendingBackup(sha), /بررسی و تأیید/);
  assert.equal(storage.map.has(BACKUP_KEY), true, "پشتیبان حذف نشد");

  const dec = await BC.decryptBackup(fileText, PASS);
  await LS.verifyPendingRelease({ fileBytes: bytes, plainText: dec.plainText });
  await LS.releasePendingBackup(await shaNow());
  assert.equal(storage.map.has(BACKUP_KEY), false);
});

test("باطل‌کردن روی رکورد تأییدنشده کاری نمی‌کند", async () => {
  const storage = await s2Store();
  await prepareAndRegister(storage);
  const before = snap(storage);
  assert.equal(await LS.revokePendingVerification(), false);
  assert.deepEqual(snap(storage), before);
});

test("آزادسازی با sha فایل دیگر رد می‌شود و پشتیبان حفظ می‌شود", async () => {
  const { storage } = await verifiedStore();
  await assert.rejects(LS.releasePendingBackup("f".repeat(64)), /برابر نیست/);
  await assert.rejects(LS.releasePendingBackup(undefined), /برابر نیست/);
  assert.equal(storage.map.has(BACKUP_KEY), true);
});
