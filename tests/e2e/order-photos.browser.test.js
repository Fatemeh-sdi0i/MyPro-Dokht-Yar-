// تست مرورگری عکس سفارش (R3a): افزودن عکس به فرم، پیش‌نمایش و حذف، سقف ۵ عکس، ثبت موفق با مالک uid،
// ثبت نیمه‌کاره در دفتر و بازیابی آن، شکست ذخیره و ثبت دوباره، آزادسازی URLهای موقت، و حالت سرور.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const playwright = require("playwright");
const { probeCapabilities, runGated } = require("./engine-capabilities.js");
const { goPage } = require("./home-nav-helpers");
const ENGINE = process.env.BROWSER || "chromium"; // chromium | firefox | webkit (CI: browser-compat)

const ROOT = process.env.DOKHTYAR_ROOT || path.resolve(__dirname, "../..");
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json" };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dokhtyar-orderphotos-"));

let server, base, browser, JPG, PNG;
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
  // عکس‌های واقعی از canvas مرورگر ساخته و در پوشه‌ی موقت نوشته می‌شوند
  const pg = await (await browser.newContext()).newPage();
  const urls = await pg.evaluate(() => {
    const mk = (type) => { const c = document.createElement("canvas"); c.width = 320; c.height = 240; const x = c.getContext("2d"); x.fillStyle = "#c7a47d"; x.fillRect(0, 0, 320, 240); x.fillStyle = "#101b38"; x.fillRect(40, 40, 120, 90); return c.toDataURL(type, 0.9); };
    return { jpg: mk("image/jpeg"), png: mk("image/png") };
  });
  JPG = path.join(TMP, "a.jpg"); PNG = path.join(TMP, "b.png");
  fs.writeFileSync(JPG, Buffer.from(urls.jpg.split(",")[1], "base64"));
  fs.writeFileSync(PNG, Buffer.from(urls.png.split(",")[1], "base64"));
  fs.writeFileSync(path.join(TMP, "bad.jpg"), "this is not an image");
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close();
  server?.close();
  fs.rmSync(TMP, { recursive: true, force: true });
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(120); }
  throw new Error("زمان انتظار تمام شد: " + label);
}

async function openLocal(init) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  contexts.push(ctx);
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("dialog", (d) => d.accept());
  await page.goto(base + "/index.html");
  await waitFor(() => page.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady())), "آماده شدن حالت محلی");
  await page.evaluate(async () => { LocalStore.save(state); await LocalStore.flush(); }); // ساخت envelope حالت
  await waitFor(() => page.evaluate(() => Boolean(localStorage.getItem("dokhtyar.v3"))), "ذخیره‌ی حالت");
  return { ctx, page, errors };
}

async function openOrderForm(page) {
  await goPage(page, "orders");
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
}

async function fillOrder(page, customer) {
  await page.fill("#orderForm [name=customer]", customer);
  await page.fill("#orderForm [name=description]", "مانتو آزمایشی");
}

// شناسه‌ی مالک سفارش با نام مشتری (سفارش‌های این آزمون نام یکتا دارند)
const uidOf = (page, customer) => page.evaluate((n) => (state.orders.find((o) => o.customer === n) || {}).orderUid || null, customer);
// تعداد عکس‌های ثبت‌شده‌ی یک سفارش از دفتر refs (فقط خواندن از راه API عمومی)
const photosOf = (page, uid) => page.evaluate((u) => LocalStore.runExclusive(async (tx) => {
  const refs = await tx.readRefs();
  return refs.entries[u] ? refs.entries[u].photos.length : 0;
}), uid);
// همه‌ی ردیف‌های عکس (هر مالک) که در IndexedDB هستند
const rowsTotal = (page) => page.evaluate(async () => (await PhotoStore.scanRows()).length);
const orderCount = (page) => page.evaluate(() => state.orders.length);
const msg = (page) => page.evaluate(() => document.getElementById("orderPhotoMsg").textContent);
const msgIsError = (page) => page.evaluate(() => document.getElementById("orderPhotoMsg").dataset.error === "true");
const previewCount = (page) => page.evaluate(() => document.querySelectorAll("#orderPhotoGrid img").length);

// قابلیت‌های موتور: اگر نباشد، آزمون انتظار امن را اجرا می‌کند (skip نمی‌شود)
let CAPS = { cryptoKeyIdb: false, jpegCanvas: false };
function photoGated(name, needs, durable) {
  test(name, () => runGated(name, needs, durable, { caps: CAPS, browser, base }));
}

photoGated("ثبت سفارش بدون عکس: رفتار قبلی حفظ می‌شود و بخش عکس پنهان می‌ماند", ["key", "jpeg"], async () => {
  const { page, errors } = await openLocal();
  await openOrderForm(page);
  assert.equal(await page.evaluate(() => document.getElementById("orderPhotoGrid").hidden), true);
  const before = await orderCount(page);
  await fillOrder(page, "مریم آزمایشی");
  await page.click("#orderForm button[type=submit]");
  await waitFor(async () => (await orderCount(page)) === before + 1, "ثبت سفارش");
  assert.equal(await photosOf(page, await uidOf(page, "مریم آزمایشی")), 0);
  assert.deepEqual(errors, []);
});

photoGated("ثبت با دو عکس: پیش‌نمایش، ذخیره با مالک uid و ماندگاری پس از بارگذاری مجدد", ["key", "jpeg"], async () => {
  const { page, errors } = await openLocal();
  await openOrderForm(page);
  await page.setInputFiles("#orderPhotoInput", [JPG, PNG]);
  await waitFor(async () => (await previewCount(page)) === 2, "نمایش دو پیش‌نمایش");
  assert.equal(await page.textContent("#orderPhotoCount"), "۲ از ۵");
  assert.equal(await page.textContent("#orderPhotoRoom"), "ظرفیت باقی‌مانده: ۳");
  await fillOrder(page, "نگار آزمایشی");
  await page.click("#orderForm button[type=submit]");
  await waitFor(async () => (await uidOf(page, "نگار آزمایشی")) !== null, "ثبت سفارش");
  const uid = await uidOf(page, "نگار آزمایشی");
  assert.match(uid, /^u[0-9a-f]{32}$/, "سفارش جدید uid دارد");
  assert.equal(await photosOf(page, uid), 2);
  assert.equal(await page.evaluate((u) => PhotoStore.scanRows().then((r) => r.filter((x) => x.ownerUid === u).length), uid), 2);
  await page.reload();
  await waitFor(() => page.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady())), "بارگذاری مجدد");
  assert.equal(await photosOf(page, uid), 2);
  assert.deepEqual(errors, []);
});

photoGated("سقف ۵ عکس: بیش از ۵ عکس پذیرفته نمی‌شود و حذف پیش‌نمایش ظرفیت را برمی‌گرداند", ["key", "jpeg"], async () => {
  const { page } = await openLocal();
  await openOrderForm(page);
  await page.setInputFiles("#orderPhotoInput", [JPG, PNG, JPG, PNG, JPG, PNG]);
  await waitFor(async () => (await previewCount(page)) === 5, "پنج پیش‌نمایش");
  assert.equal(await page.textContent("#orderPhotoCount"), "۵ از ۵");
  assert.equal(await page.textContent("#orderPhotoRoom"), "ظرفیت پر است");
  assert.match(await msg(page), /فقط/);
  await page.setInputFiles("#orderPhotoInput", [JPG]);
  await waitFor(async () => (await msg(page)).includes("حداکثر ۵ عکس"), "پیام سقف");
  assert.equal(await previewCount(page), 5);
  await page.click('#orderPhotoGrid [data-remove-photo]');
  await waitFor(async () => (await previewCount(page)) === 4, "حذف یک پیش‌نمایش");
  assert.equal(await page.textContent("#orderPhotoCount"), "۴ از ۵");
  assert.equal(await page.textContent("#orderPhotoRoom"), "ظرفیت باقی‌مانده: ۱");
});

photoGated("فایل نامعتبر (متن با پسوند JPEG): پیام فارسی خطا و بدون پیش‌نمایش", ["key", "jpeg"], async () => {
  const { page } = await openLocal();
  await openOrderForm(page);
  await page.setInputFiles("#orderPhotoInput", [path.join(TMP, "bad.jpg")]);
  await waitFor(async () => (await msg(page)).length > 0, "پیام خطا");
  assert.match(await msg(page), /فقط عکس‌های JPEG، PNG یا WebP/);
  assert.equal(await msgIsError(page), true);
  assert.equal(await previewCount(page), 0);
});

photoGated("شکست ذخیره‌ی سفارش: سفارش نوشته نمی‌شود، عکس‌های همین ثبت برمی‌گردند و ثبت دوباره کار می‌کند", ["key", "jpeg"], async () => {
  const { page } = await openLocal();
  await openOrderForm(page);
  await page.setInputFiles("#orderPhotoInput", [JPG, PNG]);
  await waitFor(async () => (await previewCount(page)) === 2, "پیش‌نمایش");
  const before = await orderCount(page);
  // نوشتن وضعیت (V3) شکست می‌خورد؛ دفتر و ردیف‌ها باید برگردند
  await page.evaluate(() => {
    window.__origSet = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) { if (k === "dokhtyar.v3") throw new Error("quota (آزمون)"); return window.__origSet.call(this, k, v); };
  });
  await fillOrder(page, "شکست ذخیره");
  await page.click("#orderForm button[type=submit]");
  await waitFor(async () => (await msg(page)).includes("ذخیره‌ی سفارش انجام نشد"), "پیام شکست ذخیره");
  assert.equal(await orderCount(page), before, "سفارش نباید اضافه شده باشد");
  assert.equal(await rowsTotal(page), 0, "عکس یتیم نباید بماند");
  assert.equal(await page.evaluate(() => document.getElementById("orderForm").classList.contains("show")), true, "فرم باز بماند");
  assert.equal(await previewCount(page), 2, "پیش‌نمایش‌ها حفظ شوند");
  await page.evaluate(() => { Storage.prototype.setItem = window.__origSet; });
  await page.click("#orderForm button[type=submit]");
  await waitFor(async () => (await uidOf(page, "شکست ذخیره")) !== null, "ثبت دوباره");
  assert.equal(await photosOf(page, await uidOf(page, "شکست ذخیره")), 2);
  assert.equal(await orderCount(page), before + 1);
});

photoGated("شکست ذخیره‌ی یکی از عکس‌ها: عکس‌های قبلی همان ثبت حذف و سفارش نوشته نمی‌شود", ["key", "jpeg"], async () => {
  const { page } = await openLocal();
  await openOrderForm(page);
  await page.setInputFiles("#orderPhotoInput", [JPG, PNG]);
  await waitFor(async () => (await previewCount(page)) === 2, "پیش‌نمایش");
  const before = await orderCount(page);
  await page.evaluate(() => {
    window.__origPut = PhotoStore.putOwnedPhoto;
    let n = 0;
    PhotoStore.putOwnedPhoto = async (args) => { n += 1; if (n === 2) { const e = new Error("x"); e.code = "storage_error"; throw e; } return window.__origPut(args); };
  });
  await fillOrder(page, "شکست عکس");
  await page.click("#orderForm button[type=submit]");
  await waitFor(async () => (await msg(page)).includes("ذخیره‌ی عکس انجام نشد"), "پیام شکست عکس");
  assert.equal(await rowsTotal(page), 0);
  assert.equal(await orderCount(page), before);
  await page.evaluate(() => { PhotoStore.putOwnedPhoto = window.__origPut; });
});

photoGated("ثبت نیمه‌کاره در دفتر: ثبت جدید متوقف می‌شود؛ پس از راه‌اندازی مجدد بازیابی و ثبت دوباره کار می‌کند", ["key", "jpeg"], async () => {
  const { page } = await openLocal();
  await page.evaluate(() => LocalStore.runExclusive(async (tx) => {
    const j = await tx.readJournal();
    j.attempts["a".repeat(32)] = { ownerUid: "u" + "b".repeat(32), photoIds: ["c".repeat(32)], createdAt: 1 };
    await tx.writeJournal(j);
  }));
  await openOrderForm(page);
  await page.setInputFiles("#orderPhotoInput", [JPG]);
  await waitFor(async () => (await previewCount(page)) === 1, "پیش‌نمایش");
  const before = await orderCount(page);
  await fillOrder(page, "نیمه‌کاره");
  await page.click("#orderForm button[type=submit]");
  await waitFor(async () => (await msg(page)).includes("ثبت عکس نیمه‌کاره"), "پیام ثبت نیمه‌کاره");
  assert.equal(await orderCount(page), before, "سفارش نوشته نشده است");
  // راه‌اندازی مجدد: بازیابی ثبت ناتمام (سفارشی برای این uid نیست)، سپس ثبت دوباره
  await page.reload();
  await waitFor(() => page.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady())), "بارگذاری مجدد");
  // isReady() تنها پس از پایان بازیابی عکس‌ها true می‌شود (قلاب beforeReady)، پس دفتر باید خالی باشد
  const diag = await page.evaluate(async () => ({
    journal: await LocalStore.photoJournalState(),
    booting: LocalStore.getStatus().booting,
    ready: LocalStore.isReady(),
    toast: document.querySelector("#toast")?.textContent || "",
  }));
  assert.equal(diag.journal, "none", "تشخیص: " + JSON.stringify(diag));
  await openOrderForm(page);
  await page.setInputFiles("#orderPhotoInput", [JPG]);
  await waitFor(async () => (await previewCount(page)) === 1, "پیش‌نمایش پس از بارگذاری");
  await fillOrder(page, "نیمه‌کاره");
  await page.click("#orderForm button[type=submit]");
  await waitFor(async () => (await uidOf(page, "نیمه‌کاره")) !== null, "ثبت پس از بازیابی");
  assert.equal(await photosOf(page, await uidOf(page, "نیمه‌کاره")), 1);
});

photoGated("آزادسازی URLهای موقت: بستن فرم همه‌ی پیش‌نمایش‌ها را revoke می‌کند", ["key", "jpeg"], async () => {
  const { page } = await openLocal();
  await openOrderForm(page);
  await page.evaluate(() => { window.__revoked = 0; const o = URL.revokeObjectURL; URL.revokeObjectURL = (u) => { window.__revoked += 1; return o.call(URL, u); }; });
  await page.setInputFiles("#orderPhotoInput", [JPG, PNG]);
  await waitFor(async () => (await previewCount(page)) === 2, "پیش‌نمایش");
  await page.click("#orderForm [data-close]");
  assert.equal(await page.evaluate(() => window.__revoked), 2);
  assert.equal(await page.evaluate(() => document.querySelectorAll("#orderPhotoGrid img").length), 0);
});

test("حالت سرور: بخش عکس در فرم سفارش دیده می‌شود و ورودی فایل قابل‌مشاهده است", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  contexts.push(ctx);
  await ctx.addInitScript(() => { window.DOKHTYAR_CONFIG = { remote: true, apiBase: "" }; });
  const page = await ctx.newPage();
  await page.goto(base + "/index.html");
  // بدون API بودن سرور، فقط DOM فرم و پیکربندی را بررسی می‌کنیم؛ هیچ فراخوانی Photo Store لازم نیست
  await waitFor(() => page.evaluate(() => Boolean(document.getElementById("orderPhotoField"))), "رندر فرم سفارش");
  assert.equal(await page.evaluate(() => window.DOKHTYAR_CONFIG.remote), true, "پیکربندی حالت سرور باید فعال باشد");
  // عکس سفارش در حالت سرور با آپلود به API ذخیره می‌شود؛ فرم باید ورودی عکس را نشان دهد
  assert.equal(await page.evaluate(() => document.getElementById("orderPhotoField").hidden), false);
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById("orderPhotoField")).display !== "none"), true);
});
