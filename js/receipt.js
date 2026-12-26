/*
 * ساخت HTML رسید سفارش و رسید پرداخت (حالت محلی، فقط برای چاپ).
 * ماژول به DOM وابسته نیست: قالب‌بندی عدد، تاریخ و متن از بیرون به آن داده می‌شود (env).
 * همه‌ی متن‌های کاربر از esc عبور می‌کنند.
 */
(function (root) {
  "use strict";

  // env: { money(n) → رشته‌ی ارقام فارسی, digits(s) → ارقام فارسی, esc(s), typeLabel(t), statusLabel(s) }
  function dash(v) { return v === undefined || v === null || String(v).trim() === "" ? "—" : v; }

  function shopHead(shop, env, title, meta) {
    const contact = [shop.phone ? `تلفن: ${env.digits(shop.phone)}` : "", shop.address ? env.esc(shop.address) : ""].filter(Boolean).join(" · ");
    return `<header class="rc-head">
      <div class="rc-shop">
        <h1>${env.esc(shop.name)}</h1>
        ${shop.owner ? `<p>مدیر: ${env.esc(shop.owner)}</p>` : ""}
        ${contact ? `<p>${contact}</p>` : ""}
      </div>
      <div class="rc-doc">
        <p class="rc-title">${env.esc(title)}</p>
        ${meta.map(([k, v]) => `<p><span>${env.esc(k)}</span> ${env.esc(v)}</p>`).join("")}
      </div>
    </header>`;
  }

  function customerBlock(customer, env) {
    return `<section class="rc-block"><h2>مشتری</h2>
      <p><span>نام:</span> ${env.esc(dash(customer.name))}</p>
      <p><span>تلفن:</span> ${customer.phone ? env.esc(env.digits(customer.phone)) : "—"}</p>
    </section>`;
  }

  function totalsBlock(input, env) {
    const cur = env.esc(input.currency || "تومان");
    const amt = (n) => `${env.money(n)} ${cur}`;
    return `<section class="rc-totals">
      <div><span>مبلغ کل</span><b>${amt(input.price)}</b></div>
      <div><span>پرداخت‌شده</span><b>${amt(input.paid)}</b></div>
      <div class="rc-balance"><span>مانده حساب</span><b>${amt(input.balance)}</b></div>
    </section>`;
  }

  function paymentNumber(id) {
    const n = String(id ?? "").replace(/\D/g, "");
    return n || "—";
  }

  // رسید سفارش: مشخصات سفارش، مشتری، همه‌ی پرداخت‌های باطل‌نشده و مانده
  function orderReceiptHtml(input) {
    const env = input.env;
    const o = input.order;
    const payments = input.payments || [];
    const rows = payments.length
      ? payments.map((p, i) => `<tr>
          <td>${env.digits(i + 1)}</td>
          <td>${env.esc(dash(p.date))}</td>
          <td>${env.money(p.amount)}</td>
          <td>${env.esc(p.note || "")}</td>
        </tr>`).join("")
      : `<tr><td colspan="4" class="rc-empty">هنوز پرداختی ثبت نشده است.</td></tr>`;
    const voidNote = input.voidedCount
      ? `<p class="rc-note">${env.digits(input.voidedCount)} پرداخت باطل‌شده در سابقه ثبت است و در جمع‌ها حساب نمی‌شود.</p>`
      : "";
    return `<article class="receipt">
      ${shopHead(input.shop, env, "رسید سفارش", [
        ["شماره سفارش:", env.digits(o.id)],
        ["تاریخ ثبت:", env.digits(dash(o.created))],
        ["تاریخ چاپ:", env.digits(input.printedAt)],
      ])}
      ${customerBlock(input.customer, env)}
      <section class="rc-block"><h2>سفارش</h2>
        <table class="rc-kv">
          <tr><th>نوع</th><td>${env.esc(env.typeLabel(o.type))}</td><th>وضعیت</th><td>${env.esc(env.statusLabel(o.status))}</td></tr>
          <tr><th>شرح</th><td colspan="3">${env.esc(dash(o.desc))}</td></tr>
          <tr><th>تاریخ تحویل</th><td colspan="3">${env.esc(dash(o.due))}</td></tr>
        </table>
      </section>
      <section class="rc-block"><h2>پرداخت‌ها</h2>
        <table class="rc-table">
          <thead><tr><th>ردیف</th><th>تاریخ</th><th>مبلغ (${env.esc(input.currency || "تومان")})</th><th>یادداشت</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        ${voidNote}
      </section>
      ${totalsBlock(input, env)}
      <footer class="rc-sign"><span>امضای تحویل‌گیرنده</span></footer>
    </article>`;
  }

  // رسید یک پرداخت: شماره و مبلغ همان پرداخت، و مانده‌ی فعلی حساب سفارش
  function paymentReceiptHtml(input) {
    const env = input.env;
    const o = input.order;
    const p = input.payment;
    const note = p.note ? `<p><span>یادداشت:</span> ${env.esc(p.note)}</p>` : "";
    return `<article class="receipt">
      ${shopHead(input.shop, env, "رسید پرداخت", [
        ["شماره سفارش:", env.digits(o.id)],
        ["شماره پرداخت:", env.digits(p.number !== undefined ? String(p.number) : paymentNumber(p.id))],
        ["تاریخ چاپ:", env.digits(input.printedAt)],
      ])}
      ${customerBlock(input.customer, env)}
      <section class="rc-block"><h2>سفارش</h2>
        <p><span>شرح:</span> ${env.esc(dash(o.desc))}</p>
        <p><span>نوع:</span> ${env.esc(env.typeLabel(o.type))} · <span>وضعیت:</span> ${env.esc(env.statusLabel(o.status))}</p>
      </section>
      <section class="rc-payment">
        <p class="rc-payment-label">مبلغ دریافتی</p>
        <p class="rc-payment-amount">${env.money(p.amount)} <small>${env.esc(input.currency || "تومان")}</small></p>
        <p><span>تاریخ پرداخت:</span> ${env.esc(dash(p.date))}</p>
        ${note}
      </section>
      ${totalsBlock(input, env)}
      <footer class="rc-sign"><span>امضای دریافت‌کننده</span></footer>
    </article>`;
  }

  const api = { orderReceiptHtml, paymentReceiptHtml, paymentNumber };
  root.Receipt = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
