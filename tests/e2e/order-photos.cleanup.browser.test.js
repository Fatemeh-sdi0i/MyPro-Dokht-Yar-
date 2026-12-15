// تست مرورگری پاک‌سازی عکس باقی‌مانده (PR C، نسخه‌ی حداقلی): فقط شماره‌ی مشخص، فقط با تأیید،
// سفارش‌های حذف‌شده‌ی نرم یتیم نیستند، state نامعتبر و نبود Web Locks مانع حذف می‌شوند، و دو تب با قفل مشترک.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = process.env.DOKHTYAR_ROOT || path.resolve(__dirname, "../..");
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json" };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "dokhtyar-cleanup-"));

let server, base, browser, JPG;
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
  browser = await chromium.launch();
  const pg = await (await browser.newContext()).newPage();
  const url = await pg.evaluate(() => {
    const c = document.createElement("canvas"); c.width = 320; c.height = 240;
    const x = c.getContext("2d"); x.fillStyle = "#c7a47d"; x.fillRect(0, 0, 320, 240);
    return c.toDataURL("image/jpeg", 0.9);
  });
  JPG = path.join(TMP, "a.jpg");
  fs.writeFileSync(JPG, Buffer.from(url.split(",")[1], "base64"));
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

async function bootPage(page, errors) {
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("dialog", (d) => d.accept());
  await page.goto(base + "/index.html");
  await waitFor(() => page.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady())), "آماده شدن حالت محلی");
  return page;
}

async function openLocal(init) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  contexts.push(ctx);
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  const errors = [];
  await bootPage(page, errors);
  await page.evaluate(async () => { LocalStore.save(state); await LocalStore.flush(); });
  await waitFor(() => page.evaluate(() => Boolean(localStorage.getItem("dokhtyar.v3"))), "ذخیره‌ی حالت");
  return { ctx, page, errors };
}

// تب دوم در همان مرورگر: IndexedDB و localStorage مشترک‌اند
async function secondTab(ctx) {
  const page = await ctx.newPage();
  const errors = [];
  await bootPage(page, errors);
  return { page, errors };
}

async function openOrderForm(page) {
  await page.click('.nav-item[data-page="orders"]');
  await page.click("#addOrderBtn");
  await page.waitForSelector("#orderForm.show");
}

const fillOrder = (page) => page.fill("#orderForm [name=customer]", "مریم آزمایشی").then(() => page.fill("#orderForm [name=description]", "مانتو آزمایشی"));
const nextId = (page) => page.evaluate(() => nextOrderId());
const photoCount = (page, id) => page.evaluate((o) => PhotoStore.listPhotos(o).then((l) => l.length), id);
const orderCount = (page) => page.evaluate(() => state.orders.length);
const msg = (page) => page.evaluate(() => document.getElementById("orderPhotoMsg").textContent);
const leftoverVisible = (page) => page.evaluate(() => !document.getElementById("orderLeftover").hidden);
const confirmVisible = (page) => page.evaluate(() => !document.getElementById("leftoverConfirmBox").hidden);
const infoText = (page) => page.evaluate(() => document.getElementById("leftoverInfo").textContent);

// عکس باقی‌مانده‌ی ساختگی برای یک شماره، همان‌طور که یک ثبت قطع‌شده می‌گذارد
async function putOrphan(page, id, n = 1) {
  for (let i = 0; i < n; i += 1) {
    await page.evaluate(async ([o, b]) => PhotoStore.putPhoto(o, new Uint8Array(b)), [id, [1, 2, 3]]);
  }
}

// فرم سفارش با یک عکس را باز می‌کند و ثبت را می‌زند؛ انتظار داریم یتیم جلوی آن را بگیرد
async function submitWithPhotoExpectLeftover(page) {
  await openOrderForm(page);
  await page.setInputFiles("#orderPhotoInput", [JPG]);
  await waitFor(async () => (await page.evaluate(() => document.querySelectorAll("#orderPhotoGrid img").length)) === 1, "پیش‌نمایش");
  await fillOrder(page);
  await page.click("#orderForm button[type=submit]");
  await waitFor(() => leftoverVisible(page), "نمایش بخش عکس باقی‌مانده");
}

test("یتیم شماره‌ی بعدی: ثبت با عکس متوقف می‌شود، سفارش ساخته نمی‌شود و عکس یتیم دست‌نخورده است", async () => {
  const { page, errors } = await openLocal();
  const id = await nextId(page);
  await putOrphan(page, id, 1);
  const before = await orderCount(page);
  await submitWithPhotoExpectLeftover(page);
  assert.equal(await orderCount(page), before);
  assert.equal(await photoCount(page, id), 1);
  assert.match(await msg(page), /از ثبت قبلی عکس مانده است/);
  assert.deepEqual(errors, []);
});

test("سفارش بدون عکس هم به یتیم می‌خورد و عکس به سفارش جدید وصل نمی‌شود", async () => {
  const { page } = await openLocal();
  const id = await nextId(page);
  await putOrphan(page, id, 1);
  await openOrderForm(page);
  await fillOrder(page);
  const before = await orderCount(page);
  await page.click("#orderForm button[type=submit]");
  await waitFor(() => leftoverVisible(page), "نمایش بخش عکس باقی‌مانده");
  assert.equal(await orderCount(page), before, "سفارش بدون عکس نباید ساخته شود");
  assert.equal(await photoCount(page, id), 1, "عکس یتیم نباید به این سفارش برسد");
});

test("بررسی و تأیید: تعداد و حجم نمایش داده می‌شود، فقط عکس همان شماره حذف می‌شود و ثبت دوباره کار می‌کند", async () => {
  const { page } = await openLocal();
  const id = await nextId(page);
  await putOrphan(page, id, 2);
  const other = "۱۴۰۵-۰۹۹";
  await putOrphan(page, other, 1);
  await submitWithPhotoExpectLeftover(page);

  await page.click("#leftoverReviewBtn");
  await waitFor(() => confirmVisible(page), "نمایش تأیید");
  assert.match(await infoText(page), /۲ عکس با حجم/);
  assert.equal(await photoCount(page, id), 2, "بررسی نباید چیزی حذف کند");

  await page.click("#leftoverDeleteBtn");
  await waitFor(async () => (await msg(page)).includes("۲ عکس باقی‌مانده حذف شد"), "پیام حذف");
  assert.equal(await photoCount(page, id), 0);
  assert.equal(await photoCount(page, other), 1, "عکس شماره‌ی دیگر نباید حذف شود");
  assert.equal(await leftoverVisible(page), false);

  const before = await orderCount(page);
  await page.click("#orderForm button[type=submit]");
  await waitFor(async () => (await orderCount(page)) === before + 1, "ثبت سفارش بعد از پاک‌سازی");
  assert.equal(await photoCount(page, id), 1, "فقط عکس جدید این ثبت باید باشد");
});

test("انصراف: بعد از بررسی، با انصراف هیچ عکسی حذف نمی‌شود", async () => {
  const { page } = await openLocal();
  const id = await nextId(page);
  await putOrphan(page, id, 1);
  await submitWithPhotoExpectLeftover(page);
  await page.click("#leftoverReviewBtn");
  await waitFor(() => confirmVisible(page), "نمایش تأیید");
  await page.click("#leftoverCancelBtn");
  assert.equal(await confirmVisible(page), false);
  assert.equal(await photoCount(page, id), 1);
});

test("state نامعتبر: بررسی و حذف انجام نمی‌شود و عکس‌ها دست‌نخورده می‌مانند", async () => {
  const { page } = await openLocal();
  const id = await nextId(page);
  await putOrphan(page, id, 1);
  await submitWithPhotoExpectLeftover(page);
  await page.evaluate(() => { window.knownOrderIdsVerified = async () => null; });
  await page.click("#leftoverReviewBtn");
  await waitFor(async () => (await msg(page)).includes("کامل و معتبر خوانده نشد"), "پیام state نامعتبر");
  assert.equal(await confirmVisible(page), false);
  assert.equal(await photoCount(page, id), 1);
});

test("سفارش حذف‌شده‌ی نرم هرگز یتیم نیست: بررسی و پاک‌سازی آن را رد می‌کنند و عکسش می‌ماند", async () => {
  const { page } = await openLocal();
  const id = await nextId(page);
  await putOrphan(page, id, 1);
  await page.evaluate(async (o) => {
    state.orders.unshift({ id: o, customerId: "c-del", customer: "حذف‌شده", type: "suit", desc: "x", created: "", due: "", status: "ready", price: 0, deletedAt: new Date().toISOString() });
    await LocalStore.saveConfirmed(state);
  }, id);
  const res = await page.evaluate(async (o) => {
    const insp = await OrderPhotos.inspectLeftover({ orderId: o, PhotoStore, loadKnownIds: knownOrderIdsVerified });
    const clr = await OrderPhotos.clearLeftover({ orderId: o, PhotoStore, locks: navigator.locks, loadKnownIds: knownOrderIdsVerified });
    return { inspect: insp.code, clear: clr.code, kept: state.orders.some((x) => x.id === o && x.deletedAt) };
  }, id);
  assert.equal(res.inspect, "order_exists");
  assert.equal(res.clear, "order_exists");
  assert.equal(res.kept, true, "سفارش حذف‌شده‌ی نرم باید همچنان موجود و قابل بازیابی بماند");
  assert.equal(await photoCount(page, id), 1);
});

test("نبود Web Locks: پاک‌سازی انجام نمی‌شود، پیام داده می‌شود و عکس‌ها می‌مانند", async () => {
  const { page } = await openLocal(() => {
    Object.defineProperty(navigator, "locks", { value: undefined, configurable: true });
  });
  const id = await nextId(page);
  await putOrphan(page, id, 1);
  await submitWithPhotoExpectLeftover(page);
  await page.click("#leftoverReviewBtn");
  await waitFor(() => confirmVisible(page), "نمایش تأیید");
  await page.click("#leftoverDeleteBtn");
  await waitFor(async () => (await msg(page)).includes("در این مرورگر امن نیست"), "پیام نبود قفل");
  assert.equal(await photoCount(page, id), 1);
});

test("دو تب: وقتی تب دیگر قفل را در دست دارد، پاک‌سازی busy است؛ پس از آزادسازی، دوباره انجام می‌شود", async () => {
  const a = await openLocal();
  const id = await nextId(a.page);
  await putOrphan(a.page, id, 1);
  const b = await secondTab(a.ctx);
  await submitWithPhotoExpectLeftover(b.page);

  // تب A قفل مشترک را نگه می‌دارد (مثل یک ثبت در حال اجرا)
  await a.page.evaluate(() => {
    window.__release = null;
    window.__held = navigator.locks.request(OrderPhotos.LOCK_NAME, () => new Promise((r) => { window.__release = r; }));
  });
  await sleep(50);

  await b.page.click("#leftoverReviewBtn");
  await waitFor(() => confirmVisible(b.page), "نمایش تأیید در تب دوم");
  await b.page.click("#leftoverDeleteBtn");
  await waitFor(async () => (await msg(b.page)).includes("در تب دیگری"), "پیام busy");
  assert.equal(await photoCount(b.page, id), 1, "در حالت busy چیزی حذف نشود");

  await a.page.evaluate(() => { window.__release(); return window.__held; });

  await b.page.click("#leftoverReviewBtn");
  await waitFor(() => confirmVisible(b.page), "نمایش تأیید دوباره");
  await b.page.click("#leftoverDeleteBtn");
  await waitFor(async () => (await msg(b.page)).includes("حذف شد"), "حذف پس از آزادسازی");
  assert.equal(await photoCount(b.page, id), 0);
});

test("دو تب با state قدیمی: سفارشی که تب دیگر ثبت کرده، عکسش را یتیم نشان نمی‌دهد", async () => {
  const a = await openLocal();
  const id = await nextId(a.page);
  await putOrphan(a.page, id, 1);
  const b = await secondTab(a.ctx);
  await submitWithPhotoExpectLeftover(b.page);
  // تب A سفارشی با همین شماره را ثبت می‌کند؛ state تب B از این خبر ندارد
  await a.page.evaluate(async (o) => {
    state.orders.unshift({ id: o, customerId: "c-a", customer: "تب A", type: "suit", desc: "x", created: "", due: "", status: "ready", price: 0 });
    await LocalStore.saveConfirmed(state);
  }, id);
  await b.page.click("#leftoverReviewBtn");
  await waitFor(async () => (await msg(b.page)).includes("یتیم نیستند"), "پیام سفارش موجود");
  assert.equal(await leftoverVisible(b.page), false);
  assert.equal(await photoCount(b.page, id), 1, "عکس سفارشی که ثبت شده نباید حذف شود");
});

test("سفارش بدون عکس در حالت فقط‌نشست (نوشتن تأییدشده false): ثبت قبلی حفظ می‌شود و سفارش برنمی‌گردد", async () => {
  const { page, errors } = await openLocal();
  await page.evaluate(() => { LocalStore.saveConfirmed = async () => false; });
  await openOrderForm(page);
  await fillOrder(page);
  const before = await orderCount(page);
  await page.click("#orderForm button[type=submit]");
  await waitFor(async () => (await orderCount(page)) === before + 1, "ثبت سفارش بدون عکس");
  assert.deepEqual(errors, []);
});
