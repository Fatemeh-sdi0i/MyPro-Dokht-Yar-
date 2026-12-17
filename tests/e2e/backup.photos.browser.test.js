// تست مرورگری سرتاسری پشتیبان و بازگردانی با عکس‌های سفارش (R4) از طریق رابط واقعی.
// مرورگر با BROWSER انتخاب می‌شود (پیش‌فرض chromium). دادهٔ نمونه؛ عکس واقعی نیست.
// نکته‌ی طراحی: پشتیبان فقط داده‌ی برنامه (سفارش‌ها، uid آن‌ها) را دارد. عکس‌ها و دفتر ارجاع‌ها روی همان دستگاه می‌مانند؛
// بازگردانی هرگز ارجاع یا ردیف عکس را جایگزین یا حذف نمی‌کند.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const playwright = require("playwright");
const { probeCapabilities, runGated } = require("./engine-capabilities.js");
const { openSettingsDetails } = require("./settings-helpers");

const ROOT = process.env.DOKHTYAR_ROOT || path.resolve(__dirname, "../..");
const ENGINE = process.env.BROWSER || "chromium"; // chromium | firefox | webkit (CI: browser-compat)
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json" };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dokhtyar-bkphotos-"));
const U1 = "u" + "1".repeat(32);
const U2 = "u" + "2".repeat(32);
const U3 = "u" + "3".repeat(32);
const LEG = "1405-950";

let server, base, browser;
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
  fs.rmSync(tmp, { recursive: true, force: true });
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, label, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await fn()) return; await sleep(120); }
  throw new Error("زمان انتظار تمام شد: " + label);
}

// دستگاه: زمینه‌ی جدا (localStorage و IndexedDB جدا). هر دستگاه خطاهای صفحه را جمع می‌کند.
async function openDevice() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  contexts.push(ctx);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("dialog", (d) => (d.type() === "prompt" ? d.accept("بازگردانی") : d.accept()));
  await page.goto(base + "/index.html");
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  await waitFor(() => page.evaluate(() => LocalStore.isReady()), "آماده شدن حالت محلی");
  return { page, errors };
}

// سفارش با uid و n عکس، از همان مسیر ثبت واقعی (saveOrderPhotos)
async function addOrderWithPhotos(page, uid, number, n) {
  return page.evaluate(async ({ uid, number, n }) => {
    const photos = Array.from({ length: n }, (_, i) => new Uint8Array([i + 1, 7, 7]));
    const res = await OrderPhotos.saveOrderPhotos({
      LocalStore, PhotoStore, ownerUid: uid, photos,
      applyState: async (tx) => {
        state.orders.unshift({ orderUid: uid, id: number, customer: "نمونه", type: "sewing", desc: "د", status: "new", price: 1, created: "۱۴۰۵/۰۸/۱۰", due: "۱۴۰۵/۰۸/۱۴", customerId: state.customers[0].id });
        await tx.commit(state);
      },
    });
    return res.ok === true;
  }, { uid, number, n });
}

// سفارش با uid بدون عکس (saveOrderPhotos برای صفر عکس چیزی نمی‌نویسد؛ پس مستقیم تثبیت می‌شود)
async function addOrderOnly(page, uid, number) {
  await page.evaluate(async ({ uid, number }) => {
    state.orders.unshift({ orderUid: uid, id: number, customer: "نمونه", type: "sewing", desc: "د", status: "new", price: 1, created: "۱۴۰۵/۰۸/۱۰", due: "۱۴۰۵/۰۸/۱۴", customerId: state.customers[0].id });
    await LocalStore.runExclusive(async (tx) => tx.commit(state));
  }, { uid, number });
}

// سفارش قدیمی بدون uid (مثل داده‌ی پیش از R2)
async function addLegacyOrder(page, number) {
  await page.evaluate(async (number) => {
    state.orders.unshift({ id: number, customer: "قدیمی", type: "sewing", desc: "د", status: "new", price: 1, created: "۱۴۰۴/۰۱/۰۱", due: "۱۴۰۴/۰۱/۰۲", customerId: state.customers[0].id });
    await LocalStore.runExclusive(async (tx) => tx.commit(state));
  }, number);
}

const snapshot = (page) => page.evaluate(async () => {
  const rows = await PhotoStore.scanRows();
  const model = await OrderPhotos.readModel({ LocalStore, PhotoStore });
  const cls = await OrderPhotos.classify({ LocalStore, PhotoStore });
  return {
    orders: state.orders.map((o) => ({ id: o.id, uid: o.orderUid || null })),
    rows: rows.map((r) => ({ id: r.id, v: r.v, owner: r.ownerUid, orderId: r.orderId })),
    model: model.orders,
    counts: cls.counts,
    refsEntries: cls.items.map((i) => ({ uid: i.uid, id: i.id, class: i.class })),
  };
});

async function exportBackup(page) {
  await page.click('.nav-item[data-page="settings"]');
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#exportBtn")]);
  const file = path.join(tmp, `backup-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  await dl.saveAs(file);
  return file;
}

async function restoreFrom(page, file) {
  await page.click('.nav-item[data-page="settings"]');
  await page.setInputFiles("#backupCheckFile", file);
  await openSettingsDetails(page);
  await page.click("#backupCheckBtn");
  await waitFor(async () => (await page.evaluate(() => document.body.innerText)).includes("فایل ساده معتبر است"), "بررسی فایل");
  await openSettingsDetails(page);
  await page.click("#backupRestoreBtn");
  try {
    await waitFor(async () => (await page.evaluate(() => document.body.innerText)).includes("بازگردانی شد"), "پیام موفقیت بازگردانی");
  } catch (err) {
    const msg = await page.evaluate(() => document.querySelector("#backupMsg")?.textContent || "");
    throw new Error(err.message + " | پیام پشتیبان: " + msg);
  }
}

// قابلیت‌های موتور: اگر نباشد، آزمون انتظار امن را اجرا می‌کند (skip نمی‌شود)
let CAPS = { cryptoKeyIdb: false, jpegCanvas: false };
function photoGated(name, needs, durable) {
  test(name, () => runGated(name, needs, durable, { caps: CAPS, browser, base }));
}

photoGated("همان دستگاه: بازگردانی سفارش‌های حذف‌شده‌ی بعد از پشتیبان، ارجاع عکس‌های دیگر را پاک نمی‌کند و عکس یتیم را حذف نمی‌کند", ['key'], async () => {
  const { page, errors } = await openDevice();
  await addOrderWithPhotos(page, U1, "1405-001", 2);
  await addOrderOnly(page, U2, "1405-002");
  await addLegacyOrder(page, LEG);
  const backup = await exportBackup(page);

  await addOrderWithPhotos(page, U3, "1405-003", 1);
  const before = await snapshot(page);
  assert.ok(before.rows.some((r) => r.owner === U3), "عکس سفارش بعد از پشتیبان ثبت شده");

  await restoreFrom(page, backup);
  await page.waitForTimeout(300);
  const after = await snapshot(page);

  assert.equal(after.orders.some((o) => o.uid === U3), false, "سفارش بعد از پشتیبان بازگردانده شد");
  assert.deepEqual(after.rows.filter((r) => r.owner === U1).length, 2, "عکس‌های سفارش U1 سر جایشان‌اند");
  assert.equal(after.rows.filter((r) => r.owner === U3).length, 1, "عکس سفارش حذف‌شده حذف نشده (یتیم نشده، فقط گزارش شده)");
  assert.equal(after.model[U1] && after.model[U1].state, "ok", "ارجاع U1 دست‌نخورده");
  assert.equal(after.counts.B, 1, "عکس سفارش حذف‌شده در دسته‌ی B است");
  assert.equal(after.counts.A, 2);
  assert.ok(after.orders.some((o) => o.uid === U2), "سفارش بدون عکس U2 در پشتیبان بوده و ماند");
  assert.deepEqual(errors, []);

  // بررسی: حذف فقط با تأیید دو مرحله‌ای و فقط همان عکس
  await page.click('.nav-item[data-page="settings"]');
  await page.waitForSelector('#photoCheckList [data-act="delete"]', { timeout: 10000 });
  await page.click('#photoCheckList [data-act="delete"]');
  await page.waitForSelector('#photoCheckList [data-act="confirm-delete"]', { timeout: 10000 });
  await page.click('#photoCheckList [data-act="confirm-delete"]');
  await waitFor(async () => (await snapshot(page)).rows.filter((r) => r.owner === U3).length === 0, "حذف عکس B پس از تأیید");
  const final = await snapshot(page);
  assert.equal(final.rows.filter((r) => r.owner === U1).length, 2, "عکس‌های سالم نرفتند");
  assert.deepEqual(errors, []);
});

photoGated("دستگاه دیگر بدون عکس: uid سفارش‌ها و سفارش قدیمی بازمی‌گردد؛ هیچ ارجاعی ساخته نمی‌شود و پنل پنهان است", ['key'], async () => {
  const src = await openDevice();
  await addOrderWithPhotos(src.page, U1, "1405-011", 2);
  await addLegacyOrder(src.page, LEG);
  const backup = await exportBackup(src.page);

  const dst = await openDevice();
  await restoreFrom(dst.page, backup);
  await dst.page.waitForTimeout(300);
  const s = await snapshot(dst.page);
  assert.deepEqual(s.orders.find((o) => o.id === "1405-011"), { id: "1405-011", uid: U1 }, "uid سفارش حفظ شد");
  assert.deepEqual(s.orders.find((o) => o.id === LEG), { id: LEG, uid: null }, "سفارش قدیمی بدون uid ماند");
  assert.deepEqual(s.rows, [], "عکسی منتقل نشده (عکس‌ها محلی‌اند)");
  assert.deepEqual(s.refsEntries, [], "هیچ ارجاعی بدون عکس ساخته نمی‌شود");
  assert.deepEqual(s.model, { [U1]: { state: "ok", count: 0, reasons: [] } }, "سفارش معتبر بدون عکس شمارش صفر دارد؛ سفارش بدون uid در مدل نیست (R3b)");
  assert.equal(await dst.page.evaluate(() => document.querySelector("#photoCheckCard").hidden), true, "پنل بررسی وقتی کاری نیست پنهان است");
  assert.deepEqual(src.errors, []);
  assert.deepEqual(dst.errors, []);
});

photoGated("سفارش قدیمی بدون uid: وصل صریح عکس قدیمی، uid تازه، و بکاپ بعدی همان uid را حمل می‌کند", ['key'], async () => {
  const { page, errors } = await openDevice();
  await addLegacyOrder(page, LEG);
  await page.evaluate(async (leg) => {
    const legacy = await PhotoStore.testing.putLegacy(leg, new Uint8Array([5, 5, 5]));
  }, LEG);
  await page.click('.nav-item[data-page="settings"]');
  await waitFor(() => page.evaluate(() => !document.querySelector("#photoCheckCard").hidden), "نمایش پنل");
  await page.click('#photoCheckList [data-act="attach"]');
  await page.waitForSelector("#photoCheckList select[data-target]", { timeout: 10000 });
  // گزینه‌ی سفارش قدیمی «(قدیمی)» است
  const value = await page.$eval("#photoCheckList select[data-target]", (sel, leg) => [...sel.options].map((o) => o.value).find((v) => v === "L:" + leg), LEG);
  assert.equal(value, "L:" + LEG, "سفارش قدیمی در فهرست مقصد است");
  await page.selectOption("#photoCheckList select[data-target]", "L:" + LEG);
  await page.click('#photoCheckList [data-act="confirm-attach"]');
  await waitFor(async () => (await page.evaluate(() => state.orders.find((o) => o.id === "1405-950").orderUid || null)) !== null, "uid تازه روی سفارش قدیمی");
  const uidNow = await page.evaluate(() => state.orders.find((o) => o.id === "1405-950").orderUid);
  // uid زودتر از پایان attach در state دیده می‌شود؛ وضعیت نهایی: ردیف جدید با مالک uid نوشته شده
  // و ردیف قدیمی حذف شده است (refs پیش از حذف نوشته می‌شود). تا رسیدن به این وضعیت صبر می‌کنیم.
  await waitFor(async () => page.evaluate(async (u) => {
    const rows = await PhotoStore.scanRows();
    return rows.every((r) => r.v !== 1) && rows.filter((r) => r.v === 2 && r.ownerUid === u).length === 1;
  }, uidNow), "ردیف قدیمی حذف و عکس با مالک جدید نوشته شود");
  const s1 = await snapshot(page);
  const uid = s1.orders.find((o) => o.id === LEG).uid;
  assert.ok(/^u[0-9a-f]{32}$/.test(uid), "uid معتبر است");
  assert.equal(s1.rows.filter((r) => r.owner === uid).length, 1, "عکس با مالک جدید ثبت شد");
  assert.equal(s1.rows.filter((r) => r.v === 1).length, 0, "ردیف قدیمی رفت");
  assert.equal(s1.model[uid].state, "ok");

  // بکاپ بعدی uid را نگه می‌دارد؛ بازگردانی روی دستگاه دیگر همان uid را می‌دهد و عکس منتقل نمی‌شود
  const backup = await exportBackup(page);
  const other = await openDevice();
  await restoreFrom(other.page, backup);
  await other.page.waitForTimeout(300);
  const s2 = await snapshot(other.page);
  assert.equal(s2.orders.find((o) => o.id === LEG).uid, uid, "uid در بکاپ و بازگردانی یکی است");
  assert.deepEqual(s2.rows, []);
  assert.deepEqual(errors, []);
});

photoGated("ثبت ناتمام در دفتر: بازگردانی مسدود است و نه سفارش‌ها و نه عکس‌ها تغییر می‌کنند", ['key'], async () => {
  const { page, errors } = await openDevice();
  await addOrderWithPhotos(page, U1, "1405-021", 1);
  const backup = await exportBackup(page);
  await addOrderWithPhotos(page, U2, "1405-022", 1);
  // یک ثبت نیمه‌کاره: دفتر attempt دارد
  await page.evaluate(async () => {
    await LocalStore.runExclusive(async (tx) => {
      const j = await tx.readJournal();
      j.attempts["a".repeat(32)] = { ownerUid: "u" + "9".repeat(32), photoIds: ["c".repeat(32)], createdAt: 1 };
      await tx.writeJournal(j);
    });
  });
  const before = await snapshot(page);
  const gate = await page.evaluate(() => LocalStore.restoreGate());
  assert.match(gate || "", /ثبت عکس نیمه‌کاره/, "بازگردانی با دفتر معلق مسدود است");
  await restoreFrom(page, backup).catch(() => {});
  await page.waitForTimeout(400);
  const after = await snapshot(page);
  assert.deepEqual(after.orders, before.orders, "سفارش‌ها تغییر نکردند");
  assert.deepEqual(after.rows, before.rows, "هیچ عکسی حذف یا منتقل نشد");
  assert.deepEqual(errors, []);
});

photoGated("ارجاع یتیم و ردیف یتیم: بازگردانی هیچ‌کدام را تغییر نمی‌دهد؛ حذف هر کدام فقط همان مورد را می‌برد", ['key'], async () => {
  const { page, errors } = await openDevice();
  const [keep, gone] = await page.evaluate(async ({ U1 }) => {
    const res = await OrderPhotos.saveOrderPhotos({
      LocalStore, PhotoStore, ownerUid: U1,
      photos: [new Uint8Array([1, 1, 1]), new Uint8Array([2, 2, 2])],
      applyState: async (tx) => {
        state.orders.unshift({ orderUid: U1, id: "1405-031", customer: "نمونه", type: "sewing", desc: "د", status: "new", price: 1, created: "۱۴۰۵/۰۸/۱۰", due: "۱۴۰۵/۰۸/۱۴", customerId: state.customers[0].id });
        await tx.commit(state);
      },
    });
    return res.photoIds;
  }, { U1 });
  await addOrderOnly(page, U2, "1405-032");
  const backup = await exportBackup(page);

  // بعد از پشتیبان: ردیف یک ارجاع حذف می‌شود (ارجاع بی‌ردیف D) و یک ردیف بی‌ارجاع (F) ساخته می‌شود
  const orphan = await page.evaluate(async ({ gone, U1, U2 }) => {
    await PhotoStore.deleteRows([{ id: gone, ownerUid: U1 }]);
    const id = PhotoStore.newPhotoId();
    await PhotoStore.putOwnedPhoto({ id, ownerUid: U2, bytes: new Uint8Array([9, 9, 9]) });
    return id;
  }, { gone, U1, U2 });
  const before = await snapshot(page);
  assert.equal(before.counts.D, 1, "ارجاع بی‌ردیف");
  assert.equal(before.counts.F, 1, "ردیف بی‌ارجاع");

  await restoreFrom(page, backup);
  await page.waitForTimeout(300);
  const after = await snapshot(page);
  assert.deepEqual(after.refsEntries, before.refsEntries, "بازگردانی ارجاع‌ها را تغییر نداد");
  assert.deepEqual(after.rows, before.rows, "بازگردانی هیچ ردیفی را حذف یا اضافه نکرد");
  assert.equal(after.counts.A, 1);
  assert.equal(after.counts.D, 1);
  assert.equal(after.counts.F, 1);

  // حذف ارجاع بی‌ردیف (با شناسه‌ی همان عکس): فقط همان ارجاع برداشته می‌شود
  await page.click('.nav-item[data-page="settings"]');
  for (const id of [gone, orphan]) {
    await page.waitForSelector(`#photoCheckList [data-act="delete"][data-id="${id}"]`, { timeout: 10000 });
    await page.click(`#photoCheckList [data-act="delete"][data-id="${id}"]`);
    await page.waitForSelector(`#photoCheckList [data-act="confirm-delete"][data-id="${id}"]`, { timeout: 10000 });
    await page.click(`#photoCheckList [data-act="confirm-delete"][data-id="${id}"]`);
    await waitFor(async () => (await snapshot(page)).rows.every((r) => r.id !== id) && (await snapshot(page)).refsEntries.every((e) => e.id !== id), "حذف " + id);
  }
  const fin = await snapshot(page);
  assert.equal(fin.counts.D, 0, "ارجاع بی‌ردیف برداشته شد");
  assert.equal(fin.counts.F, 0, "ردیف بی‌ارجاع حذف شد");
  assert.equal(fin.counts.A, 1, "عکس سالم ماند");
  assert.ok(fin.rows.some((r) => r.id === keep), "عکس سالم سر جایش است");
  assert.deepEqual(errors, []);
});
