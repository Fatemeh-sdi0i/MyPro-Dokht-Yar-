// تست مرورگری همکاران و دستمزد در حالت سرور با API ساختگی (بدون PostgreSQL).
// بررسی می‌کند: مانده در فهرست و جزئیات؛ پرداخت بیش از مانده در فرم رد می‌شود؛ خطای سرور در فرم می‌ماند؛
// تخصیص، تغییر دستمزد و حذف تخصیص؛ ویرایش همکار با نسخه؛ کاربر غیرمدیر چیزی از دستمزد نمی‌بیند؛ و نبود اتصال.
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
const S1 = "51111111-1111-4111-8111-111111111111";
const S2 = "52222222-2222-4222-8222-222222222222";
const A1 = "a1111111-1111-4111-8111-111111111111";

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

function freshData(role = "admin") {
  return {
    role,
    customers: [{ id: C1, name: "مریم احمدی", phone: "09123456789", tier: "active", note: "", order_count: 2, version: 1, deleted_at: null }],
    orders: [
      { id: O1, order_no: 21, customer_id: C1, customer_name: "مریم احمدی", customer_deleted: false, type: "sewing", description: "دوخت لباس", status: "progress", price: 8500000, paid: 0, measures: {}, created_on: "2026-11-10", due_on: null, version: 1, deleted_at: null },
      { id: O2, order_no: 20, customer_id: C1, customer_name: "مریم احمدی", customer_deleted: false, type: "repair", description: "تعمیر مانتو", status: "waiting", price: 450000, paid: 0, measures: {}, created_on: "2026-11-09", due_on: null, version: 1, deleted_at: null },
    ],
    staff: [
      { id: S1, name: "خیاط اول", role_title: "دوخت", phone: "09123456780", active: true, version: 1, deleted_at: null },
      { id: S2, name: "کمک خیاط", role_title: "کمک", phone: "", active: true, version: 1, deleted_at: null },
    ],
    assignments: [{ id: A1, order_id: O1, staff_id: S1, agreed_wage: 300000, version: 1, staff_name: "خیاط اول" }],
    wagePayments: [{ id: "p1", staff_id: S1, amount: 100000, paid_on: "2026-12-01", note: "دستمزد اول", created_at: "2026-12-01T10:00:00Z" }],
    posts: [],
    failNext: null,
  };
}

const sumBy = (arr, f) => arr.reduce((n, x) => n + f(x), 0);

function wageTotals(data, staffId) {
  const active = data.assignments.filter((a) => a.staff_id === staffId);
  const agreed = sumBy(active, (a) => a.agreed_wage || 0);
  const paid = sumBy(data.wagePayments.filter((p) => p.staff_id === staffId), (p) => p.amount);
  return { id: staffId, agreed, paid, remaining: agreed - paid, orders: active.length, unset: active.filter((a) => a.agreed_wage == null).length };
}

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
    const err = (code, message, status) => json({ error: code, message }, status);
    const adminOnly = () => data.role !== "admin";
    if (p === "/auth/me") return json({ user: { id: "u1", role: data.role, email: "a@b.c", full_name: "مدیر" } });
    if (p === "/customers") return json({ items: data.customers });
    if (p === "/customers/deleted" || p === "/orders/deleted" || p === "/staff/deleted" || p === "/transactions/deleted") return json({ items: [] });
    if (p === "/orders") return json({ items: data.orders.map((o) => ({ ...o, balance: o.price - o.paid })) });
    if (p === "/transactions") return json({ items: [] });
    if (p === "/settings") return json({ shop_name: "دوخت‌یار", owner_name: "فاطمه", phone: "", address: "", currency: "تومان" });
    if (p === "/staff") return json({ items: data.staff.filter((s) => !s.deleted_at) });

    if (p === "/staff/wages") {
      if (adminOnly()) return err("forbidden", "این کار فقط برای مدیر مجاز است", 403);
      return json({ items: data.staff.map((s) => ({ ...wageTotals(data, s.id), name: s.name, active: s.active })) });
    }
    const sw = p.match(/^\/staff\/([^/]+)\/wages$/);
    if (sw && method === "GET") {
      if (adminOnly()) return err("forbidden", "این کار فقط برای مدیر مجاز است", 403);
      const s = data.staff.find((x) => x.id === sw[1]);
      if (!s) return err("not_found", "همکار پیدا نشد", 404);
      const t = wageTotals(data, s.id);
      return json({
        staff: { id: s.id, name: s.name, active: s.active }, ...t,
        assignments: data.assignments.filter((a) => a.staff_id === s.id).map((a) => {
          const o = data.orders.find((x) => x.id === a.order_id);
          return { id: a.id, order_id: a.order_id, order_no: o.order_no, description: o.description, status: o.status, order_deleted: false, customer_name: "مریم احمدی", agreed_wage: a.agreed_wage, version: a.version };
        }),
        payments: data.wagePayments.filter((x) => x.staff_id === s.id),
      });
    }
    const wp = p.match(/^\/staff\/([^/]+)\/wage-payments$/);
    if (wp && method === "POST") {
      if (adminOnly()) return err("forbidden", "این کار فقط برای مدیر مجاز است", 403);
      const body = req.postDataJSON();
      data.posts.push({ kind: "wage-payment", id: wp[1], ...body });
      if (data.failNext) { const f = data.failNext; data.failNext = null; return err(f.code, f.message, 400); }
      const t = wageTotals(data, wp[1]);
      if (t.remaining <= 0) return err("nothing_to_pay", "دستمزد باقی‌مانده‌ای برای پرداخت وجود ندارد", 400);
      if (body.amount > t.remaining) return err("over_wage_payment", "مبلغ بیشتر از دستمزد باقی‌مانده است", 400);
      data.wagePayments.push({ id: `p${Date.now()}`, staff_id: wp[1], amount: body.amount, paid_on: body.paid_on, note: body.note, created_at: new Date().toISOString() });
      return json({ ok: true }, 201);
    }
    const oa = p.match(/^\/orders\/([^/]+)\/assignments$/);
    if (oa && method === "GET") {
      if (adminOnly()) return err("forbidden", "این کار فقط برای مدیر مجاز است", 403);
      return json({ items: data.assignments.filter((a) => a.order_id === oa[1]) });
    }
    if (oa && method === "POST") {
      if (adminOnly()) return err("forbidden", "این کار فقط برای مدیر مجاز است", 403);
      const body = req.postDataJSON();
      data.posts.push({ kind: "assign-add", id: oa[1], ...body });
      if (data.assignments.some((a) => a.order_id === oa[1] && a.staff_id === body.staff_id)) return err("already_assigned", "این همکار قبلاً به این سفارش اختصاص داده شده است", 409);
      const s = data.staff.find((x) => x.id === body.staff_id);
      data.assignments.push({ id: `a${Date.now()}`, order_id: oa[1], staff_id: body.staff_id, agreed_wage: body.wage, version: 1, staff_name: s.name });
      return json({ items: data.assignments.filter((a) => a.order_id === oa[1]) }, 201);
    }
    const oaOne = p.match(/^\/orders\/([^/]+)\/assignments\/([^/]+)$/);
    if (oaOne && method === "PATCH") {
      const body = req.postDataJSON();
      data.posts.push({ kind: "assign-patch", id: oaOne[1], aid: oaOne[2], ...body });
      const a = data.assignments.find((x) => x.id === oaOne[2]);
      if (!a) return err("not_found", "تخصیص پیدا نشد", 404);
      if (body.version !== undefined && body.version !== a.version) return err("version_conflict", "این تخصیص هم‌زمان تغییر کرده است؛ صفحه را تازه کنید", 409);
      const paid = sumBy(data.wagePayments.filter((x) => x.staff_id === a.staff_id), (x) => x.amount);
      const agreed = sumBy(data.assignments.filter((x) => x.staff_id === a.staff_id), (x) => x.agreed_wage || 0) - (a.agreed_wage || 0) + (body.wage || 0);
      if (agreed - paid < 0) return err("wage_below_paid", "این تغییر باعث می‌شود پرداخت‌های این همکار از دستمزد توافق‌شده بیشتر شود", 400);
      a.agreed_wage = body.wage;
      a.version += 1;
      return json({ items: data.assignments.filter((x) => x.order_id === oaOne[1]) });
    }
    if (oaOne && method === "DELETE") {
      data.posts.push({ kind: "assign-delete", id: oaOne[1], aid: oaOne[2] });
      const a = data.assignments.find((x) => x.id === oaOne[2]);
      const paid = sumBy(data.wagePayments.filter((x) => x.staff_id === a.staff_id), (x) => x.amount);
      const agreed = sumBy(data.assignments.filter((x) => x.staff_id === a.staff_id), (x) => x.agreed_wage || 0) - (a.agreed_wage || 0);
      if (agreed - paid < 0) return err("assignment_has_payments", "حذف این تخصیص باعث می‌شود پرداخت‌های این همکار از دستمزد توافق‌شده بیشتر شود", 400);
      data.assignments = data.assignments.filter((x) => x.id !== oaOne[2]);
      return json({ ok: true });
    }
    const pay = p.match(/^\/orders\/([^/]+)\/payments$/);
    if (pay && method === "GET") return json({ items: [] });
    const st = p.match(/^\/staff\/([^/]+)$/);
    if (st && method === "PATCH") {
      const body = req.postDataJSON();
      data.posts.push({ kind: "staff-patch", id: st[1], ...body });
      const s = data.staff.find((x) => x.id === st[1]);
      if (body.version !== undefined && body.version !== s.version) return err("version_conflict", "این همکار هم‌زمان تغییر کرده است", 409);
      Object.assign(s, { name: body.name ?? s.name, role_title: body.role_title ?? s.role_title, phone: body.phone === undefined ? s.phone : body.phone, active: body.active ?? s.active });
      s.version += 1;
      return json(s);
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

async function openStaffDetail(page, id) {
  await nav(page, "coworkers");
  await page.locator(`#staffBody [data-staff-detail="${id}"]`).click();
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "staffDetail");
  await page.waitForFunction(() => document.querySelector("#sdRemoteLists") && !document.querySelector("#sdRemoteLists").textContent.includes("در حال بارگذاری"), null, { timeout: 10000 });
}

async function openOrder(page, uid) {
  await nav(page, "orders");
  await page.locator(`#ordersBody tr[data-order-key="${uid}"] [data-order-detail]`).click();
  await page.waitForFunction(() => document.querySelector(".page.active")?.id === "orderDetail");
}

const toastText = (page) => page.evaluate(() => document.querySelector("#toast")?.textContent || "");

test("سرور: فهرست مانده‌ی دستمزد را نشان می‌دهد و جزئیات، سفارش‌ها و پرداخت‌ها را", async () => {
  const data = freshData();
  const page = await openRemote(data);
  await nav(page, "coworkers");
  await page.waitForFunction(() => document.querySelector("#staffBody")?.textContent.includes("مانده‌ی دستمزد"));
  assert.ok((await page.textContent("#staffBody")).includes("۲۰۰,۰۰۰"), "مانده‌ی ۲۰۰٬۰۰۰ دیده شود");
  await openStaffDetail(page, S1);
  const det = await page.textContent("#staffDetailBody");
  assert.ok(det.includes("۳۰۰,۰۰۰"), "دستمزد توافق‌شده");
  assert.ok(det.includes("۱۰۰,۰۰۰"), "پرداخت‌شده");
  assert.ok(det.includes("۱۴۰۵-۰۲۱"), "شماره‌ی سفارش اختصاص‌یافته");
  assert.ok(det.includes("دستمزد اول"), "یادداشت پرداخت در سابقه");
});

test("سرور: پرداخت بیش از مانده در فرم رد می‌شود و درخواستی فرستاده نمی‌شود؛ پرداخت معتبر با تاریخ میلادی ثبت می‌شود", async () => {
  const data = freshData();
  const page = await openRemote(data);
  await openStaffDetail(page, S1);
  await page.click("[data-sd-pay]");
  await page.fill("#wagePayForm [name=amount]", "250000");
  await page.click("#wagePaySubmitBtn");
  assert.match(await page.textContent("#wagePayForm [data-err-for=amount]"), /بیشتر از دستمزد باقی‌مانده/);
  assert.equal(data.posts.filter((x) => x.kind === "wage-payment").length, 0);
  await page.fill("#wagePayForm [name=amount]", "50000");
  await page.fill("#wagePayForm [name=note]", "قسط دوم");
  await page.click("#wagePaySubmitBtn");
  await page.waitForFunction(() => document.querySelector("#staffDetailBody")?.textContent.includes("قسط دوم"));
  const post = data.posts.find((x) => x.kind === "wage-payment");
  assert.equal(post.amount, 50000);
  assert.match(post.paid_on, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(post.note, "قسط دوم");
});

test("سرور: خطای سرور برای پرداخت دستمزد در فرم می‌ماند", async () => {
  const data = freshData();
  data.failNext = { code: "over_wage_payment", message: "مبلغ بیشتر از دستمزد باقی‌مانده است" };
  const page = await openRemote(data);
  await openStaffDetail(page, S1);
  await page.click("[data-sd-pay]");
  await page.fill("#wagePayForm [name=amount]", "10000");
  await page.click("#wagePaySubmitBtn");
  await page.waitForFunction(() => document.querySelector("#toast")?.textContent.includes("بیشتر از دستمزد"), null, { timeout: 5000 });
  assert.equal(await page.locator("#wagePayForm").evaluate((f) => f.classList.contains("show")), true, "فرم باز می‌ماند");
  assert.equal(data.wagePayments.length, 1, "پرداختی ثبت نشد");
});

test("سرور: مدیر تخصیص می‌دهد، دستمزد را تغییر می‌دهد و حذف تخصیص پرداخت‌شده رد می‌شود", async () => {
  const data = freshData();
  const page = await openRemote(data);
  await openOrder(page, O1);
  await page.waitForFunction(() => document.querySelector("#odRemoteAsBody")?.textContent.includes("خیاط اول"));
  // افزودن همکار فعال و آزاد
  await page.click("[data-as-add]");
  await page.selectOption("#assignForm [name=staffId]", S2);
  await page.fill("#assignForm [name=wage]", "۱۵۰۰۰۰");
  await page.click("#assignSubmitBtn");
  await page.waitForFunction(() => document.querySelector("#odRemoteAsBody")?.textContent.includes("کمک خیاط"));
  const add = data.posts.find((x) => x.kind === "assign-add");
  assert.equal(add.staff_id, S2);
  assert.equal(add.wage, 150000);
  // کاهش دستمزد زیر پرداخت‌شده: سرور رد می‌کند و تغییری نمی‌شود
  await page.locator(`#odRemoteAsBody [data-as-edit="${S1}"]`).click();
  await page.fill("#assignForm [name=wage]", "۵۰۰۰۰");
  await page.click("#assignSubmitBtn");
  await page.waitForFunction(() => document.querySelector("#toast")?.textContent.includes("بیشتر شود"), null, { timeout: 5000 });
  assert.equal(data.assignments.find((a) => a.id === A1).agreed_wage, 300000, "دستمزد تغییر نکرد");
  await page.evaluate(() => closeModal()); // فرم خطادار باز مانده بود؛ آن را می‌بندیم
  // حذف تخصیصی که پرداخت دارد: رد می‌شود و تخصیص سر جایش می‌ماند
  await page.locator(`#odRemoteAsBody [data-as-remove="${S1}"]`).click();
  await page.waitForFunction(() => document.querySelector("#toast")?.textContent.includes("بیشتر شود"), null, { timeout: 5000 });
  assert.equal(data.assignments.some((a) => a.id === A1), true, "تخصیص حذف نشد");
  assert.equal(data.posts.some((x) => x.kind === "assign-delete"), true, "حذف به سرور رفت و سرور رد کرد");
});

test("سرور: ویرایش دستمزد با نسخه و حذف تخصیص بدون پرداخت کار می‌کند", async () => {
  const data = freshData();
  const page = await openRemote(data);
  await openOrder(page, O1);
  await page.waitForFunction(() => document.querySelector("#odRemoteAsBody")?.textContent.includes("خیاط اول"));
  await page.locator(`#odRemoteAsBody [data-as-edit="${S1}"]`).click();
  await page.fill("#assignForm [name=wage]", "۳۵۰۰۰۰");
  await page.click("#assignSubmitBtn");
  await page.waitForFunction(() => document.querySelector("#toast")?.textContent.includes("به‌روز شد"), null, { timeout: 5000 });
  const patch = data.posts.find((x) => x.kind === "assign-patch");
  assert.equal(patch.wage, 350000);
  assert.equal(patch.version, 1);
  // تخصیص دوم بدون پرداخت را می‌توان حذف کرد
  await openOrder(page, O2);
  await page.click("[data-as-add]");
  await page.selectOption("#assignForm [name=staffId]", S2);
  await page.click("#assignSubmitBtn");
  await page.waitForFunction(() => document.querySelector("#odRemoteAsBody")?.textContent.includes("کمک خیاط"));
  await page.locator(`#odRemoteAsBody [data-as-remove="${S2}"]`).click();
  await page.waitForFunction(() => !document.querySelector("#odRemoteAsBody")?.textContent.includes("کمک خیاط"), null, { timeout: 5000 });
  assert.equal(data.assignments.some((a) => a.order_id === O2), false);
});

test("سرور: ویرایش همکار با نسخه‌ی دیده‌شده ارسال می‌شود", async () => {
  const data = freshData();
  const page = await openRemote(data);
  await openStaffDetail(page, S2);
  await page.click("[data-sd-edit]");
  await page.waitForSelector("#staffForm:not([hidden]), #staffForm.show", { state: "attached" });
  await page.fill("#staffForm [name=name]", "کمک خیاط ارشد");
  await page.fill("#staffForm [name=phone]", "۰۹۱۲۳۴۵۶۷۸۹");
  await page.click("#staffSubmitBtn");
  await page.waitForFunction(() => document.querySelector("#staffDetailBody")?.textContent.includes("ارشد") || document.querySelector("#sdTitle")?.textContent.includes("ارشد"), null, { timeout: 5000 });
  const patch = data.posts.find((x) => x.kind === "staff-patch");
  assert.equal(patch.id, S2);
  assert.equal(patch.version, 1);
  assert.equal(patch.name, "کمک خیاط ارشد");
});

test("سرور: کاربر غیرمدیر هیچ دستمزدی نمی‌بیند و جزئیات همکار باز نمی‌شود", async () => {
  const data = freshData("staff");
  const page = await openRemote(data);
  await nav(page, "coworkers");
  assert.equal((await page.textContent("#staffBody")).includes("مانده‌ی دستمزد"), false, "مانده دیده نشود");
  assert.equal(await page.locator(`#staffBody [data-staff-detail="${S1}"]`).count(), 0, "دکمه‌ی جزئیات نباشد");
  await openOrder(page, O1);
  assert.equal(await page.locator("#odRemoteAsBody").count(), 0, "کارت همکاران سفارش نباشد");
  assert.equal(await page.locator("[data-as-add]").count(), 0);
});

test("سرور: نبود اتصال هنگام تغییر دستمزد پیام روشن می‌دهد و تغییری ثبت نمی‌شود", async () => {
  const data = freshData();
  const page = await openRemote(data);
  await openOrder(page, O1);
  await page.waitForFunction(() => document.querySelector("#odRemoteAsBody")?.textContent.includes("خیاط اول"));
  await page.locator(`#odRemoteAsBody [data-as-edit="${S1}"]`).click();
  await page.route("**/api/v1/orders/*/assignments/*", (route) => route.request().method() === "PATCH" ? route.abort("internetdisconnected") : route.fallback());
  await page.fill("#assignForm [name=wage]", "۳۱۰۰۰۰");
  await page.click("#assignSubmitBtn");
  await page.waitForFunction(() => document.querySelector("#toast")?.textContent.includes("اتصال به سرور"), null, { timeout: 5000 });
  assert.equal(data.assignments.find((a) => a.id === A1).agreed_wage, 300000);
  assert.equal(await page.locator("#assignForm").evaluate((f) => f.classList.contains("show")), true, "فرم باز می‌ماند");
});

test("سرور: بدون خطای صفحه", () => {
  assert.deepEqual(pageErrors, []);
});
