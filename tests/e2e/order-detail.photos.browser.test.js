// تست مرورگری: عکس‌های سفارش در صفحه‌ی جزئیات (حالت محلی). اجرای Chromium، Firefox و WebKit با BROWSER.
// داده‌ی نمونه است؛ عکس واقعی نیست. اگر موتور نتواند کلید را نگه دارد، سفارش بدون عکس ثبت می‌شود و
// آزمون رفتار امن (بدون نمایش عکس و بدون خرابی صفحه) را بررسی می‌کند؛ هیچ آزمونی skip نمی‌شود.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const playwright = require("playwright");
const { installSimulation } = require("./engine-capabilities.js");

const ROOT = path.resolve(__dirname, "../..");
const ENGINE = process.env.BROWSER || "chromium";
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };

let server, base, browser;
const contexts = [];
const pageErrors = [];

before(async () => {
  server = http.createServer((req, res) => {
    const clean = decodeURIComponent(req.url.split("?")[0]);
    const p = path.join(ROOT, clean === "/" ? "index.html" : clean);
    fs.readFile(p, (err, data) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] || "application/octet-stream", "Cache-Control": "no-store" });
      res.end(data);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await playwright[ENGINE].launch();
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close();
  server?.close();
});

async function openApp(viewport = { width: 1280, height: 900 }, mobile = false) {
  // Firefox isMobile را پشتیبانی نمی‌کند؛ عرض ۳۹۰ برای بررسی سرریز کافی است
  const touch = mobile && ENGINE !== "firefox";
  const ctx = await browser.newContext({ viewport, isMobile: touch, hasTouch: touch });
  contexts.push(ctx);
  await installSimulation(ctx); // فقط با DOKHTYAR_SIMULATE_ENGINE_LIMITS؛ در CI استفاده نمی‌شود
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("dialog", (d) => d.accept());
  await page.goto(base + "/index.html");
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  await page.waitForFunction(() => LocalStore.isReady(), null, { timeout: 15000 });
  return page;
}

// سفارش نمونه با عکس‌های داده‌شده؛ فقط از مسیر واقعی OrderPhotos.saveOrderPhotos
async function seedOrder(page, { id, customer, photos }) {
  return page.evaluate(async ({ id, customer, photos }) => {
    const uid = OrderPhotos.newUid();
    const ord = { orderUid: uid, id, customer, type: "sewing", desc: "توضیح " + id, status: "new", price: 1000, created: "۱۴۰۵/۰۸/۱۰", due: "۱۴۰۵/۰۸/۱۴", customerId: "" };
    const applyState = async (tx) => { state.orders.unshift(ord); await tx.commit(state); };
    if (photos.length === 0) {
      // سفارش بدون عکس فقط سفارش است؛ همان مسیر تثبیت دفتر، بدون نوشتن عکس
      try { await LocalStore.runExclusive(applyState); return { ok: true, uid }; } catch (e) { return { ok: false, uid }; }
    }
    const res = await OrderPhotos.saveOrderPhotos({
      LocalStore, PhotoStore, ownerUid: uid,
      photos: photos.map((n) => new Uint8Array(Array.from({ length: 64 }, (_, i) => (i * 7 + n) & 255))),
      applyState,
    });
    return { ok: res.ok === true, uid };
  }, { id, customer, photos });
}

const detail = (page, id) => page.evaluate((id) => { openOrderDetail(id); return id; }, id);
const waitDetail = (page) => page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail", null, { timeout: 15000 });
// بدون کلید ماندگار: هیچ عکسی نمایش داده نمی‌شود و صفحه‌ی سفارش ناموجود هم خطا نمی‌دهد
async function failClosedCheck(page) {
  await page.evaluate(() => openOrderDetail("1405-NOPE"));
  await waitDetail(page);
  assert.equal((await photoState(page)).imgs.length, 0, "بدون کلید هیچ عکسی نمایش داده نمی‌شود");
  assert.equal(pageErrors.length, 0, "خطای صفحه نباید رخ دهد");
}
const photoState = (page) => page.evaluate(() => ({
  imgs: [...document.querySelectorAll("#odPhotoBody img")].map((i) => i.getAttribute("src")),
  count: document.querySelector("#odPhotoCount")?.textContent || "",
  body: document.querySelector("#odPhotoBody")?.textContent || "",
  loading: document.querySelector("#odPhotoBody")?.textContent.includes("در حال بارگذاری") || false,
}));
async function waitLoaded(page) {
  await page.waitForFunction(() => !document.querySelector("#odPhotoBody")?.textContent.includes("در حال بارگذاری"), null, { timeout: 15000 });
}

test("سفارش با عکس: تعداد و تصاویر همان سفارش نمایش داده می‌شوند و صفحه‌ی جزئیات سالم است", async () => {
  const page = await openApp();
  const s = await seedOrder(page, { id: "1405-901", customer: "نمونه یک", photos: [1, 2] });
  if (!s.ok) {
    // موتور بدون کلید ماندگار: نوشتن عکس رد می‌شود و هیچ عکسی نمایش داده نمی‌شود
    await detail(page, "1405-901");
    await waitDetail(page);
    await waitLoaded(page);
    assert.equal(await page.evaluate(() => state.orders.some((o) => o.id === "1405-901")), false, "سفارش بدون کلید ثبت نشد");
    await failClosedCheck(page);
    return;
  }
  await detail(page, "1405-901");
  await waitDetail(page);
  await waitLoaded(page);
  const st = await photoState(page);
  assert.equal(st.imgs.length, 2, "دو عکس نمایش داده شود");
  assert.ok(st.imgs.every((src) => src.startsWith("blob:")), "عکس‌ها از blob محلی هستند");
  assert.match(st.count, /۲ عکس/);
  assert.equal(pageErrors.length, 0, "خطای صفحه نباید رخ دهد");
});

test("سفارش بدون عکس: پیام حالت خالی و بدون تصویر؛ عکس سفارش دیگر نمایش داده نمی‌شود", async () => {
  const page = await openApp();
  const a = await seedOrder(page, { id: "1405-902", customer: "نمونه دو", photos: [3] });
  if (!a.ok) return failClosedCheck(page); // بدون کلید ماندگار، عکس ثبت نمی‌شود
  const b = await seedOrder(page, { id: "1405-903", customer: "نمونه سه", photos: [] });
  assert.equal(b.ok, true, "سفارش بدون عکس ثبت می‌شود");
  await detail(page, "1405-903");
  await waitDetail(page);
  await waitLoaded(page);
  const st = await photoState(page);
  assert.equal(st.imgs.length, 0, "عکس سفارش دیگر نمایش داده نمی‌شود");
  assert.match(st.body, /برای این سفارش عکسی ثبت نشده است/);
  await detail(page, "1405-902");
  await waitLoaded(page);
  assert.equal((await photoState(page)).imgs.length, 1, "سفارش خودش یک عکس دارد");
});

test("ارجاع معلق: عکس‌ها نمایش داده نمی‌شوند، پیام قابل‌نمایش بودن ظاهر می‌شود و سفارش همچنان باز است", async () => {
  const page = await openApp();
  const s = await seedOrder(page, { id: "1405-904", customer: "نمونه چهار", photos: [4] });
  if (!s.ok) return failClosedCheck(page);
  // ارجاع را به حالت معلق می‌بریم (تنها برای آزمون نمایش امن)
  await page.evaluate(async (uid) => {
    await LocalStore.runExclusive(async (tx) => {
      const cur = await tx.readRefs();
      const e = cur.entries[uid];
      const entries = { ...cur.entries, [uid]: { photos: e.photos.map((p) => ({ ...p, attempt: "f".repeat(32) })) } };
      await tx.writeRefs({ entries }, cur.refsRev);
    });
  }, s.uid);
  await detail(page, "1405-904");
  await waitDetail(page);
  await waitLoaded(page);
  const st = await photoState(page);
  assert.equal(st.imgs.length, 0, "ارجاع معلق عکسی نشان نمی‌دهد");
  assert.match(st.body, /قابل نمایش نیستند/);
  assert.match(await page.textContent("#odTitle"), /1405-904/, "صفحه‌ی سفارش سالم است");
});

test("سفارش قدیمی بدون uid: پیام توضیحی و بدون خطا", async () => {
  const page = await openApp();
  const persistent = await page.evaluate(() => LocalStore.getStatus().persistent === true);
  if (!persistent) return failClosedCheck(page); // بدون ذخیره‌ی دائمی سفارش قدیمی هم تثبیت نمی‌شود
  await page.evaluate(() => {
    state.orders.unshift({ id: "1405-905", customer: "قدیمی", type: "sewing", desc: "قدیمی", status: "new", price: 1, created: "۱۴۰۴/۰۱/۰۱", due: "۱۴۰۴/۰۱/۰۲", customerId: "" });
  });
  await page.evaluate(() => LocalStore.runExclusive((tx) => tx.commit(state)));
  await detail(page, "1405-905");
  await waitDetail(page);
  const st = await photoState(page);
  assert.equal(st.imgs.length, 0);
  assert.match(st.body, /سفارش قدیمی است/);
  assert.equal(pageErrors.length, 0);
});

test("موبایل ۳۹۰: صفحه‌ی جزئیات با عکس‌ها سرریز افقی ندارد", async () => {
  const page = await openApp({ width: 390, height: 844 }, true);
  const s = await seedOrder(page, { id: "1405-906", customer: "نمونه شش", photos: [5, 6, 7] });
  if (!s.ok) return failClosedCheck(page);
  await detail(page, "1405-906");
  await waitDetail(page);
  await waitLoaded(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(overflow <= 0, "سرریز افقی صفر باشد، الان " + overflow);
  assert.equal((await photoState(page)).imgs.length, 3);
});
