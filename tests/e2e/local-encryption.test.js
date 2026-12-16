// تست مرورگری رمزنگاری حالت محلی (localStorage: dokhtyar.v2 → dokhtyar.v3).
// کلید غیرقابل استخراج در IndexedDB «dokhtyar-vault» است. حالت سرور در این تست اجرا نمی‌شود.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const playwright = require("playwright");
const { probeCapabilities, assertFallbackAllowed, installSimulation } = require("./engine-capabilities.js");
const ENGINE = process.env.BROWSER || "chromium"; // chromium | firefox | webkit (CI: browser-compat)

const ROOT = process.env.DOKHTYAR_ROOT || path.resolve(__dirname, "../..");
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const V2 = "dokhtyar.v2";
const V3 = "dokhtyar.v3";
const VAULT = "dokhtyar-vault";

const LOCK_KEY_MISSING = "کلید رمزنگاری این مرورگر پیدا نشد.";
const PHONE = "09121234567";

const legacy = (names) => JSON.stringify({
  orders: [],
  customers: names.map((n, i) => ({ name: n, phone: "0912000000" + i, note: "یادداشت-" + n })),
  staff: [],
  transactions: [],
  settings: { shopName: "مزون قدیمی", ownerName: "", phone: "", address: "", currency: "تومان" },
});

let server, base, browser;
let CAPS = { cryptoKeyIdb: false };
const pageErrors = [];
const contexts = [];

before(async () => {
  server = http.createServer((req, res) => {
    const clean = req.url.split("?")[0];
    const p = path.join(ROOT, clean === "/" ? "index.html" : clean);
    fs.readFile(p, (err, data) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] || "application/octet-stream" });
      res.end(data);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await playwright[ENGINE].launch();
  CAPS = await probeCapabilities(browser, base);
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close();
  server?.close();
  assert.deepEqual(pageErrors, [], 'هیچ خطای صفحه‌ای نباید رخ دهد');
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label, timeout = 10000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      if (await fn()) return;
    } catch (err) {
      last = err; // صفحه ممکن است در حال بارگذاری مجدد باشد
    }
    await sleep(100);
  }
  throw new Error("زمان انتظار تمام شد: " + label + (last ? " (" + last.message + ")" : ""));
}

// هر سناریو کانتکست جداگانه (localStorage و IndexedDB جدا) دارد.
// seedV2: داده‌ی ساده‌ی قدیمی قبل از بارگذاری برنامه؛ failV3: نوشتن dokhtyar.v3 همیشه شکست می‌خورد.
async function openApp({ seedV2, failV3 = false, noIndexedDb = false, dialogs = [] } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: "allow" });
  contexts.push(ctx);
  await installSimulation(ctx);
  if (noIndexedDb) {
    await ctx.addInitScript(() => {
      Object.defineProperty(window, "indexedDB", { get: () => undefined, configurable: true });
    });
  }
  if (failV3) {
    await ctx.addInitScript(() => {
      const orig = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (k === "dokhtyar.v3") throw new DOMException("quota", "QuotaExceededError");
        return orig.call(this, k, v);
      };
    });
  }
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  const unexpected = [];
  const plan = [...dialogs];
  page.on("dialog", async (d) => {
    const step = plan.shift();
    if (!step) { unexpected.push(d.message()); return d.dismiss(); }
    if (d.type() === "prompt") return step.text === undefined ? d.dismiss() : d.accept(step.text);
    return step.ok ? d.accept() : d.dismiss();
  });
  if (seedV2 !== undefined) {
    // روی همان مبدأ داده را می‌نویسیم، سپس برنامه را باز می‌کنیم. فایل CSS به‌جای manifest:
    // Firefox مانیفست JSON را دانلود می‌کند و رویداد load هرگز نمی‌آید.
    await page.goto(base + "/css/styles.css");
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), [V2, seedV2]);
  }
  await page.goto(base + "/index.html");
  await waitFor(() => page.evaluate(() => document.readyState === "complete"), "بارگذاری صفحه");
  // برنامه کلیک‌ها را پیش از آمادگی نادیده می‌گیرد؛ تا نشانگر آمادگی صبر می‌کنیم
  await waitFor(() => page.evaluate(() => document.body.dataset.ready === "true"), "آماده شدن برنامه");
  return { page, plan, unexpected };
}

const raw = (page, key) => page.evaluate((k) => localStorage.getItem(k), key);
const lockVisible = (page) => page.evaluate(() => !document.querySelector("#localLock").hidden);

async function addCustomer(page, name) {
  await showCustomers(page);
  await page.click("#addCustomerBtn");
  await page.fill("#customerForm input[name=name]", name);
  await page.fill("#customerForm input[name=phone]", PHONE);
  await page.click("#customerForm button[type=submit]");
  await waitFor(() => page.evaluate((n) => document.querySelector("#customersBody")?.textContent.includes(n) || false, name), "نمایش مشتری " + name);
}

async function showCustomers(page) {
  await page.click('.nav-item[data-page="customers"]');
  await page.waitForSelector("#addCustomerBtn", { state: "visible", timeout: 8000 });
}

// سناریوهایی که به ذخیره‌ی کلید در IndexedDB نیاز دارند. اگر مرورگر کلید را نگه ندارد (WebKit در CI)،
// همان سناریو با انتظار امن اجرا می‌شود؛ هیچ آزمونی skip نمی‌شود و روی Chromium/Firefox انتظار دقیق اجرا می‌شود.
function keyGated(name, durable, failClosed) {
  test(name, async () => {
    if (CAPS.cryptoKeyIdb) return durable();
    assertFallbackAllowed("cryptoKeyIdb", name);
    return failClosed();
  });
}

// انتظار امن: برنامه هشدار حالت فقط‌نشست را نشان می‌دهد و کلید/پاکت/نسخه‌ی ساده‌ای نوشته نمی‌شود
async function assertSessionOnly(page) {
  await waitFor(() => page.evaluate(() => !document.querySelector("#sessionBanner").hidden), "هشدار حالت فقط‌نشست");
  assert.equal(await page.evaluate(() => LocalStore.getStatus().sessionOnly), true, "حالت فقط‌نشست فعال است");
  assert.equal(await page.evaluate(() => LocalStore.getStatus().reason), "key_unpersistable", "دلیل: کلید نگه‌داشته نمی‌شود");
}
// هیچ مقداری از localStorage نباید متن محرمانه را داشته باشد
async function assertNoPlainCopy(page, needles) {
  const dump = await page.evaluate(() => Object.keys(localStorage).map((k) => localStorage.getItem(k)).join("\n"));
  for (const n of needles) assert.equal(dump.includes(n), false, "متن محرمانه در localStorage نیست: " + n);
}
test('راه‌اندازی تازه: بدون قفل و بدون نوشتن داده‌ی ساده', async () => {
  const { page } = await openApp();
  await waitFor(() => lockVisible(page).then((v) => v === false), "نبود قفل");
  assert.equal(await raw(page, V3), null, 'در راه‌اندازی تازه چیزی رمز نمی‌شود');
  assert.equal(await raw(page, V2), null);
});

keyGated('افزودن مشتری: پاکت رمزشده است و بعد از بارگذاری دوباره نمایش داده می‌شود', async () => {
  const { page } = await openApp();
  await addCustomer(page, 'مریم-محرمانه-آزمون');
  await waitFor(async () => (await raw(page, V3)) !== null, "نوشتن پاکت v3");
  const sealed = await raw(page, V3);
  assert.equal(sealed.includes('مریم-محرمانه-آزمون'), false, 'نام مشتری در متن ساده نیست');
  assert.equal(sealed.includes(PHONE), false, 'شماره تماس در متن ساده نیست');

  await page.reload();
  await waitFor(() => lockVisible(page).then((v) => v === false), "باز شدن بدون قفل");
  await showCustomers(page);
  await waitFor(() => page.evaluate(() => document.querySelector("#customersBody").textContent.includes("مریم-محرمانه-آزمون")), "داده بعد از بارگذاری");
}, async () => {
  const { page, plan } = await openApp();
  await assertSessionOnly(page);
  await addCustomer(page, 'مریم-محرمانه-آزمون');
  await sleep(300);
  assert.equal(await raw(page, V3), null, 'پاکت رمزشده نوشته نشده است');
  assert.equal(await raw(page, V2), null, 'نسخه‌ی ساده نوشته نشده است');
  await assertNoPlainCopy(page, ['مریم-محرمانه-آزمون', PHONE]);
  plan.push({ ok: true });
  await page.reload();
  await waitFor(() => page.evaluate(() => document.body.dataset.ready === "true"), "بارگذاری دوباره");
  await assertSessionOnly(page);
  await assertNoPlainCopy(page, ['مریم-محرمانه-آزمون', PHONE]);
  await showCustomers(page);
  assert.equal(await page.evaluate(() => document.querySelector("#customersBody").textContent.includes("مریم-محرمانه-آزمون")), false, 'داده‌ی فقط‌نشست بعد از بارگذاری نمی‌ماند');
});

keyGated('مهاجرت از نسخه‌ی ساده: همه‌ی مشتری‌ها حفظ می‌شوند و نسخه‌ی ساده فقط بعد از تأیید حذف می‌شود', async () => {
  const { page } = await openApp({ seedV2: legacy(['الف-قدیمی', 'ب-قدیمی']) });
  await waitFor(async () => (await raw(page, V2)) === null, "حذف نسخه‌ی ساده بعد از تأیید");
  assert.notEqual(await raw(page, V3), null, 'نسخه‌ی رمزشده نوشته شده');
  assert.equal((await raw(page, V3)).includes('الف-قدیمی'), false);

  // داده‌ی خوانده‌شده از پاکت باید دقیقاً همان دو مشتری باشد
  const plain = await page.evaluate(() => LocalStore.readPlain());
  assert.deepEqual(plain.customers.map((c) => c.name), ['الف-قدیمی', 'ب-قدیمی']);
  assert.equal(plain.customers[1].note, 'یادداشت-ب-قدیمی');
  assert.equal(plain.settings.shopName, 'مزون قدیمی');

  await page.reload();
  await showCustomers(page);
  await waitFor(() => page.evaluate(() => {
    const t = document.querySelector("#customersBody").textContent;
    return t.includes("الف-قدیمی") && t.includes("ب-قدیمی");
  }), "نمایش هر دو مشتری بعد از مهاجرت");
}, async () => {
  const seed = legacy(['الف-قدیمی', 'ب-قدیمی']);
  const { page } = await openApp({ seedV2: seed });
  await waitFor(() => page.evaluate(() => LocalStore.getStatus().migrationPending === true), "مهاجرت در انتظار کلید");
  assert.equal(await raw(page, V2), seed, 'نسخه‌ی ساده دست‌نخورده است');
  assert.equal(await raw(page, V3), null, 'پاکت رمزشده نوشته نشده است');
});

test('خطای نوشتن در مهاجرت: نسخه‌ی ساده دست‌نخورده می‌ماند و داده در برنامه هست', async () => {
  const { page } = await openApp({ seedV2: legacy(['ایمن-بماند']), failV3: true });
  await showCustomers(page);
  await waitFor(() => page.evaluate(() => document.querySelector("#customersBody").textContent.includes("ایمن-بماند")), "نمایش داده‌ی ساده");
  assert.notEqual(await raw(page, V2), null, 'نسخه‌ی ساده نباید حذف شود');
  assert.equal(await raw(page, V3), null, 'پاکت رمزشده نوشته نشده');
});

keyGated('کلید گم شده: قفل با دلیل روشن، بدون نوشتن و بدون ساخت کلید تازه', async () => {
  const { page } = await openApp();
  await addCustomer(page, 'قفل-آزمون');
  await waitFor(async () => (await raw(page, V3)) !== null, "پاکت v3");
  const before = await raw(page, V3);

  await page.evaluate(() => new Promise((res, rej) => {
    const r = indexedDB.deleteDatabase("dokhtyar-vault");
    r.onsuccess = () => res();
    r.onerror = () => rej(r.error);
    r.onblocked = () => rej(new Error("حذف مسدود شد"));
  }));
  await page.reload();
  await waitFor(() => lockVisible(page), "نمایش قفل");
  assert.equal(await page.textContent("#localLockReason"), LOCK_KEY_MISSING);
  assert.equal(await raw(page, V3), before, 'پاکت دست‌نخورده است');

  const keyCount = await page.evaluate(() => new Promise((res) => {
    const open = indexedDB.open("dokhtyar-vault");
    open.onsuccess = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains("keys")) { db.close(); return res(0); }
      const g = db.transaction("keys", "readonly").objectStore("keys").count();
      g.onsuccess = () => { db.close(); res(g.result); };
    };
    open.onerror = () => res(-1);
  }));
  assert.equal(keyCount, 0, 'هیچ کلید تازه‌ای ساخته نشده است');
}, async () => {
  const { page } = await openApp();
  await addCustomer(page, 'قفل-آزمون');
  await sleep(300);
  await assertSessionOnly(page);
  assert.equal(await raw(page, V3), null, 'پاکت نوشته نشده؛ پس قفل کلید گم‌شده رخ نمی‌دهد');
  assert.equal(await lockVisible(page), false, 'قفلی نمایش داده نمی‌شود');
  await assertNoPlainCopy(page, ['قفل-آزمون']);
  const keys = await page.evaluate(() => new Promise((res) => {
    const open = indexedDB.open("dokhtyar-vault");
    open.onsuccess = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains("keys")) { db.close(); return res(0); }
      const g = db.transaction("keys", "readonly").objectStore("keys").count();
      g.onsuccess = () => { db.close(); res(g.result); };
    };
    open.onerror = () => res(-1);
  }));
  assert.equal(keys, 0, 'هیچ کلیدی ساخته یا ذخیره نشده است');
});

keyGated('حذف داده‌ی ناخوانا: لغو یا متن اشتباه چیزی را حذف نمی‌کند؛ با دو تأیید درست حذف می‌شود', async () => {
  const { page, plan, unexpected } = await openApp();
  await addCustomer(page, 'برای-حذف');
  await waitFor(async () => (await raw(page, V3)) !== null, "پاکت v3");
  await page.evaluate(() => new Promise((res, rej) => {
    const r = indexedDB.deleteDatabase("dokhtyar-vault");
    r.onsuccess = () => res();
    r.onerror = () => rej(r.error);
    r.onblocked = () => rej(new Error("حذف مسدود شد"));
  }));
  await page.reload();
  await waitFor(() => lockVisible(page), "نمایش قفل");
  const sealed = await raw(page, V3);

  // ۱) لغو در تأیید اول
  plan.push({ ok: false });
  await page.click("#localDeleteBtn");
  await sleep(300);
  assert.equal(await raw(page, V3), sealed, 'لغو اول: چیزی حذف نشد');

  // ۲) تأیید اول، اما متن دوم اشتباه
  plan.push({ ok: true }, { text: 'نه' });
  await page.click("#localDeleteBtn");
  await sleep(300);
  assert.equal(await raw(page, V3), sealed, 'متن اشتباه: چیزی حذف نشد');

  // ۳) تأیید کامل: پاکت ناخوانا حذف و صفحه بازخوانی می‌شود
  plan.push({ ok: true }, { text: 'حذف' });
  await page.click("#localDeleteBtn");
  await waitFor(async () => (await raw(page, V3)) === null, "حذف پاکت ناخوانا");
  await waitFor(() => lockVisible(page).then((v) => v === false), "برگشت برنامه بدون قفل");
  assert.deepEqual(plan, [], 'همه‌ی پرسش‌ها پاسخ داده شدند');
  assert.deepEqual(unexpected, [], 'پرسش ناخواسته‌ای نباید باشد');

  // بعد از حذف برنامه دوباره کار می‌کند
  await addCustomer(page, 'تازه-بعد-حذف');
  await waitFor(async () => (await raw(page, V3)) !== null, "نوشتن دوباره");
}, async () => {
  const { page } = await openApp();
  await addCustomer(page, 'برای-حذف');
  await sleep(300);
  await assertSessionOnly(page);
  assert.equal(await raw(page, V3), null, 'داده‌ی رمزشده‌ای نیست که ناخوانا شود');
  assert.equal(await lockVisible(page), false, 'قفل داده‌ی ناخوانا نمایش داده نمی‌شود');
});

keyGated('داده‌ی قابل‌خواندن هرگز حذف نمی‌شود', async () => {
  const { page } = await openApp();
  await addCustomer(page, 'قابل-خواندن');
  await waitFor(async () => (await raw(page, V3)) !== null, "پاکت v3");
  const sealed = await raw(page, V3);
  const message = await page.evaluate(async () => {
    try { await LocalStore.deleteUnreadable(); return "removed"; }
    catch (err) { return err.message; }
  });
  assert.match(message, /قابل‌خواندن/);
  assert.equal(await raw(page, V3), sealed, 'داده‌ی قابل‌خواندن سر جایش است');
}, async () => {
  const { page } = await openApp();
  await addCustomer(page, 'قابل-خواندن');
  await sleep(300);
  await assertSessionOnly(page);
  const message = await page.evaluate(async () => {
    try { await LocalStore.deleteUnreadable(); return "removed"; }
    catch (err) { return err.message; }
  });
  assert.match(message, /وجود ندارد/, 'داده‌ای که رمز نشده حذف نمی‌شود');
  assert.equal(await raw(page, V3), null);
});

test('پشتیبان JSON همچنان دانلود می‌شود و مشتری‌ها را دارد', async () => {
  const { page } = await openApp();
  await addCustomer(page, 'پشتیبان-آزمون');
  await page.click('.nav-item[data-page="settings"]');
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.click("#exportBtn"),
  ]);
  assert.equal(download.suggestedFilename(), "dokhtyar-backup.json");
  const file = await download.path();
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.ok(data.customers.some((c) => c.name === "پشتیبان-آزمون"), 'مشتری در پشتیبان است');
});

keyGated('خروج از صفحه: هشدار مرورگر فقط وقتی نوشتنی در انتظار است', async () => {
  const { page } = await openApp();
  await showCustomers(page);
  const unloadPrevented = () => page.evaluate(() => {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });
  // ذخیره و بررسی در یک مرحله‌ی همزمان انجام می‌شود، پیش از نوشته‌شدن
  const during = await page.evaluate(() => {
    LocalStore.save(state);
    const pending = LocalStore.pendingCount();
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return { pending, prevented: e.defaultPrevented };
  });
  assert.equal(during.pending, 1, 'نوشتن در انتظار ثبت شده');
  assert.equal(during.prevented, true, 'نوشتن در انتظار: مرورگر باید تأیید بگیرد');
  await page.evaluate(() => LocalStore.flush());
  assert.equal(await page.evaluate(() => LocalStore.pendingCount()), 0);
  assert.equal(await unloadPrevented(), false, 'بعد از نوشتن: خروج بی‌هشدار است');
}, async () => {
  const { page } = await openApp();
  await showCustomers(page);
  await assertSessionOnly(page);
  await page.evaluate(() => { state.customers.push({ name: 'خروج-آزمون', phone: '', note: '' }); LocalStore.save(state); });
  const prevented = await page.evaluate(() => {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });
  assert.equal(prevented, true, 'داده‌ی فقط‌نشست: مرورگر پیش از خروج تأیید می‌خواهد');
  assert.equal(await page.evaluate(() => LocalStore.getStatus().sessionDirty), true);
  assert.equal(await raw(page, V3), null);
});

keyGated('سه افزودن پشت‌سرهم مشتری: بعد از تکمیل نوشتن و بارگذاری مجدد همه حفظ می‌شوند', async () => {
  const { page } = await openApp();
  await addCustomer(page, 'سریع-یک');
  await addCustomer(page, 'سریع-دو');
  await addCustomer(page, 'سریع-سه');
  await waitFor(() => page.evaluate(() => LocalStore.pendingCount() === 0), "تکمیل نوشتن‌ها");
  await page.reload();
  await showCustomers(page);
  await waitFor(() => page.evaluate(() => {
    const t = document.querySelector("#customersBody").textContent;
    return ["سریع-یک", "سریع-دو", "سریع-سه"].every((n) => t.includes(n));
  }), "نمایش هر سه مشتری");
}, async () => {
  const names = ['سریع-یک', 'سریع-دو', 'سریع-سه'];
  const { page, plan } = await openApp();
  await assertSessionOnly(page);
  for (const n of names) await addCustomer(page, n);
  await sleep(300);
  assert.equal(await raw(page, V3), null, 'هیچ پاکتی نوشته نشده');
  await assertNoPlainCopy(page, names);
  plan.push({ ok: true });
  await page.reload();
  await waitFor(() => page.evaluate(() => document.body.dataset.ready === "true"), "بارگذاری دوباره");
  await assertSessionOnly(page);
  await showCustomers(page);
  assert.equal(await page.evaluate((ns) => ns.some((n) => document.querySelector("#customersBody").textContent.includes(n)), names), false, 'داده‌ی فقط‌نشست بعد از بارگذاری نمی‌ماند');
});

test('بدون IndexedDB: هشدار حالت فقط‌نشست، هیچ پاکتی یا نسخه‌ی ساده‌ای نوشته نمی‌شود، و خروج با هشدار همراه است', async () => {
  const { page, plan, unexpected } = await openApp({ noIndexedDb: true });
  await waitFor(() => page.evaluate(() => !document.querySelector("#sessionBanner").hidden), "نمایش هشدار");
  await addCustomer(page, 'فقط-موقت');
  assert.equal(await raw(page, V3), null, 'پاکت رمزشده نوشته نشده');
  assert.equal(await raw(page, V2), null, 'نسخه‌ی ساده‌ای ساخته نشده');
  assert.equal(await page.evaluate(() => LocalStore.getStatus().sessionDirty), true);

  // تغییر ذخیره‌نشده: مرورگر پیش از بارگذاری مجدد تأیید می‌خواهد
  plan.push({ ok: true });
  await page.reload();
  await waitFor(() => page.evaluate(() => !document.querySelector("#sessionBanner").hidden), "هشدار بعد از بارگذاری");
  await showCustomers(page);
  assert.equal(await page.evaluate(() => document.querySelector("#customersBody").textContent.includes("فقط-موقت")), false, 'داده‌ی فقط‌نشست بعد از بارگذاری نمی‌ماند (و این باید هشدار شده باشد)');
  assert.deepEqual(unexpected, [], 'هشدار خروج تنها پرسش مجاز بود');
});

// وضعیت واقعی: داده‌ی جدید رمزشده است و یک زبانه‌ی قدیمی نسخه‌ی ساده‌ی تازه‌ای نوشته است
async function staleTab(page) {
  await addCustomer(page, 'جدید-رمزشده');
  await waitFor(async () => (await raw(page, V3)) !== null, "پاکت v3");
  await page.evaluate((json) => localStorage.setItem("dokhtyar.v2", json), legacy(['قدیمی-از-زبانه']));
  await page.reload();
  await page.click('.nav-item[data-page="settings"]');
  await waitFor(() => page.evaluate(() => !document.querySelector("#recoveryPanel").hidden), "نمایش پنل بازیابی");
}

keyGated('بازیابی: نسخه‌ی قدیمی پس از تأیید وارد می‌شود، داده‌ی جدید در پشتیبان رمزشده می‌ماند و جابه‌جایی برمی‌گرداند', async () => {
  const { page, plan, unexpected } = await openApp();
  await staleTab(page);
  assert.match(await page.textContent("#recoveryCounts"), /مشتری 1/);

  plan.push({ ok: true }, { text: 'ورود' });
  await page.click("#recoveryImport");
  await waitFor(async () => (await raw(page, V2)) === null, "حذف نسخه‌ی ساده بعد از تأیید");
  const backup = await raw(page, "dokhtyar.backup.v3");
  assert.ok(backup, 'پشتیبان داده‌ی جدید وجود دارد');
  assert.equal(backup.includes('جدید-رمزشده'), false, 'پشتیبان رمزشده است');
  await showCustomers(page);
  await waitFor(() => page.evaluate(() => document.querySelector("#customersBody").textContent.includes("قدیمی-از-زبانه")), "نمایش داده‌ی قدیمی بعد از بازیابی");

  plan.push({ ok: true });
  await page.click('.nav-item[data-page="settings"]');
  await page.click("#recoveryUndo");
  await waitFor(() => page.evaluate(() => document.querySelector("#customersBody").textContent.includes("جدید-رمزشده")), "برگشت به داده‌ی جدید");
  assert.equal(await raw(page, "dokhtyar.backup.v3") !== null, true, 'هیچ پشتیبانی حذف نشد');
  assert.deepEqual(unexpected, []);
}, async () => {
  const stale = legacy(['قدیمی-از-زبانه']);
  const { page, plan } = await openApp();
  await addCustomer(page, 'جدید-رمزشده');
  await sleep(300);
  await page.evaluate((json) => localStorage.setItem("dokhtyar.v2", json), stale);
  plan.push({ ok: true });
  await page.reload();
  await waitFor(() => page.evaluate(() => document.body.dataset.ready === "true"), "بارگذاری دوباره");
  assert.equal(await raw(page, V2), stale, 'نسخه‌ی ساده‌ی زبانه‌ی قدیمی دست‌نخورده است');
  assert.equal(await raw(page, V3), null, 'پاکت رمزشده نوشته نشده است');
  assert.equal(await raw(page, "dokhtyar.backup.v3"), null, 'پشتیبان رمزشده ساخته نشده است');
  await assertNoPlainCopy(page, ['جدید-رمزشده']);
});

keyGated('بازیابی لغو‌شده: بدون تأیید دوم هیچ‌چیز تغییر نمی‌کند', async () => {
  const { page, plan } = await openApp();
  await staleTab(page);
  const v3 = await raw(page, V3), v2 = await raw(page, V2);
  plan.push({ ok: true }, { text: 'نه' });
  await page.click("#recoveryImport");
  await sleep(300);
  assert.equal(await raw(page, V3), v3);
  assert.equal(await raw(page, V2), v2, 'نسخه‌ی ساده مانده');
  assert.equal(await raw(page, "dokhtyar.backup.v3"), null, 'پشتیبانی ساخته نشد');
}, async () => {
  const stale = legacy(['قدیمی-از-زبانه']);
  const { page, plan } = await openApp();
  await addCustomer(page, 'جدید-رمزشده');
  await sleep(300);
  await page.evaluate((json) => localStorage.setItem("dokhtyar.v2", json), stale);
  plan.push({ ok: true });
  await page.reload();
  await waitFor(() => page.evaluate(() => document.body.dataset.ready === "true"), "بارگذاری دوباره");
  assert.equal(await raw(page, V2), stale, 'نسخه‌ی ساده مانده است');
  assert.equal(await raw(page, V3), null);
  assert.equal(await raw(page, "dokhtyar.backup.v3"), null, 'پشتیبانی ساخته نشده است');
});

keyGated('نشانگر ذخیره: «در حال ذخیره» همزمان با نوشتن، و «ذخیره شد» فقط بعد از تکمیل', async () => {
  const { page } = await openApp();
  await showCustomers(page);
  const indicator = () => page.evaluate(() => document.querySelector("#saveIndicator").textContent);
  const during = await page.evaluate(() => {
    LocalStore.save(state);
    return document.querySelector("#saveIndicator").textContent;
  });
  assert.equal(during, "در حال ذخیره…", 'بلافاصله بعد از ذخیره نشانگر در حال ذخیره است');
  await page.evaluate(() => LocalStore.flush());
  assert.equal(await indicator(), "ذخیره شد");
}, async () => {
  const { page } = await openApp();
  await showCustomers(page);
  await assertSessionOnly(page);
  await page.evaluate(() => LocalStore.save(state));
  await sleep(200);
  assert.notEqual(await page.evaluate(() => document.querySelector("#saveIndicator").textContent), "ذخیره شد", '«ذخیره شد» فقط بعد از نوشتن دائمی نشان داده می‌شود');
  assert.equal(await raw(page, V3), null);
});

keyGated('نشانگر ذخیره: نوشتن ناموفق «ذخیره نشد» نشان می‌دهد و هرگز «ذخیره شد» نیست', async () => {
  const { page } = await openApp({ failV3: true });
  // طبق A2 و R2: ذخیره تأیید نشود، تغییر در حافظه برمی‌گردد، مشتری در فهرست نمی‌آید و فرم باز می‌ماند
  await showCustomers(page);
  await page.click("#addCustomerBtn");
  await page.fill("#customerForm input[name=name]", 'ناموفق');
  await page.fill("#customerForm input[name=phone]", PHONE);
  await page.click("#customerForm button[type=submit]");
  await waitFor(() => page.evaluate(() => document.querySelector("#saveIndicator").textContent.includes("ذخیره نشد")), "نشانگر خطا");
  assert.equal(await page.evaluate(() => document.querySelector("#saveIndicator").textContent.includes("ذخیره شد")), false);
  assert.equal(await page.evaluate(() => state.customers.some((c) => c.name === 'ناموفق')), false, "تغییر ناموفق در حافظه نمی‌ماند");
  assert.equal(await page.evaluate(() => !document.querySelector("#modalBackdrop").hidden), true, "فرم پس از ذخیره‌ی تأییدنشده باز می‌ماند");
}, async () => {
  const { page } = await openApp({ failV3: true });
  await showCustomers(page);
  await assertSessionOnly(page);
  await page.click("#addCustomerBtn");
  await page.fill("#customerForm input[name=name]", 'ناموفق');
  await page.fill("#customerForm input[name=phone]", PHONE);
  await page.click("#customerForm button[type=submit]");
  await sleep(400);
  assert.equal(await page.evaluate(() => document.querySelector("#saveIndicator").textContent.includes("ذخیره شد")), false, '«ذخیره شد» نشان داده نمی‌شود');
  assert.equal(await raw(page, V3), null);
});
