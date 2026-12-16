/*
 * ذخیره‌سازی رمزنگاری‌شده‌ی عکس‌های سفارش (R3a: مالکیت با uid سفارش).
 *
 * - جدا از localStorage و جدا از دیتابیس Vault: IndexedDB با نام "dokhtyar-photos" و store به نام "photos".
 * - رمزنگاری با همان کلید Vault (LocalStore.sealBytes / openBytes). کلید جدید ساخته نمی‌شود.
 * - ردیف نسخه ۲ (نوشته‌ی برنامه‌ی فعلی): { id, ownerUid, v: 2, iv, ct, size, createdAt }، AAD = "dokhtyar.local.photo.uid|<ownerUid>|<id>".
 * - ردیف نسخه ۱ (PR C، فقط خواندن): { id, orderId, v: 1, ... }، AAD = "dokhtyar.local.photo|<orderId>|<id>". هرگز بازنویسی نمی‌شود.
 * - مالکیت یک عکس فقط در دفتر refs (LocalStore) ثبت می‌شود؛ این لایه فقط بایت و ردیف را نگه می‌دارد.
 * - حذف فقط با deleteRows انجام می‌شود، آن هم با شرط مالک مطابق؛ هر مغایرت کل تراکنش را لغو می‌کند.
 * - سقف‌ها: ۵ عکس برای هر سفارش، ۱۰۰ مگابایت کل، ۵ مگابایت برای هر عکس.
 */
(function (root) {
  const DB_NAME = "dokhtyar-photos";
  const DB_VERSION = 2;
  const STORE = "photos";
  const AAD_PREFIX_V1 = "dokhtyar.local.photo";
  const AAD_PREFIX_V2 = "dokhtyar.local.photo.uid";
  const UID_RE = /^u[0-9a-f]{32}$/;
  const ID_RE = /^[0-9a-f]{32}$/;
  const LIMITS = Object.freeze({
    maxPerOrder: 5,
    maxTotalBytes: 100 * 1024 * 1024,
    maxFileBytes: 5 * 1024 * 1024,
    maxOrderIdLength: 64,
  });

  const MESSAGES = {
    bad_input: "عکس یا شناسه‌ی سفارش نامعتبر است",
    too_large: "حجم عکس بیشتر از حد مجاز است (حداکثر ۵ مگابایت)",
    too_many: "حداکثر ۵ عکس برای هر سفارش مجاز است",
    total_exceeded: "فضای عکس‌ها به سقف ۱۰۰ مگابایت رسیده است",
    not_found: "عکس پیدا نشد",
    duplicate_id: "شناسه‌ی عکس تکراری است؛ چیزی نوشته نشد",
    owner_mismatch: "مالک عکس با درخواست حذف نمی‌خواند؛ هیچ عکسی حذف نشد",
    storage_unavailable: "ذخیره‌سازی عکس در این مرورگر در دسترس نیست",
    storage_error: "ذخیره‌ی عکس انجام نشد؛ چیزی تغییر نکرد",
  };

  let mode = root.indexedDB ? "idb" : "none"; // idb | memory (فقط آزمون) | none
  let memRows = new Map();

  function coded(code, message) {
    const e = new Error(message || MESSAGES[code] || "خطای عکس");
    e.code = code;
    return e;
  }

  function ls() {
    if (!root.LocalStore) throw coded("storage_unavailable", "LocalStore بارگذاری نشده است");
    return root.LocalStore;
  }

  function ensureAvailable() {
    if (mode === "none" || (mode === "idb" && !root.indexedDB)) throw coded("storage_unavailable");
  }

  function checkOwner(ownerUid) {
    if (typeof ownerUid !== "string" || !UID_RE.test(ownerUid)) throw coded("bad_input");
  }

  function checkInput(ownerUid, bytes) {
    checkOwner(ownerUid);
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw coded("bad_input");
    if (bytes.length > LIMITS.maxFileBytes) throw coded("too_large");
  }

  function aadV1(orderId, id) {
    return `${AAD_PREFIX_V1}|${orderId}|${id}`;
  }

  function aadV2(ownerUid, id) {
    return `${AAD_PREFIX_V2}|${ownerUid}|${id}`;
  }

  // شناسه‌ی عکس تصادفی ۱۲۸ بیتی؛ بدون جایگزین: اگر منبع تصادف نباشد خطا می‌دهد
  function newPhotoId() {
    const c = root.crypto;
    if (!c || typeof c.getRandomValues !== "function") throw coded("storage_unavailable");
    const b = c.getRandomValues(new Uint8Array(16));
    if (b.every((x) => x === 0)) throw coded("storage_unavailable");
    return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  }

  // ownerKey: کلید مالک برای سقف‌ها؛ ردیف نسخه ۲ با uid و نسخه ۱ با شماره‌ی سفارش
  function ownerKeyOf(row) {
    return row.v === 2 ? "u:" + row.ownerUid : "l:" + row.orderId;
  }

  // قانون سقف‌ها به‌صورت تابع خالص: rows فقط size و ownerKey دارند
  function checkQuota(rows, ownerKey, size) {
    let perOwner = 0;
    let total = 0;
    for (const r of rows) {
      total += r.size;
      if (r.ownerKey === ownerKey) perOwner += 1;
    }
    if (perOwner >= LIMITS.maxPerOrder) throw coded("too_many");
    if (total + size > LIMITS.maxTotalBytes) throw coded("total_exceeded");
  }

  function openDb() {
    return new Promise((resolve, reject) => {
      let req;
      let settled = false; // اگر onblocked پیش‌تر رد کرده باشد، اتصال دیرهنگام نباید باز بماند
      try { req = root.indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { return reject(coded("storage_unavailable")); }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          const s = db.createObjectStore(STORE, { keyPath: "id" });
          s.createIndex("orderId", "orderId", { unique: false });
          s.createIndex("ownerUid", "ownerUid", { unique: false });
        } else {
          const s = req.transaction.objectStore(STORE);
          if (!s.indexNames.contains("ownerUid")) s.createIndex("ownerUid", "ownerUid", { unique: false });
        }
      };
      req.onsuccess = () => {
        if (settled) { try { req.result.close(); } catch (e) { /* اتصال پیش‌تر بسته شده */ } return; }
        settled = true;
        resolve(req.result);
      };
      req.onerror = () => { if (!settled) { settled = true; reject(coded("storage_unavailable")); } };
      req.onblocked = () => { if (!settled) { settled = true; reject(coded("storage_unavailable")); } };
    });
  }

  // اجرای یک تراکنش. fn(store, setResult, fail) ؛ fail یعنی لغو کامل تراکنش با خطای قابل‌گزارش
  function runTx(modeName, fn) {
    return openDb().then((db) => new Promise((resolve, reject) => {
      let tx;
      let failure = null;
      let result;
      try { tx = db.transaction(STORE, modeName); } catch (e) { db.close(); return reject(coded("storage_unavailable")); }
      const fail = (err) => { failure = err; try { tx.abort(); } catch (e) { /* تراکنش پیش‌تر بسته شده */ } };
      tx.oncomplete = () => { db.close(); resolve(result); };
      tx.onabort = () => { db.close(); reject(failure || tx.error || coded("storage_error")); };
      try { fn(tx.objectStore(STORE), (v) => { result = v; }, fail); } catch (e) { fail(e); }
    }));
  }

  /* ---------- نوشتن ---------- */

  // نوشتن یک عکس با شناسه‌ی از پیش‌تعیین‌شده (دفتر refs و journal قبل از آن شناسه را ثبت می‌کنند)
  async function putOwnedPhoto({ id, ownerUid, bytes }) {
    ensureAvailable();
    checkInput(ownerUid, bytes);
    if (typeof id !== "string" || !ID_RE.test(id)) throw coded("bad_input");
    const sealed = await ls().sealBytes(bytes, aadV2(ownerUid, id)); // کلید جدید نمی‌سازد
    const rec = { id, ownerUid, v: 2, iv: sealed.iv, ct: sealed.ct, size: bytes.length, createdAt: Date.now() };
    const ownerKey = "u:" + ownerUid;

    if (mode === "memory") {
      if (memRows.has(id)) throw coded("duplicate_id");
      checkQuota([...memRows.values()].map((r) => ({ size: r.size, ownerKey: ownerKeyOf(r) })), ownerKey, bytes.length);
      memRows.set(id, rec);
      return id;
    }
    await runTx("readwrite", (store, setResult, fail) => {
      const rows = [];
      const cur = store.openCursor();
      cur.onsuccess = () => {
        const c = cur.result;
        if (c) { rows.push({ size: c.value.size, ownerKey: ownerKeyOf(c.value) }); c.continue(); return; }
        try {
          checkQuota(rows, ownerKey, bytes.length);
          const g = store.get(id);
          g.onsuccess = () => {
            if (g.result) { fail(coded("duplicate_id")); return; }
            store.put(rec);
            setResult(id);
          };
        } catch (e) { fail(e); }
      };
    });
    return id;
  }

  /**
   * حذف ردیف‌ها با شرط مالک. items: [{id, ownerUid}] برای نسخه‌ی ۲ یا [{id, orderId, legacy: true}] برای نسخه‌ی ۱.
   * همه یا هیچ: اگر ردیفی مالک دیگری داشته باشد یا شناسه‌ی ناهمخوان باشد، تراکنش لغو می‌شود.
   * ردیف‌هایی که وجود ندارند در absent برمی‌گردند و خطا نیستند.
   */
  async function deleteRows(items) {
    ensureAvailable();
    if (!Array.isArray(items)) throw coded("bad_input");
    for (const it of items) {
      if (!it || typeof it.id !== "string" || !ID_RE.test(it.id)) throw coded("bad_input");
      if (it.legacy) { if (typeof it.orderId !== "string" || !it.orderId) throw coded("bad_input"); }
      else checkOwner(it.ownerUid);
    }
    const matches = (row, it) => (it.legacy
      ? row.v === 1 && row.orderId === it.orderId
      : row.v === 2 && row.ownerUid === it.ownerUid);

    if (mode === "memory") {
      for (let i = 0; i < items.length; i += 1) {
        const row = memRows.get(items[i].id);
        if (row && !matches(row, items[i])) throw coded("owner_mismatch");
      }
      const out = { deleted: [], absent: [] };
      for (const it of items) {
        if (memRows.has(it.id)) { memRows.delete(it.id); out.deleted.push(it.id); } else out.absent.push(it.id);
      }
      return out;
    }
    return runTx("readwrite", (store, setResult, fail) => {
      const rows = new Array(items.length);
      let left = items.length;
      const finish = () => {
        const out = { deleted: [], absent: [] };
        for (let i = 0; i < items.length; i += 1) {
          const row = rows[i];
          if (!row) { out.absent.push(items[i].id); continue; }
          if (!matches(row, items[i])) { fail(coded("owner_mismatch")); return; }
        }
        for (let i = 0; i < items.length; i += 1) {
          if (rows[i]) { store.delete(items[i].id); out.deleted.push(items[i].id); }
        }
        setResult(out);
      };
      if (left === 0) { setResult({ deleted: [], absent: [] }); return; }
      items.forEach((it, i) => {
        const g = store.get(it.id);
        g.onsuccess = () => {
          rows[i] = g.result || null;
          left -= 1;
          if (left === 0) finish();
        };
      });
    });
  }

  /* ---------- خواندن ---------- */
  async function readRow(id) {
    if (mode === "memory") return memRows.get(id) || null;
    return runTx("readonly", (store, setResult) => {
      const g = store.get(id);
      g.onsuccess = () => setResult(g.result || null);
    });
  }

  // بایت‌های عکس بر اساس نسخه‌ی ردیف. اگر AAD یا کلید درست نباشد خطا برمی‌گردد و ردیف دست‌نخورده می‌ماند.
  async function decryptRow(row) {
    ensureAvailable();
    if (!row || typeof row !== "object") throw coded("bad_input");
    const env = { v: 1, iv: row.iv, ct: row.ct }; // پاکت داخلی LocalStore نسخه‌ی ۱ است؛ نسخه‌ی ردیف جداست
    if (row.v === 2) return ls().openBytes(env, aadV2(row.ownerUid, row.id));
    if (row.v === 1) return ls().openBytes(env, aadV1(row.orderId, row.id));
    throw coded("bad_input");
  }

  async function getRow(id) {
    ensureAvailable();
    if (typeof id !== "string" || !ID_RE.test(id)) throw coded("bad_input");
    const row = await readRow(id);
    return row ? { ...row } : null;
  }

  // همه‌ی ردیف‌ها فقط با متادیتا (بدون رمزگشایی)
  async function scanRows() {
    ensureAvailable();
    if (mode === "memory") return [...memRows.values()].map((r) => ({ id: r.id, v: r.v, ownerUid: r.ownerUid || null, orderId: r.orderId || null, size: r.size, createdAt: r.createdAt }));
    const rows = await runTx("readonly", (store, setResult) => {
      const out = [];
      const cur = store.openCursor();
      cur.onsuccess = () => {
        const c = cur.result;
        if (c) { out.push({ id: c.value.id, v: c.value.v, ownerUid: c.value.ownerUid || null, orderId: c.value.orderId || null, size: c.value.size, createdAt: c.value.createdAt }); c.continue(); } else setResult(out);
      };
    });
    return rows;
  }

  // فقط برای آزمون‌ها و بررسی ردیف‌های نسخه‌ی ۱ (شاخص orderId): نباید برای نمایش یا شمارش سفارش به کار رود
  async function listLegacyByOrderIdIndex(orderId) {
    ensureAvailable();
    if (typeof orderId !== "string" || !orderId) throw coded("bad_input");
    if (mode === "memory") return [...memRows.values()].filter((r) => r.orderId === orderId);
    return runTx("readonly", (store, setResult) => {
      const g = store.index("orderId").getAll(orderId);
      g.onsuccess = () => setResult(g.result || []);
    });
  }

  // فقط آزمون: نوشتن ردیف نسخه‌ی ۱ به شکل PR C، برای آزمون سازگاری خواندن
  async function testingPutLegacy(orderId, bytes) {
    ensureAvailable();
    if (typeof orderId !== "string" || !orderId || orderId.includes("|")) throw coded("bad_input");
    const id = newPhotoId();
    const sealed = await ls().sealBytes(bytes, aadV1(orderId, id));
    const rec = { id, orderId, v: 1, iv: sealed.iv, ct: sealed.ct, size: bytes.length, createdAt: Date.now() };
    if (mode === "memory") { memRows.set(id, rec); return id; }
    await runTx("readwrite", (store) => { store.put(rec); });
    return id;
  }

  // فقط آزمون: ردیف فعلی را دستکاری می‌کند تا رفتار AAD و مالک بررسی شود
  const testing = {
    setMode(m) {
      if (!["idb", "memory", "none"].includes(m)) throw new Error("حالت نامعتبر");
      mode = m;
      memRows = new Map();
    },
    rawRecord(id) { return memRows.get(id) || null; },
    tamper(id, fn) { const r = memRows.get(id); if (r) memRows.set(id, fn({ ...r })); },
    putLegacy: testingPutLegacy,
    reset() { memRows = new Map(); mode = root.indexedDB ? "idb" : "none"; },
  };

  root.PhotoStore = {
    putOwnedPhoto, deleteRows, getRow, decryptRow, scanRows, listLegacyByOrderIdIndex, newPhotoId,
    LIMITS, MESSAGES, UID_RE, ID_RE, aadV1, aadV2, checkQuota, ownerKeyOf,
    testing,
  };
})(typeof window !== "undefined" ? window : globalThis);
