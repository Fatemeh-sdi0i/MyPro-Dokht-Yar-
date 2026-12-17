/*
 * ذخیره‌سازی رمزنگاری‌شده‌ی حالت محلی (localStorage).
 *
 * - قالب جدید: کلید "dokhtyar.v3" با یک پاکت JSON: {v:3, iv, ct} (base64، AES-GCM).
 * - کلید رمز: AES-GCM غیرقابل استخراج در IndexedDB جداگانه ("dokhtyar-vault"). مواد کلید هرگز خارج از WebCrypto نمی‌رود.
 * - AAD = نام داده ("dokhtyar.local.v3") تا پاکت از جای دیگری قابل استفاده نباشد.
 * - مهاجرت: "dokhtyar.v2" (ساده) فقط بعد از نوشتن و بازخوانی موفق رمزشده‌ی یکسان حذف می‌شود.
 *   اگر نسخه‌ی ساده‌ی دیگری بعد از مهاجرت بماند، دست‌نخورده می‌ماند و هشدار داده می‌شود.
 * - قفل امن: اگر پاکت رمزشده هست ولی کلید نیست یا رمز باز نمی‌شود، هیچ نوشتنی انجام نمی‌شود
 *   (وگرنه داده‌ی قابل بازیابی بی‌صدا بازنویسی می‌شد). فقط با تأیید دوگانه‌ی کاربر، همان پاکت ناخوانا حذف می‌شود.
 * - نوشتن‌ها به ترتیب انجام می‌شوند و هر نوشتن بازخوانی و رمزگشایی می‌شود.
 */
(function (root) {
  const V2_KEY = "dokhtyar.v2";
  const V3_KEY = "dokhtyar.v3";
  const DB_NAME = "dokhtyar-vault";
  const DB_VERSION = 1;
  const KEY_ID = "local";
  const AAD = "dokhtyar.local.v3";
  const BACKUP_KEY = "dokhtyar.backup.v3"; // نسخه‌ی رمزشده‌ی داده‌ی جایگزین‌شده (هیچ‌وقت خودکار حذف نمی‌شود)
  const BACKUP_AAD = "dokhtyar.local.backup";
  const SWAP_KEY = "dokhtyar.swap.v3"; // نسخه‌ی موقت داده‌ی فعلی در جابه‌جایی (فقط برای برگشت)
  const SWAP_AAD = "dokhtyar.local.swap";
  const SNAP_PREFIX = "dokhtyar.premigration.v1."; // نسخه‌ی پیش از مهاجرت هر بار کلید تازه دارد و هرگز حذف یا بازنویسی نمی‌شود
  const SNAP_AAD = "dokhtyar.local.premigration";
  const VAULT_CODES = ["vault_unavailable", "no_vault"];
  const UNREADABLE = ["key_missing", "decrypt_failed", "corrupt"];
  const LOCK_NAME = "dokhtyar-local-write"; // قفل مشترک همه‌ی تب‌ها برای هر نوشتن دائمی
  const GUARD_KEY = "dokhtyar.revGuard.v1"; // نگهبان revision: {rev, prevRev, prevHash, stateHash, phase}
  const GUARD_AAD = "dokhtyar.local.revGuard";

  const te = new TextEncoder();
  const td = new TextDecoder();
  const subtle = () => (root.crypto && root.crypto.subtle) || null;

  let storage = null;
  let target = null;
  let seedFn = null;
  let onError = () => {};
  let keyCache = null;
  let memoryKeyRecord = null; // جایگزین وقتی IndexedDB نیست (آزمون‌ها و محیط‌های بدون IndexedDB)
  let failVault = false; // فقط آزمون: شبیه‌سازی خطای IndexedDB
  // idb: IndexedDB واقعی؛ none: مرورگر بدون IndexedDB (حالت فقط‌نشست)؛ memory: فقط آزمون‌های Node
  const DEFAULT_VAULT_MODE = root.indexedDB ? "idb" : (typeof window === "undefined" ? "memory" : "none");
  let vaultMode = DEFAULT_VAULT_MODE;
  let busyOps = 0; // عملیات بازیابی در صف؛ تا پایان آن نوشتن معمولی پذیرفته نمی‌شود
  // وضعیت نوشتن برای نشانگر «در حال ذخیره / ذخیره شد». «ذخیره شد» فقط بعد از بازخوانی موفق ثبت می‌شود.
  let listeners = new Set();
  let lastSavedAt = null;
  let lastError = null;
  let chain = Promise.resolve();
  let pending = 0; // نوشتن‌هایی که هنوز به localStorage نرسیده‌اند
  let generation = 0; // هر بارگذاری مجدد نسل تازه می‌سازد؛ نوشتن‌های صفِ نسل قبل دیگر انجام نمی‌شوند
  let status = freshStatus();
  let knownRev = null; // آخرین revision که این تب دیده یا نوشته است؛ null یعنی هنوز خوانده نشده
  let conflict = false; // تب متعارض: تا بارگذاری مجدد تأییدشده، هیچ نوشتن دائمی ندارد
  let locksOverride = undefined; // فقط آزمون: undefined = navigator.locks واقعی، null = بدون Web Locks

  function freshStatus() {
    return {
      ready: false, locked: false, reason: null, staleLegacy: false, legacyCorrupt: false, migrationPending: false,
      persistent: true, sessionOnly: false, legacyKept: false, sessionDirty: false,
    };
  }

  function lockError(code) {
    const e = new Error("داده‌ی محلی قابل خواندن نیست");
    e.code = code;
    return e;
  }

  /* ---------- base64 ---------- */
  function toB64(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function fromB64(text) {
    const bin = atob(text);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }

  /* ---------- کلید ---------- */
  // خطای باز شدن IndexedDB «کلید گم شده» نیست: کلید ممکن است سالم باشد. پس خطا را گزارش می‌کنیم
  // و هرگز آن را به‌عنوان نبود کلید تفسیر نمی‌کنیم (وگرنه دکمه‌ی حذف داده‌ی سالم دیده می‌شد).
  function openVaultDb() {
    return new Promise((resolve, reject) => {
      if (failVault) return reject(lockError("vault_unavailable"));
      if (vaultMode === "none") return reject(lockError("no_vault"));
      if (vaultMode === "memory") return resolve(null);
      if (!root.indexedDB) return reject(lockError("vault_unavailable"));
      let req;
      try { req = root.indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { return reject(lockError("vault_unavailable")); }
      let blocked = false;
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("keys")) db.createObjectStore("keys", { keyPath: "id" });
      };
      req.onsuccess = () => {
        if (blocked) { req.result.close(); return; } // پاسخ دیرهنگام: اتصال باز نمی‌ماند
        resolve(req.result);
      };
      req.onerror = () => reject(lockError("vault_unavailable"));
      req.onblocked = () => { blocked = true; reject(lockError("vault_unavailable")); };
    });
  }

  async function readKeyRecord() {
    const db = await openVaultDb();
    if (!db) return memoryKeyRecord;
    return new Promise((resolve, reject) => {
      const req = db.transaction("keys", "readonly").objectStore("keys").get(KEY_ID);
      req.onsuccess = () => { db.close(); resolve(req.result || null); };
      req.onerror = () => { db.close(); reject(req.error); };
    });
  }

  // ساخت کلید فقط در یک تراکنش با بررسی وجود قبلی، تا دو زبانه دو کلید متفاوت نسازند
  async function putKeyIfAbsent(key) {
    const db = await openVaultDb();
    if (!db) {
      if (!memoryKeyRecord) memoryKeyRecord = { id: KEY_ID, key, createdAt: Date.now() };
      return memoryKeyRecord.key;
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction("keys", "readwrite");
      const s = tx.objectStore("keys");
      let existing = null;
      const g = s.get(KEY_ID);
      g.onsuccess = () => {
        // put ممکن است خطای همگام بدهد (مثلاً مرورگری که کلید غیرقابل استخراج را نمی‌تواند ذخیره کند)؛
        // باید به‌صورت خطای قابل‌گزارش به Promise برسد، وگرنه نوشتن برای همیشه معلق می‌ماند
        try {
          existing = g.result || null;
          if (!existing) s.put({ id: KEY_ID, key, createdAt: Date.now() });
        } catch (err) {
          try { tx.abort(); } catch (e) { /* تراکنش پیش‌تر بسته شده */ }
          db.close();
          reject(err);
        }
      };
      tx.oncomplete = () => { db.close(); resolve(existing ? existing.key : key); };
      tx.onerror = () => { db.close(); reject(tx.error); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    });
  }

  // allowCreate فقط وقتی true است که هیچ پاکت رمزشده‌ای وجود ندارد
  async function getKey(allowCreate) {
    if (keyCache) return keyCache;
    const rec = await readKeyRecord();
    if (rec && rec.key) { keyCache = rec.key; return keyCache; }
    if (!allowCreate) throw lockError("key_missing");
    if (!subtle()) throw lockError("no_webcrypto");
    const fresh = await subtle().generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    keyCache = await putKeyIfAbsent(fresh);
    return keyCache;
  }

  /* ---------- رمز ---------- */
  async function seal(text, aad = AAD, allowCreate = storage.getItem(V3_KEY) === null) {
    const key = await getKey(allowCreate);
    const iv = root.crypto.getRandomValues(new Uint8Array(12));
    const ct = await subtle().encrypt({ name: "AES-GCM", iv, additionalData: te.encode(aad) }, key, te.encode(text));
    return JSON.stringify({ v: 3, iv: toB64(iv), ct: toB64(new Uint8Array(ct)) });
  }

  async function open(envText, aad = AAD) {
    let env;
    try { env = JSON.parse(envText); } catch (e) { throw lockError("corrupt"); }
    if (!env || env.v !== 3 || typeof env.iv !== "string" || typeof env.ct !== "string") throw lockError("corrupt");
    const key = await getKey(false);
    let pt;
    try {
      pt = await subtle().decrypt({ name: "AES-GCM", iv: fromB64(env.iv), additionalData: te.encode(aad) }, key, fromB64(env.ct));
    } catch (e) {
      throw lockError("decrypt_failed");
    }
    return td.decode(pt);
  }

  /* ---------- رمز داده‌ی باینری (مثلاً عکس) با همان کلید Vault ---------- */
  // کلید جدید نمی‌سازد (allowCreate=false): اگر کلیدی نباشد خطای key_missing برمی‌گردد.
  // هر فراخوانی IV تازه‌ی تصادفی دارد. AAD باید توسط فراخواننده داده شود تا پاکت به جای دیگری منتقل نشود.
  async function sealBytes(bytes, aad) {
    if (typeof aad !== "string" || aad.length === 0) throw new Error("AAD نامعتبر است");
    const key = await getKey(false);
    const iv = root.crypto.getRandomValues(new Uint8Array(12));
    const ct = await subtle().encrypt({ name: "AES-GCM", iv, additionalData: te.encode(aad) }, key, bytes);
    return { v: 1, iv, ct: new Uint8Array(ct) };
  }

  async function openBytes(rec, aad) {
    if (typeof aad !== "string" || aad.length === 0) throw new Error("AAD نامعتبر است");
    if (!rec || rec.v !== 1 || !(rec.iv instanceof Uint8Array) || !(rec.ct instanceof Uint8Array)) throw lockError("corrupt");
    const key = await getKey(false);
    let pt;
    try {
      pt = await subtle().decrypt({ name: "AES-GCM", iv: rec.iv, additionalData: te.encode(aad) }, key, rec.ct);
    } catch (e) {
      throw lockError("decrypt_failed");
    }
    return new Uint8Array(pt);
  }

  /* ---------- شکل داده ---------- */
  function tryParse(text) {
    try { return JSON.parse(text); } catch (e) { return null; }
  }

  // همان فیلدهایی که قبلاً loadState می‌پذیرفت؛ داده‌ی ناقص با نمونه کامل می‌شود
  function sanitize(parsed) {
    const seed = seedFn();
    const p = parsed && typeof parsed === "object" ? parsed : {};
    return {
      orders: Array.isArray(p.orders) ? p.orders : seed.orders,
      customers: Array.isArray(p.customers) ? p.customers : seed.customers,
      staff: Array.isArray(p.staff) ? p.staff : seed.staff,
      transactions: Array.isArray(p.transactions) ? p.transactions : seed.transactions,
      settings: { ...seed.settings, ...(p.settings || {}) },
    };
  }

  function apply(clean) {
    if (target) Object.assign(target, clean);
  }

  function lock(reason) {
    status = { ...freshStatus(), ready: false, locked: true, reason };
    return status;
  }

  /* ---------- راه‌اندازی ---------- */
  /**
   * opts: {storage, target (شیء state که پر می‌شود؛ null یعنی فقط مهاجرت), seed (تابع نمونه), onError}
   * نتیجه: وضعیت. تا وقتی ready نشده، نوشتنی انجام نمی‌شود.
   * بدون Web Locks: فقط خواندن و حالت فقط‌نشست؛ هیچ نوشتن دائمی انجام نمی‌شود (fail-closed).
   */
  // booting: بازیابی‌های راه‌اندازی (مثلاً عکس‌ها) در حال اجرا هستند. در این مدت isReady() false است،
  // پس هیچ نوشتن عمومی پذیرفته نمی‌شود؛ بازیابی خودش از runExclusive استفاده می‌کند (فقط status.ready لازم است).
  let booting = false;

  async function init(opts) {
    storage = opts.storage;
    target = opts.target || null;
    seedFn = opts.seed;
    onError = opts.onError || (() => {});
    // از همین لحظه تا پایان قلاب آماده نیست: initCore پیش از پایان خواندن‌های IDB (نگهبان، رمزگشایی)
    // status.ready را true می‌کند، پس نباید اجازه داد isReady() در آن فاصله true شود
    booting = typeof opts.beforeReady === "function";
    let st;
    try {
      st = await initCore();
    } catch (err) {
      booting = false;
      throw err;
    }
    if (typeof opts.beforeReady === "function" && st.ready && !st.locked) {
      try {
        await opts.beforeReady();
      } catch (err) {
        onError(err);
      } finally {
        booting = false;
      }
    } else {
      booting = false;
    }
    return status;
  }

  async function initCore() {
    keyCache = null;
    status = freshStatus();
    knownRev = null;
    conflict = false;
    if (vaultMode === "none") return initSessionOnly();
    if (!locksApi()) return initNoLocks();
    try {
      return await underLock(() => initLocked());
    } catch (err) {
      return lock((err && err.code) || "decrypt_failed");
    }
  }

  async function initLocked() {
    const v3 = storage.getItem(V3_KEY);
    const v2 = storage.getItem(V2_KEY);

    if (v3 !== null) {
      let clean;
      try {
        const parsed = tryParse(await open(v3));
        if (parsed === null) return lock("corrupt");
        clean = sanitize(parsed);
      } catch (err) {
        return lock(err.code || "decrypt_failed");
      }
      apply(clean);
      status.ready = true;
      try {
        knownRev = await reconcileLocked(); // ناسازگاری نگهبان: خواندن ممکن است، نوشتن نه
      } catch (err) {
        conflict = true;
      }
      if (v2 !== null) {
        const legacy = tryParse(v2);
        if (legacy && JSON.stringify(sanitize(legacy)) === JSON.stringify(clean)) {
          storage.removeItem(V2_KEY); // نسخه‌ی ساده‌ی قبلی همان داده است
        } else {
          status.staleLegacy = true; // نسخه‌ی ساده‌ی دیگری مانده؛ دست‌نخورده می‌ماند
        }
      }
      return status;
    }

    if (v2 !== null) {
      const legacy = tryParse(v2);
      knownRev = 0;
      if (!legacy) {
        // ساده و خراب: دست‌نخورده می‌ماند؛ نوشتن‌ها فقط در قالب جدید انجام می‌شود
        apply(seedFn());
        status.ready = true;
        status.legacyCorrupt = true;
        return status;
      }
      const clean = sanitize(legacy);
      apply(clean);
      status.ready = true;
      try {
        await getKey(true); // کلید پیش از نخستین نوشتن ساخته می‌شود (مثل مسیر نصب تازه)؛ اگر نشد، v2 دست‌نخورده می‌ماند
        await commitLocked(clean); // نخستین نوشتن رمزشده: revision ۱ با نگهبان؛ بازخوانی داخل commit انجام می‌شود
        storage.removeItem(V2_KEY);
      } catch (err) {
        status.migrationPending = true;
      }
      return status;
    }

    apply(seedFn());
    knownRev = 0;
    // کلید را پیش از اولین نوشتن می‌سازیم تا پنجره‌ی ناامن کوتاه بماند (ساخت کلید از IndexedDB کندتر است)
    try {
      await getKey(true);
    } catch (err) {
      // مرورگر کلید را نگه نمی‌دارد: حالت فقط‌نشست با هشدار، به‌جای خطای تکراری در هر نوشتن.
      keyCache = null;
      // نام و پیام خطای واقعی مرورگر برای تشخیص نگه‌داشته می‌شود؛ رفتار (فقط‌نشست) تغییری نمی‌کند
      const keyError = { name: err && err.name || null, message: err && err.message || null, code: err && err.code || null };
      status = { ...status, persistent: false, sessionOnly: true, reason: "key_unpersistable", keyError };
    }
    status.ready = true; // آمادگی پس از ساخت کلید: isReady() یعنی کلید هست یا حالت فقط‌نشست مشخص است
    return status;
  }

  // بدون Web Locks: فقط خواندن. هیچ کلیدی ساخته و هیچ چیزی نوشته نمی‌شود.
  async function initNoLocks() {
    const v3 = storage.getItem(V3_KEY);
    if (v3 !== null) {
      try {
        const parsed = tryParse(await open(v3));
        if (parsed === null) return lock("corrupt");
        apply(sanitize(parsed));
      } catch (err) {
        return lock(err.code || "decrypt_failed");
      }
    } else {
      const v2 = storage.getItem(V2_KEY);
      const legacy = v2 !== null ? tryParse(v2) : null;
      apply(legacy ? sanitize(legacy) : seedFn());
    }
    status = { ...freshStatus(), ready: true, persistent: false, sessionOnly: true, reason: "no_locks", legacyKept: storage.getItem(V2_KEY) !== null };
    return status;
  }

  function isReady() { return status.ready && !status.locked && !booting; }
  function getStatus() { return { ...status, conflict, booting }; }

  /* ---------- یادآور پشتیبان ----------
     فقط زمان آخرین پشتیبان در کلید جدا نگه داشته می‌شود؛ هیچ محتوای داده، کلید یا نام مشتری در آن نیست.
     پاک‌شدن یا خرابی این کلید فقط یادآور را بازنشانی می‌کند و به داده آسیبی نمی‌زند. */
  const META_KEY = "dokhtyar.meta.v1";
  const BACKUP_REMINDER_DAYS = 7;
  const DAY_MS = 24 * 60 * 60 * 1000;

  function readMeta() {
    try {
      const raw = storage ? storage.getItem(META_KEY) : null;
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (err) {
      return {};
    }
  }

  // بعد از دانلود موفق پشتیبان صدا زده می‌شود. خطا برنامه را متوقف نمی‌کند. نتیجه: Promise<boolean>
  function markBackupDone(now = Date.now()) {
    if (!storage) return Promise.resolve(false);
    return runWrite(async () => {
      storage.setItem(META_KEY, JSON.stringify({ lastBackupAt: now }));
      return true;
    }).catch(() => false);
  }

  function backupReminderState(now = Date.now()) {
    const at = readMeta().lastBackupAt;
    const valid = typeof at === "number" && Number.isFinite(at) && at > 0 && at <= now + DAY_MS;
    if (!valid) return { lastBackupAt: null, daysSince: null, due: true, thresholdDays: BACKUP_REMINDER_DAYS };
    const daysSince = Math.max(0, Math.floor((now - at) / DAY_MS));
    return { lastBackupAt: at, daysSince, due: daysSince >= BACKUP_REMINDER_DAYS, thresholdDays: BACKUP_REMINDER_DAYS };
  }
  /* ---------- ماندگاری داده (navigator.storage.persist) ----------
     درخواست ماندگاری فقط از مرورگر اجازه می‌گیرد؛ داده یا کلید را تغییر نمی‌دهد.
     نتیجه همیشه یکی از سه حالت است و هیچ‌وقت خطا به برنامه منتقل نمی‌شود. */
  let persistInfo = { checked: false, supported: false, persisted: false };

  async function requestPersistence() {
    const sm = root.navigator && root.navigator.storage;
    if (!sm || typeof sm.persist !== "function") {
      persistInfo = { checked: true, supported: false, persisted: false };
      return { ...persistInfo };
    }
    try {
      const already = typeof sm.persisted === "function" ? await sm.persisted() : false;
      const persisted = already === true ? true : (await sm.persist()) === true;
      persistInfo = { checked: true, supported: true, persisted };
    } catch (err) {
      // خطای مرورگر نباید برنامه را متوقف کند؛ فقط وضعیت «اجازه داده نشد» ثبت می‌شود
      persistInfo = { checked: true, supported: true, persisted: false };
    }
    return { ...persistInfo };
  }

  function getPersistence() { return { ...persistInfo }; }

  /* ---------- قفل و نوشتن ----------
     هر نوشتن دائمی حالت از یک مسیر می‌گذرد: صف داخل تب، سپس قفل Web Locks «dokhtyar-local-write» بین همه‌ی تب‌ها،
     بررسی revision (CAS)، و پروتکل نگهبان: W1 نوشتن نگهبان در حالت pending ← W2 نوشتن حالت ← W3 نهایی‌کردن نگهبان.
     نقطه‌ی commit: W2. اگر پس از W2 نگهبان نهایی نشود، reconcile بعدی با تطابق hash آن را نهایی می‌کند. */
  function locksApi() {
    if (locksOverride !== undefined) return locksOverride;
    const l = root.navigator && root.navigator.locks;
    return l && typeof l.request === "function" ? l : null;
  }

  function underLock(job) {
    const l = locksApi();
    if (!l) return Promise.reject(lockError("no_locks"));
    return l.request(LOCK_NAME, () => job());
  }

  function runWrite(job) {
    const myGen = generation;
    const run = chain.then(() => {
      if (myGen !== generation) throw lockError("stale_generation");
      return underLock(job);
    });
    chain = run.catch(() => {});
    return run;
  }

  function conflictError() {
    const e = new Error("این صفحه قدیمی است؛ داده‌ی جدیدی در تب دیگری ثبت شده. صفحه را تازه کنید.");
    e.code = "conflict";
    return e;
  }

  function invariantError(reason) {
    const e = new Error("ساختار داده نامعتبر است (" + reason + ")");
    e.code = "invariant";
    return e;
  }

  // revision فقط از payload خوانده می‌شود؛ هر مقدار غیرعددی یعنی «ندارد»
  function revOf(text) {
    const p = tryParse(text);
    return p && Number.isInteger(p.rev) && p.rev >= 1 ? p.rev : null;
  }

  async function readGuard() {
    const env = storage.getItem(GUARD_KEY);
    if (env === null) return null;
    const rec = tryParse(await open(env, GUARD_AAD));
    const ok = rec && Number.isInteger(rec.rev) && Number.isInteger(rec.prevRev) && rec.rev >= 0 && rec.prevRev >= 0
      && typeof rec.stateHash === "string" && (rec.prevHash === null || typeof rec.prevHash === "string")
      && (rec.phase === "pending" || rec.phase === "final");
    if (!ok) throw lockError("corrupt");
    return rec;
  }

  async function writeGuard(rec) {
    const text = JSON.stringify(rec);
    storage.setItem(GUARD_KEY, await seal(text, GUARD_AAD, false));
    const back = await readGuard();
    if (JSON.stringify(back) !== text) throw new Error("بازخوانی نگهبان revision تأیید نشد");
  }

  async function storedState() {
    const env = storage.getItem(V3_KEY);
    if (env === null) return { text: null, rev: 0 };
    const text = await open(env);
    return { text, rev: revOf(text) || 0 };
  }

  // بازگردانی نگهبان به حالت نهایی قبلی (یا حذف آن اگر داده‌ی قبلی نبوده)
  async function restorePrevGuard(prevHash, prevRev) {
    if (prevHash === null) { storage.removeItem(GUARD_KEY); return; }
    await writeGuard({ rev: prevRev, prevRev, prevHash, stateHash: prevHash, phase: "final" });
  }

  // بررسی سازگاری نگهبان و حالت ذخیره‌شده؛ در صورت pending بودن، یا نهایی‌کردن (اگر حالت نوشته شده) یا برگرداندن (اگر نشده).
  // خروجی: revision معتبر. هر ناسازگاری خطای conflict است و هیچ‌چیز نوشته نمی‌شود.
  async function reconcileLocked() {
    const guard = await readGuard();
    const s = await storedState();
    const h = s.text === null ? null : await digestText(s.text);
    if (guard === null) {
      if (s.rev !== 0) throw conflictError(); // revision بدون نگهبان: تعارض (A9)
      return 0;
    }
    if (guard.phase === "final") {
      if (s.text !== null && s.rev === guard.rev && h === guard.stateHash) return guard.rev;
      throw conflictError();
    }
    if (s.text !== null && s.rev === guard.rev && h === guard.stateHash) {
      await writeGuard({ rev: guard.rev, prevRev: guard.prevRev, prevHash: guard.prevHash, stateHash: guard.stateHash, phase: "final" });
      return guard.rev;
    }
    const prevMatches = (s.text === null && guard.prevHash === null) || (s.text !== null && h === guard.prevHash);
    if (prevMatches) {
      await restorePrevGuard(guard.prevHash, guard.prevRev);
      return guard.prevRev;
    }
    throw conflictError();
  }

  // ساختار سفارش‌ها: هر سفارش با orderUid فقط با همان uid می‌ماند و uid تکراری پذیرفته نیست.
  // بازگردانی/جابه‌جایی (allowRemoval) می‌تواند سفارش‌های دارای uid را از state حذف کند.
  function assertOrderIdentity(curText, obj, allowRemoval) {
    const next = Array.isArray(obj.orders) ? obj.orders : [];
    for (const o of next) {
      if (o && o.orderUid !== undefined && !(typeof o.orderUid === "string" && UID_RE.test(o.orderUid))) throw invariantError("uid_invalid");
    }
    const nextUids = next.filter((o) => o && typeof o.orderUid === "string").map((o) => o.orderUid);
    if (new Set(nextUids).size !== nextUids.length) throw invariantError("uid_duplicate");
    if (allowRemoval) return;
    const prev = tryParse(curText);
    const prevList = prev && Array.isArray(prev.orders) ? prev.orders : [];
    for (const o of prevList) {
      if (o && typeof o.orderUid === "string" && !nextUids.includes(o.orderUid)) throw invariantError("uid_removed");
    }
  }

  // تنها مسیر نوشتن حالت دائمی. فقط داخل runWrite صدا زده می‌شود.
  async function commitLocked(obj, opts = {}) {
    if (conflict) throw conflictError();
    let rev;
    try {
      rev = await reconcileLocked();
    } catch (err) {
      conflict = true;
      throw err;
    }
    if (knownRev !== rev) { conflict = true; throw conflictError(); }
    const cur = await storedState();
    assertOrderIdentity(cur.text, obj, Boolean(opts.allowUidRemoval)); // uid معتبر و یکتا حتی در نخستین نوشتن
    const next = rev + 1;
    const text = JSON.stringify({ ...obj, rev: next });
    await protocolWrite(text, cur.text, rev, next);
    knownRev = next;
    return next;
  }

  async function protocolWrite(text, prevText, prevRev, next) {
    const prevEnv = storage.getItem(V3_KEY); // بایت‌به‌بایت برای برگشت دقیق
    const H = await digestText(text);
    const prevHash = prevText === null ? null : await digestText(prevText);
    await writeGuard({ rev: next, prevRev, prevHash, stateHash: H, phase: "pending" }); // W1
    try {
      storage.setItem(V3_KEY, await seal(text)); // W2
      if ((await open(storage.getItem(V3_KEY))) !== text) throw new Error("بازخوانی پس از نوشتن تأیید نشد");
    } catch (err) {
      // تطابق دقیق متن نوشته‌شده، و فقط همان، نوشتن را موفق می‌کند؛ در غیر این صورت حالت قبلی بایت‌به‌بایت برمی‌گردد
      let adopted = false;
      try {
        const env = storage.getItem(V3_KEY);
        adopted = env !== null && (await open(env)) === text;
      } catch (e) { adopted = false; }
      if (!adopted) {
        try {
          if (storage.getItem(V3_KEY) !== prevEnv) {
            if (prevEnv === null) storage.removeItem(V3_KEY);
            else storage.setItem(V3_KEY, prevEnv);
          }
          await restorePrevGuard(prevHash, prevRev);
        } catch (rbErr) {
          // برگشت ممکن نشد: این تب دیگر نباید بنویسد؛ reconcile بعد از بارگذاری مجدد وضعیت را معلوم می‌کند
          conflict = true;
          throw conflictError();
        }
        throw err;
      }
    }
    try {
      await writeGuard({ rev: next, prevRev, prevHash, stateHash: H, phase: "final" }); // W3
    } catch (err) {
      // حالت نوشته شده است؛ نگهبان pending می‌ماند و reconcile بعدی آن را نهایی می‌کند
    }
  }

  function writable() {
    return isReady() && busyOps === 0 && !conflict && status.persistent;
  }

  // نوشتن غیرهمزمان با نتیجه‌ی واقعی: true فقط وقتی داده با بازخوانی تأیید شده است
  function saveAsync(state) {
    if (!isReady() || busyOps > 0) return Promise.resolve(false);
    if (!status.persistent) { status.sessionDirty = true; emit(); return Promise.resolve(true); } // حالت فقط‌نشست
    if (conflict) { lastError = conflictError().message; emit(); return Promise.resolve(false); }
    const text = JSON.stringify(state);
    const myGen = generation;
    pending += 1;
    emit();
    // همه‌ی به‌روزرسانی‌های وضعیت داخل همین کار انجام می‌شود، تا flush() پس از resolve شدن همه‌چیز را ببیند
    let ran = false;
    return runWrite(async () => {
      ran = true;
      try {
        if (myGen !== generation) return false;
        await commitLocked(JSON.parse(text));
        if (myGen === generation) { lastError = null; lastSavedAt = Date.now(); }
        return true;
      } catch (err) {
        if (myGen === generation) lastError = "ذخیره نشد: " + (err && err.message ? err.message : "خطای ناشناخته");
        onError(err);
        return false;
      } finally {
        if (myGen === generation) { pending -= 1; emit(); }
      }
    }).catch((err) => {
      // قفل در دسترس نبود: کار اجرا نشد و شمارنده باید پایین بیاید
      if (!ran) {
        if (myGen === generation) { pending -= 1; lastError = "ذخیره نشد: " + (err && err.message ? err.message : "خطای ناشناخته"); emit(); }
      }
      return false;
    });
  }

  // سازگاری با فراخوانی‌های قبلی: true یعنی نوشتن پذیرفته شد (نتیجه‌ی واقعی از saveAsync/flush)
  function save(state) {
    if (!isReady()) return false;
    if (busyOps > 0) return false;
    if (!status.persistent) { status.sessionDirty = true; return true; }
    if (conflict) return false;
    saveAsync(state);
    return true;
  }

  // برای مسیرهایی که تا تأیید نوشتن داده‌ی جدید نباید در صفحه بماند (مثلاً ثبت سفارش با عکس)
  function saveConfirmed(state) {
    if (!isReady() || busyOps > 0 || !status.persistent || conflict) return Promise.resolve(false);
    return saveAsync(state);
  }

  // نشانه‌ی کوچک غیررمزی (مثل نشانه‌ی مهاجرت): زیر همان قفل و با بازخوانی
  function setAuxMarker(key, text) {
    if (typeof key !== "string" || key.indexOf("dokhtyar.") !== 0) return Promise.resolve(false);
    return runWrite(async () => {
      storage.setItem(key, String(text));
      return storage.getItem(key) === String(text);
    }).catch(() => false);
  }

  // فهرست نسخه‌های پیش از مهاجرت (بدون رمزگشایی). کلیدها با زمان ساخت مرتب‌اند.
  function listSnapshots() {
    const out = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (typeof key === "string" && key.indexOf(SNAP_PREFIX) === 0) out.push(key);
    }
    return out.sort().map((key) => ({ key, when: snapshotTime(key) }));
  }
  function snapshotTime(key) {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/.exec(key.slice(SNAP_PREFIX.length));
    return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z` : null;
  }
  // تعداد مشتری و سفارش یک نسخه؛ فقط خواندن است. اگر نسخه قابل خواندن نباشد خطا می‌دهد.
  async function snapshotSummary(key) {
    if (typeof key !== "string" || key.indexOf(SNAP_PREFIX) !== 0) throw new Error("این نسخه‌ی پیش از مهاجرت نیست");
    const env = storage.getItem(key);
    if (env === null) throw new Error("این نسخه پیدا نشد");
    let text;
    try { text = await open(env, SNAP_AAD); } catch (err) { throw new Error("این نسخه قابل رمزگشایی نیست"); }
    const parsed = tryParse(text);
    if (!parsed || typeof parsed !== "object") throw new Error("این نسخه خراب است");
    const c = count(sanitize(parsed));
    return { customers: c.customers, orders: c.orders, staff: c.staff, transactions: c.transactions };
  }

  // تعداد نوشتن‌های در انتظار؛ برای هشدار خروج از صفحه
  function pendingCount() { return pending; }

  function writeStatus() {
    const state = conflict ? "error" : !status.persistent ? "session"
      : busyOps > 0 ? "busy"
      : pending > 0 ? "saving"
      : lastError ? "error"
      : lastSavedAt ? "saved" : "idle";
    return { state, pending, lastSavedAt, error: lastError };
  }
  function emit() {
    const snapshot = writeStatus();
    for (const fn of [...listeners]) {
      try { fn(snapshot); } catch (err) { /* یک شنونده‌ی خراب نوشتن را متوقف نمی‌کند */ }
    }
  }
  // فوراً وضعیت فعلی را می‌دهد و بعد از هر تغییر دوباره؛ تابع لغو اشتراک برمی‌گرداند
  function subscribe(fn) {
    listeners.add(fn);
    fn(writeStatus());
    return () => listeners.delete(fn);
  }
  /* ---------- حالت فقط‌نشست (بدون IndexedDB) ---------- */
  // بدون IndexedDB کلید پایدار وجود ندارد، پس هیچ پاکتی نوشته نمی‌شود و داده فقط تا بستن صفحه می‌ماند.
  // نسخه‌ی ساده‌ی قدیمی (v2) فقط خوانده می‌شود و دست‌نخورده می‌ماند.
  function initSessionOnly() {
    if (storage.getItem(V3_KEY) !== null) return lock("no_vault"); // پاکت رمزشده هست ولی بدون IndexedDB باز نمی‌شود
    const v2 = storage.getItem(V2_KEY);
    const legacy = v2 !== null ? tryParse(v2) : null;
    apply(legacy ? sanitize(legacy) : seedFn());
    status = { ...freshStatus(), ready: true, persistent: false, sessionOnly: true, legacyKept: v2 !== null };
    return status;
  }

  /* ---------- بازیابی داده‌ی نسخه‌ی قدیمی ---------- */
  const count = (s) => ({
    customers: s.customers.length, orders: s.orders.length, staff: s.staff.length, transactions: s.transactions.length,
  });

  // عملیات بازیابی/جابه‌جایی/حذف: زیر قفل، و تا پایان آن نوشتن معمولی پذیرفته نمی‌شود
  function enqueue(fn) {
    busyOps += 1;
    emit();
    return runWrite(fn).finally(() => { busyOps -= 1; emit(); });
  }

  // برای نمایش در پنل بازیابی: داده‌ی فعلی و داده‌ی نسخه‌ی قدیمی، هر دو با شمارش
  function recoveryInfo() {
    if (!status.ready || status.locked || booting || !status.persistent || !target) return null;
    const v2 = storage.getItem(V2_KEY);
    const backupExists = storage.getItem(BACKUP_KEY) !== null;
    if (v2 === null && !backupExists) return null;
    const legacy = v2 !== null ? tryParse(v2) : null;
    return {
      legacyPresent: v2 !== null,
      legacyCorrupt: v2 !== null && !legacy,
      legacyCounts: legacy ? count(sanitize(legacy)) : null,
      currentCounts: count(target),
      backupExists,
    };
  }

  // داده‌ی نسخه‌ی قدیمی را جایگزین داده‌ی فعلی می‌کند، اما اول داده‌ی فعلی را رمزشده در پشتیبان نگه می‌دارد.
  // هیچ داده‌ای حذف نمی‌شود؛ اگر هر مرحله تأیید نشود، همه‌چیز به حالت قبل برمی‌گردد.
  /**
   * جایگزینی داده‌ی فعلی با clean. ترتیب: داده‌ی فعلی رمزشده در پشتیبان ← نوشتن داده‌ی جدید ← بازخوانی هر دو.
   * هر شکست: v3 به مقدار قبلی برمی‌گردد و پشتیبان فقط وقتی حذف می‌شود که برگشت v3 موفق بوده است.
   * اگر برگشت هم شکست بخورد، پشتیبان (داده‌ی فعلی) نگه داشته می‌شود و پیام صریح است.
   * فراخواننده باید پیش از این بررسی کند که پشتیبان قبلی نیست و وضعیت persistent و آماده است.
   */
  async function replaceWithBackup(clean) {
    const v3Before = storage.getItem(V3_KEY);
    const currentText = v3Before === null ? null : await open(v3Before);
    // پشتیبان قبلی (اگر بود) در هر حال حفظ می‌شود: هرگز حذف نمی‌شود، فقط در صورت شکست به مقدار قبل برمی‌گردد
    const backupBefore = storage.getItem(BACKUP_KEY);
    let backupWritten = false;
    try {
      if (currentText !== null) {
        backupWritten = true; // پیش از نوشتن ثبت می‌شود تا حتی نوشتن نیمه‌کاره هم برگردانده شود
        storage.setItem(BACKUP_KEY, await seal(currentText, BACKUP_AAD, false));
        if ((await open(storage.getItem(BACKUP_KEY), BACKUP_AAD)) !== currentText) throw new Error("بازخوانی پشتیبان تأیید نشد");
      }
      // داده‌ی بازگردانی‌شده revision تازه می‌گیرد؛ revision خود پشتیبان هرگز جایگزین نمی‌شود
      await commitLocked(clean, { allowUidRemoval: true });
    } catch (err) {
      try {
        if (backupWritten) {
          if (backupBefore === null) storage.removeItem(BACKUP_KEY);
          else storage.setItem(BACKUP_KEY, backupBefore);
        }
      } catch (rbErr) {
        throw new Error("بازیابی انجام نشد و برگشت کامل نشد؛ داده‌ی فعلی در پشتیبان نگه داشته شده است و نباید حذف شود (" + err.message + ")");
      }
      throw new Error("بازیابی انجام نشد و داده‌ی فعلی دست‌نخورده است (" + err.message + ")");
    }
  }

  // دلیل مسدود بودن بازگردانی (فقط وضعیت کلی برنامه؛ وضعیت پشتیبان داخلی در restoreGate بررسی می‌شود) یا null
  function restoreBlockedReason() {
    if (!status.ready || status.locked || booting) return "پایگاه داده‌ی محلی آماده نیست؛ بازگردانی انجام نمی‌شود.";
    if (!status.persistent) return "در این حالت داده ذخیره‌ی دائمی ندارد؛ بازگردانی انجام نمی‌شود.";
    return null;
  }

  /* ---------- وضعیت پشتیبان داخلی (تنبل، فقط‌خواندنی) ----------
     S0 بدون BACKUP | S1 V3 و BACKUP معتبر و یکسان | S2 معتبر و متفاوت | S3 فقط BACKUP
     S4 BACKUP خراب با V3 سالم | S5 خطای موقت یا نامشخص | S6 V3 خراب.
     هرگز چیزی نمی‌نویسد، هیچ کلیدی نمی‌سازد و هنگام راه‌اندازی اجرا نمی‌شود؛ فقط هنگام بازگردانی یا درخواست کاربر. */
  const TEMP_CODES = ["vault_unavailable", "no_vault"];

  async function openQuiet(env, aad) {
    try { return { text: await open(env, aad) }; } catch (err) { return { code: (err && err.code) || "unknown" }; }
  }

  let failProcessingForTest = false; // فقط آزمون: شبیه‌سازی خطای پردازش داده

  function countsOfText(text) {
    if (failProcessingForTest) throw new Error("پردازش داده شکست خورد (آزمون)");
    const parsed = tryParse(text);
    return parsed ? count(sanitize(parsed)) : null;
  }

  // هر خطای غیرمنتظره (storage، پردازش داده، ...) به S5 تبدیل می‌شود: بدون نوشتن، بدون قفل، بدون خروج خطا
  async function backupState() {
    try {
      return await classifyBackup();
    } catch (err) {
      return { state: "S5" };
    }
  }

  async function classifyBackup() {
    const bak = storage.getItem(BACKUP_KEY);
    if (bak === null) return { state: "S0" };
    const v3 = storage.getItem(V3_KEY);
    const bakRes = await openQuiet(bak, BACKUP_AAD);
    const bakDefinite = bakRes.text === undefined && UNREADABLE.includes(bakRes.code);
    const bakCounts = bakRes.text !== undefined ? countsOfText(bakRes.text) : null;
    if (v3 === null) {
      if (bakRes.text !== undefined) return { state: "S3", readable: true, bakCounts };
      return bakDefinite ? { state: "S3", readable: false } : { state: "S5" };
    }
    const v3Res = await openQuiet(v3, AAD);
    if (v3Res.text === undefined) {
      return UNREADABLE.includes(v3Res.code) ? { state: "S6" } : { state: "S5" };
    }
    if (tryParse(v3Res.text) === null) return { state: "S6" }; // همان مسیر قفل init: ساختار خراب
    if (bakRes.text === undefined) return { state: bakDefinite ? "S4" : "S5" };
    const v3Counts = countsOfText(v3Res.text);
    // مقایسه‌ی داده بدون revision: revision متن V3 با هر نوشتن عوض می‌شود و پشتیبان revision قدیمی خود را نگه می‌دارد
    return { state: sameDataText(bakRes.text, v3Res.text) ? "S1" : "S2", v3Counts, bakCounts };
  }

  function sameDataText(a, b) {
    if (a === b) return true;
    const pa = tryParse(a);
    const pb = tryParse(b);
    if (pa === null || pb === null) return false;
    delete pa.rev;
    delete pb.rev;
    return JSON.stringify(pa) === JSON.stringify(pb);
  }

  const GATE_TEXT = {
    S2: "یک پشتیبان محافظت‌شده از قبل در این مرورگر هست و حذف نمی‌شود، پس بازگردانی دوم انجام نمی‌شود. برای آزاد کردن آن، از بخش «پشتیبان داخلی» یک فایل نگهداری رمزدار بسازید و آن را بررسی کنید.",
    S3: "فقط یک پشتیبان داخلی بدون داده‌ی فعلی مانده است. هیچ‌چیز خودکار تغییر نمی‌کند و از این بخش بازگردانی انجام نمی‌شود.",
    S4: "پشتیبان داخلی قابل‌خواندن نیست و دست‌نخورده مانده است. داده‌ی فعلی سالم است؛ بازگردانی انجام نمی‌شود.",
    S5: "وضعیت پشتیبان داخلی الان قابل‌تشخیص نیست؛ چیزی تغییر نکرد. کمی بعد دوباره تلاش کنید.",
    S6: "داده‌ی فعلی قابل‌خواندن نیست؛ بازگردانی انجام نمی‌شود.",
  };

  // دلیل مسدود بودن بازگردانی بر پایه‌ی وضعیت پشتیبان، یا null اگر مجاز است (S0 و S1)
  async function restoreGate() {
    const generic = restoreBlockedReason();
    if (generic) return generic;
    const jState = await photoJournalState();
    if (jState === "pending") return "یک ثبت عکس نیمه‌کاره مانده است. پیش از بازگردانی، برنامه آن را بررسی و تکمیل یا برمی‌گرداند؛ چیزی تغییر نکرده است.";
    if (jState === "unreadable") return "دفتر ثبت عکس‌ها قابل خواندن نیست؛ بازگردانی انجام نمی‌شود. چیزی تغییر نکرده است.";
    let st;
    try { st = await backupState(); } catch (err) { st = { state: "S5" }; }
    if (st.state === "S0" || st.state === "S1") return null;
    return GATE_TEXT[st.state] || GATE_TEXT.S5;
  }

  /* ---------- آزادسازی امن پشتیبان داخلی S2 (P0 تا P2) ----------
     رکورد انتظار در localStorage با همان AES-GCM Vault و AAD اختصاصی رمز می‌شود. کلید جدید ساخته نمی‌شود.
     متن داده هرگز در رکورد نیست؛ فقط sha256 فایل، sha256 متن (plainDigest)، شمارش‌ها و زمان‌ها. */
  const PENDING_KEY = "dokhtyar.pendingRelease.v1";
  const PENDING_AAD = "dokhtyar.local.pendingRelease";

  async function sha256Hex(bytes) {
    const buf = await subtle().digest("SHA-256", bytes);
    return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  const digestText = (text) => sha256Hex(te.encode(text));

  // بازخوانی رکورد با کلید فعلی؛ هیچ کلیدی ساخته نمی‌شود (open فقط getKey(false) را صدا می‌زند)
  async function readPending() {
    try {
      return await readPendingUnsafe();
    } catch (err) {
      return { status: "unknown" };
    }
  }

  async function readPendingUnsafe() {
    const env = storage.getItem(PENDING_KEY);
    if (env === null) return { status: "none" };
    let rec = null;
    try {
      rec = tryParse(await open(env, PENDING_AAD));
    } catch (err) {
      if (TEMP_CODES.includes(err && err.code)) return { status: "unknown" };
      return { status: "invalid" }; // کلید عوض شده یا رکورد خراب است؛ هیچ پشتیبانی حذف نمی‌شود
    }
    const ok = rec && typeof rec === "object" && typeof rec.fileSha256 === "string" && typeof rec.plainDigest === "string";
    if (!ok) return { status: "invalid" };
    return { status: rec.verifiedAt ? "verified" : "pending", rec };
  }

  // P0 (بخش اول): متن پشتیبان داخلی فقط در حافظه برای ساخت فایل نگهداری. هیچ‌چیز نوشته نمی‌شود.
  function pendingReleasePrepare() {
    return enqueue(async () => {
      const generic = restoreBlockedReason();
      if (generic) throw new Error(generic);
      const st = await backupState();
      if (st.state !== "S2") {
        throw new Error(st.state === "S0" || st.state === "S1"
          ? "این کار فقط وقتی پشتیبان داخلی با داده‌ی فعلی فرق دارد ممکن است. چیزی تغییر نکرد."
          : (GATE_TEXT[st.state] || GATE_TEXT.S5));
      }
      const text = await open(storage.getItem(BACKUP_KEY), BACKUP_AAD);
      return { plainText: text, plainDigest: await digestText(text), counts: st.bakCounts };
    });
  }

  // P0 (بخش دوم): ثبت رکورد انتظار. باید پیش از شروع دانلود انجام شود؛ اگر شکست بخورد، دانلود آغاز نمی‌شود.
  function registerPendingRelease(info) {
    return enqueue(async () => {
      const st = await backupState();
      if (st.state !== "S2") throw new Error("پشتیبان داخلی از آماده‌سازی تغییر کرده؛ دوباره آماده کنید. چیزی تغییر نکرد.");
      const bakText = await open(storage.getItem(BACKUP_KEY), BACKUP_AAD);
      if ((await digestText(bakText)) !== info.plainDigest) {
        throw new Error("پشتیبان داخلی از آماده‌سازی تغییر کرده؛ دوباره آماده کنید. چیزی تغییر نکرد.");
      }
      const rec = {
        v: 1,
        fileSha256: info.fileSha256,
        fileName: info.fileName,
        plainDigest: info.plainDigest,
        counts: info.counts,
        createdAt: info.createdAt,
      };
      storage.setItem(PENDING_KEY, await seal(JSON.stringify(rec), PENDING_AAD, false));
      const back = await readPending();
      if (back.status !== "pending" || back.rec.fileSha256 !== info.fileSha256) {
        try { storage.removeItem(PENDING_KEY); } catch (e) { /* رکورد ناقص بی‌ضرر است و در بررسی بعدی نامعتبر می‌ماند */ }
        throw new Error("رکورد آماده‌سازی تأیید نشد؛ فایلی دانلود نشد. چیزی تغییر نکرد.");
      }
      return rec;
    });
  }

  // P1: فقط فایل و متن رمزگشایی‌شده را با رکورد می‌سنجد. تنها نوشتن: به‌روزرسانی رکورد با verifiedAt.
  function verifyPendingRelease({ fileBytes, plainText }) {
    return enqueue(async () => {
      const cur = await readPending();
      if (cur.status === "unknown") throw new Error("مرورگر در این لحظه به کلید رمزنگاری دسترسی ندارد؛ دوباره تلاش کنید. چیزی تغییر نکرد.");
      if (cur.status !== "pending" && cur.status !== "verified") {
        throw new Error("رکورد آماده‌سازی معتبر نیست؛ دوباره فایل نگهداری بسازید. چیزی تغییر نکرد.");
      }
      const rec = cur.rec;
      if ((await sha256Hex(fileBytes)) !== rec.fileSha256) {
        throw new Error("این فایل همان فایلی نیست که برنامه ساخته است. چیزی تغییر نکرد.");
      }
      if ((await digestText(plainText)) !== rec.plainDigest) {
        throw new Error("محتوای این فایل با پشتیبان ثبت‌شده برابر نیست. چیزی تغییر نکرد.");
      }
      if (JSON.stringify(countsOfText(plainText)) !== JSON.stringify(rec.counts)) {
        throw new Error("شمارش داده‌ی این فایل با پشتیبان ثبت‌شده برابر نیست. چیزی تغییر نکرد.");
      }
      const bakRaw = storage.getItem(BACKUP_KEY);
      if (bakRaw === null || (await open(bakRaw, BACKUP_AAD)) !== plainText) {
        throw new Error("پشتیبان داخلی با این فایل برابر نیست. چیزی تغییر نکرد.");
      }
      const next = { ...rec, verifiedAt: new Date().toISOString() };
      storage.setItem(PENDING_KEY, await seal(JSON.stringify(next), PENDING_AAD, false));
      const back = await readPending();
      if (back.status !== "verified") throw new Error("تأیید ثبت نشد؛ چیزی تغییر نکرد.");
      return { counts: rec.counts, fileName: rec.fileName, fileSha256: rec.fileSha256 };
    });
  }

  // P2: حذف فقط BACKUP_KEY. فقط برای همان فایلی که الان تأیید شده (expectedFileSha256) و فقط پس از بررسی مجدد.
  // هر خطای غیرمنتظره به پیام کنترل‌شده تبدیل می‌شود و قبل از حذف، هیچ‌چیز حذف نمی‌شود.
  function releasePendingBackup(expectedFileSha256) {
    return enqueue(async () => {
      const fail = (msg) => { const e = new Error(msg); e.controlled = true; return e; };
      let removalAttempted = false;
      try {
        const cur = await readPending();
        if (cur.status === "unknown") throw fail("مرورگر در این لحظه به کلید رمزنگاری دسترسی ندارد؛ دوباره تلاش کنید. چیزی حذف نشد.");
        if (cur.status !== "verified") throw fail("پیش از آزادسازی، فایل باید بررسی و تأیید شود. چیزی تغییر نکرد.");
        if (typeof expectedFileSha256 !== "string" || expectedFileSha256 !== cur.rec.fileSha256) {
          throw fail("فایلی که الان انتخاب شده با فایل تأییدشده برابر نیست؛ دوباره بررسی کنید. چیزی حذف نشد.");
        }
        const bak = storage.getItem(BACKUP_KEY);
        if (bak === null) throw fail("پشتیبان داخلی دیگر وجود ندارد. چیزی حذف نشد.");
        const bakText = await open(bak, BACKUP_AAD); // اگر خوانده نشود، هیچ‌چیز حذف نمی‌شود
        if ((await digestText(bakText)) !== cur.rec.plainDigest) {
          throw fail("پشتیبان داخلی از فایل تأییدشده تغییر کرده است. چیزی حذف نشد.");
        }
        removalAttempted = true;
        try { storage.removeItem(BACKUP_KEY); } catch (err) { /* بررسی زیر تعیین می‌کند */ }
        if (storage.getItem(BACKUP_KEY) !== null) throw fail("حذف پشتیبان تأیید نشد؛ چیزی از دست نرفت.");
        try { storage.removeItem(PENDING_KEY); } catch (err) { /* رکورد تأییدشده‌ی باقی‌مانده در بررسی بعدی بی‌خطر پاک می‌شود */ }
        return true;
      } catch (err) {
        if (err && err.controlled) throw err;
        if (removalAttempted) throw fail("وضعیت پشتیبان داخلی بعد از خطا قابل‌اطمینان نیست؛ صفحه را بارگذاری کنید و وضعیت را بررسی کنید.");
        throw fail("آزادسازی انجام نشد؛ چیزی حذف نشد. دوباره تلاش کنید.");
      }
    });
  }

  // باطل‌کردن تأیید (مثلاً بعد از تغییر فایل): رکورد به حالت «بررسی‌نشده» برمی‌گردد. داده‌ها و پشتیبان دست‌نخورده‌اند.
  function revokePendingVerification() {
    return enqueue(async () => {
      const cur = await readPending();
      if (cur.status !== "verified") return false;
      const { verifiedAt, ...rest } = cur.rec;
      storage.setItem(PENDING_KEY, await seal(JSON.stringify(rest), PENDING_AAD, false));
      const back = await readPending();
      if (back.status !== "pending") throw new Error("تغییر وضعیت تأیید ثبت نشد؛ چیزی حذف نشد.");
      return true;
    });
  }

  // لغو آماده‌سازی: فقط رکورد انتظار پاک می‌شود؛ پشتیبان داخلی هرگز
  function cancelPendingRelease() {
    return enqueue(async () => {
      storage.removeItem(PENDING_KEY);
      return true;
    });
  }

  // وضعیت رکورد برای نمایش. تنها تغییر: رکورد تأییدشده‌ای که پشتیبانش دیگر نیست (ماند از قطع بین دو حذف) پاک می‌شود.
  async function pendingReleaseStatus() {
    try {
      return await pendingReleaseStatusUnsafe();
    } catch (err) {
      return { status: "unknown" };
    }
  }

  async function pendingReleaseStatusUnsafe() {
    const cur = await readPending();
    if (cur.status === "verified" && storage.getItem(BACKUP_KEY) === null) {
      storage.removeItem(PENDING_KEY);
      return { status: "none", cleaned: true };
    }
    if (cur.status === "pending" || cur.status === "verified") {
      const r = cur.rec;
      return { status: cur.status, fileName: r.fileName, createdAt: r.createdAt, verifiedAt: r.verifiedAt || null, counts: r.counts, fileSha256: r.fileSha256 };
    }
    return { status: cur.status };
  }

  function importLegacy() {
    return enqueue(async () => {
      if (!status.ready || status.locked || booting || !status.persistent) throw new Error("ورود داده‌ی قدیمی در این حالت ممکن نیست");
      const v2 = storage.getItem(V2_KEY);
      if (v2 === null) throw new Error("نسخه‌ی ساده‌ی قدیمی‌ای برای ورود وجود ندارد");
      if (storage.getItem(BACKUP_KEY) !== null) throw new Error("یک پشتیبان قبلی هست؛ ابتدا آن را بررسی یا جابه‌جا کنید");
      const legacy = tryParse(v2);
      if (!legacy) throw new Error("نسخه‌ی ساده‌ی قدیمی خراب است؛ دست‌نخورده مانده است");
      if (storage.getItem(V3_KEY) === null) throw new Error("داده‌ی رمزشده‌ی فعلی وجود ندارد؛ بازیابی انجام نشد");
      const clean = sanitize(legacy);
      await replaceWithBackup(clean);
      storage.removeItem(V2_KEY); // فقط بعد از تأیید هر دو نسخه
      apply(clean);
      status.staleLegacy = false;
      lastError = null; lastSavedAt = Date.now();
      return count(clean);
    });
  }

  /**
   * بازگردانی از فایل پشتیبان ساده یا رمزشده‌ای که فراخواننده خوانده و اعتبارسنجی کرده است.
   * فقط وقتی پشتیبان محافظت‌شده نیست. داده‌ی فعلی به پشتیبان می‌رود و هیچ‌چیز حذف نمی‌شود.
   */
  function restoreBackup(parsedLocal) {
    return enqueue(async () => {
      const blocked = await restoreGate();
      if (blocked) throw new Error(blocked);
      if (!parsedLocal || typeof parsedLocal !== "object") throw new Error("فایل پشتیبان نامعتبر است؛ چیزی تغییر نکرد");
      const clean = sanitize(parsedLocal);
      await replaceWithBackup(clean);
      apply(clean);
      lastError = null; lastSavedAt = Date.now();
      return count(clean);
    });
  }

  /**
   * نسخه‌ی رمزشده‌ی داده‌ی فعلی، پیش از هر مهاجرت، در کلیدی جدا.
   * پس از نوشتن، بازخوانی و رمزگشایی و مقایسه با متن فعلی انجام می‌شود. اگر تأیید نشود، همین کلید تازه برداشته می‌شود
   * (این کپی تازه است و داده‌ی کاربر نیست). کلیدهای قبلی هرگز لمس نمی‌شوند.
   */
  function snapshotBeforeMigration(tag) {
    return runWrite(async () => {
    if (!isReady() || !status.persistent) throw new Error("ذخیره‌ی دائمی فعال نیست؛ مهاجرت انجام نشد");
    const v3 = storage.getItem(V3_KEY);
    if (v3 === null) throw new Error("داده‌ی رمزشده‌ی فعلی وجود ندارد؛ مهاجرت انجام نشد");
    const text = await open(v3);
    const key = SNAP_PREFIX + tag;
    if (storage.getItem(key) !== null) throw new Error("پشتیبان همین مهاجرت از قبل وجود دارد؛ مهاجرت انجام نشد");
    storage.setItem(key, await seal(text, SNAP_AAD, false)); // اگر فضا نباشد همین‌جا خطا می‌دهد و چیزی نوشته نمی‌شود
    let back = null;
    try { back = await open(storage.getItem(key), SNAP_AAD); } catch (err) { back = null; }
    if (back !== text) {
      storage.removeItem(key);
      throw new Error("بازخوانی پشتیبان مهاجرت تأیید نشد؛ مهاجرت انجام نشد و داده تغییر نکرد");
    }
    return { key, chars: text.length };
    });
  }

  /**
   * بازگردانی از یک نسخه‌ی پیش از مهاجرت. نسخه با برچسب خودش رمزگشایی می‌شود و سپس از همان مسیر امن
   * بازگردانی فایل عبور می‌کند: داده‌ی فعلی در پشتیبان محافظت‌شده نگه داشته می‌شود و هیچ‌چیز حذف نمی‌شود.
   */
  async function restoreFromSnapshot(key) {
    if (typeof key !== "string" || key.indexOf(SNAP_PREFIX) !== 0) throw new Error("این کلید نسخه‌ی پیش از مهاجرت نیست؛ چیزی تغییر نکرد");
    const env = storage.getItem(key);
    if (env === null) throw new Error("این نسخه پیدا نشد؛ چیزی تغییر نکرد");
    let text;
    try { text = await open(env, SNAP_AAD); } catch (err) { throw new Error("این نسخه قابل رمزگشایی نیست؛ چیزی تغییر نکرد"); }
    const parsed = tryParse(text);
    if (!parsed || typeof parsed !== "object") throw new Error("این نسخه خراب است؛ چیزی تغییر نکرد");
    return restoreBackup(parsed);
  }

  // جابه‌جایی داده‌ی اصلی و پشتیبان؛ هیچ‌چیز حذف نمی‌شود و تکرار آن برگشت است
  function swapWithBackup() {
    return enqueue(async () => {
      if (!status.ready || status.locked || booting || !status.persistent || conflict) throw new Error("جابه‌جایی در این حالت ممکن نیست");
      const bak = storage.getItem(BACKUP_KEY);
      if (bak === null) throw new Error("پشتیبانی برای جابه‌جایی وجود ندارد");
      const curText = await open(storage.getItem(V3_KEY));
      const bakText = await open(bak, BACKUP_AAD);
      const restored = tryParse(bakText);
      if (!restored) throw new Error("پشتیبان خراب است؛ هیچ‌چیز تغییر نکرد");
      const clean = sanitize(restored);
      // ترتیب حفظ‌کننده‌ی داده: ۱) داده‌ی فعلی در انبار موقت؛ ۲) داده‌ی پشتیبان به اصلی (با revision تازه)؛
      // ۳) پشتیبان ← داده‌ی فعلی. هر داده در هر لحظه حداقل در یک انبار است.
      let touchedSwap = false;
      let committed = false;
      try {
        touchedSwap = true;
        storage.setItem(SWAP_KEY, await seal(curText, SWAP_AAD));
        if ((await open(storage.getItem(SWAP_KEY), SWAP_AAD)) !== curText) throw new Error("بازخوانی تأیید نشد");
        await commitLocked(clean, { allowUidRemoval: true });
        committed = true;
        storage.setItem(BACKUP_KEY, await seal(curText, BACKUP_AAD, false));
        if ((await open(storage.getItem(BACKUP_KEY), BACKUP_AAD)) !== curText) throw new Error("بازخوانی تأیید نشد");
      } catch (err) {
        if (!committed) {
          // اصلی و پشتیبان دست‌نخورده‌اند؛ فقط انبار موقت برداشته می‌شود
          try { if (touchedSwap) storage.removeItem(SWAP_KEY); } catch (rbErr) {
            throw new Error("جابه‌جایی انجام نشد و انبار موقت «" + SWAP_KEY + "» پاک نشد؛ داده‌ی فعلی در آن نگه داشته شده است (" + err.message + ")");
          }
          throw new Error("جابه‌جایی انجام نشد و داده‌ی فعلی دست‌نخورده است (" + err.message + ")");
        }
        // اصلی ← پشتیبان شده، ولی پشتیبان به‌روز نشده: داده‌ی فعلی در انبار موقت می‌ماند و نباید حذف شود
        throw new Error("جابه‌جایی کامل نشد؛ داده‌ی قبلی در انبار موقت «" + SWAP_KEY + "» نگه داشته شده و نباید حذف شود (" + err.message + ")");
      }
      try { storage.removeItem(SWAP_KEY); } catch (e) { /* بی‌ضرر */ }
      apply(clean);
      lastError = null; lastSavedAt = Date.now();
      return count(clean);
    });
  }

  // برای خواندن داده‌ی ساده در حالت سرور (انتقال یک‌باره) — بدون تغییر حالت
  async function readPlain() {
    const v3 = storage.getItem(V3_KEY);
    if (v3 !== null) {
      try { return tryParse(await open(v3)); } catch (err) { return null; }
    }
    const v2 = storage.getItem(V2_KEY);
    return v2 ? tryParse(v2) : null;
  }

  /**
   * حذف فقط پاکت رمزشده‌ی ناخوانا. داده‌ی قابل‌خواندن، نسخه‌ی ساده و کلید حذف نمی‌شوند.
   * پیش از حذف دوباره بررسی می‌شود که پاکت واقعاً ناخواناست.
   */
  function deleteUnreadable() {
    return runWrite(async () => {
      const v3 = storage.getItem(V3_KEY);
      if (v3 === null) throw new Error("داده‌ی رمزشده‌ای برای حذف وجود ندارد");
      try {
        await open(v3);
        throw new Error("این داده قابل‌خواندن است و حذف نمی‌شود");
      } catch (err) {
        if (VAULT_CODES.includes(err.code)) throw new Error("دسترسی به کلید مرورگر برقرار نیست؛ هیچ‌چیز حذف نشد");
        if (!UNREADABLE.includes(err.code)) throw err;
      }
      storage.removeItem(V3_KEY);
      storage.removeItem(GUARD_KEY); // نگهبان همراه داده‌ی حذف‌شده؛ وگرنه شروع بعدی تعارض می‌دید
      knownRev = null;
      conflict = false;
      status = freshStatus();
      return true;
    });
  }

  // فقط برای آزمون‌ها: پاک کردن کلید حافظه‌ای و کش، و شبیه‌سازی از دست رفتن کلید

  /* ---------- دفترهای عکس (R3a): revision و دفتر ثبت‌های نیمه‌کاره ----------
     هر دو کلید رمزشده‌اند با AAD اختصاصی. فقط داخل runExclusive خوانده و نوشته می‌شوند.
     refs: مالکیت عکس‌ها بر اساس uid سفارش؛ revision آن هم CAS است.
     journal: ثبت‌های عکسی که هنوز در state تثبیت نشده‌اند؛ فقط برای بازیابی همان ثبت‌ها. */
  const REFS_KEY = "dokhtyar.photoRefs.v1";
  const REFS_AAD = "dokhtyar.local.photoRefs";
  const JOURNAL_KEY = "dokhtyar.photoJournal.v1";
  const JOURNAL_AAD = "dokhtyar.local.photoJournal";
  const UID_RE = /^u[0-9a-f]{32}$/;
  const ID_RE = /^[0-9a-f]{32}$/;
  const RUN_BUSY = Object.freeze({ busy: true });

  function auxError(code) {
    const messages = {
      aux_unreadable: "دفتر عکس‌ها قابل خواندن نیست؛ چیزی تغییر نکرد.",
      aux_invalid: "دفتر عکس‌ها ساختار نامعتبر دارد؛ چیزی تغییر نکرد.",
      aux_write_failed: "نوشتن دفتر عکس‌ها انجام نشد؛ چیزی تغییر نکرد.",
      aux_rollback_failed: "نوشتن دفتر عکس‌ها انجام نشد و برگشت کامل نشد؛ صفحه را تازه کنید تا وضعیت بررسی شود.",
      refs_conflict: "دفتر عکس‌ها در تب دیگری تغییر کرده است؛ صفحه را تازه کنید.",
      not_persistent: "ذخیره‌ی دائمی فعال نیست؛ عملیات عکس انجام نشد.",
      no_locks: "این مرورگر قفل مشترک ندارد؛ عملیات عکس انجام نشد.",
      confirm_required: "برای این کار تأیید صریح لازم است؛ چیزی تغییر نکرد.",
      journal_not_unreadable: "دفتر ثبت خراب نیست؛ بایگانی انجام نشد.",
    };
    const e = new Error(messages[code] || "خطای دفتر عکس");
    e.code = code;
    return e;
  }

  async function readAuxLocked(key, aad) {
    const env = storage.getItem(key);
    if (env === null) return null;
    let text;
    try { text = await open(env, aad); } catch (err) { throw auxError("aux_unreadable"); }
    const p = tryParse(text);
    if (p === null || typeof p !== "object") throw auxError("aux_unreadable");
    return p;
  }

  // نوشتن با بازخوانی و تطابق دقیق. اگر تطابق نباشد، بایت‌به‌بایت به مقدار قبلی برمی‌گردد
  async function writeAuxLocked(key, aad, obj) {
    const text = JSON.stringify(obj);
    const prevEnv = storage.getItem(key);
    try { storage.setItem(key, await seal(text, aad, false)); } catch (err) { /* بررسی با بازخوانی انجام می‌شود */ }
    let ok = false;
    try { ok = JSON.stringify(await readAuxLocked(key, aad)) === text; } catch (err) { ok = false; }
    if (ok) return;
    try {
      if (storage.getItem(key) !== prevEnv) {
        if (prevEnv === null) storage.removeItem(key);
        else storage.setItem(key, prevEnv);
      }
    } catch (rbErr) {
      throw auxError("aux_rollback_failed");
    }
    throw auxError("aux_write_failed");
  }

  function emptyRefs() { return { v: 1, refsRev: 0, entries: {} }; }

  // ساختار دفتر refs: uid معتبر، هر عکس یک بار، attempt یا null یا رشته‌ی ناتهی
  function validRefs(r) {
    if (!r || r.v !== 1 || !Number.isInteger(r.refsRev) || r.refsRev < 0) return false;
    if (!r.entries || typeof r.entries !== "object" || Array.isArray(r.entries)) return false;
    const seen = new Set();
    for (const uid of Object.keys(r.entries)) {
      if (!UID_RE.test(uid)) return false;
      const e = r.entries[uid];
      if (!e || !Array.isArray(e.photos)) return false;
      for (const p of e.photos) {
        if (!p || typeof p.id !== "string" || !ID_RE.test(p.id) || seen.has(p.id)) return false;
        seen.add(p.id);
        if (!(p.attempt === null || (typeof p.attempt === "string" && p.attempt.length > 0))) return false;
      }
    }
    return true;
  }

  function validJournal(j) {
    if (!j || j.v !== 1 || !j.attempts || typeof j.attempts !== "object" || Array.isArray(j.attempts)) return false;
    for (const a of Object.keys(j.attempts)) {
      const at = j.attempts[a];
      if (!at || typeof a !== "string" || !a) return false;
      if (!at.ownerUid || !UID_RE.test(at.ownerUid)) return false;
      if (!Array.isArray(at.photoIds) || at.photoIds.length === 0) return false;
      if (!at.photoIds.every((id) => typeof id === "string" && ID_RE.test(id))) return false;
    }
    return true;
  }

  async function readRefsLocked() {
    const r = await readAuxLocked(REFS_KEY, REFS_AAD);
    if (r === null) return emptyRefs();
    if (!validRefs(r)) throw auxError("aux_invalid");
    return r;
  }

  // CAS: revision نوشته‌شده باید همان expectedRev باشد؛ نوشتن بعدی یک واحد جلوتر
  async function writeRefsLocked(next, expectedRev) {
    const cur = await readRefsLocked();
    if (cur.refsRev !== expectedRev) throw auxError("refs_conflict");
    const out = { v: 1, refsRev: expectedRev + 1, entries: next.entries };
    if (!validRefs(out)) throw auxError("aux_invalid");
    await writeAuxLocked(REFS_KEY, REFS_AAD, out);
    return out;
  }

  async function readJournalLocked() {
    const j = await readAuxLocked(JOURNAL_KEY, JOURNAL_AAD);
    if (j === null) return { v: 1, attempts: {} };
    if (!validJournal(j)) throw auxError("aux_invalid");
    return j;
  }

  async function writeJournalLocked(j) {
    if (Object.keys(j.attempts).length === 0) {
      const prev = storage.getItem(JOURNAL_KEY);
      if (prev === null) return;
      try { storage.removeItem(JOURNAL_KEY); } catch (err) { /* بررسی پایین */ }
      if (storage.getItem(JOURNAL_KEY) !== null) throw auxError("aux_write_failed");
      return;
    }
    if (!validJournal(j)) throw auxError("aux_invalid");
    await writeAuxLocked(JOURNAL_KEY, JOURNAL_AAD, j);
  }

  // وضعیت دفتر ثبت برای بازگردانی و نمایش: none | pending | unreadable (فقط خواندن)
  async function photoJournalState() {
    if (storage.getItem(JOURNAL_KEY) === null) return "none";
    try {
      const j = await readAuxLocked(JOURNAL_KEY, JOURNAL_AAD);
      if (j === null || !validJournal(j)) return "unreadable";
      return Object.keys(j.attempts).length > 0 ? "pending" : "none";
    } catch (err) {
      return "unreadable";
    }
  }

  // R4 (A4): دفتر ثبت خراب را بایگانی می‌کند؛ هرگز بازنویسی نمی‌کند و فقط با تأیید صریح انجام می‌شود.
  // فقط وقتی دفتر «unreadable» است؛ دفتر قابل‌خواندن با attempt معلق بایگانی نمی‌شود (بازیابی باید آن را نهایی یا برگرداند).
  async function archiveJournalLocked(confirmed) {
    if (confirmed !== true) throw auxError("confirm_required");
    const state = await photoJournalState();
    if (state === "none") return { archived: false, reason: "none" };
    if (state !== "unreadable") throw auxError("journal_not_unreadable");
    const raw = storage.getItem(JOURNAL_KEY);
    let key = JOURNAL_KEY + ".archive." + Date.now();
    while (storage.getItem(key) !== null) key += "x";
    storage.setItem(key, raw);
    if (storage.getItem(key) !== raw) throw auxError("aux_write_failed");
    storage.removeItem(JOURNAL_KEY);
    if (storage.getItem(JOURNAL_KEY) !== null) throw auxError("aux_write_failed");
    return { archived: true, key };
  }

  // مجموعه‌ی uid سفارش‌های تثبیت‌شده (از V3)؛ بدون V3 یعنی مجموعه‌ی خالی
  async function committedUidSet() {
    const s = await storedState();
    if (s.text === null) return new Set();
    const p = tryParse(s.text);
    const set = new Set();
    for (const o of (p && Array.isArray(p.orders) ? p.orders : [])) {
      if (o && typeof o.orderUid === "string") set.add(o.orderUid);
    }
    return set;
  }

  // کار را فقط زیر قفل مشترک و بدون تداخل با نوشتن‌های دیگر این تب اجرا می‌کند.
  // job(tx): tx.commit(state) همان نوشتن تثبیت‌کننده است؛ اگر ناموفق باشد خطا می‌دهد.
  // opts.ifAvailable: اگر قفل آزاد نباشد RUN_BUSY برمی‌گرداند و job اجرا نمی‌شود.
  // داخل job هرگز runExclusive یا saveAsync صدا زده نشود (قفل تودرتو بن‌بست می‌سازد).
  function runExclusive(job, opts = {}) {
    if (!status.ready || status.locked || !status.persistent || conflict) {
      return Promise.reject(auxError("not_persistent"));
    }
    const myGen = generation;
    const tx = {
      rev: () => knownRev,
      committedUids: committedUidSet,
      state: storedState,
      readRefs: readRefsLocked,
      writeRefs: writeRefsLocked,
      readJournal: readJournalLocked,
      writeJournal: writeJournalLocked,
      archiveJournal: archiveJournalLocked,
      async commit(obj) {
        try {
          const rev = await commitLocked(obj);
          lastError = null; lastSavedAt = Date.now(); emit();
          return rev;
        } catch (err) {
          lastError = "ذخیره نشد: " + (err && err.message ? err.message : "خطای ناشناخته");
          emit();
          throw err;
        }
      },
    };
    const run = chain.then(() => {
      if (myGen !== generation) throw lockError("stale_generation");
      const l = locksApi();
      if (!l) throw auxError("no_locks");
      if (opts.ifAvailable) return l.request(LOCK_NAME, { ifAvailable: true }, (lock) => (lock ? job(tx) : RUN_BUSY));
      return l.request(LOCK_NAME, () => job(tx));
    });
    chain = run.catch(() => {});
    return run;
  }

  const testing = {
    dropKey() { memoryKeyRecord = null; keyCache = null; },
    setFailProcessing(on) { failProcessingForTest = Boolean(on); },
    hasKey() { return memoryKeyRecord !== null; }, // برای اثبات اینکه هیچ کلیدی ساخته نشده
    // فقط آزمون: کلید خام ثابت برای بررسی سازگاری پاکت‌های قدیمی (فیکسچر طلایی) و شبیه‌سازی چند تب با یک کلید
    async setRawKey(bytes) {
      const key = await subtle().importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
      memoryKeyRecord = { id: KEY_ID, key, createdAt: Date.now() };
      keyCache = null;
    },
    setVaultFailure(on) { failVault = Boolean(on); keyCache = null; },
    setVaultMode(mode) { vaultMode = mode; },
    setLocks(l) { locksOverride = l; }, // undefined = navigator.locks واقعی؛ null = بدون Web Locks
    knownRev() { return knownRev; },
    conflictFlag() { return conflict; },
    openAny: (env, aad) => open(env, aad), // فقط برای بررسی پشتیبان در آزمون‌ها
    // شبیه‌سازی بارگذاری مجدد صفحه: کلید (که در IndexedDB است) می‌ماند، کش و صف نوشتن پاک می‌شود.
    // نسل جدید: نوشتن‌های صفِ صفحه‌ی قبلی انجام نمی‌شوند؛ حالت‌های آزمون به پیش‌فرض برمی‌گردند
    reset() {
      generation += 1; pending = 0; busyOps = 0; failVault = false; vaultMode = DEFAULT_VAULT_MODE; keyCache = null;
      chain = Promise.resolve(); status = freshStatus(); lastSavedAt = null; lastError = null; listeners = new Set();
      persistInfo = { checked: false, supported: false, persisted: false };
      knownRev = null; conflict = false;
    },
  };

  root.LocalStore = {
    init, save, saveAsync, isReady, getStatus, readPlain, deleteUnreadable, flush: () => chain, pendingCount,
    markBackupDone, backupReminderState, META_KEY,
    requestPersistence, getPersistence,
    recoveryInfo, importLegacy, swapWithBackup, restoreBackup, restoreBlockedReason, restoreGate, subscribe, getWriteStatus: writeStatus,
    snapshotBeforeMigration, restoreFromSnapshot, saveConfirmed, setAuxMarker, listSnapshots, snapshotSummary, SNAP_PREFIX,
    backupState, sha256Hex, pendingReleasePrepare, registerPendingRelease, verifyPendingRelease,
    releasePendingBackup, cancelPendingRelease, pendingReleaseStatus, revokePendingVerification,
    sealBytes, openBytes,
    V2_KEY, V3_KEY, BACKUP_KEY, SWAP_KEY, PENDING_KEY, PENDING_AAD, GUARD_KEY, GUARD_AAD, UNREADABLE, testing,
    runExclusive, RUN_BUSY, photoJournalState, REFS_KEY, REFS_AAD, JOURNAL_KEY, JOURNAL_AAD, UID_RE,
  };
})(typeof window !== "undefined" ? window : globalThis);
