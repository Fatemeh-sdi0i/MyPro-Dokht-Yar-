// تست مرورگری مهاجرت شناسه‌ی پایدار مشتری (Chromium). داده‌ها نمونه‌اند؛ کانتکست موقت است و سرور لازم نیست.
// سناریوها: مهاجرت داده‌ی قدیمی با نسخه‌ی پیش از مهاجرت، تغییر نام بدون گم‌شدن سفارش‌ها، توقف مهاجرت برای نام تکراری،
// و داده‌ی نمونه‌ی جدید که نیازی به مهاجرت ندارد.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");
const { goPage } = require("./home-nav-helpers");

const ROOT = process.env.DOKHTYAR_ROOT || path.resolve(__dirname, "../..");
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const SNAP_PREFIX = "dokhtyar.premigration.v1.";

const legacyData = (overrides = {}) => ({
  customers: [{ name: "مریم نمونه", phone: "۰۹۱۲۰۰۰۰۰۰۱", count: 1, last: "—", state: "فعال", note: "" }, { name: "نگار نمونه", phone: "", count: 0, last: "—", state: "فعال", note: "" }],
  orders: [
    { id: "۱۴۰۵-۰۰۱", customer: "مریم نمونه", type: "sewing", desc: "دوخت نمونه", created: "۱۴۰۵/۰۸/۱۰", due: "۱۴۰۵/۰۸/۱۴", status: "progress", price: 1000 },
    { id: "۱۴۰۵-۰۰۲", customer: "مریم نمونه", type: "repair", desc: "تعمیر نمونه", created: "۱۴۰۵/۰۸/۱۱", due: "۱۴۰۵/۰۸/۱۵", status: "ready", price: 500 },
    { id: "۱۴۰۵-۰۰۳", customer: "نگار نمونه", type: "sewing", desc: "دوخت دوم", created: "۱۴۰۵/۰۸/۱۲", due: "۱۴۰۵/۰۸/۱۶", status: "waiting", price: 700 },
  ],
  staff: [],
  transactions: [],
  settings: {},
  ...overrides,
});

let server, base, browser;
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
  browser = await chromium.launch();
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close();
  server?.close();
});

// داده‌ی قدیمی ساده (نسخه‌ی v2) پیش از اولین بارگذاری گذاشته می‌شود؛ هنگام راه‌اندازی به v3 منتقل می‌شود
async function openWithLegacy(legacy, extraInit = null) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  contexts.push(ctx);
  if (extraInit) await ctx.addInitScript(extraInit);
  if (legacy) {
    await ctx.addInitScript((payload) => {
      if (!sessionStorage.getItem("seeded")) {
        localStorage.setItem("dokhtyar.v2", payload);
        sessionStorage.setItem("seeded", "1");
      }
    }, JSON.stringify(legacy));
  }
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  // پیش‌فرض: هر پیام پذیرفته می‌شود؛ آزمونی که پاسخ دیگری بخواهد، page.__dialog را عوض می‌کند
  page.__dialog = (d) => d.accept();
  page.on("dialog", (d) => page.__dialog(d));
  await page.goto(base + "/index.html");
  await page.waitForSelector("body[data-ready]", { timeout: 10000 });
  await page.waitForFunction(() => document.querySelector("#saveIndicator")?.dataset.state !== "saving", null, { timeout: 5000 }).catch(() => {});
  return page;
}

async function reload(page) {
  await page.goto(base + "/index.html");
  await page.waitForSelector("body[data-ready]", { timeout: 10000 });
  await page.waitForTimeout(300);
}

const snapshotKeys = (page) => page.evaluate((p) => Object.keys(localStorage).filter((k) => k.startsWith(p)), SNAP_PREFIX);
const hidden = (page, sel) => page.evaluate((s) => document.querySelector(s).hidden, sel);

test("داده‌ی قدیمی بدون ابهام مهاجرت می‌شود، پیش از آن نسخه‌ی رمزشده‌ی جدا می‌ماند و سفارش‌ها به مشتری وصل‌اند", async () => {
  const page = await openWithLegacy(legacyData());
  assert.equal(await page.evaluate(() => state.customers.every((c) => typeof c.id === "string" && c.id.length > 0)), true);
  assert.equal(await page.evaluate(() => state.orders.every((o) => typeof o.customerId === "string")), true);
  assert.equal(await page.evaluate(() => new Set(state.customers.map((c) => c.id)).size), 2);
  const maryamId = await page.evaluate(() => state.customers.find((c) => c.name === "مریم نمونه").id);
  assert.equal(await page.evaluate((id) => state.orders.filter((o) => o.customerId === id).length, maryamId), 2);

  const keys = await snapshotKeys(page);
  assert.equal(keys.length, 1, "یک نسخه‌ی پیش از مهاجرت");
  // نسخه‌ی پیش از مهاجرت رمزشده است و داده‌ی قبلی (بدون شناسه) در آن است
  const env = await page.evaluate((k) => localStorage.getItem(k), keys[0]);
  assert.ok(!env.includes("مریم نمونه"), "متن ساده در نسخه نیست");
  const plain = JSON.parse(await page.evaluate((e) => LocalStore.testing.openAny(e, "dokhtyar.local.premigration"), env));
  assert.deepEqual(plain.customers.map((c) => c.name), ["مریم نمونه", "نگار نمونه"]);
  assert.ok(plain.customers.every((c) => c.id === undefined), "نسخه‌ی پیش از مهاجرت شناسه ندارد");

  assert.equal(await hidden(page, "#migrationText"), true, "پیام توقف نمایش داده نمی‌شود");
  assert.deepEqual(pageErrors, []);
});

test("بعد از تغییر نام مشتری، سفارش‌ها همچنان به او وصل‌اند و بعد از بارگذاری مجدد هم همین است", async () => {
  const page = await openWithLegacy(legacyData());
  const id = await page.evaluate(() => state.customers.find((c) => c.name === "مریم نمونه").id);
  const result = await page.evaluate((i) => {
    const r = CustomerLink.renameCustomer(state, i, "مریم تازه");
    persist();
    return r;
  }, id);
  assert.equal(result.ok, true);
  await page.waitForTimeout(400);
  await reload(page);
  const after = await page.evaluate((i) => ({
    name: state.customers.find((c) => c.id === i)?.name,
    linked: state.orders.filter((o) => o.customerId === i).map((o) => o.customer),
  }), id);
  assert.equal(after.name, "مریم تازه");
  assert.deepEqual(after.linked, ["مریم تازه", "مریم تازه"]);
  assert.deepEqual(pageErrors, []);
});

test("نام تکراری مهاجرت را متوقف می‌کند؛ داده تغییر نمی‌کند و حذف مشتری ثبت نمی‌شود", async () => {
  const dup = legacyData({
    customers: [{ name: "مریم نمونه", phone: "", count: 0, last: "—", state: "فعال", note: "" }, { name: "مریم نمونه", phone: "", count: 0, last: "—", state: "فعال", note: "" }],
    orders: [{ id: "۱۴۰۵-۰۰۱", customer: "مریم نمونه", type: "sewing", desc: "دوخت", created: "۱۴۰۵/۰۸/۱۰", due: "۱۴۰۵/۰۸/۱۴", status: "progress", price: 1000 }],
  });
  const page = await openWithLegacy(dup);
  assert.equal(await hidden(page, "#migrationText"), false, "پیام توقف نمایش داده می‌شود");
  assert.match(await page.evaluate(() => document.querySelector("#migrationText").textContent), /متوقف است/);
  assert.equal(await page.evaluate(() => state.customers.some((c) => c.id)), false, "شناسه‌ای ساخته نشده");
  assert.deepEqual(await snapshotKeys(page), [], "نسخه‌ی پیش از مهاجرت ساخته نشده");

  await goPage(page, "customers");
  await page.locator("#customersBody tr").first().locator("[data-delete-customer]").click();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => state.customers.filter((c) => c.deletedAt).length), 0, "حذف انجام نشد");
  assert.equal(await page.evaluate(() => state.customers.length), 2);
  assert.deepEqual(pageErrors, []);
});

test("داده‌ی نمونه‌ی تازه شناسه دارد؛ نیازی به مهاجرت و نسخه‌ی پیش از مهاجرت نیست", async () => {
  const page = await openWithLegacy(null);
  assert.equal(await page.evaluate(() => state.customers.every((c) => typeof c.id === "string")), true);
  assert.equal(await page.evaluate(() => state.orders.every((o) => typeof o.customerId === "string")), true);
  assert.deepEqual(await snapshotKeys(page), []);
  assert.equal(await hidden(page, "#migrationText"), true);
  assert.deepEqual(pageErrors, []);
});

test("ثبت سفارش برای نام جدید، مشتری تازه با شناسه می‌سازد و سفارش به همان شناسه وصل است", async () => {
  const page = await openWithLegacy(null);
  const before = await page.evaluate(() => state.customers.length);
  await page.evaluate(() => {
    const d = { customer: "پریا تازه", description: "دوخت تازه", type: "sewing", price: "۱۲۰۰", status: "waiting", due: "" };
    const link = CustomerLink.resolveCustomerForOrder(state, d.customer, () => Sync.uuid());
    state.orders.unshift({ id: nextOrderId(), customerId: link.customer.id, customer: link.customer.name, type: d.type, desc: d.description, created: TODAY_JALALI, due: "تعیین نشده", status: d.status, price: 1200 });
    persist();
  });
  assert.equal(await page.evaluate(() => state.customers.length), before + 1);
  const linked = await page.evaluate(() => {
    const o = state.orders[0];
    return state.customers.find((c) => c.id === o.customerId)?.name;
  });
  assert.equal(linked, "پریا تازه");
  assert.deepEqual(pageErrors, []);
});

// ---------- نوشتن ناموفق پس از مهاجرت: داده‌ی قبلی باید بماند ----------

// بعد از اولین نسخه‌ی پیش از مهاجرت، نوشتن کلید v3 خطا می‌دهد؛ یعنی مهاجرت در لحظه‌ی نوشتن شکست می‌خورد
const FAIL_AFTER_SNAPSHOT = () => {
  const original = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    if (key === "dokhtyar.v3") {
      for (let i = 0; i < localStorage.length; i += 1) {
        if (String(localStorage.key(i)).startsWith("dokhtyar.premigration.v1.")) throw new Error("QuotaExceededError (آزمون)");
      }
    }
    return original.call(this, key, value);
  };
};

test("اگر نوشتن داده‌ی مهاجرت‌یافته تأیید نشود، حافظه و دیسک به داده‌ی قبلی برمی‌گردند و تغییر ثبت نمی‌شود", async () => {
  const page = await openWithLegacy(legacyData(), FAIL_AFTER_SNAPSHOT);
  assert.equal(await page.evaluate(() => state.customers.some((c) => c.id)), false, "در حافظه شناسه‌ای نیست");
  assert.equal(await page.evaluate(() => state.orders.some((o) => o.customerId)), false, "در حافظه پیوندی نیست");
  assert.equal(await hidden(page, "#migrationText"), false, "توقف نشان داده می‌شود");
  assert.match(await page.evaluate(() => document.querySelector("#migrationText").textContent), /تأیید نشد/);
  assert.equal((await snapshotKeys(page)).length, 1, "نسخه‌ی پیش از مهاجرت نگه داشته شده");
  const disk = JSON.parse(await page.evaluate(() => LocalStore.testing.openAny(localStorage.getItem("dokhtyar.v3"))));
  assert.ok(disk.customers.every((c) => c.id === undefined), "روی دیسک داده‌ی قبلی است");

  // تغییر در حالت توقف ثبت نمی‌شود
  await page.evaluate(() => document.querySelector('.nav-item[data-page="customers"]').click());
  await page.locator("#customersBody tr").first().locator("[data-delete-customer]").click();
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => state.customers.filter((c) => c.deletedAt).length), 0);
  assert.deepEqual(pageErrors, []);
});

// ---------- بازیابی از نسخه‌ی پیش از مهاجرت از صفحه‌ی تنظیمات ----------

test("نسخه‌ی پیش از مهاجرت در تنظیمات دیده می‌شود و بدون دو تأیید صریح بازیابی نمی‌شود", async () => {
  const page = await openWithLegacy(legacyData());
  const rows = page.locator("#snapshotList .snapshot-row");
  assert.equal(await rows.count(), 1);
  await page.waitForFunction(() => /مشتری ۲ · سفارش ۳/.test(document.querySelector("#snapshotList .snapshot-row span.muted")?.textContent || ""), null, { timeout: 5000 });
  const idsBefore = await page.evaluate(() => state.customers.map((c) => c.id));
  assert.ok(idsBefore.every(Boolean));

  // لغو اولین تأیید: هیچ‌چیز تغییر نمی‌کند
  page.__dialog = (d) => d.dismiss();
  await page.evaluate(() => document.querySelector("#snapshotList .snapshot-row button").click());
  await page.waitForTimeout(200);
  assert.deepEqual(await page.evaluate(() => state.customers.map((c) => c.id)), idsBefore);
  assert.equal((await snapshotKeys(page)).length, 1);

  // تأیید اول پذیرفته و تأیید دوم کلمه‌ی اشتباه: باز هم تغییری نیست
  page.__dialog = (d) => (d.type() === "prompt" ? d.accept("نه") : d.accept());
  await page.evaluate(() => document.querySelector("#snapshotList .snapshot-row button").click());
  await page.waitForTimeout(200);
  assert.deepEqual(await page.evaluate(() => state.customers.map((c) => c.id)), idsBefore);
  assert.match(await page.evaluate(() => document.querySelector("#backupMsg").textContent), /چیزی تغییر نکرد/);

  // هر دو تأیید درست: بازیابی انجام می‌شود، داده‌ی فعلی محافظت می‌شود و دوباره با ساختار جدید مهاجرت می‌شود
  page.__dialog = (d) => (d.type() === "prompt" ? d.accept("بازیابی") : d.accept());
  await page.evaluate(() => document.querySelector("#snapshotList .snapshot-row button").click());
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => state.customers.map((c) => c.name).join("|")), "مریم نمونه|نگار نمونه");
  assert.equal(await page.evaluate(() => state.customers.every((c) => typeof c.id === "string")), true);
  assert.notDeepEqual(await page.evaluate(() => state.customers.map((c) => c.id)), idsBefore, "شناسه‌ها تازه ساخته شده‌اند");
  assert.ok(await page.evaluate(() => localStorage.getItem("dokhtyar.backup.v3")), "داده‌ی قبلی در پشتیبان محافظت‌شده است");
  assert.match(await page.evaluate(() => document.querySelector("#backupMsg").textContent), /بازیابی شد/);
  assert.deepEqual(pageErrors, []);
});

