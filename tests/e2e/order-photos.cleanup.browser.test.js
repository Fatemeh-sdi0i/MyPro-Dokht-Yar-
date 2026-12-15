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
  // پیش‌فرض: تأیید؛ در تست‌هایی که انصراف لازم است page.dialogMode = "dismiss" می‌شود
  page.dialogMode = "accept";
  page.on("dialog", (d) => (page.dialogMode === "dismiss" ? d.dismiss() : d.accept()));
  await page.goto(base + "/index.html");
  await waitFor(() => page.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady())), "آماده شدن حالت محلی");
  return page;
}

// locksOffAfterSave: ابتدا با قفل عادی داده ذخیره می‌شود، سپس صفحه با نبود Web Locks دوباره باز می‌شود
// (در نبود قفل، حالت محلی فقط‌خواندنی است و هیچ‌چیز ذخیره نمی‌شود؛ پس ذخیره‌ی اولیه باید پیش از آن انجام شود)
async function openLocal(init, { locksOffAfterSave = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  contexts.push(ctx);
  if (init && !locksOffAfterSave) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  const errors = [];
  await bootPage(page, errors);
  await page.evaluate(async () => { LocalStore.save(state); await LocalStore.flush(); });
  await waitFor(() => page.evaluate(() => Boolean(localStorage.getItem("dokhtyar.v3"))), "ذخیره‌ی حالت");
  if (init && locksOffAfterSave) {
    await ctx.addInitScript(init);
    await page.reload();
    await waitFor(() => page.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady())), "آماده شدن حالت محلی بدون قفل");
  }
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

const fillOrder = (page, customer = "مریم آزمایشی") => page.fill("#orderForm [name=customer]", customer).then(() => page.fill("#orderForm [name=description]", "مانتو آزمایشی"));
const previewCount = (page) => page.evaluate(() => document.querySelectorAll("#orderPhotoGrid img").length);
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
  }, { locksOffAfterSave: true });
  const id = await nextId(page);
  await putOrphan(page, id, 1);
  await submitWithPhotoExpectLeftover(page);
  // بدون قفل مشترک، بررسی هم برای پاک‌سازی انجام نمی‌شود: پیام همان لحظه می‌آید و تأیید حذف نشان داده نمی‌شود
  await page.click("#leftoverReviewBtn");
  await waitFor(async () => (await msg(page)).includes("در این مرورگر امن نیست"), "پیام نبود قفل");
  assert.equal(await confirmVisible(page), false, "تأیید حذف نشان داده نمی‌شود");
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

test("دو تب با state قدیمی (عکس‌دار): پیام شماره‌ی استفاده‌شده، بدون پیشنهاد پاک‌سازی؛ سفارش و عکس A دست‌نخورده", async () => {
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
  await b.page.click("#orderForm button[type=submit]").catch(() => {});
  await waitFor(async () => (await msg(b.page)).includes("قبلاً برای یک سفارش ثبت‌شده"), "پیام شماره‌ی استفاده‌شده");
  assert.equal(await b.page.evaluate(() => document.getElementById("leftoverReviewBtn").hidden), true);
  assert.equal(await b.page.evaluate(() => !document.getElementById("staleReloadBtn").hidden), true);
  assert.equal(await photoCount(b.page, id), 1, "عکس سفارش A نباید حذف شود");
});

test("تب B با state قدیمی و بدون عکس: ثبت متوقف می‌شود، B چیزی نمی‌نویسد و سفارش A دست‌نخورده می‌ماند", async () => {
  const a = await openLocal();
  const idX = await nextId(a.page);
  // تب B پیش از ثبت A باز می‌شود تا state قدیمی داشته باشد
  const b = await secondTab(a.ctx);
  // تب A: سفارش همراه عکس با شماره‌ی X
  await openOrderForm(a.page);
  await a.page.setInputFiles("#orderPhotoInput", [JPG]);
  await waitFor(async () => (await a.page.evaluate(() => document.querySelectorAll("#orderPhotoGrid img").length)) === 1, "پیش‌نمایش A");
  await fillOrder(a.page, "مشتری الف");
  await a.page.click("#orderForm button[type=submit]");
  await waitFor(async () => (await orderCount(a.page)) === 6, "ثبت سفارش A");
  // تب B با state قدیمی، بدون عکس
  assert.equal(await nextId(b.page), idX, "تب B باید هنوز شماره‌ی قدیمی را ببیند");
  await openOrderForm(b.page);
  await fillOrder(b.page, "مشتری ب");
  const bBefore = await orderCount(b.page);
  await b.page.click("#orderForm button[type=submit]");
  await waitFor(async () => (await msg(b.page)).includes("قبلاً برای یک سفارش ثبت‌شده"), "پیام شماره‌ی استفاده‌شده");
  assert.equal(await orderCount(b.page), bBefore, "B نباید سفارش جدید در state خود بسازد");
  const stored = await a.page.evaluate(async () => (await LocalStore.readPlain()).orders.filter((o) => o.customer.startsWith("مشتری")).map((o) => o.id + "|" + o.customer));
  assert.deepEqual(stored, [idX + "|مشتری الف"], "فقط سفارش A باید در storage باشد");
  assert.equal(await photoCount(a.page, idX), 1, "عکس A باید دست‌نخورده و به شماره‌ی A وصل بماند");
  assert.deepEqual(b.errors, []);
});

test("تازه‌سازی با تأیید: انصراف عکس‌های B را نگه می‌دارد؛ تأیید صفحه را تازه می‌کند و ثبت بعدی شماره‌ی جدید می‌گیرد", async () => {
  const a = await openLocal();
  const idX = await nextId(a.page);
  const b = await secondTab(a.ctx); // پیش از ثبت A
  await openOrderForm(a.page);
  await a.page.setInputFiles("#orderPhotoInput", [JPG]);
  await waitFor(async () => (await a.page.evaluate(() => document.querySelectorAll("#orderPhotoGrid img").length)) === 1, "پیش‌نمایش A");
  await fillOrder(a.page, "مشتری الف");
  await a.page.click("#orderForm button[type=submit]");
  await waitFor(async () => (await orderCount(a.page)) === 6, "ثبت سفارش A");

  await submitWithPhotoExpectLeftover(b.page); // عکس B، شماره‌ی X قدیمی
  await waitFor(async () => (await msg(b.page)).includes("قبلاً برای یک سفارش ثبت‌شده"), "پیام شماره‌ی استفاده‌شده");
  await b.page.evaluate(() => { window.__mark = 1; });

  // انصراف: صفحه تازه نمی‌شود و پیش‌نمایش می‌ماند
  b.page.dialogMode = "dismiss";
  await b.page.click("#staleReloadBtn");
  await sleep(600);
  assert.equal(await b.page.evaluate(() => window.__mark), 1, "با انصراف، صفحه نباید تازه شود");
  assert.equal(await previewCount(b.page), 1, "پیش‌نمایش عکس B باید بماند");

  // تأیید: صفحه تازه می‌شود و پیش‌نمایش‌ها (با اطلاع کاربر) پاک می‌شوند
  b.page.dialogMode = "accept";
  await Promise.all([b.page.waitForEvent("load"), b.page.click("#staleReloadBtn")]);
  await waitFor(async () => {
    try { return await b.page.evaluate(() => Boolean(window.LocalStore && LocalStore.isReady()) && window.__mark === undefined); } catch (e) { return false; }
  }, "آماده شدن بعد از تازه‌سازی");
  assert.equal(await previewCount(b.page), 0);

  // ثبت دوباره در تب تازه: شماره‌ی جدید، بدون تداخل با سفارش A
  await openOrderForm(b.page);
  await fillOrder(b.page, "مشتری ب");
  const before = await orderCount(b.page);
  await b.page.click("#orderForm button[type=submit]");
  await waitFor(async () => (await orderCount(b.page)) === before + 1, "ثبت بعد از تازه‌سازی");
  const newId = await b.page.evaluate(() => state.orders[0].id);
  assert.notEqual(newId, idX, "شماره‌ی سفارش جدید نباید با A یکی باشد");
  assert.equal(await photoCount(b.page, idX), 1, "عکس A سر جای خودش است");
});
