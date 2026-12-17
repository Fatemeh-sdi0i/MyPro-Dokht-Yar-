/*
 * پرداخت‌های سفارش (حالت محلی): بیعانه و پرداخت‌های بعدی.
 * هر سفارش ممکن است فهرست اختیاری order.payments داشته باشد؛ سفارش بدون این فیلد یعنی «بدون پرداخت».
 * مبلغ‌ها عدد صحیح تومان‌اند. مجموع پرداخت‌ها هرگز از قیمت سفارش بیشتر نمی‌شود (پرداخت اضافی پشتیبانی نمی‌شود).
 * پرداخت اشتباه فقط «باطل» می‌شود: رکورد با دلیل و تاریخ باطل‌شدن می‌ماند، هیچ‌وقت حذف یا بازنویسی نمی‌شود.
 * پرداخت باطل‌شده در مجموع پرداخت‌شده و مانده حساب نمی‌آید.
 *
 * این ماژول به DOM وابسته نیست و چیزی نمی‌نویسد.
 */
(function (root) {
  "use strict";

  const VOID_REASON_MIN = 3;
  const VOID_REASON_MAX = 120;
  const STATUS_LABEL = { unpaid: "پرداخت‌نشده", partial: "پرداخت ناقص", settled: "تسویه‌شده" };
  const NOTE_MAX = 80;

  function normalize(raw) {
    return String(raw ?? "")
      .replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
      .replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x0660)
      .replace(/[,٬\s]/g, "")
      .trim();
  }

  // مبلغ صحیح و بزرگ‌تر از صفر؛ خالی، منفی، اعشاری یا متن خطا است
  function parseAmount(raw) {
    const s = normalize(raw);
    if (s === "") return { error: "مبلغ را وارد کنید." };
    if (!/^\d+$/.test(s)) return { error: "مبلغ باید عدد صحیح و بدون اعشار باشد." };
    const n = Number(s);
    if (!Number.isSafeInteger(n) || n <= 0) return { error: "مبلغ باید بزرگ‌تر از صفر باشد." };
    return { value: n };
  }

  // مبلغ کل سفارش؛ «۰» و خالی یعنی صفر
  function parseDeposit(raw) {
    const s = normalize(raw);
    if (s === "") return { value: 0 };
    if (!/^\d+$/.test(s)) return { error: "بیعانه باید عدد صحیح و بدون اعشار باشد." };
    return { value: Number(s) };
  }

  // عدد فارسی با جداکننده‌ی هزارگان برای پیام‌ها
  function money(n) {
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, "٬").replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]);
  }

  function payments(order) {
    return Array.isArray(order && order.payments) ? order.payments : [];
  }

  function isVoided(p) {
    return Boolean(p && p.voidedAt);
  }

  // پرداخت‌های معتبر (باطل‌نشده)؛ فقط اینها در جمع‌ها حساب می‌شوند
  function activePayments(order) {
    return payments(order).filter((p) => !isVoided(p));
  }

  function voidedPayments(order) {
    return payments(order).filter(isVoided);
  }

  function paidTotal(order) {
    return activePayments(order).reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  }

  function price(order) {
    return Number(order && order.price) || 0;
  }

  // مانده‌ی بدهی؛ هیچ‌وقت منفی نیست
  function balance(order) {
    return Math.max(0, price(order) - paidTotal(order));
  }

  function statusOf(order) {
    const paid = paidTotal(order);
    if (paid >= price(order)) return "settled";
    if (paid === 0) return "unpaid";
    return "partial";
  }

  // جمع یک مجموعه از سفارش‌ها (مثلاً سفارش‌های یک مشتری). همه از داده‌ی سفارش‌ها محاسبه می‌شوند
  function summarize(orders) {
    const list = Array.isArray(orders) ? orders : [];
    return list.reduce((acc, o) => {
      acc.count += 1;
      acc.total += price(o);
      acc.paid += paidTotal(o);
      const left = balance(o);
      acc.balance += left;
      if (left > 0) acc.owing += 1;
      return acc;
    }, { count: 0, total: 0, paid: 0, balance: 0, owing: 0 });
  }

  // دلیل باطل کردن: الزامی و در بازه‌ی مجاز
  function parseVoidReason(raw) {
    const s = String(raw ?? "").replace(/\s+/g, " ").trim();
    if (s.length < VOID_REASON_MIN) return { error: `دلیل باطل کردن را حداقل ${money(VOID_REASON_MIN)} نویسه وارد کنید.` };
    if (s.length > VOID_REASON_MAX) return { error: `دلیل باطل کردن بیشتر از ${money(VOID_REASON_MAX)} نویسه است.` };
    return { value: s };
  }

  // فقط پرداخت موجود و باطل‌نشده را می‌شود باطل کرد
  function findVoidable(order, paymentId) {
    const p = payments(order).find((x) => x.id === paymentId);
    if (!p) return { error: "این پرداخت پیدا نشد." };
    if (isVoided(p)) return { error: "این پرداخت قبلاً باطل شده است." };
    return { payment: p };
  }

  // علامت‌گذاری پرداخت به‌عنوان باطل‌شده؛ مبلغ و تاریخ اصلی دست‌نخورده می‌مانند
  function markVoided(payment, { date, reason }) {
    payment.voidedAt = date;
    payment.voidReason = reason;
    return payment;
  }

  // پرداخت تازه: فقط تا سقف مانده
  function checkNewPayment(order, amount) {
    const left = balance(order);
    if (left <= 0) return { error: "این سفارش تسویه شده است؛ پرداخت دیگری لازم نیست." };
    if (amount > left) return { error: `مبلغ بیشتر از مانده‌ی حساب است (مانده: ${money(left)} تومان).` };
    return { ok: true };
  }

  // قیمت سفارش نباید از مبلغ پرداخت‌شده کمتر شود
  function checkPrice(order, newPrice) {
    const paid = paidTotal(order);
    if (newPrice < paid) {
      return { error: `قیمت نمی‌تواند کمتر از مبلغ پرداخت‌شده باشد (پرداخت‌شده: ${money(paid)} تومان).` };
    }
    return { ok: true };
  }

  // یادداشت اختیاری؛ کوتاه و بدون فاصله‌ی اضافی
  function parseNote(raw) {
    const s = String(raw ?? "").replace(/\s+/g, " ").trim();
    if (s.length > NOTE_MAX) return { error: `یادداشت بیشتر از ${NOTE_MAX} نویسه است.` };
    return { value: s };
  }

  // پرداخت تازه‌ی ذخیره‌شدنی؛ شناسه‌ی ترتیبی داخل سفارش است و هرگز تکرار نمی‌شود چون پرداختی حذف نمی‌شود
  function makePayment(order, { amount, date, note = "" }) {
    const seq = payments(order).length + 1;
    return { id: "p" + seq, amount, date, note };
  }

  const api = {
    STATUS_LABEL, NOTE_MAX, money, parseAmount, parseDeposit, payments, paidTotal, price, balance,
    statusOf, checkNewPayment, checkPrice, parseNote, makePayment,
    isVoided, activePayments, voidedPayments, summarize, parseVoidReason, findVoidable, markVoided,
    VOID_REASON_MIN, VOID_REASON_MAX,
  };
  root.OrderPayments = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
