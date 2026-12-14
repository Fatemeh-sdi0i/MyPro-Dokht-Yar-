/*
 * ذخیره‌سازی رمزنگاری‌شده‌ی عکس‌های سفارش (PR A: لایه‌ی داده، بدون رابط کاربری).
 *
 * - جدا از localStorage و جدا از دیتابیس Vault: IndexedDB با نام "dokhtyar-photos" و store به نام "photos".
 *   هیچ داده‌ی سفارش یا مشتری در این PR تغییر نمی‌کند.
 * - رمزنگاری با همان کلید Vault (LocalStore.sealBytes / openBytes). کلید جدید ساخته نمی‌شود:
 *   اگر کلیدی نباشد خطای key_missing برمی‌گردد.
 * - AAD هر عکس به شناسه‌ی سفارش و شناسه‌ی عکس بسته است: "dokhtyar.local.photo|<orderId>|<id>".
 *   پاکت یک عکس به سفارش یا رکورد دیگری منتقل نمی‌شود.
 * - محدودیت‌ها: ۵ عکس برای هر سفارش، سقف مجموع ۱۰۰ مگابایت، و ۵ مگابایت برای هر عکس پردازش‌شده.
 *   کنترل سقف‌ها داخل همان تراکنش نوشتن انجام می‌شود تا دو زبانه نتوانند از سقف عبور کنند.
 * - خطا هرگز داده‌ی دیگری را پاک یا بازنویسی نمی‌کند؛ هر خطا کد مشخص دارد.
 * - حالت "memory" فقط برای آزمون‌های Node است. در مرورگر بدون IndexedDB، ذخیره‌سازی در حافظه انجام نمی‌شود.
 */
(function (root) {
  const DB_NAME = "dokhtyar-photos";
  const DB_VERSION = 1;
  const STORE = "photos";
  const AAD_PREFIX = "dokhtyar.local.photo";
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

  function validOrderId(orderId) {
    return typeof orderId === "string" && orderId.length > 0 && orderId.length <= LIMITS.maxOrderIdLength
      && !orderId.includes("|");
  }

  function checkInput(orderId, bytes) {
    if (!validOrderId(orderId)) throw coded("bad_input");
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw coded("bad_input");
    if (bytes.length > LIMITS.maxFileBytes) throw coded("too_large");
  }

  function aadFor(orderId, id) {
    return `${AAD_PREFIX}|${orderId}|${id}`;
  }

  function newId() {
    const b = root.crypto.getRandomValues(new Uint8Array(16));
    return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  }

  // قانون سقف‌ها به‌صورت تابع خالص است تا هم در حالت IndexedDB و هم در آزمون یکسان بررسی شود
  function checkQuota(rows, orderId, size) {
    let perOrder = 0;
    let total = 0;
    for (const r of rows) {
      total += r.size;
      if (r.orderId === orderId) perOrder += 1;
    }
    if (perOrder >= LIMITS.maxPerOrder) throw coded("too_many");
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
  async function putPhoto(orderId, bytes) {
    ensureAvailable();
    checkInput(orderId, bytes);
    const id = newId();
    const sealed = await ls().sealBytes(bytes, aadFor(orderId, id)); // کلید جدید نمی‌سازد
    const rec = { id, orderId, v: 1, iv: sealed.iv, ct: sealed.ct, size: bytes.length, createdAt: Date.now() };

    if (mode === "memory") {
      checkQuota([...memRows.values()], orderId, bytes.length);
      memRows.set(id, rec);
      return id;
    }
    await runTx("readwrite", (store, setResult, fail) => {
      const rows = [];
      const cur = store.openCursor();
      cur.onsuccess = () => {
        const c = cur.result;
        if (c) { rows.push({ orderId: c.value.orderId, size: c.value.size }); c.continue(); return; }
        try {
          checkQuota(rows, orderId, bytes.length);
          store.put(rec);
          setResult(id);
        } catch (e) { fail(e); }
      };
    });
    return id;
  }

  async function deletePhoto(id) {
    ensureAvailable();
    if (typeof id !== "string" || id.length === 0) throw coded("bad_input");
    if (mode === "memory") return memRows.delete(id);
    return runTx("readwrite", (store, setResult) => {
      const g = store.get(id);
      g.onsuccess = () => {
        if (!g.result) { setResult(false); return; }
        store.delete(id);
        setResult(true);
      };
    });
  }

  // برای حذف دائمی سفارش (بعداً استفاده می‌شود). تعداد عکس‌های حذف‌شده را برمی‌گرداند.
  async function deleteOrderPhotos(orderId) {
    ensureAvailable();
    if (!validOrderId(orderId)) throw coded("bad_input");
    if (mode === "memory") {
      let n = 0;
      for (const [k, r] of [...memRows.entries()]) if (r.orderId === orderId) { memRows.delete(k); n += 1; }
      return n;
    }
    return runTx("readwrite", (store, setResult) => {
      const req = store.index("orderId").getAllKeys(orderId);
      req.onsuccess = () => {
        const keys = req.result || [];
        keys.forEach((k) => store.delete(k));
        setResult(keys.length);
      };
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

  // بایت‌های رمزگشایی‌شده‌ی عکس. اگر AAD یا کلید درست نباشد، خطای decrypt_failed برمی‌گردد و رکورد دست‌نخورده می‌ماند.
  async function getPhoto(id) {
    ensureAvailable();
    if (typeof id !== "string" || id.length === 0) throw coded("bad_input");
    const rec = await readRow(id);
    if (!rec) throw coded("not_found");
    return ls().openBytes(rec, aadFor(rec.orderId, rec.id));
  }

  // فهرست عکس‌های یک سفارش فقط با متادیتا (بدون رمزگشایی)
  async function listPhotos(orderId) {
    ensureAvailable();
    if (!validOrderId(orderId)) throw coded("bad_input");
    let rows;
    if (mode === "memory") {
      rows = [...memRows.values()].filter((r) => r.orderId === orderId);
    } else {
      rows = await runTx("readonly", (store, setResult) => {
        const g = store.index("orderId").getAll(orderId);
        g.onsuccess = () => setResult(g.result || []);
      });
    }
    return rows
      .map((r) => ({ id: r.id, orderId: r.orderId, size: r.size, createdAt: r.createdAt }))
      .sort((a, b) => (a.createdAt - b.createdAt) || (a.id < b.id ? -1 : 1));
  }

  // تعداد و مجموع حجم کل (بدون رمزگشایی) برای نمایش فضای مصرفی
  async function stats() {
    ensureAvailable();
    const rows = mode === "memory"
      ? [...memRows.values()].map((r) => ({ orderId: r.orderId, size: r.size }))
      : await runTx("readonly", (store, setResult) => {
        const out = [];
        const cur = store.openCursor();
        cur.onsuccess = () => {
          const c = cur.result;
          if (c) { out.push({ orderId: c.value.orderId, size: c.value.size }); c.continue(); } else setResult(out);
        };
      });
    return { count: rows.length, totalBytes: rows.reduce((s, r) => s + r.size, 0) };
  }

  // فقط برای آزمون‌ها
  const testing = {
    setMode(m) {
      if (!["idb", "memory", "none"].includes(m)) throw new Error("حالت نامعتبر");
      mode = m;
      memRows = new Map();
    },
    rawRecord(id) { return memRows.get(id) || null; },
    tamper(id, fn) { const r = memRows.get(id); if (r) memRows.set(id, fn({ ...r })); },
    reset() { memRows = new Map(); mode = root.indexedDB ? "idb" : "none"; },
  };

  root.PhotoStore = {
    putPhoto, getPhoto, listPhotos, deletePhoto, deleteOrderPhotos, stats,
    LIMITS, MESSAGES, AAD_PREFIX, checkQuota, aadFor,
    testing,
  };
})(typeof window !== "undefined" ? window : globalThis);
