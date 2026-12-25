// تست مرورگری ویرایش سفارش، اندازه‌ها و پرداخت‌ها در حالت سرور با API ساختگی (بدون PostgreSQL).
// بررسی می‌کند: اندازه‌ها فقط برای دوخت دیده می‌شوند؛ ویرایش با نسخه‌ی دیده‌شده ارسال می‌شود؛
// پرداخت بیش از مانده در فرم رد می‌شود؛ خطای سرور در فرم می‌ماند؛ باطل‌کردن با دلیل انجام می‌شود؛
// و نبود اتصال هیچ تغییری را بی‌صدا ثبت نمی‌کند.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "../..");
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const C1 = "11111111-1111-4111-8111-111111111111";
const O1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const O2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const P1 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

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
  browser = await chromium.launch();
});

after(async () => {
  for (const c of contexts) await c.close().catch(() => {});
  await browser?.close();
  server?.close();
});

function freshData() {
  return {
    customers: [{ id: C1, name: "مریم احمدی", phone: "09123456789", tier: "active", note: "", order_count: 2, version: 1, deleted_at: null }],
    orders: [
      { id: O1, order_no: 21, customer_id: C1, customer_name: "مریم احمدی", customer_deleted: false, type: "sewing", description: "دوخت لباس مجلسی", status: "progress", price: 8500000, paid: 0, measures: { bust: null, waist: null, hip: null, length: null }, created_on: "2026-11-10", due_on: "2026-11-14", version: 1, deleted_at: null },
      { id: O2, order_no: 20, customer_id: C1, customer_name: "مریم احمدی", customer_deleted: false, type: "repair", description: "تعمیر مانتو", status: "waiting", price: 450000, paid: 0, measures: { bust: null, waist: null, hip: null, length: null }, created_on: "2026-11-09", due_on: "2026-11-12", version: 1, deleted_at: null },
    ],
    payments: {},
    posts: [],
    failNextPayment: null,
  };
}

const withBalance = (o) => ({ ...o, balance: o.price - o.paid, customer_deleted: false });

async function openRemote(data) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: "allow" });
  contexts.push(ctx);
  await ctx.route("**/js/config.js", (r) => r.fulfill({ contentType: "application/javascript", body: 'window.DOKHTYAR_CONFIG = { remote: true, apiBase: "" };' }));
  await ctx.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    const p = u.pathname.replace(/^\/api\/v1/, "");
    const method = req.method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (p === "/auth/me") return json({ user: { id: "u1", role: "admin", email: "a@b.c", full_name: "مدیر" } });
    if (p === "/customers") return json({ items: data.customers });
    if (p === "/customers/deleted" || p === "/orders/deleted" || p === "/staff/deleted" || p === "/transactions/deleted") return json({ items: [] });
    if (p === "/orders") return json({ items: data.orders.map(withBalance) });
    if (p === "/staff" || p === "/transactions") return json({ items: [] });
    if (p === "/settings") return json({ shop_name: "دوخت‌یار", owner_name: "فاطمه", phone: "", address: "", currency: "تومان" });

    const pay = p.match(/^\/orders\/([^/]+)\/payments$/);
    if (pay && method === "GET") return json({ items: data.payments[pay[1]] || [] });
    if (pay && method === "POST") {
      const body = req.postDataJSON();
      data.posts.push({ kind: "payment", id: pay[1], ...body });
      if (data.failNextPayment) { const e = data.failNextPayment; data.failNextPayment = null; return json({ error: e.code, message: e.message }, 400); }
      const o = data.orders.find((x) => x.id === pay[1]);
      if (!o) return json({ message: "سفارش پیدا نشد" }, 404);
      if (body.amount > o.price - o.paid) return json({ error: "over_payment", message: "مبلغ بیشتر از مانده‌ی حساب است" }, 400);
      o.paid += body.amount;
      o.version += 1;
      data.payments[o.id] = [...(data.payments[o.id] || []), { id: `p${Date.now()}`, amount: body.amount, paid_on: body.paid_on, note: body.note, created_at: new Date().toISOString(), voided_at: null, void_reason: null }];
      return json({ ...withBalance(o) }, 201);
    }
    const vd = p.match(/^\/orders\/([^/]+)\/payments\/([^/]+)\/void$/);
    if (vd && method === "POST") {
      const body = req.postDataJSON();
      data.posts.push({ kind: "void", id: vd[1], pid: vd[2], ...body });
      const o = data.orders.find((x) => x.id === vd[1]);
      const row = (data.payments[vd[1]] || []).find((x) => x.id === vd[2]);
      if (!o || !row) return json({ message: "پیدا نشد" }, 404);
      row.voided_at = new Date().toISOString();
      row.void_reason = body.reason;
      o.paid -= row.amount;
      o.version += 1;
      return json(withBalance(o));
    }

    const one = p.match(/^\/orders\/([^/]+)$/);
    if (one && method === "PATCH") {
      const body = req.postDataJSON();
      data.posts.push({ kind: "patch", id: one[1], ...body });
      const o = data.orders.find((x) => x.id === one[1]);
      if (!o) return json({ message: "پیدا نشد" }, 404);
      if (body.version !== undefined && body.version !== o.version) return json({ error: "version_conflict", message: "این سفارش هم‌زمان تغییر کرده است؛ صفحه را تازه کنید" }, 409);
      if (body.description !== undefined) o.description = body.description;
      if (body.price !== undefined) o.price = body.price;
      if (body.measures) Object.assign(o.measures, body.measures);
      if (body.custom_measures) o.custom_measures = body.custom_measures;
      o.version += 1;
      return json(withBalance(o));
    }

    const st = p.match(/^\/orders\/([^/]+)\/status$/);
    if (st && method === "POST") {
      const body = req.postDataJSON();
      data.posts.push({ kind: "status", id: st[1], ...body });
      const o = data.orders.find((x) => x.id === st[1]);
      o.status = body.to;
      o.version += 1;
      return json(withBalance(o));
    }
    return json({ error: "not_mocked", path: p }, 404);
  });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  page.on("dialog", (d) => d.accept());
  await page.goto(base + "/index.html");
  await page.waitForSelector("body[data-ready]", { timeout: 15000 });
  await page.waitForFunction(() => document.querySelector("#ordersBody tr[data-order-key]"), null, { timeout: 15000 });
  return page;
}

async function nav(page, name) {
  await page.evaluate((n) => (document.querySelector(`.nav-item[data-page="${n}"]`) || document.querySelector(`.more-item[data-page="${n}"]`)).click(), name);
  await page.waitForFunction((n) => document.querySelector(".page.active")?.id === n, name);
}

async function openDetail(page, uid) {
  await nav(page, "orders");
  await page.locator(`#ordersBody tr[data-order-key="${uid}"] [data-order-detail]`).click();
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail");
}

const detailText = (page) => page.$eval("#orderDetailBody", (e) => e.textContent);

test("سرور: اندازه‌ها فقط برای دوخت دیده می‌شوند و ویرایش آن‌ها با نسخه‌ی دیده‌شده ارسال می‌شود", async () => {
  const data = freshData();
  const page = await openRemote(data);
  await openDetail(page, O2);
  assert.ok(!(await detailText(page)).includes("اندازه‌ها (سانتی‌متر)"), "سفارش تعمیری کارت اندازه ندارد");

  await openDetail(page, O1);
  assert.ok((await detailText(page)).includes("اندازه‌ها (سانتی‌متر)"), "سفارش دوخت کارت اندازه دارد");
  await page.click("[data-od-edit]");
  await page.waitForSelector("#orderForm:not([hidden]), #orderForm.open", { state: "attached" });
  assert.equal(await page.locator("#orderForm [name=customer]").evaluate((el) => el.readOnly), true, "نام مشتری در ویرایش سرور قابل تغییر نیست");
  await page.fill("#orderForm [name=m_bust]", "۹۲٫۵");
  await page.fill("#orderForm [name=m_length]", "۱۴۸");
  await page.click("#orderForm [name=m_length]");
  await page.click("#orderMeasureInputs [data-m-add]");
  await page.fill("#orderMeasureInputs [name^=cn_]", "قد فاق");
  await page.fill("#orderMeasureInputs [name^=cv_]", "۲۰");
  await page.click("#orderForm button[type=submit]");
  await page.waitForFunction(() => document.querySelector("#orderDetailBody")?.textContent.includes("۹۲٫۵") || document.querySelector("#orderDetailBody")?.textContent.includes("۹۲.۵"));
  const patch = data.posts.find((x) => x.kind === "patch");
  assert.ok(patch, "PATCH فرستاده شد");
  assert.equal(patch.id, O1);
  assert.equal(patch.version, 1, "نسخه‌ی دیده‌شده فرستاده شد");
  assert.deepEqual(patch.measures, { bust: 92.5, waist: null, hip: null, length: 148, sleeve: null, arm: null, wrist: null, shoulder: null, torso: null });
  assert.deepEqual(patch.custom_measures, [{ name: "قد فاق", value: 20, unit: "cm", note: "" }], "اندازه‌ی سفارشی همراه سفارش فرستاده شد");
  assert.equal(patch.type, "sewing");
});

test("سرور: پرداخت بیش از مانده در فرم رد می‌شود و درخواستی فرستاده نمی‌شود", async () => {
  const data = freshData();
  const page = await openRemote(data);
  await openDetail(page, O1);
  await page.click("[data-od-pay]");
  await page.fill("#paymentForm [name=amount]", "9000000");
  await page.click("#paymentSubmitBtn");
  const err = await page.textContent("#paymentForm [data-err-for=amount]");
  assert.match(err, /بیشتر از مانده/);
  assert.equal(data.posts.filter((x) => x.kind === "payment").length, 0, "درخواست پرداخت فرستاده نشد");
});

test("سرور: پرداخت معتبر ثبت می‌شود، سابقه و مانده به‌روز می‌شوند", async () => {
  const data = freshData();
  const page = await openRemote(data);
  await openDetail(page, O1);
  await page.click("[data-od-pay]");
  await page.fill("#paymentForm [name=amount]", "2000000");
  await page.fill("#paymentForm [name=note]", "بیعانه");
  await page.click("#paymentSubmitBtn");
  await page.waitForFunction(() => document.querySelector("#odRemotePayBody")?.textContent.includes("بیعانه"));
  const pay = data.posts.find((x) => x.kind === "payment");
  assert.equal(pay.amount, 2000000);
  assert.match(pay.paid_on, /^\d{4}-\d{2}-\d{2}$/, "تاریخ به شکل میلادی ISO فرستاده شد");
  assert.equal(pay.version, 1);
  assert.match(await detailText(page), /۲,۰۰۰,۰۰۰/);
});

test("سرور: خطای سرور در فرم پرداخت می‌ماند و پیام فارسی نشان داده می‌شود", async () => {
  const data = freshData();
  data.failNextPayment = { code: "version_conflict", message: "این سفارش هم‌زمان تغییر کرده است؛ صفحه را تازه کنید" };
  const page = await openRemote(data);
  await openDetail(page, O1);
  await page.click("[data-od-pay]");
  await page.fill("#paymentForm [name=amount]", "100000");
  await page.click("#paymentSubmitBtn");
  await page.waitForFunction(() => document.querySelector("#toast")?.textContent.includes("هم‌زمان"), null, { timeout: 5000 });
  assert.equal(await page.locator("#paymentForm").evaluate((f) => f.classList.contains("show")), true, "فرم باز می‌ماند");
  assert.equal(data.orders[0].paid, 0, "پرداختی ثبت نشد");
});

test("سرور: باطل‌کردن پرداخت با دلیل انجام می‌شود و رکورد باطل‌شده دیده می‌شود", async () => {
  const data = freshData();
  data.payments[O1] = [{ id: P1, amount: 1000000, paid_on: "2026-11-15", note: "", created_at: "2026-11-15T10:00:00Z", voided_at: null, void_reason: null }];
  data.orders[0].paid = 1000000;
  const page = await openRemote(data);
  await openDetail(page, O1);
  await page.waitForFunction(() => document.querySelector("#odRemotePayBody")?.textContent.includes("۱,۰۰۰,۰۰۰"));
  await page.click(`[data-pay-void="${P1}"]`);
  await page.fill("#voidForm [name=reason]", "ثبت اشتباه");
  await page.check("#voidForm [name=confirm]");
  await page.click("#voidSubmitBtn");
  await page.waitForFunction(() => document.querySelector("#odRemotePayBody")?.textContent.includes("باطل‌شده"));
  const v = data.posts.find((x) => x.kind === "void");
  assert.equal(v.pid, P1);
  assert.equal(v.reason, "ثبت اشتباه");
  assert.equal(data.orders[0].paid, 0);
});

test("سرور: نبود اتصال هنگام ذخیره‌ی اندازه پیام روشن می‌دهد و چیزی در صف نمی‌رود", async () => {
  const data = freshData();
  const page = await openRemote(data);
  await openDetail(page, O1);
  await page.click("[data-od-edit]");
  await page.waitForSelector("#orderForm:not([hidden]), #orderForm.open", { state: "attached" });
  await page.route("**/api/v1/orders/*", (route) => route.request().method() === "PATCH" ? route.abort("internetdisconnected") : route.fallback());
  await page.fill("#orderForm [name=m_waist]", "70");
  await page.click("#orderForm button[type=submit]");
  await page.waitForFunction(() => document.querySelector("#toast, .toast")?.textContent.includes("اتصال به سرور"), null, { timeout: 5000 }).catch(() => {});
  const toastText = await page.evaluate(() => document.querySelector("#toast, .toast")?.textContent || "");
  assert.match(toastText, /اتصال به سرور برقرار نشد/);
  // ویرایش مستقیم است و از صف آفلاین نمی‌گذرد: فرم باز می‌ماند تا کاربر دوباره تلاش کند
  assert.equal(await page.locator("#orderForm").evaluate((f) => f.classList.contains("show")), true, "فرم باز می‌ماند");
  assert.equal(data.orders[0].measures.waist, null, "تغییر ثبت نشد");
});

test("سرور: بدون خطای صفحه", () => {
  assert.deepEqual(pageErrors, []);
});
