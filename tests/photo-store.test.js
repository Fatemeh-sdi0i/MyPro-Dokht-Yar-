// آزمون‌های واحد لایه‌ی عکس (R3a): ردیف‌های نسخه‌ی ۲ با مالک uid، AAD مالک، حذف با شرط مالک،
// سازگاری خواندن نسخه‌ی ۱ (بدون بازنویسی)، سقف‌ها و مسیرهای خطا. داده‌ی نمونه است.
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
require("../js/local-store.js");
require("../js/photo-store.js");

const LS = globalThis.LocalStore;
LS.testing.setLocks(require("./helpers/fake-locks.js").fakeLocks());
const PS = globalThis.PhotoStore;

const rawKey = (fill) => new Uint8Array(32).fill(fill);
const bytesOf = (n, fill = 7) => new Uint8Array(n).fill(fill);
const U1 = "u" + "1".repeat(32);
const U2 = "u" + "2".repeat(32);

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

test("ذخیره و خواندن نسخه‌ی ۲: بایت‌ها بدون تغییر برمی‌گردند و ردیف مالک را دارد", async () => {
  const pic = Uint8Array.from([1, 2, 3, 250, 251, 0, 9, 9]);
  const id = PS.newPhotoId();
  await PS.putOwnedPhoto({ id, ownerUid: U1, bytes: pic });
  const row = await PS.getRow(id);
  assert.equal(row.v, 2);
  assert.equal(row.ownerUid, U1);
  assert.equal(row.orderId, undefined, "ردیف نسخه‌ی ۲ به شماره‌ی سفارش وصل نیست");
  assert.deepEqual(Array.from(await PS.decryptRow(row)), Array.from(pic));
});

test("شناسه‌ی عکس ۱۲۸ بیتی و تصادفی است", () => {
  const a = PS.newPhotoId();
  const b = PS.newPhotoId();
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, b);
});

test("ciphertext با متن ساده یکی نیست و IV هر بار تازه است", async () => {
  const pic = bytesOf(64, 42);
  const id1 = PS.newPhotoId();
  const id2 = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: id1, ownerUid: U1, bytes: pic });
  await PS.putOwnedPhoto({ id: id2, ownerUid: U1, bytes: pic });
  const r1 = PS.testing.rawRecord(id1);
  const r2 = PS.testing.rawRecord(id2);
  assert.equal(r1.ct.length, pic.length + 16, "برچسب AES-GCM ۱۶ بایت");
  assert.notDeepEqual(Array.from(r1.iv), Array.from(r2.iv));
  assert.notDeepEqual(Array.from(r1.ct), Array.from(r2.ct));
});

test("AAD به uid مالک و شناسه‌ی عکس بسته است؛ تغییر مالک رمزگشایی را رد می‌کند و ردیف دست‌نخورده می‌ماند", async () => {
  const id = PS.newPhotoId();
  await PS.putOwnedPhoto({ id, ownerUid: U1, bytes: bytesOf(16) });
  assert.equal(PS.aadV2(U1, id), "dokhtyar.local.photo.uid|" + U1 + "|" + id);
  const row = await PS.getRow(id);
  const moved = { ...row, ownerUid: U2 };
  assert.equal(await codeOf(PS.decryptRow(moved)), "decrypt_failed");
  assert.equal((await PS.getRow(id)).ownerUid, U1, "ردیف اصلی تغییر نکرد");
});

test("ورودی نامعتبر: uid بد، بایت خالی، شناسه‌ی بد و فایل بزرگ‌تر از ۵ مگابایت", async () => {
  const id = PS.newPhotoId();
  assert.equal(await codeOf(PS.putOwnedPhoto({ id, ownerUid: "order-1", bytes: bytesOf(4) })), "bad_input");
  assert.equal(await codeOf(PS.putOwnedPhoto({ id, ownerUid: U1, bytes: new Uint8Array(0) })), "bad_input");
  assert.equal(await codeOf(PS.putOwnedPhoto({ id: "x|y", ownerUid: U1, bytes: bytesOf(4) })), "bad_input");
  assert.equal(await codeOf(PS.putOwnedPhoto({ id, ownerUid: U1, bytes: bytesOf(PS.LIMITS.maxFileBytes + 1) })), "too_large");
  assert.equal(await PS.getRow(id), null, "هیچ ردیفی نوشته نشد");
});

test("شناسه‌ی تکراری نوشته نمی‌شود و ردیف قبلی دست‌نخورده است", async () => {
  const id = PS.newPhotoId();
  await PS.putOwnedPhoto({ id, ownerUid: U1, bytes: bytesOf(4, 1) });
  assert.equal(await codeOf(PS.putOwnedPhoto({ id, ownerUid: U2, bytes: bytesOf(4, 2) })), "duplicate_id");
  assert.equal((await PS.getRow(id)).ownerUid, U1);
});

test("سقف ۵ عکس برای هر مالک؛ مالک دیگر جای خودش را دارد", async () => {
  for (let i = 0; i < PS.LIMITS.maxPerOrder; i += 1) {
    await PS.putOwnedPhoto({ id: PS.newPhotoId(), ownerUid: U1, bytes: bytesOf(4) });
  }
  assert.equal(await codeOf(PS.putOwnedPhoto({ id: PS.newPhotoId(), ownerUid: U1, bytes: bytesOf(4) })), "too_many");
  await PS.putOwnedPhoto({ id: PS.newPhotoId(), ownerUid: U2, bytes: bytesOf(4) });
});

test("سقف مجموع حجم در تابع خالص: مرز دقیق مجاز و رد", () => {
  const max = PS.LIMITS.maxTotalBytes;
  assert.doesNotThrow(() => PS.checkQuota([{ size: max - 10, ownerKey: "u:x" }], "u:y", 10));
  assert.throws(() => PS.checkQuota([{ size: max - 10, ownerKey: "u:x" }], "u:y", 11), (e) => e.code === "total_exceeded");
});

test("حذف با شرط مالک: مالک مطابق حذف می‌کند؛ مغایرت کل دسته را لغو می‌کند؛ غایب خطا نیست", async () => {
  const a = PS.newPhotoId();
  const b = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: a, ownerUid: U1, bytes: bytesOf(4) });
  await PS.putOwnedPhoto({ id: b, ownerUid: U2, bytes: bytesOf(4) });

  // مغایرت در یکی از موارد: هیچ‌کدام حذف نمی‌شود
  assert.equal(await codeOf(PS.deleteRows([{ id: a, ownerUid: U1 }, { id: b, ownerUid: U1 }])), "owner_mismatch");
  assert.ok(await PS.getRow(a));
  assert.ok(await PS.getRow(b));

  const out = await PS.deleteRows([{ id: a, ownerUid: U1 }, { id: PS.newPhotoId(), ownerUid: U1 }]);
  assert.deepEqual(out.deleted, [a]);
  assert.equal(out.absent.length, 1);
  assert.equal(await PS.getRow(a), null);
  assert.ok(await PS.getRow(b), "عکس مالک دیگر دست‌نخورده است");
});

test("نسخه‌ی ۱ (PR C) فقط خوانده می‌شود: AAD قدیمی، بدون بازنویسی و با حذف با شرط شماره‌ی سفارش", async () => {
  const id = await PS.testing.putLegacy("order-1", bytesOf(12, 3));
  const row = await PS.getRow(id);
  assert.equal(row.v, 1);
  assert.equal(row.ownerUid, undefined);
  assert.deepEqual(Array.from(await PS.decryptRow(row)), Array.from(bytesOf(12, 3)));
  // جابه‌جایی به شماره‌ی سفارش دیگر رمزگشایی را رد می‌کند
  assert.equal(await codeOf(PS.decryptRow({ ...row, orderId: "order-2" })), "decrypt_failed");
  // حذف نسخه‌ی ۱ فقط با همان شماره‌ی سفارش ثبت‌شده
  assert.equal(await codeOf(PS.deleteRows([{ id, legacy: true, orderId: "order-2" }])), "owner_mismatch");
  assert.deepEqual((await PS.deleteRows([{ id, legacy: true, orderId: "order-1" }])).deleted, [id]);
});

test("بدون کلید: ذخیره با key_missing شکست می‌خورد و کلید جدیدی ساخته نمی‌شود", async () => {
  LS.testing.dropKey();
  const id = PS.newPhotoId();
  assert.equal(await codeOf(PS.putOwnedPhoto({ id, ownerUid: U1, bytes: bytesOf(4) })), "key_missing");
  assert.equal(LS.testing.hasKey(), false);
  assert.equal(await PS.getRow(id), null);
});

test("فهرست و آمار فقط متادیتا؛ مالک و شماره در هر ردیف درست است", async () => {
  const a = PS.newPhotoId();
  await PS.putOwnedPhoto({ id: a, ownerUid: U1, bytes: bytesOf(5) });
  await PS.testing.putLegacy("order-9", bytesOf(7));
  const rows = await PS.scanRows();
  assert.equal(rows.length, 2);
  const v2 = rows.find((r) => r.id === a);
  assert.equal(v2.ownerUid, U1);
  assert.equal(v2.size, 5);
  const v1 = rows.find((r) => r.v === 1);
  assert.equal(v1.orderId, "order-9");
});

test("مرورگر بدون IndexedDB: هیچ‌چیز در حافظه ذخیره نمی‌شود و خطای storage_unavailable برمی‌گردد", async () => {
  PS.testing.setMode("none");
  assert.equal(await codeOf(PS.putOwnedPhoto({ id: PS.newPhotoId(), ownerUid: U1, bytes: bytesOf(4) })), "storage_unavailable");
  PS.testing.reset();
});
