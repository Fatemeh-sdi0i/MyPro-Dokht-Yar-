/*
 * گزارش مالی و عملکرد خیاطی (حالت محلی). فقط داده‌ی موجود را می‌خواند و چیزی ذخیره یا فرض نمی‌کند.
 *
 * منبع داده‌ها:
 *  - سفارش‌ها (زنده، بدون حذف‌شده): تاریخ ثبت order.created (شمسی) و مبلغ order.price
 *  - پرداخت‌های مشتری: order.payments (پرداخت باطل‌شده با voidedAt در جمع‌ها نیست)، تاریخ payment.date (شمسی)
 *  - دستمزد همکاران: order.assignments (wage توافق‌شده یا null) و staff.wagePayments (تاریخ شمسی)
 *  - درآمد و هزینه‌ی دستی: transactions (زنده)؛ تاریخ occurred_on (ISO) یا، در حالت محلی، تاریخ شمسی date
 *
 * قاعده‌ها:
 *  - مقادیر «در بازه» بر اساس تاریخ رویداد (ثبت سفارش، پرداخت، پرداخت دستمزد، تراکنش) حساب می‌شوند.
 *  - مانده‌ی مشتریان و مانده‌ی دستمزدها «تا امروز» هستند و به بازه وابسته نیستند.
 *  - سود بر اساس توافق = مبلغ سفارش‌های ثبت‌شده در بازه − دستمزد توافق‌شده‌ی همان سفارش‌ها (دستمزد خالی صفر حساب می‌شود و شمارش می‌شود).
 *  - خالص جریان نقدی ثبت‌شده = پرداخت واقعی مشتری‌ها + درآمد دستی − پرداخت واقعی دستمزد − هزینه‌ی دستی.
 *    هزینه‌ای که ثبت نشده باشد در این محاسبه نیست و هیچ هزینه‌ای فرض نمی‌شود.
 *  - سفارش یا پرداختی که تاریخ معتبر ندارد در هیچ بازه‌ای نمی‌آید و جداگانه شمارش می‌شود.
 */
(function (root) {
  "use strict";

  const Jal = typeof module !== "undefined" && module.exports ? require("./jalali.js") : root.Jalali;
  const OP = typeof module !== "undefined" && module.exports ? require("./order-payments.js") : root.OrderPayments;
  const SW = typeof module !== "undefined" && module.exports ? require("./staff-wages.js") : root.StaffWages;

  const MONTHS = ["فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور", "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند"];

  // تاریخ شمسی متنی → ISO؛ نامعتبر یعنی null
  function isoOf(text) {
    if (typeof text !== "string" || !text.trim()) return null;
    // حالت سرور تاریخ‌ها را ISO می‌فرستد؛ حالت محلی متن شمسی دارد
    if (/^\d{4}-\d{2}-\d{2}$/.test(text.trim())) return text.trim();
    return Jal.jalaliStringToISO(text) || null;
  }

  // تاریخ تراکنش: occurred_on (ISO) اگر باشد؛ وگرنه متن شمسی date که فرم «ثبت تراکنش» حالت محلی ذخیره می‌کند
  function txIso(t) {
    if (typeof t.occurred_on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(t.occurred_on)) return t.occurred_on;
    return isoOf(t.date);
  }

  function dayBefore(iso) {
    const d = new Date(iso + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  }

  // بازه‌ی یک ماه شمسی؛ پایان = روز قبل از اول ماه بعد (طول ماه از تقویم گرفته می‌شود)
  function monthRange(jy, jm) {
    const start = Jal.jalaliStringToISO(`${jy}/${String(jm).padStart(2, "0")}/01`);
    const nextY = jm === 12 ? jy + 1 : jy;
    const nextM = jm === 12 ? 1 : jm + 1;
    const nextStart = Jal.jalaliStringToISO(`${nextY}/${String(nextM).padStart(2, "0")}/01`);
    if (!start || !nextStart) return { error: "ماه انتخاب‌شده معتبر نیست." };
    return { start, end: dayBefore(nextStart), label: `${MONTHS[jm - 1]} ${Jal.isoToJalaliString(start).slice(0, 4)}` };
  }

  // بازه‌ی دلخواه از دو تاریخ شمسی (هر دو شامل)
  function customRange(fromText, toText) {
    const start = isoOf(fromText);
    const end = isoOf(toText);
    if (!start) return { error: "تاریخ شروع باید معتبر و به شکل ۱۴۰۵/۰۹/۰۱ باشد." };
    if (!end) return { error: "تاریخ پایان باید معتبر و به شکل ۱۴۰۵/۰۹/۳۰ باشد." };
    if (start > end) return { error: "تاریخ شروع نباید بعد از تاریخ پایان باشد." };
    return { start, end, label: `از ${fromText.trim()} تا ${toText.trim()}` };
  }

  function inRange(iso, r) {
    return Boolean(iso) && iso >= r.start && iso <= r.end;
  }

  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

  /*
   * محاسبه‌ی گزارش. data = { orders, staff, transactions } (همان state)، range = { start, end } (ISO شامل).
   * خروجی فقط عددهای خام است؛ قالب‌بندی با app انجام می‌شود.
   */
  function build(data, range) {
    const orders = (data.orders || []).filter((o) => !o.deletedAt);
    const staff = (data.staff || []).filter((s) => !s.deletedAt);
    const txs = (data.transactions || []).filter((t) => !t.deletedAt);

    const out = {
      orderCount: 0, orderTotal: 0,
      paymentsIn: 0, paymentCount: 0,
      owedNow: 0, owingCustomers: 0,
      cancelledOwed: 0, cancelledOwing: 0,
      agreedWages: 0, unsetWages: 0,
      wagesPaid: 0, wagePaymentCount: 0,
      wagesRemainingNow: 0,
      manualIncome: 0, manualExpense: 0,
      agreedMargin: 0,
      cashIn: 0, cashOut: 0, netCash: 0,
      undatedOrders: 0, undatedPayments: 0, undatedWagePayments: 0, undatedTransactions: 0,
    };

    for (const o of orders) {
      const inBand = inRange(isoOf(o.created), range);
      if (!isoOf(o.created)) out.undatedOrders += 1;
      // مانده‌ی بدهی جاری امروز. سفارش لغوشده از بدهی جاری خارج است (همان قاعده‌ی منوی لغو و صفحه‌ی مشتریان)؛
      // مانده‌اش فقط جداگانه برای اطلاع شمرده می‌شود و در owedNow نیست.
      const left = OP.balance(o);
      if (o.status === "cancelled") {
        if (left > 0) { out.cancelledOwed += left; out.cancelledOwing += 1; }
      } else {
        out.owedNow += left;
        if (left > 0) out.owingCustomers += 1;
      }

      if (inBand) {
        out.orderCount += 1;
        out.orderTotal += num(o.price);
        let wagesOfOrder = 0;
        for (const a of SW.assignmentsOf(o)) {
          if (typeof a.wage === "number") wagesOfOrder += a.wage;
          else out.unsetWages += 1;
        }
        out.agreedWages += wagesOfOrder;
      }

      for (const p of OP.activePayments(o)) {
        const iso = isoOf(p.date);
        if (!iso) { out.undatedPayments += 1; continue; }
        if (inRange(iso, range)) {
          out.paymentsIn += num(p.amount);
          out.paymentCount += 1;
        }
      }
    }

    // دستمزد توافق‌شده‌ی بازه: فقط سفارش‌های زنده‌ی ثبت‌شده در بازه (در بالا جمع شد)
    // مانده‌ی امروز مطابق منطق صفحه‌ی همکاران: همه‌ی تعهدها (حتی سفارش حذف‌شده) منهای پرداخت‌ها
    for (const s of staff) {
      out.wagesRemainingNow += SW.totals(s, data.orders || []).remaining;
      for (const p of SW.wagePaymentsOf(s)) {
        const iso = isoOf(p.date);
        if (!iso) { out.undatedWagePayments += 1; continue; }
        if (inRange(iso, range)) {
          out.wagesPaid += num(p.amount);
          out.wagePaymentCount += 1;
        }
      }
    }

    for (const t of txs) {
      const iso = txIso(t);
      if (!iso) { out.undatedTransactions += 1; continue; }
      if (!inRange(iso, range)) continue;
      if (t.kind === "income") out.manualIncome += num(t.amount);
      else if (t.kind === "expense") out.manualExpense += num(t.amount);
    }

    out.agreedMargin = out.orderTotal - out.agreedWages;
    out.cashIn = out.paymentsIn + out.manualIncome;
    out.cashOut = out.wagesPaid + out.manualExpense;
    out.netCash = out.cashIn - out.cashOut;
    return out;
  }

  /*
   * سری ماهانه‌ی یک سال شمسی. همان قاعده‌ی build را برای هر ماه جداگانه اجرا می‌کند:
   * cashIn = پرداخت مشتری + درآمد دستی، cashOut = پرداخت دستمزد + هزینه‌ی دستی، net = cashIn − cashOut.
   */
  function monthlySeries(data, jy) {
    const months = [];
    for (let m = 1; m <= 12; m++) {
      const r = monthRange(jy, m);
      if (r.error) { months.push({ month: m, cashIn: 0, cashOut: 0, net: 0 }); continue; }
      const b = build(data, r);
      months.push({ month: m, cashIn: b.cashIn, cashOut: b.cashOut, net: b.netCash });
    }
    return months;
  }

  /*
   * بدهکاران جاری امروز، گروه‌بندی‌شده به مشتری. سفارش لغوشده در این فهرست نیست.
   * جمع owed دقیقاً برابر owedNow در build است.
   */
  function debtors(data) {
    const map = new Map();
    for (const o of (data.orders || []).filter((x) => !x.deletedAt && x.status !== "cancelled")) {
      const left = OP.balance(o);
      if (left <= 0) continue;
      const key = o.customerId ?? `name:${o.customer}`;
      const entry = map.get(key) || { name: o.customer || "بدون نام", owed: 0, orders: 0 };
      entry.owed += left;
      entry.orders += 1;
      map.set(key, entry);
    }
    return [...map.values()].sort((a, b) => b.owed - a.owed);
  }

  // مانده‌ی دستمزد هر همکار تا امروز (همان منطق صفحه‌ی همکاران). مانده‌ی منفی یعنی بیش از توافق پرداخت شده.
  function staffBalances(data) {
    return (data.staff || [])
      .filter((s) => !s.deletedAt)
      .map((s) => {
        const t = SW.totals(s, data.orders || []);
        return { name: s.name || "بدون نام", agreed: t.agreed, paid: t.paid, remaining: t.remaining };
      });
  }

  const api = { MONTHS, isoOf, monthRange, customRange, inRange, build, monthlySeries, debtors, staffBalances };
  root.FinanceReport = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
