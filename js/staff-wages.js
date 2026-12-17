/*
 * دستمزد همکاران (حالت محلی). این ماژول از داده‌ی سفارش‌ها و همکاران محاسبه می‌کند و چیزی را ذخیره نمی‌کند.
 *
 * داده‌ها (همه اختیاری و سازگار با داده‌ی قدیمی):
 *  - order.assignments: [{ staffId, wage }]  — همکار به این سفارش اختصاص داده شده؛ wage دستمزد توافق‌شده (تومان) یا null
 *  - staff.wagePayments: [{ id, amount, date, note }]  — پرداخت‌های دستمزد به همکار؛ هرگز با پرداخت مشتری یکی نیست
 *
 * قاعده‌ها:
 *  - دستمزد توافق‌شده‌ی یک همکار = جمع دستمزد تخصیص‌هایش در همه‌ی سفارش‌ها (حتی سفارش حذف‌شده، تا تعهد گم نشود).
 *  - پرداخت دستمزد هرگز بیشتر از مانده‌ی توافق‌شده نیست؛ کاهش دستمزد یا حذف تخصیص که مانده را منفی کند رد می‌شود.
 *  - همکاری که سابقه‌ی سفارش یا پرداخت دارد حذف نمی‌شود؛ غیرفعال‌کردن همیشه ممکن است و سوابق را نگه می‌دارد.
 */
(function (root) {
  "use strict";

  function normalize(raw) {
    return String(raw ?? "")
      .replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
      .replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x0660)
      .replace(/[,٬\s]/g, "")
      .trim();
  }

  // عدد فارسی با جداکننده‌ی هزارگان برای پیام‌ها
  function money(n) {
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, "٬").replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]);
  }

  // دستمزد اختیاری: خالی یعنی «هنوز توافق نشده»؛ وگرنه عدد صحیح بزرگ‌تر از صفر
  function parseWage(raw) {
    const s = normalize(raw);
    if (s === "") return { value: null };
    if (!/^\d+$/.test(s)) return { error: "دستمزد باید عدد صحیح و بدون اعشار باشد." };
    const n = Number(s);
    if (!Number.isSafeInteger(n) || n <= 0) return { error: "دستمزد باید بزرگ‌تر از صفر باشد، یا خالی بماند." };
    return { value: n };
  }

  // مبلغ پرداخت دستمزد: حتماً عدد صحیح و بزرگ‌تر از صفر
  function parsePayment(raw) {
    const s = normalize(raw);
    if (s === "") return { error: "مبلغ پرداخت را وارد کنید." };
    if (!/^\d+$/.test(s)) return { error: "مبلغ باید عدد صحیح و بدون اعشار باشد." };
    const n = Number(s);
    if (!Number.isSafeInteger(n) || n <= 0) return { error: "مبلغ باید بزرگ‌تر از صفر باشد." };
    return { value: n };
  }

  // شماره‌ی تماس اختیاری؛ اگر نوشته شود باید موبایل ۱۱ رقمی باشد. خروجی به شکل ارقام فارسی برای نمایش
  function parsePhone(raw) {
    const s = normalize(raw);
    if (s === "") return { value: "" };
    if (!/^09\d{9}$/.test(s)) return { error: "شماره‌ی تماس باید ۱۱ رقمی و با ۰۹ شروع شود." };
    return { value: s };
  }

  // کلید پایدار سفارش: orderUid اگر باشد، وگرنه شناسه‌ی محلی (سفارش‌های قدیمی بدون uid)
  function orderKey(o) {
    return typeof o.orderUid === "string" && o.orderUid ? o.orderUid : "L:" + o.id;
  }

  function assignmentsOf(order) {
    return Array.isArray(order && order.assignments) ? order.assignments : [];
  }

  function findAssignment(order, staffId) {
    return assignmentsOf(order).find((a) => String(a.staffId) === String(staffId)) || null;
  }

  function wagePaymentsOf(staff) {
    return Array.isArray(staff && staff.wagePayments) ? staff.wagePayments : [];
  }

  function paidTotal(staff) {
    return wagePaymentsOf(staff).reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  }

  // همه‌ی تخصیص‌های یک همکار در همه‌ی سفارش‌ها (با سفارش حذف‌شده)
  function staffAssignments(orders, staffId) {
    const out = [];
    for (const o of Array.isArray(orders) ? orders : []) {
      const a = findAssignment(o, staffId);
      if (a) out.push({ order: o, assignment: a });
    }
    return out;
  }

  /*
   * جمع دستمزد همکار. change اختیاری است و یک تغییر فرضی را بدون ذخیره‌ی آن محاسبه می‌کند:
   *   { orderUid, staffId, wage }  → تخصیص این همکار به این سفارش با این دستمزد (اضافه یا اصلاح)
   *   { orderUid, staffId, remove: true } → حذف این تخصیص
   */
  function totals(staff, orders, change) {
    const sid = staff && staff.id;
    const rows = [];
    let found = false;
    for (const o of Array.isArray(orders) ? orders : []) {
      const a = findAssignment(o, sid);
      const key = orderKey(o);
      const isChanged = change && change.orderUid === key && String(change.staffId) === String(sid);
      if (isChanged) {
        found = true;
        if (!change.remove) rows.push({ orderUid: key, wage: change.wage ?? null });
        continue;
      }
      if (a) rows.push({ orderUid: key, wage: a.wage ?? null });
    }
    if (change && !change.remove && !found && String(change.staffId) === String(sid)) {
      rows.push({ orderUid: change.orderUid, wage: change.wage ?? null });
    }
    const agreed = rows.reduce((sum, r) => sum + (typeof r.wage === "number" ? r.wage : 0), 0);
    const unset = rows.filter((r) => typeof r.wage !== "number").length;
    const paid = paidTotal(staff);
    return {
      orders: rows.length,
      agreed,
      unset,
      paid,
      remaining: agreed - paid,
    };
  }

  // پرداخت تازه فقط تا سقف مانده‌ی توافق‌شده
  function checkNewPayment(t, amount) {
    if (t.remaining <= 0) return { error: "دستمزد باقی‌مانده‌ای برای پرداخت وجود ندارد؛ ابتدا دستمزد توافق‌شده را ثبت کنید." };
    if (amount > t.remaining) return { error: `مبلغ بیشتر از دستمزد باقی‌مانده است (باقی‌مانده: ${money(t.remaining)} تومان).` };
    return { ok: true };
  }

  // تغییری که مانده را منفی کند رد می‌شود
  function checkChange(t) {
    if (t.remaining < 0) {
      return { error: `این تغییر باعث می‌شود پرداخت‌های این همکار (${money(t.paid)} تومان) از دستمزد توافق‌شده (${money(t.agreed)} تومان) بیشتر شود.` };
    }
    return { ok: true };
  }

  // حذف همکار فقط وقتی ممکن است که هیچ سابقه‌ای نداشته باشد
  function canDelete(staff, orders) {
    const hasOrders = staffAssignments(orders, staff.id).length > 0;
    const hasPayments = wagePaymentsOf(staff).length > 0;
    if (hasOrders || hasPayments) {
      return { error: "این همکار سابقه‌ی سفارش یا پرداخت دستمزد دارد و حذف نمی‌شود. به‌جای آن او را غیرفعال کنید." };
    }
    return { ok: true };
  }

  // پرداخت دستمزد جدید: فقط با شناسه‌ی ترتیبی؛ پرداختی هرگز حذف نمی‌شود
  function makePayment(staff, { amount, date, note = "" }) {
    return { id: "w" + (wagePaymentsOf(staff).length + 1), amount, date, note };
  }

  function parseNote(raw) {
    const s = String(raw ?? "").replace(/\s+/g, " ").trim();
    if (s.length > 80) return { error: "یادداشت بیشتر از ۸۰ نویسه است." };
    return { value: s };
  }

  const api = {
    money, orderKey, parseWage, parsePayment, parsePhone, parseNote,
    assignmentsOf, findAssignment, staffAssignments, wagePaymentsOf, paidTotal,
    totals, checkNewPayment, checkChange, canDelete, makePayment,
  };
  root.StaffWages = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
