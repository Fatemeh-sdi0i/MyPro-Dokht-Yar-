/*
 * پیوند پایدار مشتری و سفارش در حالت محلی.
 * هر مشتری شناسه‌ی ثابت (id) دارد و سفارش‌ها با customerId به او وصل‌اند؛ فیلد نام سفارش (customer) فقط برای نمایش
 * و سازگاری با نسخه‌های قبلی نگه داشته می‌شود.
 *
 * این ماژول هیچ‌چیزی را نمی‌نویسد و به DOM وابسته نیست. برنامه‌ریزی مهاجرت فقط یک نتیجه برمی‌گرداند؛
 * اگر داده مبهم باشد (نام تکراری، سفارش بدون مشتری، مهاجرت نیمه‌کاره، رکورد نامعتبر)، وضعیت «blocked» است
 * و هیچ ارتباطی ساخته نمی‌شود.
 */
(function (root) {
  "use strict";

  // تطبیق نام (ی/ي، ک/ك و فاصله‌ی اضافه) از customer-match.js؛ در Node از require گرفته می‌شود
  const Match = root.CustomerMatch || (typeof require === "function" ? require("./customer-match.js") : null);

  function isObj(x) { return x !== null && typeof x === "object" && !Array.isArray(x); }
  function list(x) { return Array.isArray(x) ? x : []; }
  function hasId(x) { return x !== undefined && x !== null && x !== ""; }

  function blocked(reasons) {
    return { status: "blocked", reasons: [...new Set(reasons)], customers: [], orders: [] };
  }

  /**
   * برنامه‌ریزی مهاجرت. data: {customers, orders}؛ newId: تابعی که شناسه‌ی تازه می‌دهد.
   * status:
   *   "migrated": همه‌چیز از قبل پیوند دارد (یا داده خالی است). نیازی به تغییر نیست.
   *   "legacy":   همه‌ی رکوردها بدون شناسه‌اند و مهاجرت بدون ابهام ممکن است. customers/orders کامل برگشت داده می‌شوند.
   *   "blocked":  مهاجرت انجام نمی‌شود؛ reasons توضیح می‌دهد.
   */
  function plan(data, newId) {
    const customers = list(data && data.customers);
    const orders = list(data && data.orders);
    if (customers.some((c) => !isObj(c)) || orders.some((o) => !isObj(o))) {
      return blocked(["رکورد نامعتبر در مشتری‌ها یا سفارش‌ها وجود دارد"]);
    }
    if (customers.length === 0 && orders.length === 0) {
      return { status: "migrated", reasons: [], customers, orders };
    }

    const customersWithId = customers.filter((c) => hasId(c.id)).length;
    const ordersLinked = orders.filter((o) => hasId(o.customerId)).length;
    const allLinked = customersWithId === customers.length && ordersLinked === orders.length;
    const noneLinked = customersWithId === 0 && ordersLinked === 0;

    if (allLinked) {
      const reasons = [];
      const ids = new Set(customers.map((c) => c.id));
      if (ids.size !== customers.length) reasons.push("شناسه‌ی تکراری برای مشتری‌ها وجود دارد");
      customers.forEach((c) => { if (typeof c.id !== "string") reasons.push("شناسه‌ی مشتری معتبر نیست"); });
      orders.forEach((o) => { if (!ids.has(o.customerId)) reasons.push(`سفارش ${o.id} به مشتری ناموجود وصل است`); });
      if (reasons.length) return blocked(reasons);
      return { status: "migrated", reasons: [], customers, orders };
    }

    if (!noneLinked) {
      return blocked(["مهاجرت نیمه‌کاره است؛ برخی رکوردها شناسه دارند و برخی ندارند. هیچ تغییری انجام نشد"]);
    }

    // مسیر مهاجرت: هر نام باید دقیقاً یک مشتری داشته باشد و هر سفارش باید به همان یک مشتری برسد
    const reasons = [];
    const byName = new Map();
    const countByName = new Map();
    customers.forEach((c) => {
      if (typeof c.name === "string" && c.name.trim() !== "") countByName.set(c.name, (countByName.get(c.name) || 0) + 1);
    });
    customers.forEach((c) => {
      if (typeof c.name !== "string" || c.name.trim() === "") {
        reasons.push("مشتری بدون نام وجود دارد");
        return;
      }
      if (byName.has(c.name)) {
        reasons.push(`نام تکراری: «${c.name}» (${countByName.get(c.name)} مشتری با این نام). ادغام خودکار انجام نمی‌شود؛ پیش از بازگردانی این مشتری‌ها را بررسی کنید`);
      } else byName.set(c.name, c);
    });
    orders.forEach((o) => {
      if (typeof o.customer !== "string" || o.customer.trim() === "") {
        reasons.push(`سفارش ${o.id} بدون نام مشتری است`);
      } else if (!byName.has(o.customer)) {
        reasons.push(`سفارش ${o.id} به مشتری ثبت‌شده وصل نیست: «${o.customer}»`);
      }
    });
    if (reasons.length) return blocked(reasons);

    const idByName = new Map();
    const newCustomers = customers.map((c) => {
      const id = newId();
      idByName.set(c.name, id);
      return { ...c, id };
    });
    const newOrders = orders.map((o) => ({ ...o, customerId: idByName.get(o.customer) }));
    return { status: "legacy", reasons: [], customers: newCustomers, orders: newOrders };
  }

  /**
   * آماده‌سازی داده‌ی بازگردانی (فایل پشتیبان قدیمی یا جدید). ok=false یعنی بازگردانی انجام نشود.
   */
  function prepareRestore(parsed, newId) {
    const p = plan(parsed, newId);
    if (p.status === "blocked") return { ok: false, reasons: p.reasons };
    return { ok: true, status: p.status, data: { ...parsed, customers: p.customers, orders: p.orders } };
  }

  function customerOf(data, order) {
    return list(data.customers).find((c) => c.id === order.customerId) || null;
  }

  // سفارش قفل است وقتی مشتری‌اش حذف شده یا پیدا نمی‌شود.
  // سفارش بدون customerId (داده‌ی مهاجرت‌نشده) فقط برای نمایش با نام سنجیده می‌شود، همان قاعده‌ی قبلی.
  function isOrderLocked(data, order) {
    if (!hasId(order.customerId)) {
      const same = list(data.customers).filter((c) => c.name === order.customer);
      return same.length > 0 && same.every((c) => c.deletedAt);
    }
    const c = customerOf(data, order);
    return !c || Boolean(c.deletedAt);
  }

  /**
   * پیدا کردن مشتری برای ثبت سفارش بر اساس نام واردشده.
   * نام یکتاست (مهاجرت و ثبت مشتری آن را تضمین می‌کنند). اگر مشتری حذف‌شده باشد خطا برمی‌گرداند.
   * اگر وجود نداشته باشد، مشتری تازه با شناسه‌ی جدید ساخته و به data اضافه می‌شود.
   */
  function resolveCustomerForOrder(data, rawName, newId) {
    const name = Match.clean(rawName);
    if (!name) return { error: "نام مشتری را وارد کنید." };
    const same = Match.sameName(data.customers, name);
    if (same.some((c) => c.deletedAt)) {
      return { error: "این مشتری حذف شده است؛ ابتدا او را از بخش «حذف‌شده‌ها» بازگردانید." };
    }
    if (same.length > 1) return { error: "چند مشتری با این نام وجود دارد؛ پیش از ثبت سفارش آن‌ها را بررسی کنید." };
    if (same.length === 1) return { customer: same[0], created: false };
    const customer = { id: newId(), name, phone: "", count: 0, last: "—", state: "فعال", note: "" };
    data.customers.unshift(customer);
    return { customer, created: true };
  }

  /**
   * تغییر نام مشتری. فقط نام تغییر می‌کند؛ پیوند سفارش‌ها (customerId) ثابت می‌ماند.
   * نام تازه نباید با مشتری دیگری (فعال یا حذف‌شده) یکی باشد.
   */
  function renameCustomer(data, id, rawName) {
    const name = Match.clean(rawName);
    if (!name) return { ok: false, reason: "نام مشتری را وارد کنید." };
    const c = list(data.customers).find((x) => x.id === id);
    if (!c) return { ok: false, reason: "مشتری پیدا نشد." };
    if (Match.sameName(data.customers, name).some((x) => x !== c)) {
      return { ok: false, reason: "مشتری دیگری با این نام وجود دارد." };
    }
    const oldName = c.name;
    c.name = name;
    list(data.orders).forEach((o) => { if (o.customerId === id) o.customer = name; });
    return { ok: true, oldName };
  }

  /**
   * ذخیره‌ی پروفایل اندازه‌ی مشتری. saved همان خروجی اعتبارسنجی است: { measures?, measureNotes?, customMeasures? }.
   * فقط خود مشتری تغییر می‌کند؛ اندازه‌های سفارش‌های قبلی دست‌نخورده می‌مانند.
   * خروجی prev کپی مقدارهای قبلی است تا با restoreCustomerMeasures برگردانده شود اگر ذخیره ناموفق باشد.
   */
  const PROFILE_FIELDS = ["measures", "measureNotes", "customMeasures"];
  function setCustomerMeasures(data, id, saved) {
    const c = list(data.customers).find((x) => x.id === id);
    if (!c) return { ok: false, reason: "مشتری پیدا نشد." };
    const prev = {};
    PROFILE_FIELDS.forEach((k) => {
      if (Object.prototype.hasOwnProperty.call(c, k)) prev[k] = JSON.parse(JSON.stringify(c[k]));
    });
    PROFILE_FIELDS.forEach((k) => {
      if (saved && saved[k] !== undefined) c[k] = saved[k];
      else delete c[k];
    });
    return { ok: true, prev };
  }

  function restoreCustomerMeasures(c, prev) {
    PROFILE_FIELDS.forEach((k) => {
      if (prev && Object.prototype.hasOwnProperty.call(prev, k)) c[k] = prev[k];
      else delete c[k];
    });
  }

  /**
   * محافظ نسخه: اگر این دستگاه قبلاً مهاجرت شده و داده حالا ساختار قدیمی دارد، احتمالاً یک تب قدیمی روی آن نوشته است.
   * در این حالت مهاجرت خودکار انجام نمی‌شود. فقط بازیابی صریح کاربر (explicit) آن را مجاز می‌کند.
   */
  function staleWriteBlocked(status, migratedBefore, explicit) {
    return status === "legacy" && Boolean(migratedBefore) && !explicit;
  }

  root.CustomerLink = { plan, prepareRestore, isOrderLocked, customerOf, resolveCustomerForOrder, renameCustomer, setCustomerMeasures, restoreCustomerMeasures, staleWriteBlocked };
  if (typeof module !== "undefined" && module.exports) module.exports = root.CustomerLink;
})(typeof window !== "undefined" ? window : globalThis);
