/*
 * منطق رابط کاربری دوخت‌یار
 * دو حالت:
 *   - محلی (پیش‌فرض، REMOTE=false): داده‌ها در localStorage همین مرورگر.
 *   - سرور (REMOTE=true): داده‌ها از API خوانده و به API نوشته می‌شوند.
 */

let activeOrderFilter = "all";
let activeTxFilter = "all";
const REMOTE = !!(window.DOKHTYAR_CONFIG && window.DOKHTYAR_CONFIG.remote);
document.documentElement.classList.toggle("is-remote", REMOTE);

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const pad2 = (n) => String(n).padStart(2, "0");

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => t.classList.remove("show"), 2300);
}

// نتیجه‌ی واقعی ذخیره: false یعنی داده روی دیسک تأیید نشده؛ فراخواننده باید تغییر را برگرداند یا فرم را باز نگه دارد
async function persist() {
  if (REMOTE) return true;
  const ok = await saveState();
  if (!ok) toast(LocalStore.getStatus().conflict ? CONFLICT_MSG : STORE_ERROR_MSG);
  return ok;
}

const STORE_ERROR_MSG = "ذخیره‌سازی رمزشده ناموفق بود؛ تغییرات ذخیره نشد. فرم باز می‌ماند تا دوباره تلاش کنید.";
const CONFLICT_MSG = "این صفحه قدیمی است؛ داده‌ی جدیدی در تب دیگری ثبت شده. صفحه را تازه کنید؛ تغییر شما هنوز ذخیره نشده است.";

const MORE_PAGES = ["coworkers", "finance", "reports", "settings"];

function setMoreOpen(open) {
  const sheet = $("#moreSheet");
  sheet.hidden = !open;
  $("#navMore").setAttribute("aria-expanded", String(open));
}

function go(page) {
  setMoreOpen(false);
  // صفحه‌ی جزئیات سفارش زیرمجموعه‌ی «سفارش‌ها» است و زبانه‌ی آن فعال می‌ماند
  const NAV_PARENT = { orderDetail: "orders", staffDetail: "coworkers" };
  const navPage = NAV_PARENT[page] || page;
  $$(".page").forEach((p) => p.classList.toggle("active", p.id === page));
  $$(".nav-item").forEach((n) => n.classList.toggle("active", n.dataset.page === navPage));
  $$(".more-item").forEach((n) => n.classList.toggle("active", n.dataset.page === navPage));
  $("#navMore").classList.toggle("active", MORE_PAGES.includes(navPage));
  // منوی موبایل (Stitch): گزینه‌ی صفحه‌ی فعال رنگ شراب می‌گیرد
  $$(".m-header nav [data-goto], #mNavDrawer [data-goto]").forEach((n) => {
    const on = n.dataset.goto === navPage;
    n.classList.toggle("bg-light-primary-container", on);
    n.classList.toggle("text-light-on-primary-container", on);
    n.classList.toggle("bg-light-surface-container-low", !on);
    n.classList.toggle("text-light-on-surface", !on);
  });
  window.scrollTo({ top: 0, behavior: "smooth" });
  renderPage(page);
}

function renderPage(page) {
  const renderers = {
    dashboard: renderDashboard,
    orders: renderOrders,
    calendar: renderCalendar,
    orderDetail: renderOrderDetail,
    customers: renderCustomers,
    coworkers: renderStaff,
    staffDetail: renderStaffDetail,
    finance: renderFinance,
    reports: renderReports,
    settings: () => { renderSettings(); renderPhotoCheck(); },
  };
  renderers[page]?.();
}

function renderAll() {
  renderDashboard();
  renderOrders();
  renderCalendar();
  renderOrderDetail();
  renderCustomers();
  renderStaff();
  renderDeletedRecords();
  renderFinance();
  renderReports();
  renderSettings();
  applyOwnerBinding();
  $("#logoutBtn").hidden = !REMOTE;
  $("#resetBtn").hidden = REMOTE;
  $("#dataCopyLocal").hidden = REMOTE;
  $("#dataCopyServer").hidden = !REMOTE;
  renderImport();
}

/* ---------- ورود و همگام‌سازی با سرور ---------- */

function showGate() { $("#loginGate").hidden = false; }
function hideGate() { $("#loginGate").hidden = true; }

const TIER_LABEL = { regular: "معمولی", active: "فعال", vip: "VIP" };

// تاریخ میلادی ISO → نمایش شمسی با ارقام فارسی
function faDate(iso) {
  if (!iso) return "تعیین نشده";
  return toFaDigits(Jalali.isoToJalaliString(iso));
}

function mapOrder(o) {
  return {
    uuid: o.id,
    coverPhotoId: o.cover_photo_id || null,
    version: o.version,
    customer_id: o.customer_id,
    // مشتری حذف‌شده: سفارش دیده می‌شود ولی تا بازگردانی مشتری قابل ویرایش و تغییر وضعیت نیست
    customer_deleted: Boolean(o.customer_deleted),
    id: o._pending ? "در صف همگام‌سازی" : "۱۴۰۵-" + toFaDigits(pad2(o.order_no).padStart(3, "0")),
    customer: o.customer_name,
    type: o.type,
    desc: o.description,
    created: faDate(o.created_on),
    due: o.due_on ? faDate(o.due_on) : "تعیین نشده",
    status: o.status,
    price: o.price,
    measures: o.measures || Object.fromEntries(OrderMeasures.FIELDS.map((f) => [f.key, null])),
    customMeasures: Array.isArray(o.custom_measures) ? o.custom_measures : [],
    paid: Number(o.paid) || 0,
    balance: Number(o.balance) || 0,
    pending: Boolean(o._pending),
  };
}

// داده‌ی خام سرور (شکل پاسخ API)
async function fetchRaw() {
  // فهرست حذف‌شده‌ها: نبود اتصال خطا است؛ خطای دیگر (مثلاً ۴۰۳ برای غیرمدیر) یعنی فهرست خالی
  const optional = (p) => p.catch((err) => (Sync.isNetworkError(err) ? Promise.reject(err) : { items: [] }));
  const [cust, ords, staff, txs, settings, deleted, custDel, ordDel, staffDel, wageRes] = await Promise.all([
    Api.customers(), Api.orders(), Api.staff(), Api.transactions(), Api.settings(),
    optional(Api.deletedTransactions()),
    optional(Api.deletedCustomers()),
    optional(Api.deletedOrders()),
    optional(Api.deletedStaff()),
    optional(Api.staffWages()),
  ]);
  return {
    customers: cust.items, orders: ords.items, staff: staff.items, transactions: txs.items,
    deletedTransactions: deleted.items, deletedCustomers: custDel.items, deletedOrders: ordDel.items,
    deletedStaff: staffDel.items, settings, wages: wageRes.items,
  };
}

let offlineMode = false;

// فقط برای نمایش؛ منبع حقیقت سرور است. در نبود اتصال از کش آخرین پاسخ موفق استفاده می‌شود.
async function loadRemote() {
  // داده‌ی گزارش مالی با هر بازخوانی تازه کنار می‌رود تا دوباره از سرور گرفته شود
  remoteFin.data = null;
  remoteFin.error = false;
  let raw;
  try {
    raw = await fetchRaw();
    offlineMode = false;
    await Sync.saveCache(raw);
  } catch (err) {
    if (!Sync.isNetworkError(err)) throw err;
    const cached = await Sync.loadCache();
    if (!cached) throw err;
    raw = cached;
    offlineMode = true;
  }
  applyRaw(Sync.applyPending(raw, await Sync.pendingOps()));
}

function applyRaw(d) {
  const orders = d.orders.map(mapOrder);
  const lastByCustomer = {};
  orders.forEach((o) => {
    const prev = lastByCustomer[o.customer_id];
    if (!prev || o.created > prev) lastByCustomer[o.customer_id] = o.created;
  });
  state.orders = orders;
  state.customers = d.customers.map((c) => ({
    uuid: c.id,
    version: c.version,
    name: c.name,
    phone: toFaDigits(c.phone || ""),
    count: c.order_count,
    last: lastByCustomer[c.id] || "—",
    state: TIER_LABEL[c.tier] || "معمولی",
    note: c.note || "",
    measures: c.measures || {},
    customMeasures: Array.isArray(c.custom_measures) ? c.custom_measures : [],
  }));
  state.staff = d.staff.map((s) => ({
    id: s.id, version: s.version, name: s.name, role: s.role_title, phone: toFaDigits(s.phone || ""), active: s.active,
    pending: Boolean(s._pending),
  }));
  // جمع دستمزد هر همکار (فقط برای مدیر پر می‌شود)
  state.wageTotals = {};
  for (const w of d.wages || []) {
    state.wageTotals[w.id] = { agreed: w.agreed, paid: w.paid, remaining: w.remaining, orders: w.orders, unset: w.unset };
  }
  // حذف‌شده‌ها فقط برای بازگردانی‌اند و در جمع‌ها و فهرست اصلی نیستند
  state.deletedCustomers = (d.deletedCustomers || []).map((c) => ({
    uuid: c.id, version: c.version, name: c.name, phone: toFaDigits(c.phone || ""), deletedAt: faDate(String(c.deleted_at).slice(0, 10)),
  }));
  state.deletedOrders = (d.deletedOrders || []).map((o) => ({
    ...mapOrder(o), deletedAt: faDate(String(o.deleted_at).slice(0, 10)),
  }));
  state.deletedStaff = (d.deletedStaff || []).map((s) => ({
    id: s.id, name: s.name, role: s.role_title, phone: toFaDigits(s.phone || ""), deletedAt: faDate(String(s.deleted_at).slice(0, 10)),
  }));
  state.transactions = d.transactions.map((t) => ({
    id: t.id, date: faDate(t.occurred_on), kind: t.kind, category: t.category, amount: t.amount, note: t.note,
  }));
  state.deletedTransactions = (d.deletedTransactions || []).map((t) => ({
    id: t.id, date: faDate(t.occurred_on), kind: t.kind, category: t.category, amount: t.amount, note: t.note,
  }));
  state.settings = {
    shopName: d.settings.shop_name,
    ownerName: d.settings.owner_name,
    phone: toFaDigits(d.settings.phone || ""),
    address: d.settings.address || "",
    currency: d.settings.currency || "تومان",
  };
}

// ارسال یک تغییر؛ اگر اتصال نباشد در صف می‌ماند. نتیجه: true یعنی در صف است.
// meta عنوان و جزئیات نمایشی تغییر را در صف نگه می‌دارد تا فهرست ردشده‌ها بگوید کدام مورد مشکل داشت.
const w = (method, path, body, meta) => Sync.send(method, path, body, meta).then((r) => r.queued);

// ارسال صف آفلاین به سرور. خطای موقت سرور یا نبود اتصال: با تأخیر فزاینده دوباره تلاش می‌شود.
let retryTimer = null;
let retryAttempt = 0;
async function syncNow() {
  if (!REMOTE) return;
  clearTimeout(retryTimer);
  const r = await Sync.flush();
  if (r.sent || r.rejected || !(r.retry || r.offline)) retryAttempt = 0;
  if (r.auth) {
    showGate();
    toast("نشست شما پایان یافته است. برای ارسال تغییرات آفلاین دوباره وارد شوید.");
    await renderSync();
    return;
  }
  if (r.sent || r.rejected) {
    await loadRemote().catch(() => {});
    renderAll();
  }
  if (r.unreadable) toast(Sync.LOCKED_MSG);
  if (r.rejected) toast(`${toFaDigits(r.rejected)} تغییر پذیرفته نشد؛ در بخش «همگام‌سازی» تنظیمات می‌توانید آن‌ها را ببینید.`);
  else if (r.sent) toast("تغییرات آفلاین همگام شدند.");
  if ((r.retry || r.offline) && (await Sync.pendingCount()) > 0) {
    retryTimer = setTimeout(syncNow, Sync.retryDelay(retryAttempt));
    retryAttempt += 1;
  }
  await renderSync();
}

const OP_LABEL = (op) => {
  const p = op.path;
  if (p === "/customers") return "افزودن مشتری";
  if (p === "/orders") return "ثبت سفارش";
  if (/\/status$/.test(p)) return "تغییر وضعیت سفارش";
  if (p.startsWith("/staff")) return "تغییر همکار";
  if (p.startsWith("/transactions")) return "ثبت یا حذف تراکنش";
  if (p === "/settings") return "ذخیره تنظیمات";
  return "تغییر";
};

// متن کمکی برای هر کد خطای سرور؛ کدهای ناشناخته همان پیام سرور را نشان می‌دهند
const REJECT_HINT = {
  customer_not_found: "مشتری مربوط روی سرور ثبت نشده است.",
  conflict: "این اطلاعات با مورد موجود روی سرور تداخل دارد (مثلاً شماره‌ی تماس تکراری).",
  id_taken: "این شناسه قبلاً برای مزون دیگری استفاده شده است.",
  not_found: "موردی که می‌خواستید تغییر دهید روی سرور پیدا نشد.",
  version_conflict: "همین مورد هم‌زمان روی دستگاه دیگری تغییر کرده است.",
  customer_deleted: "مشتری این سفارش حذف شده است؛ تا بازگردانی مشتری، سفارش قابل تغییر نیست.",
  phone_taken: "این شماره‌ی تماس اکنون برای مشتری دیگری ثبت شده است؛ ابتدا یکی از آن‌ها را تغییر دهید.",
  invalid_phone: "شماره‌ی موبایل معتبر نیست.",
  invalid_date: "تاریخ وارد شده معتبر نیست.",
  forbidden: "این کار فقط برای مدیر مجاز است.",
};
// توضیح کوتاه برای کاربر؛ اگر پیام سرور متفاوت باشد، همراه آن هم نشان داده می‌شود (برای پشتیبانی)
const rejectReason = (op) => {
  const hint = REJECT_HINT[op.code];
  if (!hint) return op.reason || "خطای ناشناخته از سرور";
  return op.reason && op.reason !== hint ? `${hint} (${op.reason})` : hint;
};

// سفارشی که مشتری‌اش ردشده، به آن مشتری وابسته است و با تلاش مجدد هم پذیرفته نمی‌شود
function dependencyNote(op, rejected) {
  if (op.path !== "/orders" || !op.body || !op.body.customer_id) return "";
  const parent = rejected.find((r) => r.path === "/customers" && r.body && r.body.id === op.body.customer_id);
  return parent ? "این سفارش به مشتری ردشده‌ی بالا وابسته است. ابتدا آن مشتری را اصلاح یا حذف کنید." : "";
}

const fmtTime = (ms) => {
  try { return new Date(ms).toLocaleString("fa-IR", { dateStyle: "short", timeStyle: "short" }); }
  catch (e) { return ""; }
};

// پنل همگام‌سازی در تنظیمات: تعداد تغییرات در صف و فهرست ردشده‌ها با جزئیات، تلاش مجدد یا حذف
async function renderSync() {
  const panel = $("#syncPanel");
  if (!panel) return;
  panel.hidden = !REMOTE;
  if (!REMOTE) return;
  const pending = await Sync.pendingCount();
  const rejected = await Sync.rejectedOps();
  const local = await Sync.localDataStatus().catch(() => ({ encrypted: false, unreadable: 0, unreadableMine: 0 }));
  $("#syncLocked").hidden = !local.unreadable;
  let lockedText = local.unreadable ? Sync.LOCKED_MSG + " تا رفع مشکل، ارسال متوقف است." : "";
  if (local.unreadable > local.unreadableMine) {
    lockedText += " موارد ناخوانای کاربران دیگر هم هست؛ تا حذف آن‌ها ذخیره‌ی تغییر جدید ممکن نیست.";
  }
  $("#syncLocked").textContent = lockedText;
  $("#syncDeleteUnreadable").hidden = !local.unreadableMine;
  $("#syncEncryption").textContent = local.encrypted
    ? "داده‌های همگام‌نشده‌ی این مرورگر با کلید غیرقابل استخراج همین دستگاه رمزنگاری می‌شوند."
    : "رمزنگاری در این مرورگر در دسترس نیست؛ داده‌های همگام‌نشده ساده ذخیره می‌شوند.";
  $("#syncPending").textContent = pending
    ? `${toFaDigits(pending)} تغییر هنوز به سرور نرسیده است.`
    : "همه‌ی تغییرات همگام شده‌اند.";
  $("#rejectedBox").hidden = rejected.length === 0;
  $("#rejectedCount").textContent = `${toFaDigits(rejected.length)} مورد نیاز به بررسی دارد.`;
  const list = $("#rejectedList");
  list.textContent = "";
  for (const op of rejected) {
    const li = document.createElement("li");
    li.className = "rejected-item";

    const title = document.createElement("strong");
    title.textContent = op.unreadable ? "مورد قابل خواندن نیست" : ((op.meta && op.meta.title) || OP_LABEL(op));

    const kind = document.createElement("span");
    kind.className = "muted";
    kind.textContent = [OP_LABEL(op), op.rejectedAt ? fmtTime(op.rejectedAt) : ""].filter(Boolean).join(" · ");

    const parts = [title, kind];
    if (op.meta && op.meta.detail) {
      const detail = document.createElement("span");
      detail.className = "muted";
      detail.textContent = op.meta.detail;
      parts.push(detail);
    }

    const reason = document.createElement("p");
    reason.className = "rejected-reason";
    reason.textContent = op.unreadable ? "دلیل: این مورد با کلید این دستگاه باز نمی‌شود." : "دلیل: " + rejectReason(op);
    parts.push(reason);

    const dep = dependencyNote(op, rejected);
    if (dep) {
      const note = document.createElement("p");
      note.className = "rejected-dep";
      note.textContent = dep;
      parts.push(note);
    }

    const actions = document.createElement("div");
    actions.className = "rejected-actions";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "secondary-btn";
    retry.dataset.action = "retry";
    retry.dataset.opId = op.opId;
    retry.textContent = op.code === "version_conflict" ? "بررسی و تلاش مجدد" : "تلاش مجدد";
    const drop = document.createElement("button");
    drop.type = "button";
    drop.className = "secondary-btn danger";
    drop.dataset.action = "discard";
    drop.dataset.opId = op.opId;
    drop.textContent = "حذف";
    actions.append(...(op.unreadable ? [drop] : [retry, drop]));

    li.append(...parts, actions);
    list.append(li);
  }
}

// تعارض وضعیت: وضعیت فعلی سرور را می‌خوانیم و فقط با تأیید صریح کاربر نسخه‌ی تازه را می‌فرستیم
async function resolveStatusConflict(rec) {
  const orderId = rec.path.split("/")[2];
  const target = rec.body.to;
  let current;
  try {
    current = await Api.call("GET", `/orders/${orderId}`);
  } catch (err) {
    toast(Sync.isNetworkError(err) ? "برای بررسی وضعیت فعلی به اینترنت وصل شوید." : "این سفارش روی سرور پیدا نشد.");
    return;
  }
  if (current.status === target) {
    await Sync.discardRejected(rec.opId);
    toast("این وضعیت از قبل روی سرور ثبت شده است.");
    await renderSync();
    return;
  }
  if (!confirm(`وضعیت فعلی این سفارش روی سرور «${ORDER_STATUS[current.status]}» است. با تأیید، وضعیت به «${ORDER_STATUS[target]}» تغییر می‌کند. ادامه می‌دهید؟`)) return;
  await Sync.retryRejected(rec.opId, { version: current.version });
  syncNow();
}

// حذف موارد ناخوانای همین کاربر؛ دو تأیید، فقط برای ردیف‌های ناخوانا
async function deleteMyUnreadable() {
  if (!confirm("هشدار: موارد همگام‌نشده‌ی ناخوانای حساب شما (تغییرات صف، ردشده‌ها و کش) برای همیشه حذف می‌شوند و قابل بازیابی نیستند. موارد قابل‌خواندن و داده‌ی کاربران دیگر حذف نمی‌شوند. ادامه می‌دهید؟")) return;
  const typed = prompt("برای تأیید نهایی، کلمه‌ی «حذف» را دقیقاً وارد کنید:");
  if (typed !== "حذف") { toast("حذف انجام نشد."); return; }
  try {
    const n = await Sync.deleteUnreadable();
    toast(`${toFaDigits(n)} مورد ناخوانا حذف شد.`);
  } catch (err) {
    toast(err.message || "حذف انجام نشد.");
  }
  renderSync();
}

function bindSyncPanel() {
  $("#syncDeleteUnreadable").addEventListener("click", deleteMyUnreadable);
  $("#syncNowBtn")?.addEventListener("click", () => syncNow());
  $("#rejectedList")?.addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    if (btn.dataset.action === "retry") {
      const rec = await Sync.rejectedOp(btn.dataset.opId);
      if (rec && rec.code === "version_conflict") await resolveStatusConflict(rec);
      else { await Sync.retryRejected(btn.dataset.opId); syncNow(); }
      return;
    }
    if (!confirm("این تغییر برای همیشه حذف شود؟ این کار برگشت‌پذیر نیست.")) return;
    await Sync.discardRejected(btn.dataset.opId);
    await renderSync();
  });
}

// اجرای یک عملیات سرور، سپس خواندن دوباره‌ی داده‌ها و رندر.
// action مقدار true برمی‌گرداند اگر تغییر فقط در صف آفلاین ثبت شده باشد.
async function run(action, okMsg, queuedMsg) {
  try {
    const queued = await action();
    await loadRemote();
    renderAll();
    renderSync().catch(() => {});
    if (queued) toast(queuedMsg || "ذخیره شد؛ پس از اتصال به اینترنت همگام می‌شود.");
    else if (okMsg) toast(okMsg);
    return true;
  } catch (err) {
    if (err.status === 401) {
      showGate();
      toast("نشست شما پایان یافته است؛ دوباره وارد شوید.");
    } else {
      toast(err.message || "خطا در ارتباط با سرور");
    }
    return false;
  }
}

// ثبت‌نام مزون جدید: سرور مزون خالی و کاربر مدیر را می‌سازد و نشست را شروع می‌کند
async function submitRegister(e) {
  e.preventDefault();
  const d = new FormData(e.target);
  $("#registerError").textContent = "";
  try {
    await Sync.finishPendingLogouts().catch(() => {});
    const session = await Api.register({
      full_name: String(d.get("full_name")).trim(),
      shop_name: String(d.get("shop_name")).trim(),
      username: String(d.get("username")).trim().toLowerCase(),
      password: String(d.get("password")),
    });
    currentRole = session.user?.role || null;
    await Sync.beginSession(session.user?.id);
    e.target.reset();
    await loadRemote();
    await finishAuthGate();
    syncNow();
  } catch (err) {
    $("#registerError").textContent = err.message || "ثبت‌نام انجام نشد";
  }
}

function showAuthMode(mode) {
  $("#loginForm").hidden = mode === "register";
  $("#registerForm").hidden = mode !== "register";
  $("#loginError").textContent = "";
  $("#registerError").textContent = "";
}

// بعد از ورود یا ثبت‌نام: اگر راه‌اندازی اولیه کامل نشده، فرم آن نشان داده می‌شود
async function finishAuthGate() {
  const settings = await Api.settings().catch(() => null);
  hideGate();
  if (settings && !settings.onboarded) {
    const f = $("#onboardForm");
    f.elements.shop_name.value = settings.shop_name || "";
    f.elements.owner_name.value = settings.owner_name || "";
    f.elements.phone.value = settings.phone || "";
    f.elements.address.value = settings.address || "";
    f.elements.currency.value = settings.currency || "تومان";
    $("#onboardGate").hidden = false;
  }
  renderAll();
}

async function submitOnboarding(e) {
  e.preventDefault();
  const d = new FormData(e.target);
  $("#onboardError").textContent = "";
  try {
    await Api.saveSettings({
      shop_name: String(d.get("shop_name")).trim(),
      owner_name: String(d.get("owner_name") || "").trim(),
      phone: String(d.get("phone") || "").trim() || null,
      address: String(d.get("address") || "").trim(),
      currency: String(d.get("currency") || "").trim() || "تومان",
      onboarded: true,
    });
    $("#onboardGate").hidden = true;
    await loadRemote();
    renderAll();
  } catch (err) {
    $("#onboardError").textContent = err.message || "ذخیره نشد؛ دوباره تلاش کنید";
  }
}

async function submitLogin(e) {
  e.preventDefault();
  const d = new FormData(e.target);
  $("#loginError").textContent = "";
  try {
    // خروج‌های ناتمام قبلی باید با نشست قدیمی کامل شوند، پیش از اینکه ورود، کوکی را عوض کند
    await Sync.finishPendingLogouts().catch(() => {});
    const session = await Api.login(String(d.get("email")).trim(), String(d.get("password")));
    currentRole = session.user?.role || null;
    await Sync.beginSession(session.user?.id);
    await loadRemote();
    e.target.reset();
    await finishAuthGate();
    syncNow();
  } catch (err) {
    $("#loginError").textContent = err.message || "ورود ناموفق بود";
  }
}

// خروج در صف همان کاربر ثبت می‌شود و بعد از همه‌ی تغییرات او ارسال می‌شود.
// بدون اینترنت، خروج هنگام اتصال بعدی (حتی بدون ورود مجدد) کامل می‌شود.
async function logout() {
  const uid = Sync.currentUser();
  if (!uid) {
    try { await Api.logout(); } catch (err) { /* بدون نشست شناخته‌شده */ }
    location.reload();
    return;
  }
  const pending = await Sync.pendingCount();
  if (pending && !confirm(`${toFaDigits(pending)} تغییر هنوز ارسال نشده است. این تغییرات روی این دستگاه می‌مانند و به محض اتصال ارسال می‌شوند؛ سپس خروج ثبت می‌شود. ادامه می‌دهید؟`)) return;
  try {
    await Sync.requestLogout();
    const r = await Sync.flush();
    await Sync.settleLogout(uid, r);
  } catch (err) {
    // داده‌ی محلی قابل خواندن نیست: خروج در صف ثبت نمی‌شود؛ اگر اینترنت هست خروج مستقیم انجام می‌شود
    if (!Sync.isLocalDataError(err)) throw err;
    if (navigator.onLine) {
      try { await Api.logout(); } catch (e) { /* نشست از قبل نامعتبر */ }
    }
    toast(Sync.LOCKED_MSG);
  }
  location.reload();
}

/* ---------- حذف نرم در حالت محلی ----------
   در حالت محلی رکوردها حذف فیزیکی نمی‌شوند؛ فیلد deletedAt تنظیم می‌شود و بازگردانی آن را پاک می‌کند.
   نبود این فیلد یعنی رکورد فعال است، پس داده‌های قدیمی و پشتیبان‌های قبلی بدون تغییر کار می‌کنند.
   سفارش‌ها در حالت محلی با نام مشتری به او وصل‌اند؛ مشتری حذف‌شده وقتی است که همه‌ی رکوردهای آن نام حذف‌شده باشند. */
function liveOrders() { return state.orders.filter((o) => !o.deletedAt); }
function liveCustomers() { return state.customers.filter((c) => !c.deletedAt); }
function liveStaff() { return state.staff.filter((s) => !s.deletedAt); }

// سفارش قفل است (فقط نمایش و بدون تغییر وضعیت) وقتی مشتری‌اش حذف شده باشد
function isOrderLocked(o) {
  return REMOTE ? Boolean(o.customer_deleted) : CustomerLink.isOrderLocked(state, o);
}

// حالت محلی: تا مهاجرت شناسه‌ی مشتری انجام و تأیید نشده یا اگر داده مبهم باشد، تغییر مشتری و سفارش ثبت نمی‌شود
let localMigration = { status: "ok", reasons: [] };
function migrationBlocked() { return !REMOTE && localMigration.status === "blocked"; }
function refuseMigration() {
  toast("داده‌ی مشتری‌ها برای تغییر آماده نیست؛ جزئیات در تنظیمات › داده‌ها است. هیچ تغییری ثبت نشد.");
  return false;
}

/* ---------- داشبورد ---------- */

function countByStatus(status) {
  return liveOrders().filter((o) => o.status === status).length;
}

function deliveredRevenue() {
  return liveOrders().filter((o) => o.status === "delivered").reduce((sum, o) => sum + (Number(o.price) || 0), 0);
}

// درآمد تحویل‌شده به تفکیک ماه شمسی تحویل (تاریخ تحویل). سفارش بدون تاریخ تحویل فقط در مجموع است.
function monthlyRevenue(year) {
  const byMonth = Array(13).fill(0);
  for (const o of liveOrders()) {
    if (o.status !== "delivered") continue;
    const parts = toEnDigits(o.due || "").split("/");
    if (parts.length !== 3 || parseInt(parts[0], 10) !== year) continue;
    const m = parseInt(parts[1], 10);
    if (m >= 1 && m <= 12) byMonth[m] += Number(o.price) || 0;
  }
  return byMonth;
}

function renderMonthlyChart() {
  const today = toEnDigits(todayJalaliText());
  const year = parseInt(today.split("/")[0], 10);
  const currentMonth = parseInt(today.split("/")[1], 10);
  const all = monthlyRevenue(year);
  const range = $("#monthlyRange").value === "half" ? Array.from({ length: 6 }, (_, i) => currentMonth - 5 + i).filter((m) => m >= 1) : Array.from({ length: 12 }, (_, i) => i + 1);
  const values = range.map((m) => all[m]);
  const max = Math.max(1, ...values);
  const W = 700, H = 190, pad = 16;
  const pts = values.map((v, i) => {
    const x = range.length > 1 ? (i * W) / (range.length - 1) : W / 2;
    const y = H - pad - (v / max) * (H - pad * 2);
    return { x: x.toFixed(1), y: y.toFixed(1) };
  });
  const line = pts.map((p) => `${p.x},${p.y}`).join(" ");
  const area = `M0 ${H} L${pts.map((p) => `${p.x} ${p.y}`).join(" L")} L${W} ${H}Z`;
  $("#monthlyChart").innerHTML = `<defs><linearGradient id="area" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#5E1924" stop-opacity=".28"/><stop offset="1" stop-color="#5E1924" stop-opacity="0"/></linearGradient></defs>`
    + `<path d="${area}" fill="url(#area)"/><polyline points="${line}" fill="none" stroke="#5E1924" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`
    + `<g fill="#5E1924" stroke="#fff" stroke-width="2">${pts.map((p) => `<circle cx="${p.x}" cy="${p.y}" r="4"/>`).join("")}</g>`;
  // در موبایل نام ۱۲ ماه کنار هم جا نمی‌شود؛ برچسب‌ها با کلاس مشخص می‌شوند تا CSS یکی درمیان نشانشان دهد
  $("#monthlyLabels").classList.toggle("is-full-year", range.length > 6);
  $("#monthlyLabels").innerHTML = range.map((m) => `<span>${esc(PERSIAN_MONTHS[m - 1])}</span>`).join("");
  const total = values.reduce((a, b) => a + b, 0);
  const undated = liveOrders().some((o) => o.status === "delivered" && !(parseInt(toEnDigits(o.due || "").split("/")[0], 10) === year));
  const note = $("#monthlyNote");
  note.hidden = !(total === 0 || undated);
  note.textContent = total === 0
    ? "هنوز درآمدی با تاریخ تحویل در این بازه ثبت نشده است."
    : "سفارش‌های تحویل‌شده‌ای که تاریخ تحویل ندارند یا در سال جاری نیستند، در نمودار نمی‌آیند؛ در مجموع درآمد هستند.";
}

// برچسب کوتاه وضعیت تحویل برای جدول و نوار «نیاز به توجه»
function urgencyLabel(status) {
  if (status.kind === "late") return `دیرکرد ${toFaDigits(Math.abs(status.days))} روز`;
  if (status.kind === "today") return "امروز";
  if (status.kind === "near") return `${toFaDigits(status.days)} روز مانده`;
  return "";
}

function renderAttention() {
  const box = $("#attentionStrip");
  // سفارش‌های مشتری حذف‌شده (قفل) فقط از نوار کنار می‌روند؛ در جدول و گزارش‌ها می‌مانند
  const items = DueStatus.attentionItems(liveOrders().filter((o) => !isOrderLocked(o)), DueStatus.todayIso()).slice(0, 4);
  if (!items.length) {
    box.innerHTML = '<p class="upc-empty">یادآوری فعالی وجود ندارد.</p>';
    return;
  }
  box.innerHTML = items
    .map(({ order, status }) => `<button class="attention-item ${status.kind}" type="button" data-order-key="${esc(REMOTE ? order.uuid : order.id)}"><span class="attn-text"><b>${esc(order.customer)}</b><small>${esc(order.desc)}</small></span><em>${urgencyLabel(status)}</em></button>`)
    .join("");
}

function hasMeasures(o) {
  return !!o.measures && Object.values(o.measures).some((v) => v !== null && v !== undefined && v !== "");
}

function renderDashboard() {
  renderOutstanding();
  renderAttention();
  renderMonthlyChart();
  const orders = liveOrders();
  $("#homeDate").textContent = "امروز، " + todayJalaliText();
  $("#mTotal").textContent = toFaDigits(orders.length);
  $("#mMeasures").textContent = toFaDigits(orders.filter(hasMeasures).length);
  $("#mReminders").textContent = toFaDigits(DueStatus.attentionItems(orders.filter((o) => !isOrderLocked(o)), DueStatus.todayIso()).length);
  $("#revenueTotal").textContent = formatMoney(deliveredRevenue());
  renderUpcoming();
}

function dueLabel(due) {
  const parts = toEnDigits(due).split("/");
  if (parts.length !== 3) return esc(due);
  return esc(toFaDigits(parseInt(parts[2], 10))) + " " + jalaliMonthName(due);
}

function renderUpcoming() {
  const rows = liveOrders()
    .filter((o) => o.status !== "delivered" && o.status !== "cancelled")
    .slice(0, 3)
    .map(
      (o) => `<div class="upc-row">
        <span class="upc-thumb">${esc((o.customer || "•")[0])}</span>
        <div class="upc-text"><b>${esc(o.customer)} – ${esc(o.desc)}</b><small>${ORDER_STATUS[o.status]}</small></div>
        <span class="upc-pill">${dueLabel(o.due)}</span>
      </div>`
    );
  $("#upcomingList").innerHTML = rows.join("") || '<p class="upc-empty">سفارش فعالی وجود ندارد.</p>';
}

/* ---------- سفارش‌ها ---------- */

function matchesOrderFilter(order) {
  if (activeOrderFilter === "all") return true;
  if (activeOrderFilter === "sewing" || activeOrderFilter === "repair") return order.type === activeOrderFilter;
  return order.status === activeOrderFilter;
}

// فیلترهای سفارش‌ها را به «همه» برمی‌گرداند؛ جستجو فقط با clearSearch پاک می‌شود (رفتار قبلی دکمه‌ی پاک‌کردن حفظ شد)
function resetOrderFilters({ clearSearch = false } = {}) {
  $('input[name="status"][value="all"]').checked = true;
  $("#dueOnly").checked = false;
  $$('input[name="kind"]').forEach((x) => (x.checked = true));
  activeOrderFilter = "all";
  $$(".chip[data-filter]").forEach((x) => x.classList.toggle("selected", x.dataset.filter === "all"));
  if (clearSearch) $("#orderSearch").value = "";
}

// ردیف سفارش را برای چند ثانیه مشخص می‌کند تا کاربر پیدایش کند
function focusOrderRow(key) {
  const row = Array.from($("#ordersBody").querySelectorAll("tr[data-order-key]")).find((r) => r.dataset.orderKey === key);
  if (!row) return;
  row.classList.add("row-focus");
  row.scrollIntoView({ block: "center", behavior: "smooth" });
  setTimeout(() => row.classList.remove("row-focus"), 2500);
}

// جمع مانده‌ی حساب مشتریان در یک خط؛ فقط وقتی بدهی هست
function renderOutstanding() {
  const line = $("#outstandingLine");
  if (!line) return;
  const owing = REMOTE ? [] : liveOrders().filter((o) => o.status !== "cancelled" && OrderPayments.balance(o) > 0);
  const total = owing.reduce((sum, o) => sum + OrderPayments.balance(o), 0);
  line.hidden = owing.length === 0;
  line.textContent = `مانده‌ی حساب مشتریان: ${formatMoney(total)} تومان در ${toFaDigits(owing.length)} سفارش`;
}

// خلاصه‌ی وضعیت بالای صفحه‌ی سفارش‌ها (روی کل سفارش‌های زنده، نه فقط فیلترشده)
function renderOrderKpis(todayIsoStr) {
  const all = liveOrders();
  const set = (id, n) => {
    const el = $(id);
    if (el) el.textContent = toFaDigits(String(n));
  };
  set("#kpiTotal", all.length);
  set("#kpiProgress", all.filter((o) => o.status === "progress").length);
  set("#kpiReady", all.filter((o) => o.status === "ready").length);
  set("#kpiDue", DueStatus.attentionItems(all.filter((o) => !isOrderLocked(o)), todayIsoStr).length);
}

function renderOrders() {
  refreshCustomerDetail();
  const todayIsoStr = DueStatus.todayIso();
  const q = ($("#orderSearch")?.value || "").trim().toLowerCase();
  const status = $('input[name="status"]:checked')?.value || "all";
  const kinds = $$('input[name="kind"]:checked').map((x) => x.value);

  const filtered = liveOrders().filter(
    (o) =>
      matchesOrderFilter(o) &&
      (status === "all" || o.status === status) &&
      kinds.includes(o.type) &&
      (!q || [o.id, o.customer, o.desc].join(" ").toLowerCase().includes(q))
  );

  // «فقط نیازمند توجه»: دیرکرد، امروز و نزدیک تحویل، با همان اولویت نوار «نیاز به توجه»
  const list = $("#dueOnly")?.checked
    ? DueStatus.attentionItems(filtered, todayIsoStr).map((x) => x.order)
    : filtered;
  renderOrderKpis(todayIsoStr);
  $("#ordersTotalBadge").textContent = `${toFaDigits(String(list.length))} سفارش`;
  $("#ordersBody").innerHTML =
    list
      .map((o) => {
        const urg = DueStatus.dueStatus(o.due, o.status, todayIsoStr);
        const urgClass = ["late", "today", "near"].includes(urg.kind) ? ` class="urg-${urg.kind}"` : "";
        const urgBadge = urgClass ? ` <span class="urg urg-${urg.kind}">${urgencyLabel(urg)}</span>` : "";
        return `<tr${urgClass} data-order-key="${esc(REMOTE ? o.uuid : o.id)}">
          <td><span class="order-thumb">${REMOTE && o.coverPhotoId
            ? `<img loading="lazy" alt="" src="${esc(remotePhotoUrl(o.uuid, o.coverPhotoId))}">`
            : (o.type === "repair" ? "✂" : "♟")}</span></td>
          <td>${esc(o.id)}</td>
          <td>${ORDER_TYPE[o.type] ?? ""}</td>
          <td>${esc(o.customer)}</td>
          <td>${esc(o.created)}</td>
          <td>${esc(o.due)}${urgBadge}</td>
          <td><span class="status ${o.status}">${ORDER_STATUS[o.status]}</span>${orderPayLineHtml(o)}</td>
          <td><button class="dots" title="نمایش جزئیات سفارش" aria-label="نمایش جزئیات سفارش" data-order-detail="${esc(orderKey(o))}">•••</button>${isOrderLocked(o)
            ? ' <span class="muted" title="تا بازگردانی مشتری قابل ویرایش نیست">مشتری حذف شده</span>'
            : ` <button class="chip" data-delete-order="${esc(orderKey(o))}">حذف</button>`}</td>
        </tr>`;
      })
      .join("") || '<tr><td colspan="8">سفارشی با این مشخصات پیدا نشد.</td></tr>';
}

/* ---------- تقویم کاری و تحویل سفارش‌ها ----------
   فقط نمایش است؛ محاسبه‌ی روزها و دیرکرد در js/calendar.js است و داده‌ها از همان سفارش‌های برنامه می‌آیند
   (حالت محلی و سرور یکسان). وضعیت نمای تقویم فقط در حافظه‌ی صفحه نگه داشته می‌شود. */
const calState = { init: false, view: "month", jy: 0, jm: 0, anchor: "", selected: "", kind: "all", status: "all" };

function calInit(todayIsoStr) {
  if (calState.init) return;
  const p = Calendar.jalaliParts(todayIsoStr);
  Object.assign(calState, { init: true, jy: p.jy, jm: p.jm, anchor: todayIsoStr, selected: todayIsoStr });
}

function calRangeLabel(todayIsoStr) {
  if (calState.view === "month") return `${Calendar.MONTHS[calState.jm - 1]} ${toFaDigits(String(calState.jy))}`;
  const days = Calendar.weekDays(calState.anchor, todayIsoStr);
  const a = Calendar.jalaliParts(days[0].iso);
  const b = Calendar.jalaliParts(days[6].iso);
  const from = a.jm === b.jm ? "" : `${Calendar.MONTHS[a.jm - 1]} `;
  return `${toFaDigits(String(a.jd))} ${from}تا ${toFaDigits(String(b.jd))} ${Calendar.MONTHS[b.jm - 1]} ${toFaDigits(String(b.jy))}`;
}

// نشانه‌های هر سفارش در تقویم: وضعیت دیرکرد/امروز/تحویل‌شده با کلاس، و متن کامل در aria-label
function calKindClass(it) {
  return [it.due.kind === "late" ? "late" : "", it.order.status === "delivered" ? "done" : ""].filter(Boolean).join(" ");
}
function calAria(o) {
  return `${o.customer}، ${ORDER_TYPE[o.type] || ""}، ${ORDER_STATUS[o.status] || ""}`;
}
// ردیف فهرست روز انتخابی: نوار رنگی سمت راست نشان‌دهنده‌ی وضعیت زمانی است
function calRowHtml(it) {
  const o = it.order;
  const done = o.status === "delivered";
  const urg = done ? "" : urgencyLabel(it.due);
  return `<button type="button" class="cal-row ${calKindClass(it)}" data-cal-order="${esc(orderKey(o))}" aria-label="${esc(calAria(o))}">
    <span class="cal-row-rail" aria-hidden="true"></span>
    <span class="cal-row-body"><b>${esc(o.customer)}</b><small><span class="cal-type">${o.type === "repair" ? "✂" : "♟"} ${esc(ORDER_TYPE[o.type] || "")}</span>${o.desc ? " · " + esc(o.desc) : ""}</small></span>
    <span class="cal-row-side"><span class="status ${esc(o.status)}">${esc(ORDER_STATUS[o.status] || "")}</span>${urg ? `<span class="urg urg-${esc(it.due.kind)}">${esc(urg)}</span>` : ""}</span>
  </button>`;
}
// کارت کوچک برای ستون هفته و نوار دیرکرد
function calMiniHtml(it) {
  const o = it.order;
  return `<button type="button" class="cal-mini ${calKindClass(it)}" data-cal-order="${esc(orderKey(o))}" aria-label="${esc(calAria(o))}"><i aria-hidden="true"></i><span>${esc(o.customer)}</span></button>`;
}

function renderCalLate(todayIsoStr) {
  const box = $("#calLate");
  const late = Calendar.lateItems(liveOrders(), todayIsoStr, { kind: calState.kind });
  box.hidden = late.length === 0;
  if (!late.length) { box.innerHTML = ""; return; }
  const shown = late.slice(0, 10);
  const more = late.length - shown.length;
  box.innerHTML = `<div class="cal-late-head"><span class="cal-late-title" id="calLateTitle"><i aria-hidden="true"></i>${toFaDigits(String(late.length))} سفارش دیرکرد</span></div>
    <div class="cal-late-chips">${shown.map((it) => `<button type="button" class="cal-chip late" data-cal-order="${esc(orderKey(it.order))}"><b>${esc(it.order.customer)}</b><small>${esc(urgencyLabel(it.due))}</small></button>`).join("")}${more > 0 ? `<span class="cal-late-more">+${toFaDigits(String(more))}</span>` : ""}</div>`;
}

function renderCalBoard(map, todayIsoStr) {
  const board = $("#calBoard");
  if (calState.view === "month") {
    const m = Calendar.buildMonth(calState.jy, calState.jm, todayIsoStr);
    const head = Calendar.WEEKDAYS.map((w) => `<span>${w}</span>`).join("");
    const cells = m.cells.map((c) => {
      const list = map.get(c.iso) || [];
      const n = list.length;
      const cls = ["cal-cell", c.inMonth ? "" : "out", c.isToday ? "today" : "", c.iso === calState.selected ? "selected" : "",
        Calendar.isBusy(n) ? "busy" : "", list.some((x) => x.due.kind === "late") ? "late" : ""].filter(Boolean).join(" ");
      // نوارهای نام مشتری فقط در دسکتاپ؛ در موبایل نقطه‌ها (CSS تعیین می‌کند)
      const bars = list.slice(0, 2).map((x) => `<span class="cal-bar ${calKindClass(x)}">${esc(x.order.customer)}</span>`).join("");
      const more = n > 2 ? `<span class="cal-more">+${toFaDigits(String(n - 2))}</span>` : "";
      const dots = list.slice(0, 3).map((x) => `<i class="dot ${calKindClass(x)}"></i>`).join("");
      return `<button type="button" class="${cls}" data-cal-day="${c.iso}" aria-pressed="${c.iso === calState.selected}"
        aria-label="${toFaDigits(String(c.jd))} ${Calendar.MONTHS[calState.jm - 1]}، ${toFaDigits(String(n))} سفارش">
        <span class="cal-cell-top"><span class="cal-num">${toFaDigits(String(c.jd))}</span>${n ? `<span class="cal-count">${toFaDigits(String(n))}</span>` : ""}</span>
        <span class="cal-bars" aria-hidden="true">${bars}${more}</span><span class="cal-dots" aria-hidden="true">${dots}</span></button>`;
    }).join("");
    board.innerHTML = `<div class="cal-grid-head" aria-hidden="true">${head}</div><div class="cal-grid">${cells}</div>`;
    return;
  }
  const days = Calendar.weekDays(calState.anchor, todayIsoStr);
  board.innerHTML = `<div class="cal-week">${days.map((d) => {
    const list = map.get(d.iso) || [];
    const shown = list.slice(0, 4);
    const more = list.length - shown.length;
    return `<section class="cal-wday${d.isToday ? " today" : ""}${d.iso === calState.selected ? " selected" : ""}">
      <button type="button" class="cal-wday-head" data-cal-day="${d.iso}" aria-pressed="${d.iso === calState.selected}">
        <span class="cal-wday-name">${d.weekday}</span><b class="cal-wday-num">${toFaDigits(String(d.jd))}</b>${list.length ? `<span class="cal-count">${toFaDigits(String(list.length))}</span>` : ""}</button>
      <div class="cal-wday-items">${shown.map((x) => calMiniHtml(x)).join("")}${more > 0 ? `<button type="button" class="cal-more-btn" data-cal-day="${d.iso}">+${toFaDigits(String(more))} بیشتر</button>` : ""}</div>
    </section>`;
  }).join("")}</div>`;
}

function renderCalDay(map, todayIsoStr) {
  const box = $("#calDay");
  const iso = calState.selected;
  if (!iso) { box.innerHTML = '<p class="muted">یک روز را از تقویم انتخاب کنید.</p>'; return; }
  const p = Calendar.jalaliParts(iso);
  const list = map.get(iso) || [];
  const late = list.filter((x) => x.due.kind === "late").length;
  const delivered = list.filter((x) => x.order.status === "delivered").length;
  const isToday = iso === todayIsoStr;
  box.innerHTML = `<div class="cal-day-head">
      <p class="eyebrow">${isToday ? "امروز · " : ""}${Calendar.WEEKDAYS[Calendar.weekdayIndex(iso)]}</p>
      <h2>${toFaDigits(String(p.jd))} ${Calendar.MONTHS[p.jm - 1]} ${toFaDigits(String(p.jy))}</h2>
      <div class="cal-summary"><span><b>${toFaDigits(String(list.length))}</b> سفارش</span>${late ? `<span class="warn"><b>${toFaDigits(String(late))}</b> دیرکرد</span>` : ""}${delivered ? `<span class="ok"><b>${toFaDigits(String(delivered))}</b> تحویل‌شده</span>` : ""}</div>
    </div>
    ${list.length ? `<div class="cal-day-list">${list.map((x) => calRowHtml(x)).join("")}</div>` : '<p class="cal-empty-day">سفارشی برای این روز ثبت نشده است.</p>'}`;
}

function setCalChipGroup(attr, value) {
  $$(`[${attr}]`).forEach((b) => {
    const on = b.getAttribute(attr) === value;
    b.classList.toggle("selected", on);
    b.setAttribute("aria-pressed", String(on));
  });
}

function renderCalendar() {
  if (!$("#calBoard")) return;
  const today = DueStatus.todayIso();
  calInit(today);
  const map = Calendar.entriesByDate(liveOrders(), today, { kind: calState.kind, state: calState.status });
  setCalChipGroup("data-cal-view", calState.view);
  setCalChipGroup("data-cal-kind", calState.kind);
  setCalChipGroup("data-cal-state", calState.status);
  $("#calRange").textContent = calRangeLabel(today);
  renderCalKpis(today);
  renderCalLate(today);
  renderCalBoard(map, today);
  renderCalDay(map, today);
}

// خلاصه‌ی بالای تقویم: موعدهای ماه نمایش‌داده‌شده، دیرکرد، پیش‌رو و امروز، و تحویل‌شده‌های ماه (بدون فیلتر نوع/وضعیت)
function renderCalKpis(todayIsoStr) {
  if (!$("#calKpiTotal")) return;
  const all = Calendar.entriesByDate(liveOrders(), todayIsoStr, {});
  const inMonth = (iso) => {
    const p = Calendar.jalaliParts(iso);
    return p.jy === calState.jy && p.jm === calState.jm;
  };
  let total = 0, delivered = 0, upcoming = 0;
  for (const [iso, list] of all) {
    if (!inMonth(iso)) continue;
    total += list.length;
    delivered += list.filter((x) => x.due.kind === "done").length;
  }
  for (const list of all.values()) upcoming += list.filter((x) => x.due.kind === "today" || x.due.kind === "near").length;
  const late = Calendar.lateItems(liveOrders(), todayIsoStr).length;
  const set = (id, n) => { $(id).textContent = toFaDigits(String(n)); };
  set("#calKpiTotal", total);
  set("#calKpiLate", late);
  set("#calKpiUpcoming", upcoming);
  set("#calKpiDelivered", delivered);
}

// ناوبری تقویم: قبل/بعد (ماه یا هفته)، امروز، نمای ماه/هفته، فیلترها و انتخاب روز
function onCalendarClick(e) {
  const t = (sel) => e.target.closest(sel);
  const item = t("[data-cal-order]");
  if (item) return openOrderDetail(item.dataset.calOrder);
  const day = t("[data-cal-day]");
  if (day) {
    calState.selected = day.dataset.calDay;
    if (calState.view === "month") {
      const p = Calendar.jalaliParts(calState.selected);
      calState.jy = p.jy;
      calState.jm = p.jm;
    }
    return renderCalendar();
  }
  const nav = t("[data-cal]");
  if (nav) {
    const dir = nav.dataset.cal === "prev" ? -1 : nav.dataset.cal === "next" ? 1 : 0;
    const today = DueStatus.todayIso();
    if (nav.dataset.cal === "today") {
      const p = Calendar.jalaliParts(today);
      Object.assign(calState, { jy: p.jy, jm: p.jm, anchor: today, selected: today });
    } else if (calState.view === "month") {
      const next = Calendar.shiftMonth(calState.jy, calState.jm, dir);
      const sel = Calendar.jalaliParts(calState.selected);
      const jd = Math.min(sel.jd, Calendar.monthLength(next.jy, next.jm));
      const iso = Calendar.isoFromJalali(next.jy, next.jm, jd);
      Object.assign(calState, { jy: next.jy, jm: next.jm, selected: iso, anchor: iso });
    } else {
      calState.anchor = Calendar.addDaysIso(calState.anchor, 7 * dir);
      calState.selected = Calendar.addDaysIso(calState.selected, 7 * dir);
    }
    return renderCalendar();
  }
  const view = t("[data-cal-view]");
  if (view) {
    const next = view.dataset.calView;
    if (next !== calState.view) {
      if (next === "week") calState.anchor = calState.selected;
      else {
        const p = Calendar.jalaliParts(calState.selected);
        Object.assign(calState, { jy: p.jy, jm: p.jm });
      }
      calState.view = next;
    }
    return renderCalendar();
  }
  const kind = t("[data-cal-kind]");
  if (kind) { calState.kind = kind.dataset.calKind; return renderCalendar(); }
  const st = t("[data-cal-state]");
  if (st) { calState.status = st.dataset.calState; return renderCalendar(); }
}

// کارت تاریخچه‌ی تغییرات سفارش؛ جدیدترین‌ها بالا. سفارش قدیمی بدون تاریخچه، حالت خالی نشان می‌دهد
function historyCardHtml(o) {
  const list = Array.isArray(o.history) ? o.history.slice().reverse() : [];
  const show = (field, v) => {
    if (v === null || v === undefined) return "—";
    if (field === "price") return `${formatMoney(v)} ${state.settings.currency}`;
    if (field === "type") return ORDER_TYPE[v] ?? String(v);
    if (field === "status") return ORDER_STATUS[v] ?? String(v);
    if (field.startsWith("measures.")) return `${toFaDigits(v)} سانتی‌متر`;
    return String(v);
  };
  const items = list
    .map((e) => {
      const t = OrderHistory.formatAt(e.at);
      return `<li class="hist-row"><time>${esc(t.date)}${t.time ? " · " + esc(t.time) : ""}</time><span>${esc(OrderHistory.describe(e, { show }))}</span></li>`;
    })
    .join("");
  return `<section class="panel od-card">
        <h2 class="od-h">تاریخچه‌ی تغییرات</h2>
        ${list.length ? `<ol class="hist-list">${items}</ol>` : '<p class="od-muted">هنوز تغییری برای این سفارش ثبت نشده است.</p>'}
      </section>`;
}

// تاریخچه‌ی وضعیت در حالت سرور؛ داده بعد از رندر کارت از سرور خوانده می‌شود
function remoteHistoryCardHtml() {
  return `<section class="panel od-card">
        <h2 class="od-h">تاریخچه‌ی تغییرات</h2>
        <div id="odHistoryBody" aria-live="polite"><p class="od-muted">در حال بارگذاری…</p></div>
      </section>`;
}

let odHistoryToken = 0;
async function loadRemoteOrderHistory(orderId) {
  const token = ++odHistoryToken;
  const body = $("#odHistoryBody");
  if (!body) return;
  try {
    const res = await Api.call("GET", `/orders/${orderId}/history`);
    if (token !== odHistoryToken) return;
    const items = ((res && res.items) || []).slice().reverse();
    if (items.length === 0) {
      body.innerHTML = '<p class="od-muted">هنوز تغییری برای این سفارش ثبت نشده است.</p>';
      return;
    }
    body.innerHTML = `<ol class="hist-list">${items.map((e) => {
      const t = OrderHistory.formatAt(e.at);
      const to = ORDER_STATUS[e.to] || e.to;
      const text = e.from ? `وضعیت از «${ORDER_STATUS[e.from] || e.from}» به «${to}»` : `سفارش با وضعیت «${to}» ثبت شد`;
      const by = e.by ? ` · ${e.by}` : "";
      return `<li class="hist-row"><time>${esc(t.date)}${t.time ? " · " + esc(t.time) : ""}</time><span>${esc(text)}${esc(by)}</span></li>`;
    }).join("")}</ol>`;
  } catch (err) {
    if (token !== odHistoryToken) return;
    body.innerHTML = '<p class="od-muted" role="status">تاریخچه‌ی این سفارش الان در دسترس نیست.</p>';
  }
}

// دکمه‌های تغییر وضعیت حالت محلی فقط اقدام‌های مجاز برای وضعیت فعلی را نشان می‌دهند
function localStatusActionsHtml(o) {
  const flow = LOCAL_STATUS_ACTIONS[o.status] || {};
  const btns = [];
  if (flow.next) btns.push(`<button class="primary-btn od-cta" id="orderDetailStatusBtn" type="button" data-od-status="next">تغییر وضعیت به «${ORDER_STATUS[flow.next]}»</button>`);
  if (flow.restore) btns.push(`<button class="primary-btn od-cta" id="orderDetailStatusBtn" type="button" data-od-status="restore">بازگردانی به «${ORDER_STATUS[flow.restore]}»</button>`);
  if (flow.reopen) btns.push(`<button class="secondary-btn od-cta" type="button" data-od-status="reopen">برگرداندن به «${ORDER_STATUS[flow.reopen]}»</button>`);
  if (flow.cancel) btns.push(`<button class="secondary-btn od-cta" type="button" data-od-status="cancel">لغو سفارش</button>`);
  if (!btns.length) return '<p class="od-hint">این سفارش وضعیت بعدی ندارد.</p>';
  return `<p class="od-hint">${o.status === "delivered" ? "سفارش تحویل شده است." : "وضعیت بعدی در چرخه‌ی سفارش"}</p>${btns.join("")}`;
}

async function changeOrderStatus(key, action = "next") {
  const o = findOrderByKey(key);
  if (!o) return;
  if (!REMOTE && migrationBlocked()) return refuseMigration();
  if (isOrderLocked(o)) {
    toast("مشتری این سفارش حذف شده است؛ ابتدا مشتری را بازگردانید.");
    return;
  }
  if (REMOTE) {
    const to = NEXT_STATUS[o.status];
    // نسخه‌ی دیده‌شده (با تغییرات وضعیت در صف) همراه تغییر می‌رود؛ اگر سرور جلوتر باشد، ۴۰۹ و بدون بازنویسی
    const version = await Sync.expectedStatusVersion(o.uuid, o.version);
    await run(() => w("POST", `/orders/${o.uuid}/status`, { to, version }, { title: `تغییر وضعیت سفارش ${o.customer || ""}`, detail: `به «${ORDER_STATUS[to]}»` }), "وضعیت سفارش به «" + ORDER_STATUS[to] + "» تغییر کرد.");
    return;
  }
  const to = (LOCAL_STATUS_ACTIONS[o.status] || {})[action];
  if (!to) { toast("این تغییر وضعیت برای وضعیت فعلی سفارش مجاز نیست."); return; }
  if (to === "delivered") {
    const left = OrderPayments.balance(o);
    if (left > 0 && !confirm(`هنوز ${formatMoney(left)} تومان از این سفارش باقی مانده است. باز هم «تحویل شده» ثبت شود؟`)) return;
  }
  if (to === "cancelled" && !confirm("این سفارش لغو شود؟ از درآمد، مانده‌ی بدهی و دیرکرد خارج می‌شود. پرداخت‌های ثبت‌شده تغییر نمی‌کنند.")) return;
  if (o.status === "delivered" && !confirm("این سفارش از «تحویل شده» برگردانده شود؟ درآمد آن از گزارش‌ها کم می‌شود.")) return;
  const prevStatus = o.status;
  const hadHistory = Object.prototype.hasOwnProperty.call(o, "history");
  const prevHistory = o.history;
  o.status = to;
  o.history = OrderHistory.append(prevHistory, [OrderHistory.statusEntry(prevStatus, to, new Date().toISOString())]);
  if (!(await persist())) {
    o.status = prevStatus;
    if (hadHistory) o.history = prevHistory;
    else delete o.history;
    renderOrders();
    renderOrderDetail();
    return;
  }
  renderOrders();
  renderOrderDetail();
  renderDashboard();
  toast("وضعیت سفارش به «" + ORDER_STATUS[to] + "» تغییر کرد.");
}

/* ---------- جزئیات سفارش ---------- */

// کلید پایدار سفارش: uuid در سرور و شناسه‌ی محلی؛ هرگز اندیس ردیف
function orderKey(o) {
  return REMOTE ? o.uuid : o.id;
}

function findOrderByKey(key) {
  if (!key) return null;
  return liveOrders().find((o) => orderKey(o) === key) || null;
}

// مشتری از ارتباط واقعی سفارش (شناسه‌ی مشتری) پیدا می‌شود، نه از نام
function customerForOrder(o) {
  const pool = [...state.customers, ...(state.deletedCustomers || [])];
  return pool.find((c) => (REMOTE ? c.uuid === o.customer_id : c.id === o.customerId)) || null;
}

function openOrderDetail(key) {
  state.detailKey = key;
  go("orderDetail");
}

// عکس‌های صفحه‌ی جزئیات (فقط حالت محلی). هر بار رندر، بارگذاری قبلی باطل و URLهای قبلی آزاد می‌شوند.
let odPhotoToken = 0;
let odPhotoUrls = [];

function releaseOrderPhotoUrls() {
  for (const u of odPhotoUrls) URL.revokeObjectURL(u);
  odPhotoUrls = [];
}

function orderPhotoCardHtml(uid) {
  if (!orderPhotosEnabled()) return "";
  const legacy = !REMOTE && !OrderPhotos.isUid(uid);
  return `
      <section class="panel od-card od-photos" aria-labelledby="odPhotosTitle">
        <div class="od-photos-head"><h2 class="od-h" id="odPhotosTitle">تصاویر سفارش</h2><span class="photo-count" id="odPhotoCount"></span>${REMOTE ? '<label class="od-photo-add"><input type="file" accept="image/*" multiple id="odPhotoAdd"><span>+ افزودن عکس</span></label>' : ""}</div>
        <div class="od-photo-body" id="odPhotoBody" aria-live="polite">${legacy
          ? '<p class="od-note">این سفارش قدیمی است و عکسی به آن وصل نشده است.</p>'
          : '<p class="od-note">در حال بارگذاری عکس‌ها…</p>'}</div>
      </section>`;
}

// خواندن عکس‌ها فقط از مسیر محلی و فقط برای سفارشی که readModel آن را معتبر می‌داند
async function loadOrderPhotos(uid) {
  const token = ++odPhotoToken;
  releaseOrderPhotoUrls();
  const body = $("#odPhotoBody");
  const count = $("#odPhotoCount");
  if (!body || !count) return;
  const unavailable = () => {
    count.textContent = "";
    body.innerHTML = '<p class="od-note" role="status">عکس‌های این سفارش در حال حاضر قابل نمایش نیستند. اطلاعات سفارش تغییری نکرده است.</p>';
  };
  try {
    const model = await OrderPhotos.readModel({ LocalStore, PhotoStore });
    if (token !== odPhotoToken) return;
    const n = OrderPhotos.photoCount(model, uid);
    if (n === null) return unavailable();
    if (n === 0) {
      count.textContent = "";
      body.innerHTML = '<p class="od-note">برای این سفارش عکسی ثبت نشده است.</p>';
      return;
    }
    const view = await OrderPhotos.orderPhotoView({ LocalStore, PhotoStore }, uid);
    if (token !== odPhotoToken) return;
    if (!view.ok || view.state !== "ok" || view.photos.length !== n) return unavailable();
    const urls = view.photos.map((p) => URL.createObjectURL(new Blob([p.bytes], { type: "image/jpeg" })));
    odPhotoUrls = urls;
    count.textContent = `${toFaDigits(String(n))} عکس`;
    body.innerHTML = `<ul class="photo-grid od-photo-grid">${urls
      .map((u, i) => `<li class="photo-item"><img src="${u}" alt="عکس ${toFaDigits(String(i + 1))} از این سفارش"></li>`)
      .join("")}</ul>`;
  } catch (err) {
    if (token === odPhotoToken) unavailable();
  }
}

// نمایش بزرگ یک عکس سفارش؛ با لمس یا کلید Esc بسته می‌شود
let photoViewerEl = null;
function closePhotoViewer() {
  if (!photoViewerEl) return;
  photoViewerEl.remove();
  photoViewerEl = null;
  document.removeEventListener("keydown", onPhotoViewerKey);
}
function onPhotoViewerKey(e) {
  if (e.key === "Escape") closePhotoViewer();
}
function openPhotoViewer(src, alt) {
  closePhotoViewer();
  const wrap = document.createElement("div");
  wrap.className = "photo-viewer";
  wrap.setAttribute("role", "dialog");
  wrap.setAttribute("aria-modal", "true");
  wrap.setAttribute("aria-label", alt || "نمایش عکس");
  wrap.innerHTML = '<button type="button" class="photo-viewer-close" aria-label="بستن">✕</button><img alt="">';
  wrap.querySelector("img").src = src;
  wrap.addEventListener("click", closePhotoViewer);
  document.body.appendChild(wrap);
  photoViewerEl = wrap;
  document.addEventListener("keydown", onPhotoViewerKey);
  wrap.querySelector(".photo-viewer-close").focus();
}

// آدرس نمایش یک عکس سرور؛ از همان مبدأ می‌آید تا کوکی نشست خودکار فرستاده شود
function remotePhotoUrl(orderId, photoId) {
  const base = (window.DOKHTYAR_CONFIG && window.DOKHTYAR_CONFIG.apiBase) || "";
  return `${base}/api/v1/orders/${orderId}/photos/${photoId}`;
}

// عکس‌های سفارش در حالت سرور: فهرست از API و نمایش مستقیم از همان مبدأ (کوکی نشست خودکار فرستاده می‌شود)
async function loadRemoteOrderPhotos(orderId) {
  const token = ++odPhotoToken;
  releaseOrderPhotoUrls();
  const body = $("#odPhotoBody");
  const count = $("#odPhotoCount");
  if (!body || !count) return;
  try {
    const res = await Api.call("GET", `/orders/${orderId}/photos`);
    if (token !== odPhotoToken) return;
    const items = (res && res.items) || [];
    if (items.length === 0) {
      count.textContent = "";
      body.innerHTML = '<p class="od-note">برای این سفارش عکسی ثبت نشده است.</p>';
      return;
    }
    odRemotePhotoCount = items.length;
    count.textContent = `${toFaDigits(String(items.length))} عکس`;
    body.innerHTML = `<ul class="photo-grid od-photo-grid">${items.map((p, i) =>
      `<li class="photo-item"><img loading="lazy" src="${esc(remotePhotoUrl(orderId, p.id))}" alt="عکس ${toFaDigits(String(i + 1))} از این سفارش"><button type="button" class="photo-remove" data-od-photo-del="${esc(p.id)}" aria-label="حذف عکس ${toFaDigits(String(i + 1))}">✕</button></li>`).join("")}</ul>`;
  } catch (err) {
    if (token !== odPhotoToken) return;
    count.textContent = "";
    body.innerHTML = '<p class="od-note" role="status">عکس‌های این سفارش در حال حاضر قابل نمایش نیستند. اطلاعات سفارش تغییری نکرده است.</p>';
  }
}

let odRemotePhotoCount = 0;

// افزودن عکس به سفارشی که از قبل ثبت شده؛ هر عکس جداگانه فرستاده می‌شود و سقف ۵ عکس رعایت می‌شود
async function addRemoteOrderPhotos(files) {
  const o = findOrderByKey(state.detailKey);
  if (!o || !o.uuid || files.length === 0) return;
  const room = Math.max(0, ORDER_PHOTO_MAX - odRemotePhotoCount);
  if (room === 0) { toast("برای این سفارش دیگر جای عکس نیست."); return; }
  const accepted = files.slice(0, room);
  if (files.length > room) toast(`فقط ${toFaDigits(String(room))} عکس دیگر جا دارد.`);
  let added = 0;
  for (const file of accepted) {
    try {
      const out = await ImagePrep.prepareImage(file);
      await Api.call("POST", `/orders/${o.uuid}/photos`, { data: bytesToBase64(out.bytes) });
      added += 1;
    } catch (err) {
      toast("افزودن یکی از عکس‌ها انجام نشد. دوباره تلاش کنید.");
      break;
    }
  }
  if (added > 0) toast(`${toFaDigits(String(added))} عکس اضافه شد.`);
  loadRemoteOrderPhotos(o.uuid);
}

async function deleteRemoteOrderPhoto(photoId) {
  const o = findOrderByKey(state.detailKey);
  if (!o || !o.uuid) return;
  if (!window.confirm("این عکس از سفارش حذف شود؟")) return;
  try {
    await Api.call("DELETE", `/orders/${o.uuid}/photos/${photoId}`);
    toast("عکس حذف شد.");
  } catch (err) {
    toast("حذف عکس انجام نشد. دوباره تلاش کنید.");
    return;
  }
  loadRemoteOrderPhotos(o.uuid);
}

// بایت‌های JPEG برای ارسال به API به base64 تبدیل می‌شوند
function bytesToBase64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function measuresCardHtml(o) {
  const body = measuresDlHtml(o, "هنوز اندازه‌ای ثبت نشده است.");
  return `<section class="panel od-card"><h2 class="od-h">اندازه‌ها (سانتی‌متر)</h2>${body}</section>`;
}

function renderOrderDetail() {
  const body = $("#orderDetailBody");
  if (!body) return;
  odPhotoToken++;
  releaseOrderPhotoUrls();
  const o = findOrderByKey(state.detailKey);
  if (!o) {
    $("#odTitle").textContent = "سفارش پیدا نشد";
    body.innerHTML = `<div class="panel od-empty"><p>این سفارش پیدا نشد یا حذف شده است.</p><button class="primary-btn" type="button" data-od-back>بازگشت به سفارش‌ها</button></div>`;
    return;
  }
  const cust = customerForOrder(o);
  const name = (cust && cust.name) || o.customer || "—";
  const phone = cust && cust.phone ? toFaDigits(cust.phone) : "";
  const next = NEXT_STATUS[o.status];
  $("#odTitle").textContent = `سفارش ${o.id}`;
  const typeLabel = esc(ORDER_TYPE[o.type] ?? "—");
  const locked = isOrderLocked(o);
  const measureCard = REMOTE || o.type === "sewing" ? measuresCardHtml(o) : "";
  const paymentCard = REMOTE ? remotePaymentCardHtml(o, locked) : paymentCardHtml(o, locked);
  const receiptCard = receiptCardHtml();
  const editCard = `<section class="panel od-card">
        <h2 class="od-h">ویرایش سفارش</h2>
        ${locked
          ? '<p class="od-note">مشتری این سفارش حذف شده است؛ تا بازگردانی مشتری، ویرایش ممکن نیست.</p>'
          : o.pending
            ? '<p class="od-note">این سفارش هنوز همگام نشده است؛ پس از اتصال به اینترنت ویرایش ممکن می‌شود.</p>'
            : '<button class="secondary-btn od-edit" type="button" data-od-edit>ویرایش اطلاعات و اندازه‌ها</button>'}
      </section>`;
  body.innerHTML = `
    <header class="od-hero">
      <div class="od-hero-top">
        <div>
          <span class="od-kicker">شماره سفارش</span>
          <strong class="od-num" dir="ltr">${esc(o.id)}</strong>
        </div>
        <span class="status ${esc(o.status)} od-pill">${ORDER_STATUS[o.status]}</span>
      </div>
      <div class="od-hero-foot">
        <span class="od-kicker">مبلغ سفارش</span>
        <strong class="od-amount">${formatMoney(o.price)} <i>تومان</i></strong>
      </div>
    </header>
    <div class="od-main">
      <section class="panel od-card">
        <h2 class="od-h">اطلاعات سفارش</h2>
        <dl class="od-facts">
          <div><dt>نوع سفارش</dt><dd>${typeLabel}</dd></div>
          <div><dt>تاریخ ثبت</dt><dd>${esc(o.created)}</dd></div>
          <div><dt>تاریخ تحویل</dt><dd>${esc(o.due)}</dd></div>
        </dl>
      </section>
      <section class="panel od-card">
        <h2 class="od-h">توضیحات سفارش</h2>
        <p class="od-desc">${esc(o.desc) || "توضیحی ثبت نشده است."}</p>
      </section>
      ${measureCard}
      ${paymentCard}
      ${receiptCard}
      ${REMOTE ? remoteAssignmentCardHtml(o, locked) : assignmentCardHtml(o, locked)}
      ${REMOTE ? remoteHistoryCardHtml() : historyCardHtml(o)}
      ${orderPhotoCardHtml(REMOTE ? o.id : o.orderUid)}
    </div>
    <aside class="od-side">
      <section class="panel od-card">
        <h2 class="od-h">مشتری</h2>
        <div class="od-customer"><span class="od-avatar">${esc(String(name).charAt(0) || "؟")}</span><div><b>${esc(name)}</b>${phone ? `<small>☎ ${esc(phone)}</small>` : ""}</div></div>
        ${orderSmsLinksHtml(o, name, cust && cust.phone)}
      </section>
      ${editCard}
      <section class="panel od-card">
        <h2 class="od-h">تغییر وضعیت</h2>
        ${locked
          ? '<p class="od-note">مشتری این سفارش حذف شده است؛ تا بازگردانی مشتری، وضعیت قابل تغییر نیست.</p>'
          : (REMOTE
            ? `<p class="od-hint">وضعیت بعدی در چرخه‌ی سفارش</p><button class="primary-btn od-cta" id="orderDetailStatusBtn" type="button" data-od-status>تغییر وضعیت به «${ORDER_STATUS[next]}»</button>`
            : localStatusActionsHtml(o))}
      </section>
    </aside>`;
  // در حالت سرور o.id شماره‌ی نمایشی (۱۴۰۵-…) است؛ شناسه‌ی واقعی سفارش در o.uuid است
  if (REMOTE) { if (orderPhotosEnabled()) loadRemoteOrderPhotos(o.uuid); loadRemoteOrderHistory(o.uuid); }
  else if (orderPhotosEnabled() && OrderPhotos.isUid(o.orderUid)) loadOrderPhotos(o.orderUid);
  if (REMOTE) {
    loadRemotePayments();
    if (isAdminUser()) loadRemoteAssignments();
  }
}

/* ---------- مشتریان ---------- */

// آمار مشتری در حالت محلی از سفارش‌های زنده محاسبه می‌شود (مقدار ذخیره‌شده‌ی count/last/state قدیمی است و دیگر خوانده نمی‌شود)
function localCustomerFigures(c) {
  const orders = state.orders.filter((o) => !o.deletedAt && o.customerId === c.id);
  const money = OrderPayments.summarize(orders.filter((o) => o.status !== "cancelled"));
  const sum = { count: orders.length, owing: money.owing };
  let last = "—";
  let lastIso = "";
  orders.forEach((o) => {
    const iso = Jalali.jalaliStringToISO(String(o.created || ""));
    if (iso && iso > lastIso) { lastIso = iso; last = o.created; }
  });
  const status = sum.count === 0 ? "بدون سفارش" : sum.owing > 0 ? "بدهکار" : "تسویه";
  const statusClass = sum.count === 0 ? "waiting" : sum.owing > 0 ? "ready" : "delivered";
  return { count: sum.count, last, status, statusClass };
}

function renderCustomers() {
  refreshCustomerDetail();
  const q = ($("#customerSearch")?.value || "").trim();
  const rows = liveCustomers().filter((c) => !q || (c.name + c.phone).includes(q));

  $("#customersBody").innerHTML =
    rows
      .map((c) => {
        const idx = state.customers.indexOf(c);
        const f = REMOTE ? null : localCustomerFigures(c);
        const count = REMOTE ? c.count : f.count;
        const last = REMOTE ? c.last : f.last;
        const stateText = REMOTE ? c.state : f.status;
        const stateClass = REMOTE
          ? (c.state === "فعال" ? "delivered" : c.state === "VIP" ? "progress" : "ready")
          : f.statusClass;
        return `<tr data-customer="${idx}">
          <td><span class="mini-avatar">${esc(c.name[0])}</span></td>
          <td>${esc(c.name)}</td>
          <td>${esc(c.phone)}</td>
          <td>${toFaDigits(count)}</td>
          <td>${esc(last)}</td>
          <td><span class="status ${stateClass}">${esc(stateText)}</span></td>
          <td><button class="dots" data-detail="${idx}">•••</button> <button class="chip" data-delete-customer="${esc(REMOTE ? c.uuid : (c.id ?? ""))}">حذف</button></td>
        </tr>`;
      })
      .join("") || '<tr><td colspan="7">مشتری پیدا نشد.</td></tr>';

  $("#customerCount").textContent = toFaDigits(liveCustomers().length);
  renderCustKpis();
}

// خلاصه‌ی بالای صفحه‌ی مشتریان: چند مشتری سفارش دارند و چند مشتری حذف شده‌اند
function renderCustKpis() {
  if (!$("#custKpiWithOrders")) return;
  const countOf = (c) => Number(REMOTE ? c.count : localCustomerFigures(c).count) || 0;
  const live = liveCustomers();
  const withOrders = live.filter((c) => countOf(c) > 0).length;
  const deleted = (REMOTE ? state.deletedCustomers || [] : localDeletedRecords().customers).length;
  $("#custKpiWithOrders").textContent = toFaDigits(withOrders);
  $("#custKpiNoOrders").textContent = toFaDigits(live.length - withOrders);
  $("#custKpiDeleted").textContent = toFaDigits(deleted);
}

let detailCustomerId = null; // مشتری‌ای که پنلش باز است؛ برای تازه‌سازی بعد از هر تغییر

function showCustomer(i) {
  const c = state.customers[i];
  if (!c) return;
  detailCustomerId = REMOTE ? null : (c.id ?? null);
  renderCustomerDetail(c);
}

// بازسازی پنل مشتری از داده‌ی فعلی سفارش‌ها و پرداخت‌ها؛ هیچ جمعی ذخیره نمی‌شود
function refreshCustomerDetail() {
  if (REMOTE || !detailCustomerId) return;
  const c = state.customers.find((x) => x.id === detailCustomerId);
  if (!c) {
    $("#customerDetail").innerHTML = '<h3>مشخصات مشتری</h3><div class="detail-empty">این مشتری پیدا نشد.</div>';
    detailCustomerId = null;
    return;
  }
  renderCustomerDetail(c);
}

// دکمه‌های تماس و پیامک؛ فقط وقتی شماره‌ی معتبر باشد نشان داده می‌شوند (لینک‌های گوشی: tel: و sms:)
function contactActionsHtml(phone) {
  const digits = toEnDigits(String(phone || "")).replace(/[^\d+]/g, "");
  if (digits.replace(/\D/g, "").length < 7) return "";
  return `<div class="contact-actions">
      <a class="chip" href="tel:${esc(digits)}">📞 تماس</a>
      <a class="chip" href="sms:${esc(digits)}">✉ پیامک</a>
    </div>`;
}

// پیام‌های آماده‌ی مزون برای مشتری؛ متن از نام مشتری، شماره‌ی سفارش و نام مزون ساخته می‌شود
const SMS_TEMPLATES = [
  { key: "ready", label: "آماده‌ی سفارش", text: (p) => `${p.name} عزیز، سفارش ${p.id} شما آماده است. خوشحال می‌شویم برای تحویل به مزون ${p.shop} تشریف بیاورید.` },
  { key: "fitting", label: "زمان پرو", text: (p) => `${p.name} عزیز، سفارش ${p.id} شما برای پرو آماده شده است. لطفاً برای پرو به مزون ${p.shop} تشریف بیاورید.` },
  { key: "delivery", label: "تحویل لباس", text: (p) => `${p.name} عزیز، سفارش شما آماده‌ی تحویل است. منتظر دیدار شما در مزون ${p.shop} هستیم.` },
  { key: "due", label: "تغییر موعد تحویل", text: (p) => `${p.name} عزیز، موعد تحویل سفارش شما${p.due ? ` به ${p.due}` : ""} تغییر کرد. بابت این تأخیر پوزش می‌خواهیم و برای هماهنگی با مزون ${p.shop} تماس بگیرید.` },
];

// لینک‌های پیامک: هر پیام آماده یک لینک sms: با متن از پیش نوشته‌شده؛ فرستادن را گوشی انجام می‌دهد
function orderSmsLinksHtml(o, name, phone) {
  const digits = toEnDigits(String(phone || "")).replace(/[^\d+]/g, "");
  if (digits.replace(/\D/g, "").length < 7) return "";
  const shop = (state.settings && state.settings.shopName) || "مزون";
  const due = o.due && o.due !== "تعیین نشده" ? o.due : "";
  const chips = SMS_TEMPLATES.map((t) => {
    const body = t.text({ name, id: o.id, shop, due });
    return `<a class="sms-card" href="sms:${esc(digits)}?body=${encodeURIComponent(body)}"><span class="sms-ico" aria-hidden="true"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg></span><span class="sms-label">${esc(t.label)}</span></a>`;
  }).join("");
  return `<div class="sms-templates"><p class="sms-title">پیام‌های آماده به مشتری</p><div class="sms-grid">${chips}</div></div>`;
}

function renderCustomerDetail(c) {
  const head = `<h3>مشخصات مشتری</h3>
    <div class="customer-profile">
      <div class="avatar">${esc(c.name[0])}</div>
      <h2>${esc(c.name)}</h2>
      <p>☎ ${esc(c.phone)}</p>
      ${contactActionsHtml(c.phone)}
    </div>`;
  const note = `<div class="detail-note">♥ ${esc(c.note) || "یادداشتی برای این مشتری ثبت نشده است."}</div>`;
  if (REMOTE) {
    $("#customerDetail").innerHTML = `${head}${customerProfileHtml(c)}
    <div class="detail-metrics">
      <div>تعداد سفارش‌ها<b>${toFaDigits(c.count)}</b></div>
      <div>آخرین سفارش<b>${esc(c.last)}</b></div>
    </div>
    ${note}`;
    return;
  }
  const deletedNote = c.deletedAt ? '<p class="od-note">این مشتری حذف شده است؛ سفارش‌هایش فقط برای مشاهده است.</p>' : "";
  const renameBtn = c.deletedAt ? "" : `<p><button class="chip" type="button" data-rename-customer="${esc(c.id)}">ویرایش نام</button></p>`;
  $("#customerDetail").innerHTML = `${head}${renameBtn}${deletedNote}${customerProfileHtml(c)}${customerFinanceHtml(c)}${note}`;
}

// پروفایل اندازه‌ی مشتری؛ اندازه‌های سفارش‌های قبلی جدا از این هستند و اینجا تغییر نمی‌کنند
function customerProfileHtml(c) {
  const count = OrderMeasures.countOf(c);
  const rows = OrderMeasures.presentAll(c);
  const names = rows.slice(0, 4).map((r) => r.label).join("، ") + (rows.length > 4 ? "…" : "");
  const inner = `<span class="measure-card-title">اندازه‌ها</span>`
    + `<span class="measure-card-sub">${count ? `${toFaDigits(String(count))} اندازه ثبت شده` : "اندازه‌ای ثبت نشده"}</span>`
    + (rows.length ? `<span class="measure-card-names">${esc(names)}</span>` : "");
  if (c.deletedAt) return `<div class="measure-card static">${inner}</div>`;
  const key = REMOTE ? c.uuid : c.id;
  return `<button class="measure-card" type="button" data-edit-measures="${esc(key)}" aria-haspopup="dialog">${inner}<span class="measure-card-chev" aria-hidden="true">‹</span></button>`;
}

// وضعیت مالی مشتری از روی سفارش‌های زنده‌اش محاسبه می‌شود
function customerFinanceHtml(c) {
  const orders = state.orders.filter((o) => !o.deletedAt && o.customerId === c.id);
  const sum = { ...OrderPayments.summarize(orders.filter((o) => o.status !== "cancelled")), count: orders.length };
  const metrics = `<div class="cf-metrics">
      <div>تعداد سفارش‌ها<b>${toFaDigits(sum.count)}</b></div>
      <div>مجموع مبلغ<b>${formatMoney(sum.total)}</b></div>
      <div>پرداخت‌شده<b>${formatMoney(sum.paid)}</b></div>
      <div>مانده‌ی بدهی<b>${formatMoney(sum.balance)}</b></div>
    </div>
    <p class="od-muted">${toFaDigits(sum.owing)} سفارش هنوز پرداخت کامل نشده است (پرداخت‌نشده یا ناقص).</p>`;
  if (!orders.length) return `${metrics}<p class="od-muted">هنوز سفارشی برای این مشتری ثبت نشده است.</p>`;
  const items = orders.map((o) => {
    const st = OrderPayments.statusOf(o);
    const left = OrderPayments.balance(o);
    return `<li>
        <button class="cf-open" type="button" data-cust-order="${esc(o.id)}" title="نمایش سفارش و سابقه‌ی پرداخت"><b>${esc(o.id)}</b> <span>${esc(o.desc)}</span><small>${esc(o.created)}</small></button>
        <span class="pay-line ${st}">${OrderPayments.STATUS_LABEL[st]}${left > 0 ? " · مانده " + formatMoney(left) : ""}</span>
      </li>`;
  }).join("");
  return `${metrics}<h4 class="cf-title">سفارش‌ها و پرداخت‌ها</h4><ul class="cf-list">${items}</ul>`;
}

/* ---------- همکاران ---------- */

function renderStaff() {
  const live = liveStaff();
  const active = live.filter((s) => s.active).length;
  $("#staffCount").textContent = toFaDigits(live.length);
  $("#staffActive").textContent = toFaDigits(active);
  if ($("#staffInactive")) {
    $("#staffInactive").textContent = toFaDigits(live.length - active);
    $("#staffDeletedKpi").textContent = toFaDigits(REMOTE ? (state.deletedStaff || []).length : localDeletedRecords().staff.length);
  }
  $("#staffBody").innerHTML =
    live
      .map(
        (s) => `<tr>
          <td><span class="mini-avatar">${esc(s.name[0])}</span></td>
          <td>${esc(s.name)}</td>
          <td>${esc(s.role)}</td>
          <td>${esc(s.phone)}</td>
          <td><span class="status ${s.active ? "delivered" : "waiting"}">${s.active ? "فعال" : "غیرفعال"}</span>${remoteWageLineHtml(s)}</td>
          <td>${canEditStaff() ? `<button class="chip" data-staff-detail="${esc(s.id)}">جزئیات</button> <button class="chip" data-edit-staff="${esc(s.id)}">ویرایش</button> ` : ""}<button class="chip" data-toggle-staff="${esc(s.id)}">${s.active ? "غیرفعال کردن" : "فعال کردن"}</button> <button class="chip" data-delete-staff="${esc(s.id)}">حذف</button></td>
        </tr>`
      )
      .join("") || '<tr><td colspan="6">همکاری ثبت نشده است.</td></tr>';
}

async function toggleStaff(id) {
  const s = state.staff.find((x) => String(x.id) === String(id));
  if (!s) return;
  if (REMOTE) {
    await run(() => w("PATCH", `/staff/${s.id}`, { active: !s.active }, { title: `همکار: ${s.name}`, detail: s.active ? "غیرفعال کردن" : "فعال کردن" }), s.active ? "همکار غیرفعال شد." : "همکار فعال شد.");
    return;
  }
  const prevActive = s.active;
  s.active = !s.active;
  if (!(await persist())) { s.active = prevActive; renderStaff(); return; }
  renderStaff();
  toast(s.active ? "همکار فعال شد." : "همکار غیرفعال شد.");
}

/* ---------- همکاران: ویرایش، تخصیص سفارش و دستمزد (حالت محلی) ---------- */

let staffEditId = null;        // همکاری که در فرم ویرایش است؛ null یعنی افزودن
let staffDetailId = null;      // همکار صفحه‌ی جزئیات
let wageStaffId = null;        // همکار فرم پرداخت دستمزد
let wageBusy = false;
let assignOrderUid = null;     // کلید سفارشی که تخصیصش تغییر می‌کند (StaffWages.orderKey)
let assignEditStaffId = null;  // null یعنی افزودن تخصیص جدید؛ وگرنه همکار تخصیص موجود
let assignBusy = false;

// در فهرست همکاران: ویرایش و جزئیات فقط برای کسانی که اجازه دارند (در حالت محلی همه)
function canEditStaff() { return !REMOTE || isAdminUser(); }

// مانده‌ی دستمزد همکار در فهرست (فقط حالت سرور و مدیر)
function remoteWageLineHtml(s) {
  if (!REMOTE || !isAdminUser()) return "";
  const t = state.wageTotals && state.wageTotals[s.id];
  if (!t || !(t.remaining > 0)) return "";
  return `<small class="pay-line">مانده‌ی دستمزد ${formatMoney(t.remaining)}</small>`;
}

function swById(id) {
  return state.staff.find((x) => String(x.id) === String(id)) || null;
}

function swOrderByKey(key) {
  return state.orders.find((o) => StaffWages.orderKey(o) === String(key)) || null;
}

function swSetErr(formId, name, message) {
  const form = $("#" + formId);
  const el = form.querySelector(`[data-err-for="${name}"]`);
  if (el) el.textContent = message || "";
  const input = form.elements[name];
  if (input) input.setAttribute("aria-invalid", message ? "true" : "false");
}

function swClearErrs(formId) {
  $$("#" + formId + " [data-err-for]").forEach((el) => swSetErr(formId, el.dataset.errFor, ""));
}

// تاریخ شمسی فیلد پرداخت → متن ذخیره‌شده؛ خطا اگر خالی یا نامعتبر باشد
function swParseDate(raw) {
  const v = String(raw || "").trim();
  if (!v) return { error: "تاریخ پرداخت را وارد کنید." };
  const iso = Jalali.jalaliStringToISO(v);
  if (!iso) return { error: "تاریخ پرداخت باید معتبر و به شکل ۱۴۰۵/۰۹/۲۰ باشد." };
  return { value: toFaDigits(Jalali.isoToJalaliString(iso)) };
}

// بازنشانی و هماهنگی نمایش همکاران پس از هر تغییر
function refreshStaffViews() {
  renderStaff();
  const active = document.querySelector(".page.active")?.id;
  if (active === "staffDetail") renderStaffDetail();
  if (active === "orderDetail") renderOrderDetail();
}

function openStaffForm(s) {
  const f = $("#staffForm");
  f.reset();
  staffEditId = s ? s.id : null;
  $("#staffFormTitle").textContent = s ? "ویرایش همکار" : "افزودن همکار";
  $("#staffSubmitBtn").textContent = s ? "ذخیره تغییرات" : "ذخیره همکار";
  if (s) {
    f.elements.name.value = s.name || "";
    f.elements.role.value = s.role && s.role !== "—" ? s.role : "";
    f.elements.phone.value = s.phone || "";
  }
  openModal("staff");
}

async function saveStaffEdit(name, role, phone) {
  const s = swById(staffEditId);
  if (!s || s.deletedAt) { toast("این همکار پیدا نشد."); closeModal(); return; }
  const prev = { name: s.name, role: s.role, phone: s.phone };
  s.name = name;
  s.role = role || "—";
  s.phone = phone ? toFaDigits(phone) : "";
  if (!(await persist())) { Object.assign(s, prev); return; }
  closeModal();
  refreshStaffViews();
  toast("اطلاعات همکار ذخیره شد.");
}

/* ----- صفحه‌ی جزئیات همکار ----- */

function openStaffDetail(id) {
  if (REMOTE && !isAdminUser()) { toast("جزئیات دستمزد همکاران فقط برای مدیر است."); return; }
  const s = swById(id);
  if (!s) { toast("همکار پیدا نشد."); return; }
  staffDetailId = s.id;
  go("staffDetail");
}

function renderStaffDetail() {
  const body = $("#staffDetailBody");
  if (!body) return;
  const s = swById(staffDetailId);
  if (!s) {
    $("#sdTitle").textContent = "همکار پیدا نشد";
    body.innerHTML = '<div class="panel od-empty"><p>این همکار پیدا نشد.</p></div>';
    return;
  }
  if (REMOTE) return renderRemoteStaffDetail(s);
  const t = StaffWages.totals(s, state.orders);
  const items = StaffWages.staffAssignments(state.orders, s.id);
  const pays = StaffWages.wagePaymentsOf(s);
  $("#sdTitle").textContent = s.name;
  const orderRows = items.map(({ order: o, assignment: a }) => {
    const c = customerForOrder(o);
    const cust = (c && c.name) || o.customer || "—";
    const wage = typeof a.wage === "number" ? `${formatMoney(a.wage)} تومان` : "بدون دستمزد توافق‌شده";
    const tag = o.deletedAt ? ' <span class="pay-badge voided">سفارش حذف‌شده</span>' : "";
    return `<li class="as-row"><button class="cf-open" type="button" data-sd-order="${esc(o.id)}"><b>${esc(o.id)}</b> <span>${esc(cust)} · ${esc(o.desc || "")}</span><small>${wage}</small></button>${tag}</li>`;
  }).join("");
  const payRows = pays.slice().reverse().map((p) => `<li class="as-row"><div><b>${formatMoney(p.amount)} تومان</b><small>${esc(p.date || "")}${p.note ? " · " + esc(p.note) : ""}</small></div></li>`).join("");
  body.innerHTML = `
    <div class="od-layout">
      <div class="od-main">
        <section class="panel od-card">
          <div class="cf-metrics">
            <div>سفارش‌ها<b>${toFaDigits(t.orders)}</b></div>
            <div>دستمزد توافق‌شده<b>${formatMoney(t.agreed)}</b></div>
            <div>پرداخت‌شده<b>${formatMoney(t.paid)}</b></div>
            <div>باقی‌مانده<b>${formatMoney(t.remaining)}</b></div>
          </div>
          ${t.unset ? `<p class="od-muted">${toFaDigits(t.unset)} سفارش هنوز دستمزد توافق‌شده ندارد.</p>` : ""}
        </section>
        <section class="panel od-card">
          <h2 class="od-h">سفارش‌های این همکار</h2>
          ${items.length ? `<ul class="as-list">${orderRows}</ul>` : '<p class="od-muted">هنوز سفارشی به این همکار اختصاص داده نشده است.</p>'}
        </section>
        <section class="panel od-card">
          <h2 class="od-h">سابقه‌ی پرداخت دستمزد</h2>
          ${pays.length ? `<ul class="as-list">${payRows}</ul>` : '<p class="od-muted">هنوز پرداخت دستمزدی ثبت نشده است.</p>'}
        </section>
      </div>
      <aside class="od-side">
        <section class="panel od-card">
          <h2 class="od-h">اطلاعات همکار</h2>
          <dl class="od-facts">
            <div><dt>نقش</dt><dd>${esc(s.role || "—")}</dd></div>
            <div><dt>شماره تماس</dt><dd dir="ltr">${esc(s.phone || "—")}</dd></div>
            <div><dt>وضعیت</dt><dd>${s.active ? "فعال" : "غیرفعال"}</dd></div>
          </dl>
        </section>
        <section class="panel od-card">
          <h2 class="od-h">عملیات</h2>
          <button class="primary-btn od-cta" type="button" data-sd-pay>ثبت پرداخت دستمزد</button>
          <button class="secondary-btn od-edit" type="button" data-sd-edit>ویرایش اطلاعات</button>
          <button class="secondary-btn od-edit" type="button" data-sd-toggle>${s.active ? "غیرفعال کردن همکار" : "فعال کردن همکار"}</button>
          <p class="od-muted">غیرفعال‌کردن، سوابق سفارش و پرداخت را نگه می‌دارد و فقط تخصیص سفارش جدید را می‌بندد.</p>
        </section>
      </aside>
    </div>`;
}

/* ----- پرداخت دستمزد ----- */

function openWagePayForm(s) {
  if (!s) return;
  if (REMOTE) return openRemoteWagePayForm(s);
  const t = StaffWages.totals(s, state.orders);
  if (t.remaining <= 0) { toast("دستمزد باقی‌مانده‌ای برای پرداخت وجود ندارد؛ ابتدا دستمزد توافق‌شده را ثبت کنید."); return; }
  const f = $("#wagePayForm");
  f.reset();
  swClearErrs("wagePayForm");
  wageStaffId = s.id;
  $("#wagePayTitle").textContent = `پرداخت دستمزد به ${s.name}`;
  $("#wagePayBalance").textContent = `دستمزد باقی‌مانده: ${formatMoney(t.remaining)} تومان`;
  f.elements.date.value = todayJalaliText();
  openModal("wage");
}

async function submitWagePayment(e) {
  e.preventDefault();
  if (wageBusy) return;
  wageBusy = true;
  const btn = $("#wagePaySubmitBtn");
  btn.disabled = true;
  try {
    await saveWagePayment(e);
  } finally {
    wageBusy = false;
    btn.disabled = false;
  }
}

// پرداخت دستمزد فقط روی همان همکار ثبت می‌شود و هرگز از مانده‌ی توافق‌شده بیشتر نیست
async function saveWagePayment(e) {
  swClearErrs("wagePayForm");
  if (REMOTE) return saveRemoteWagePayment(e);
  const d = new FormData(e.target);
  const s = swById(wageStaffId);
  if (!s || s.deletedAt) { toast("این همکار پیدا نشد."); closeModal(); return; }

  const errors = {};
  const amount = StaffWages.parsePayment(d.get("amount"));
  if (amount.error) errors.amount = amount.error;
  else {
    const fits = StaffWages.checkNewPayment(StaffWages.totals(s, state.orders), amount.value);
    if (fits.error) errors.amount = fits.error;
  }
  const date = swParseDate(d.get("date"));
  if (date.error) errors.date = date.error;
  const note = StaffWages.parseNote(d.get("note"));
  if (note.error) errors.note = note.error;

  const names = Object.keys(errors);
  if (names.length) {
    names.forEach((n) => swSetErr("wagePayForm", n, errors[n]));
    $("#wagePayForm").elements[names[0]]?.focus();
    return;
  }

  const hadField = Object.prototype.hasOwnProperty.call(s, "wagePayments");
  const before = hadField ? s.wagePayments : undefined;
  const payment = StaffWages.makePayment(s, { amount: amount.value, date: date.value, note: note.value });
  s.wagePayments = [...StaffWages.wagePaymentsOf(s), payment];
  if (!(await persist())) {
    if (hadField) s.wagePayments = before;
    else delete s.wagePayments;
    return; // فرم با مقدارهای واردشده باز می‌ماند
  }
  closeModal();
  refreshStaffViews();
  toast(`پرداخت ${formatMoney(amount.value)} تومان ثبت شد.`);
}

/* ----- تخصیص سفارش به همکار و دستمزد ----- */

function assignmentCardHtml(o, locked) {
  const list = StaffWages.assignmentsOf(o);
  const editable = !locked && !o.deletedAt;
  const rows = list.map((a) => {
    const s = swById(a.staffId);
    const wage = typeof a.wage === "number" ? `${formatMoney(a.wage)} تومان` : "هنوز توافق نشده";
    const btns = editable
      ? `<span class="as-actions"><button class="chip" type="button" data-as-edit="${esc(a.staffId)}">دستمزد</button> <button class="chip" type="button" data-as-remove="${esc(a.staffId)}">حذف</button></span>`
      : "";
    return `<li class="as-row"><div><b>${esc(s ? s.name : "همکار")}</b><small>${wage}</small></div>${btns}</li>`;
  }).join("");
  const note = editable ? "" : '<p class="od-note">سفارش یا مشتری آن حذف شده است؛ تا بازگردانی، همکاران قابل تغییر نیستند.</p>';
  return `<section class="panel od-card">
        <h2 class="od-h">همکاران این سفارش</h2>
        ${list.length ? `<ul class="as-list">${rows}</ul>` : '<p class="od-muted">هنوز همکاری به این سفارش اختصاص داده نشده است.</p>'}
        ${editable ? '<button class="secondary-btn od-edit" type="button" data-as-add>افزودن همکار</button>' : ""}
        ${note}
      </section>`;
}

function openAssignForm(o, editStaffId) {
  if (!o) return;
  if (REMOTE) return openRemoteAssignForm(o, editStaffId);
  if (o.deletedAt || isOrderLocked(o)) { toast("این سفارش قابل تغییر نیست؛ ابتدا سفارش یا مشتری آن را بازگردانید."); return; }
  if (migrationBlocked()) return refuseMigration();
  const f = $("#assignForm");
  f.reset();
  swClearErrs("assignForm");
  assignOrderUid = StaffWages.orderKey(o);
  assignEditStaffId = editStaffId ?? null;
  const sel = f.elements.staffId;
  if (assignEditStaffId === null) {
    const taken = new Set(StaffWages.assignmentsOf(o).map((a) => String(a.staffId)));
    const options = liveStaff().filter((s) => s.active && !taken.has(String(s.id)));
    if (!options.length) { toast("همکار فعال و آزادی برای این سفارش وجود ندارد."); return; }
    sel.innerHTML = options.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("");
    sel.disabled = false;
    $("#assignTitle").textContent = `افزودن همکار به سفارش ${o.id}`;
  } else {
    const s = swById(assignEditStaffId);
    const a = StaffWages.findAssignment(o, assignEditStaffId);
    if (!s || !a) { toast("این تخصیص پیدا نشد."); return; }
    sel.innerHTML = `<option value="${esc(s.id)}">${esc(s.name)}</option>`;
    sel.disabled = true;
    f.elements.wage.value = typeof a.wage === "number" ? toFaDigits(String(a.wage)) : "";
    $("#assignTitle").textContent = `دستمزد ${s.name} در سفارش ${o.id}`;
  }
  openModal("assign");
}

async function submitAssignment(e) {
  e.preventDefault();
  if (assignBusy) return;
  assignBusy = true;
  const btn = $("#assignSubmitBtn");
  btn.disabled = true;
  try {
    await saveAssignment(e);
  } finally {
    assignBusy = false;
    btn.disabled = false;
  }
}

async function saveAssignment(e) {
  swClearErrs("assignForm");
  if (REMOTE) return saveRemoteAssignment(e);
  const d = new FormData(e.target);
  const order = swOrderByKey(assignOrderUid);
  if (!order || order.deletedAt) { toast("این سفارش پیدا نشد یا حذف شده است."); closeModal(); return; }
  if (isOrderLocked(order)) { toast("مشتری این سفارش حذف شده است؛ ابتدا او را بازگردانید."); return; }
  if (migrationBlocked()) return refuseMigration();

  const editing = assignEditStaffId !== null;
  const s = swById(editing ? assignEditStaffId : d.get("staffId"));
  const errors = {};
  if (!s || s.deletedAt) errors.staffId = "همکار انتخاب‌شده پیدا نشد.";
  else if (editing && !StaffWages.findAssignment(order, s.id)) errors.staffId = "این تخصیص پیدا نشد.";
  else if (!editing && !s.active) errors.staffId = "همکار غیرفعال را نمی‌توان به سفارش تخصیص داد.";
  else if (!editing && StaffWages.findAssignment(order, s.id)) errors.staffId = "این همکار قبلاً به این سفارش تخصیص داده شده است.";
  const wage = StaffWages.parseWage(d.get("wage"));
  if (wage.error) errors.wage = wage.error;

  const names = Object.keys(errors);
  if (names.length) {
    names.forEach((n) => swSetErr("assignForm", n, errors[n]));
    $("#assignForm").elements[names[0]]?.focus();
    return;
  }

  // بررسی پیش از ذخیره: دستمزد جدید نباید پرداخت‌های همکار را بیشتر از توافق کند
  const change = { orderUid: StaffWages.orderKey(order), staffId: s.id, wage: wage.value };
  const check = StaffWages.checkChange(StaffWages.totals(s, state.orders, change));
  if (check.error) { swSetErr("assignForm", "wage", check.error); return; }

  const hadField = Object.prototype.hasOwnProperty.call(order, "assignments");
  const before = hadField ? order.assignments : undefined;
  const current = StaffWages.assignmentsOf(order);
  order.assignments = editing
    ? current.map((a) => (String(a.staffId) === String(s.id) ? { staffId: s.id, wage: wage.value } : a))
    : [...current, { staffId: s.id, wage: wage.value }];
  if (!(await persist())) {
    if (hadField) order.assignments = before;
    else delete order.assignments;
    return; // فرم با مقدارهای واردشده باز می‌ماند
  }
  closeModal();
  refreshStaffViews();
  toast(editing ? "دستمزد به‌روز شد." : "همکار به سفارش اضافه شد.");
}

async function removeAssignment(order, staffId) {
  if (!order) return;
  if (REMOTE) return removeRemoteAssignment(order, staffId);
  if (order.deletedAt || isOrderLocked(order)) { toast("این سفارش قابل تغییر نیست."); return; }
  const s = swById(staffId);
  if (!s || !StaffWages.findAssignment(order, s.id)) { toast("این تخصیص پیدا نشد."); return; }
  if (!confirm(`«${s.name}» از این سفارش حذف شود؟ دستمزد توافق‌شده‌ی این سفارش از حساب او کم می‌شود.`)) return;
  const check = StaffWages.checkChange(StaffWages.totals(s, state.orders, { orderUid: StaffWages.orderKey(order), staffId: s.id, remove: true }));
  if (check.error) { toast(check.error); return; }
  const before = order.assignments;
  order.assignments = StaffWages.assignmentsOf(order).filter((a) => String(a.staffId) !== String(s.id));
  if (!(await persist())) { order.assignments = before; return; }
  refreshStaffViews();
  toast("همکار از این سفارش حذف شد.");
}

/* ---------- امور مالی ---------- */

// تراکنش‌های حذف‌شده (حذف نرم) در جمع‌ها و فهرست اصلی نیستند؛ فقط در بخش بازگردانی دیده می‌شوند
function liveTransactions() {
  return state.transactions.filter((t) => !t.deletedAt);
}

function renderFinance() {
  const live = liveTransactions();
  const manualIncome = live.filter((t) => t.kind === "income").reduce((s, t) => s + t.amount, 0);
  const expense = live.filter((t) => t.kind === "expense").reduce((s, t) => s + t.amount, 0);
  const orderIncome = deliveredRevenue();
  const balance = orderIncome + manualIncome - expense;

  $("#finOrderIncome").textContent = formatMoney(orderIncome);
  $("#finOtherIncome").textContent = formatMoney(manualIncome);
  $("#finExpense").textContent = formatMoney(expense);
  $("#finBalance").textContent = formatMoney(balance);

  const filtered = live.filter((t) => activeTxFilter === "all" || t.kind === activeTxFilter);
  // محلی: جدیدترین اول (آخرین افزوده‌شده‌ها در انتها هستند)؛ سرور از قبل مرتب است
  const rows = REMOTE ? filtered : filtered.slice().reverse();

  $("#txBody").innerHTML =
    rows
      .map(
        (t) => `<tr>
          <td>${esc(t.date)}</td>
          <td><span class="status ${t.kind === "income" ? "delivered" : "ready"}">${t.kind === "income" ? "درآمد" : "هزینه"}</span></td>
          <td>${esc(t.category)}</td>
          <td>${esc(t.note) || "—"}</td>
          <td>${formatMoney(t.amount)}</td>
          <td><button class="chip" data-delete-tx="${esc(t.id)}">حذف</button></td>
        </tr>`
      )
      .join("") || '<tr><td colspan="6">تراکنشی برای نمایش وجود ندارد.</td></tr>';
  renderDeletedTransactions();
}

function renderDeletedTransactions() {
  const rows = REMOTE
    ? (state.deletedTransactions || [])
    : state.transactions.filter((t) => t.deletedAt).slice().reverse();
  $("#txDeletedWrap").hidden = rows.length === 0;
  $("#txDeletedCount").textContent = toFaDigits(String(rows.length));
  $("#txDeletedBody").innerHTML = rows
    .map(
      (t) => `<tr>
          <td>${esc(t.date)}</td>
          <td><span class="status ${t.kind === "income" ? "delivered" : "ready"}">${t.kind === "income" ? "درآمد" : "هزینه"}</span></td>
          <td>${esc(t.category)}</td>
          <td>${esc(t.note) || "—"}</td>
          <td>${formatMoney(t.amount)}</td>
          <td><button class="chip" data-restore-tx="${esc(t.id)}">بازگردانی</button></td>
        </tr>`
    )
    .join("");
}

/* ---------- حذف و بازگردانی مشتری، سفارش و همکار ----------
   حالت محلی: حذف نرم در همین مرورگر (بدون اتصال).
   حالت سرور: مستقیم به سرور می‌روند و در صف آفلاین نمی‌مانند؛ بدون اتصال انجام نمی‌شوند. */

// حذف‌شده‌های حالت محلی به همان شکل فهرست سرور تبدیل می‌شوند تا قالب‌های بازگردانی یکی بمانند
function localDeletedRecords() {
  const day = (iso) => faDate(String(iso).slice(0, 10));
  const newestFirst = (arr) => arr.slice().reverse();
  return {
    customers: newestFirst(state.customers.filter((c) => c.deletedAt)).map((c) => ({
      uuid: c.id ?? "", name: c.name, phone: c.phone, deletedAt: day(c.deletedAt),
    })),
    orders: newestFirst(state.orders.filter((o) => o.deletedAt)).map((o) => ({
      uuid: o.id, id: o.id, customer: o.customer, type: o.type, deletedAt: day(o.deletedAt),
    })),
    staff: newestFirst(state.staff.filter((s) => s.deletedAt)).map((s) => ({
      id: s.id, name: s.name, role: s.role, deletedAt: day(s.deletedAt),
    })),
  };
}

function renderDeletedRecords() {
  const local = REMOTE ? null : localDeletedRecords();
  const show = (wrap, count, body, rows, rowHtml) => {
    $(wrap).hidden = rows.length === 0;
    $(count).textContent = toFaDigits(String(rows.length));
    $(body).innerHTML = rows.map(rowHtml).join("");
  };
  show("#custDeletedWrap", "#custDeletedCount", "#custDeletedBody", REMOTE ? state.deletedCustomers || [] : local.customers,
    (c) => `<tr>
          <td>${esc(c.name)}</td><td>${esc(c.phone)}</td><td>${esc(c.deletedAt)}</td>
          <td><button class="chip" data-restore-customer="${esc(c.uuid)}">بازگردانی</button></td>
        </tr>`);
  show("#orderDeletedWrap", "#orderDeletedCount", "#orderDeletedBody", REMOTE ? state.deletedOrders || [] : local.orders,
    (o) => `<tr>
          <td>${esc(o.id)}</td><td>${esc(o.customer)}</td><td>${ORDER_TYPE[o.type] ?? ""}</td><td>${esc(o.deletedAt)}</td>
          <td><button class="chip" data-restore-order="${esc(o.uuid)}">بازگردانی</button></td>
        </tr>`);
  show("#staffDeletedWrap", "#staffDeletedCount", "#staffDeletedBody", REMOTE ? state.deletedStaff || [] : local.staff,
    (s) => `<tr>
          <td>${esc(s.name)}</td><td>${esc(s.role)}</td><td>${esc(s.deletedAt)}</td>
          <td><button class="chip" data-restore-staff="${esc(s.id)}">بازگردانی</button></td>
        </tr>`);
}

function requireOnline(action) {
  if (offlineMode) {
    toast(`برای ${action} به اینترنت وصل باشید.`);
    return false;
  }
  return true;
}

// اجرای مستقیم یک عملیات سرور؛ پیام خطا همان متن فارسی سرور است
// خروجی: true یعنی عملیات روی سرور انجام شده و داده تازه شده است
async function runDirect(action, okMsg) {
  try {
    await action();
  } catch (err) {
    if (err.status === 401) {
      showGate();
      toast("نشست شما پایان یافته است؛ دوباره وارد شوید.");
    } else if (Sync.isNetworkError(err)) {
      toast("اتصال به سرور برقرار نشد؛ این عملیات انجام نشد.");
    } else {
      toast(err.message || "عملیات انجام نشد.");
    }
    return false;
  }
  try { await loadRemote(); renderAll(); } catch (err) { /* تغییر ثبت شده؛ بازخوانی بعدی داده‌ی تازه را می‌آورد */ }
  toast(okMsg);
  return true;
}

// حالت محلی: حذف و بازگردانی نرم و بدون اتصال. تغییر فقط در همین مرورگر ذخیره می‌شود.
async function setLocalDeleted(record, deleted) {
  const prev = record.deletedAt;
  record.deletedAt = deleted ? new Date().toISOString() : null;
  if (!(await persist())) { record.deletedAt = prev; renderAll(); return false; }
  renderAll();
  return true;
}

async function deleteCustomerRecord(id) {
  if (!REMOTE) {
    if (migrationBlocked()) return refuseMigration();
    const c = state.customers.find((x) => x.id === id);
    if (!c || c.deletedAt) return;
    if (!confirm(`مشتری «${c.name}» حذف شود؟ سفارش‌هایش حذف نمی‌شوند و از بخش «حذف‌شده‌ها» بازگردانی می‌شود.`)) return;
    if (!(await setLocalDeleted(c, true))) return;
    toast("مشتری حذف شد. از بخش «حذف‌شده‌ها» می‌توانید بازگردانید.");
    return;
  }
  const c = state.customers.find((x) => x.uuid === id);
  if (!c || !requireOnline("حذف مشتری")) return;
  if (!confirm(`مشتری «${c.name}» حذف شود؟ سفارش‌هایش حذف نمی‌شوند و از بخش «حذف‌شده‌ها» بازگردانی می‌شود.`)) return;
  await runDirect(() => Api.deleteCustomer(id, c.version), "مشتری حذف شد.");
}

async function deleteOrderRecord(id) {
  if (!REMOTE) {
    if (migrationBlocked()) return refuseMigration();
    const o = state.orders.find((x) => x.id === id);
    if (!o || o.deletedAt) return;
    if (isOrderLocked(o)) return toast("مشتری این سفارش حذف شده است؛ ابتدا مشتری را بازگردانید.");
    if (!confirm("این سفارش حذف شود؟ از بخش «سفارش‌های حذف‌شده» بازگردانی می‌شود.")) return;
    if (!(await setLocalDeleted(o, true))) return;
    toast("سفارش حذف شد. از بخش «سفارش‌های حذف‌شده» می‌توانید بازگردانید.");
    return;
  }
  const o = state.orders.find((x) => x.uuid === id);
  if (!o || !requireOnline("حذف سفارش")) return;
  if (!confirm("این سفارش حذف شود؟ از بخش «سفارش‌های حذف‌شده» بازگردانی می‌شود.")) return;
  await runDirect(() => Api.deleteOrder(id, o.version), "سفارش حذف شد.");
}

async function deleteStaffRecord(id) {
  if (!REMOTE) {
    const s = state.staff.find((x) => String(x.id) === String(id));
    if (!s || s.deletedAt) return;
    const can = StaffWages.canDelete(s, state.orders);
    if (can.error) { toast(can.error); return; }
    if (!confirm(`همکار «${s.name}» حذف شود؟ از بخش «حذف‌شده‌ها» بازگردانی می‌شود.`)) return;
    if (!(await setLocalDeleted(s, true))) return;
    toast("همکار حذف شد. از بخش «حذف‌شده‌ها» می‌توانید بازگردانید.");
    return;
  }
  const s = state.staff.find((x) => String(x.id) === String(id));
  if (!s || !requireOnline("حذف همکار")) return;
  if (!confirm(`همکار «${s.name}» حذف شود؟ اگر حساب ورود به او متصل باشد، ورودش مسدود می‌شود.`)) return;
  await runDirect(() => Api.deleteStaff(id, s.version), "همکار حذف شد.");
}

async function restoreRecord(kind, id) {
  if (!REMOTE) {
    if ((kind === "customer" || kind === "order") && migrationBlocked()) return refuseMigration();
    // بازگردانی مشتری، سفارش‌هایش را خودکار برنمی‌گرداند؛ سفارش‌ها جدا بازگردانده می‌شوند (مانند سرور)
    const target = kind === "customer" ? state.customers.find((x) => x.id === id)
      : kind === "order" ? state.orders.find((x) => x.id === id)
      : state.staff.find((x) => String(x.id) === String(id));
    if (!target || !target.deletedAt) return;
    if (!(await setLocalDeleted(target, false))) return;
    toast({ customer: "مشتری بازگردانده شد.", order: "سفارش بازگردانده شد.", staff: "همکار بازگردانده شد." }[kind]);
    return;
  }
  if (!requireOnline("بازگردانی")) return;
  const actions = {
    customer: [() => Api.restoreCustomer(id), "مشتری بازگردانده شد."],
    order: [() => Api.restoreOrder(id), "سفارش بازگردانده شد."],
    staff: [() => Api.restoreStaff(id), "همکار بازگردانده شد."],
  };
  const [action, okMsg] = actions[kind];
  await runDirect(action, okMsg);
}

// حذف نرم: ردیف نگه داشته می‌شود تا تاریخچه‌ی مالی کامل بماند و بازگردانی ممکن باشد
async function deleteTransaction(id) {
  if (!confirm("این تراکنش حذف شود؟ از بخش «تراکنش‌های حذف‌شده» بازگردانی می‌شود.")) return;
  if (REMOTE) {
    await run(() => w("DELETE", `/transactions/${id}`, undefined, { title: "حذف تراکنش", detail: "" }), "تراکنش حذف شد.");
    return;
  }
  const t = state.transactions.find((x) => String(x.id) === String(id));
  if (!t) return;
  t.deletedAt = new Date().toISOString();
  if (!(await persist())) { t.deletedAt = null; renderFinance(); return; }
  renderFinance();
  renderReports();
  toast("تراکنش حذف شد. از بخش «تراکنش‌های حذف‌شده» می‌توانید بازگردانید.");
}

async function restoreTransaction(id) {
  if (REMOTE) {
    try {
      await Api.restoreTransaction(id);
      await loadRemote();
      renderAll();
      toast("تراکنش بازگردانده شد.");
    } catch (err) {
      if (err.status === 401) { showGate(); toast("نشست شما پایان یافته است؛ دوباره وارد شوید."); }
      else toast(err.message || "بازگردانی تراکنش انجام نشد.");
    }
    return;
  }
  const t = state.transactions.find((x) => String(x.id) === String(id));
  if (!t || !t.deletedAt) return;
  const prevDeleted = t.deletedAt;
  t.deletedAt = null;
  if (!(await persist())) { t.deletedAt = prevDeleted; renderFinance(); return; }
  renderFinance();
  renderReports();
  toast("تراکنش بازگردانده شد.");
}

/* ---------- گزارش‌ها ---------- */

/* ---------- گزارش مالی و عملکرد خیاطی (حالت محلی) ---------- */

// حالت انتخاب بازه در حافظه‌ی صفحه؛ پیش‌فرض ماه جاری شمسی است
let finMode = "month";
let finYear = null;
let finMonth = null;
let finFrom = "";
let finTo = "";

function finInitDefaults() {
  if (finYear !== null) return;
  const [jy, jm] = Jalali.todayJalali().split("/").map(Number);
  finYear = jy;
  finMonth = jm;
  const f = finMonthBounds(jy, jm);
  finFrom = f ? toFaDigits(Jalali.isoToJalaliString(f.start)) : "";
  finTo = f ? toFaDigits(Jalali.isoToJalaliString(f.end)) : "";
}

function finMonthBounds(jy, jm) {
  const r = FinanceReport.monthRange(jy, jm);
  return r.error ? null : r;
}

function finCurrentRange() {
  finInitDefaults();
  if (finMode === "custom") return FinanceReport.customRange(finFrom, finTo);
  return FinanceReport.monthRange(finYear, finMonth);
}

function finChartYear(range) {
  if (finMode === "custom") {
    const y = parseInt(toEnDigits(finFrom).split("/")[0], 10);
    if (Number.isInteger(y) && y >= 1300 && y <= 1500) return y;
  }
  return finYear;
}

function rptKpi(tone, label, value, sub) {
  return `<article class="rpt-kpi ${tone}"><span>${esc(label)}</span><strong>${value}</strong><small>${sub}</small></article>`;
}

function rptLine(label, value, note, tone = "") {
  const neg = value < 0;
  return `<div class="rpt-line ${tone}"><div><b>${esc(label)}</b>${note ? `<small>${esc(note)}</small>` : ""}</div><span class="rpt-val">${neg ? "−" : ""}${formatMoney(Math.abs(value))}</span></div>`;
}

// گزارش مالی در حالت سرور: داده‌ی خام از /reports/finance-data (فقط مدیر) و همان منطق دمو روی آن
let remoteFin = { data: null, loading: false, error: false };

function finData() { return REMOTE ? remoteFin.data : state; }

async function loadRemoteFinance() {
  if (remoteFin.loading) return;
  remoteFin.loading = true;
  try {
    remoteFin.data = await Api.call("GET", "/reports/finance-data");
    remoteFin.error = false;
  } catch (err) {
    remoteFin.error = true;
  } finally {
    remoteFin.loading = false;
  }
  if ($("#reports") && $("#reports").classList.contains("active")) renderReports();
}

function remoteFinanceHtml() {
  if (!isAdminUser()) return "";
  // بارگذاری فقط وقتی صفحه‌ی گزارش‌ها باز است انجام می‌شود، نه در هر بازرسازی برنامه
  if (!remoteFin.data && !remoteFin.error) {
    if ($("#reports") && $("#reports").classList.contains("active")) loadRemoteFinance();
    return '<section class="panel rpt-card"><p class="od-note" role="status">در حال بارگذاری گزارش مالی…</p></section>';
  }
  if (remoteFin.error && !remoteFin.data) return '<section class="panel rpt-card"><p class="od-note" role="status">گزارش مالی بارگذاری نشد. صفحه را تازه کنید.</p></section>';
  return financeSectionHtml();
}

function financeSectionHtml() {
  finInitDefaults();
  const fd = finData();
  const range = finCurrentRange();
  const cur = esc(state.settings.currency);
  const monthOpts = FinanceReport.MONTHS
    .map((name, i) => `<option value="${i + 1}" ${i + 1 === finMonth ? "selected" : ""}>${name}</option>`).join("");
  const modeCustom = finMode === "custom";
  const controls = `
    <form class="fin-controls" id="finControls" novalidate>
      <label>نوع بازه
        <select id="frMode"><option value="month" ${modeCustom ? "" : "selected"}>ماه شمسی</option><option value="custom" ${modeCustom ? "selected" : ""}>بازه‌ی دلخواه</option></select>
      </label>
      ${modeCustom ? `
        <label>از تاریخ<input id="frFrom" value="${esc(finFrom)}" placeholder="۱۴۰۵/۰۹/۰۱"></label>
        <label>تا تاریخ<input id="frTo" value="${esc(finTo)}" placeholder="۱۴۰۵/۰۹/۳۰"></label>
        <button class="secondary-btn" id="frApply" type="button">نمایش بازه</button>
      ` : `
        <label>ماه<select id="frMonth">${monthOpts}</select></label>
        <label>سال<input id="frYear" type="number" inputmode="numeric" min="1300" max="1500" value="${finYear}"></label>
      `}
    </form>
    <p class="field-err" id="frError">${range.error ? esc(range.error) : ""}</p>`;



  if (range.error) {
    return `<div class="rpt fin-report"><section class="panel rpt-period">${controls}</section></div>`;
  }

  const r = FinanceReport.build(fd, range);
  const chartYear = finChartYear(range);
  const series = FinanceReport.monthlySeries(fd, chartYear);
  const debts = FinanceReport.debtors(fd);
  const staff = FinanceReport.staffBalances(fd);
  const seriesMax = Math.max(1, ...series.flatMap((m) => [m.cashIn, m.cashOut]));
  const seriesTotal = series.reduce((sum, m) => sum + m.cashIn + m.cashOut, 0);
  const yearOrders = FinanceReport.build(fd, { start: FinanceReport.monthRange(chartYear, 1).start, end: FinanceReport.monthRange(chartYear, 12).end }).orderCount;
  const pct = (v) => Math.round((v / seriesMax) * 100);

  const kpis = `
    <div class="rpt-kpis">
      ${rptKpi("navy", "سفارش‌های ثبت‌شده", toFaDigits(r.orderCount), `ارزش ${formatMoney(r.orderTotal)} ${cur}`)}
      ${rptKpi("cream", "دریافتی واقعی از مشتری‌ها", formatMoney(r.paymentsIn), `${toFaDigits(r.paymentCount)} پرداخت معتبر`)}
      ${rptKpi("cream", "دستمزد پرداخت‌شده", formatMoney(r.wagesPaid), `${toFaDigits(r.wagePaymentCount)} پرداخت · توافق‌شده ${formatMoney(r.agreedWages)}`)}
      ${rptKpi("navy", "مانده‌ی بدهی مشتری‌ها", formatMoney(r.owedNow), `${toFaDigits(r.owingCustomers)} سفارش بدهکار · تا امروز`)}
    </div>`;

  const marginNote = r.unsetWages
    ? `تخمینی و قطعی نیست: ${toFaDigits(r.unsetWages)} تخصیص دستمزد ندارد؛ این سود از سود واقعی بیشتر نشان داده می‌شود`
    : "مبلغ سفارش‌ها منهای دستمزد توافق‌شده؛ تخمینی است و هزینه‌های دستی را لحاظ نمی‌کند";

  const statement = `
    <section class="panel rpt-card">
      <h2>صورت سود و جریان نقدی</h2>
      <p class="rpt-sub">سود تخمینی بر اساس توافق است؛ جریان نقدی فقط شامل آنچه واقعاً ثبت شده است.</p>
      <div class="rpt-block"><h3>سود بر اساس توافق</h3>
        ${rptLine("مبلغ سفارش‌های ثبت‌شده در بازه", r.orderTotal, "جمع قیمت سفارش‌های زنده که در بازه ثبت شده‌اند")}
        ${rptLine("منهای دستمزد توافق‌شده همان سفارش‌ها", -r.agreedWages, "دستمزد خالی صفر حساب می‌شود")}
        ${rptLine("سود تخمینی", r.agreedMargin, marginNote, "total")}
      </div>
      <div class="rpt-block"><h3>جریان نقدی ثبت‌شده</h3>
        ${rptLine("پرداخت واقعی مشتری‌ها", r.paymentsIn, "پرداخت‌های باطل‌شده حساب نمی‌شوند")}
        ${rptLine("درآمد دستی ثبت‌شده", r.manualIncome, "تراکنش‌های نوع درآمد")}
        ${rptLine("منهای پرداخت واقعی دستمزد", -r.wagesPaid, "پرداخت‌های دستمزد همکاران")}
        ${rptLine("منهای هزینه‌ی دستی ثبت‌شده", -r.manualExpense, "تراکنش‌های نوع هزینه")}
        ${rptLine("خالص جریان نقدی", r.netCash, "فقط آنچه ثبت شده؛ هزینه‌ی ثبت‌نشده لحاظ نمی‌شود", "total")}
      </div>
      ${buildNotes(r)}
    </section>`;

  const debtTop = debts.slice(0, 5);
  const debtRows = debtTop.length
    ? debtTop.map((d) => `<li><span class="rpt-avatar">${esc(d.name[0] || "؟")}</span><div><b>${esc(d.name)}</b><small>${toFaDigits(d.orders)} سفارش جاری</small></div><span class="rpt-val">${formatMoney(d.owed)}</span></li>`).join("")
    : `<li class="rpt-empty">بدهی بازی وجود ندارد.</li>`;
  const moreDebt = debts.length > 5 ? `<small class="od-muted">و ${toFaDigits(debts.length - 5)} مشتری دیگر</small>` : "";
  const staffRows = staff.filter((x) => x.agreed || x.paid);
  const staffHtml = staffRows.length
    ? staffRows.map((x) => `<li><div><b>${esc(x.name)}</b><small>توافق ${formatMoney(x.agreed)} · پرداخت ${formatMoney(x.paid)}${x.remaining < 0 ? " · بیش از توافق" : ""}</small></div><span class="rpt-val ${x.remaining < 0 ? "warn" : ""}">${x.remaining < 0 ? "−" : ""}${formatMoney(Math.abs(x.remaining))}</span></li>`).join("")
    : `<li class="rpt-empty">توافق یا پرداخت دستمزدی ثبت نشده است.</li>`;

  const balances = `
    <section class="panel rpt-card">
      <h2>مطالبات و دستمزد تا امروز</h2>
      <p class="rpt-sub">این بخش به بازه‌ی انتخابی وابسته نیست.</p>
      <div class="rpt-block"><h3>بدهی مشتری‌ها · جمع ${formatMoney(r.owedNow)} ${cur}</h3>
        <ul class="rpt-list">${debtRows}</ul>${moreDebt}
        ${r.cancelledOwing ? `<p class="rpt-sub rpt-cancelled-note">${toFaDigits(r.cancelledOwing)} سفارش لغوشده با مانده‌ی ${formatMoney(r.cancelledOwed)} ${cur} از بدهی جاری خارج است و در این جمع نیست.</p>` : ""}
      </div>
      <div class="rpt-block"><h3>مانده‌ی دستمزد همکاران · جمع ${formatMoney(r.wagesRemainingNow)} ${cur}</h3>
        <ul class="rpt-list">${staffHtml}</ul>
      </div>
    </section>`;

  const monthRows = series.map((m) => {
    const mr = FinanceReport.monthRange(chartYear, m.month);
    const hit = !mr.error && mr.start <= range.end && mr.end >= range.start;
    return `<div class="rpt-month ${hit ? "hit" : ""}">
        <span class="rpt-mname">${esc(FinanceReport.MONTHS[m.month - 1])}</span>
        <div class="rpt-bars"><i class="in" style="width:${pct(m.cashIn)}%"></i><i class="out" style="width:${pct(m.cashOut)}%"></i></div>
        <span class="rpt-val ${m.net < 0 ? "warn" : ""}">${m.net < 0 ? "−" : ""}${formatMoney(Math.abs(m.net))}</span>
      </div>`;
  }).join("");
  const chart = `
    <section class="panel rpt-card">
      <h2>روند نقدی ماه‌های ${toFaDigits(chartYear)}</h2>
      <p class="rpt-sub">ورودی و خروجی نقدی هر ماه بر اساس تاریخ رویداد. ماه‌های داخل بازه‌ی انتخابی مشخص شده‌اند.</p>
      <div class="rpt-legend"><span><i style="background:#1c2a4b"></i>ورودی نقدی</span><span><i style="background:#c7a47d"></i>خروجی نقدی</span><span>ستون آخر: خالص ماه</span></div>
      ${seriesTotal === 0
        ? `<p class="rpt-empty">در سال ${toFaDigits(chartYear)} هنوز پرداخت یا تراکنشی با تاریخ معتبر ثبت نشده است.${yearOrders ? ` ${toFaDigits(yearOrders)} سفارش در این سال ثبت شده، اما نمودار نقدی فقط پرداخت و تراکنش را نشان می‌دهد.` : ""}</p>`
        : `<div class="rpt-months">${monthRows}</div>`}
    </section>`;

  return `
    <div class="rpt fin-report">
      <section class="panel rpt-period">${controls}</section>
      ${kpis}
      <div class="rpt-grid">${statement}${balances}</div>
      ${chart}
    </div>`;
}

function buildNotes(r) {
  const notes = [];
  if (r.undatedOrders) notes.push(`${toFaDigits(r.undatedOrders)} سفارش تاریخ ثبت معتبر ندارد و در هیچ بازه‌ای نیست.`);
  if (r.undatedPayments) notes.push(`${toFaDigits(r.undatedPayments)} پرداخت تاریخ معتبر ندارد و در هیچ بازه‌ای نیست.`);
  if (r.undatedWagePayments) notes.push(`${toFaDigits(r.undatedWagePayments)} پرداخت دستمزد تاریخ معتبر ندارد و در هیچ بازه‌ای نیست.`);
  if (r.undatedTransactions) notes.push(`${toFaDigits(r.undatedTransactions)} تراکنش دستی تاریخ معتبر ندارد و در هیچ بازه‌ای نیست.`);
  if (r.unsetWages) notes.push(`${toFaDigits(r.unsetWages)} تخصیص در بازه دستمزد توافق‌شده ندارد. سود تخمینی قطعی نیست و ممکن است بیشتر از سود واقعی نشان داده شود.`);
  const items = notes.map((n) => `<li>${esc(n)}</li>`).join("");
  return `${notes.length ? `<ul class="rpt-notes">${items}</ul>` : ""}<p class="rpt-sub">سوابق حذف‌شده در محاسبه نمی‌آیند.</p>`;
}

function onFinanceControl(e) {
  const t = e.target;
  if (t.id === "frMode") {
    finMode = t.value;
    if (finMode === "custom" && !finFrom) {
      const f = finMonthBounds(finYear, finMonth);
      if (f) { finFrom = toFaDigits(Jalali.isoToJalaliString(f.start)); finTo = toFaDigits(Jalali.isoToJalaliString(f.end)); }
    }
    return renderReports();
  }
  if (t.id === "frMonth") { finMonth = Number(t.value); return renderReports(); }
  if (t.id === "frYear") {
    const y = Number(toEnDigits(t.value));
    if (Number.isInteger(y) && y >= 1300 && y <= 1500) { finYear = y; renderReports(); }
    return;
  }
  if (t.id === "frFrom") finFrom = t.value;
  if (t.id === "frTo") finTo = t.value;
}

function renderReports() {
  const orders = liveOrders();
  const total = orders.length;
  const delivered = countByStatus("delivered");
  const revenue = deliveredRevenue();
  const avg = delivered ? Math.round(revenue / delivered) : 0;
  const cur = esc(state.settings.currency);

  const statusKeys = Object.keys(ORDER_STATUS);
  const stack = total
    ? statusKeys.map((k) => {
        const n = countByStatus(k);
        return n ? `<i class="seg ${k}" style="width:${((n / total) * 100).toFixed(2)}%" title="${ORDER_STATUS[k]}: ${toFaDigits(n)}"></i>` : "";
      }).join("")
    : "";
  const statusRows = statusKeys.map((k) => `<div class="rpt-status"><i class="seg ${k}"></i><span>${ORDER_STATUS[k]}</span><b>${toFaDigits(countByStatus(k))}</b></div>`).join("");

  const typeRows = Object.keys(ORDER_TYPE).map((k) => {
    const n = orders.filter((o) => o.type === k).length;
    const pct = total ? Math.round((n / total) * 100) : 0;
    return `<div class="rpt-bar-row"><span>${ORDER_TYPE[k]}</span><div class="bar"><i style="width:${pct}%"></i></div><b>${toFaDigits(n)}</b></div>`;
  }).join("");

  // گروه‌بندی با شناسه‌ی مشتری (در داده‌ی مهاجرت‌نشده، با نام)؛ نام نمایشی از خود مشتری خوانده می‌شود
  const counts = new Map();
  orders.forEach((o) => {
    const key = o.customerId ?? `name:${o.customer}`;
    const entry = counts.get(key) || { name: o.customer, n: 0 };
    entry.n += 1;
    counts.set(key, entry);
  });
  const top = [...counts.values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, 5)
    .map(({ name, n }) => `<li><span class="rpt-avatar">${esc(name[0] || "؟")}</span><div><b>${esc(name)}</b></div><span class="rpt-pill">${toFaDigits(n)} سفارش</span></li>`)
    .join("");

  $("#reportsContent").innerHTML = `
    <div class="rpt">
      ${REMOTE ? remoteFinanceHtml() : financeSectionHtml()}
      <div class="rpt-head rpt-overview-head"><div><p class="eyebrow">همه‌ی زمان‌ها</p><h2>نمای کلی سفارش‌ها</h2></div></div>
      <div class="rpt-kpis rpt-kpis-sm">
        ${rptKpi("navy", "کل سفارش‌ها", toFaDigits(total), "سفارش‌های زنده")}
        ${rptKpi("cream", "تحویل‌شده", toFaDigits(delivered), "سفارش‌های تحویل‌شده")}
        ${rptKpi("cream", `درآمد تحویل‌شده (${cur})`, formatMoney(revenue), "جمع قیمت سفارش‌های تحویل‌شده")}
        ${rptKpi("navy", "میانگین هر سفارش تحویل‌شده", formatMoney(avg), `${cur} · بر اساس قیمت`)}
      </div>
      <div class="rpt-grid rpt-grid-3">
        <section class="panel rpt-card">
          <h2>وضعیت سفارش‌ها</h2>
          <div class="rpt-stack">${stack}</div>
          <div class="rpt-status-list">${statusRows}</div>
        </section>
        <section class="panel rpt-card">
          <h2>نوع سفارش‌ها</h2>
          ${typeRows}
        </section>
        <section class="panel rpt-card">
          <h2>پرسفارش‌ترین مشتری‌ها</h2>
          ${top ? `<ul class="rpt-list">${top}</ul>` : '<div class="detail-empty">داده‌ای نیست.</div>'}
        </section>
      </div>
    </div>`;
}

/* ---------- تنظیمات ---------- */

function renderSettings() {
  const ver = $("#appVersion");
  if (ver) ver.textContent = toFaDigits(String(window.APP_VERSION || ""));
  const form = $("#settingsForm");
  if (!form || document.activeElement?.closest("#settingsForm")) return;
  for (const [k, v] of Object.entries(state.settings)) {
    if (form.elements[k]) form.elements[k].value = v;
  }
}

function applyOwnerBinding() {
  const name = state.settings.ownerName || "مدیر مزون";
  $$('[data-bind="ownerName"]').forEach((el) => (el.textContent = name));
  $$('[data-bind="ownerInitial"]').forEach((el) => (el.textContent = name[0] || "م"));
}

async function submitSettings(e) {
  e.preventDefault();
  const d = new FormData(e.target);
  const phoneRaw = String(d.get("phone") || "").trim();
  if (REMOTE) {
    await run(() => w("PUT", "/settings", {
      shop_name: String(d.get("shopName") || "").trim() || undefined,
      owner_name: String(d.get("ownerName") || "").trim(),
      phone: phoneRaw,
      address: String(d.get("address") || "").trim(),
      currency: String(d.get("currency") || "").trim() || undefined,
    }, { title: "تنظیمات مزون", detail: "" }), "تنظیمات ذخیره شد.");
    return;
  }
  const prevSettings = state.settings;
  state.settings = {
    shopName: String(d.get("shopName") || "").trim() || SEED.settings.shopName,
    ownerName: String(d.get("ownerName") || "").trim() || SEED.settings.ownerName,
    phone: toFaDigits(phoneRaw),
    address: String(d.get("address") || "").trim(),
    currency: String(d.get("currency") || "").trim() || "تومان",
  };
  if (!(await persist())) { state.settings = prevSettings; return; }
  applyOwnerBinding();
  renderReports();
  toast("تنظیمات ذخیره شد.");
}

// همان داده‌ای که پشتیبان ساده می‌دهد، در هر دو حالت
async function backupPayload() {
  return REMOTE ? Api.exportJson() : state;
}

function downloadText(fileName, text) {
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// پشتیبان ساده (بدون تغییر در رفتار)
async function exportData() {
  let payload;
  try { payload = await backupPayload(); }
  catch (err) { toast(err.message || "دانلود پشتیبان انجام نشد"); return; }
  downloadText("dokhtyar-backup.json", JSON.stringify(payload, null, 2));
  noteBackupDone();
}

// زمان آخرین پشتیبان فقط در حالت محلی ثبت و یادآوری می‌شود
async function noteBackupDone() {
  if (REMOTE) return;
  await LocalStore.markBackupDone(); // نوشتن کلید یادآور از مسیر دروازه‌ی نوشتن است؛ یادآور پس از تأیید نوشتن بازسازی می‌شود
  renderBackupReminder();
}

function localDateIso(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// یادآور پشتیبان: تاریخ آخرین پشتیبان و هشدار بعد از آستانه (فقط حالت محلی)
function renderBackupReminder() {
  const el = $("#backupReminder");
  if (!el || REMOTE) return;
  const s = LocalStore.backupReminderState();
  let text;
  if (s.lastBackupAt === null) {
    text = "هنوز هیچ پشتیبانی از داده‌های این مرورگر گرفته نشده است. همین حالا یک پشتیبان JSON دانلود کنید.";
  } else {
    const when = faDate(localDateIso(s.lastBackupAt));
    text = s.daysSince === 0
      ? `آخرین پشتیبان: امروز (${when}).`
      : `آخرین پشتیبان: ${when} (${toFaDigits(String(s.daysSince))} روز پیش).`;
    if (s.due) text += ` بیش از ${toFaDigits(String(s.thresholdDays))} روز گذشته است؛ یک پشتیبان تازه بگیرید.`;
  }
  el.textContent = text;
  el.hidden = false;
}

function setBackupMsg(text, isError) {
  const el = $("#backupMsg");
  el.textContent = text;
  el.dataset.state = isError ? "error" : "ok";
}

function backupErrorText(err) {
  if (window.BackupCrypto && err instanceof BackupCrypto.BackupError) return err.message;
  return "عملیات انجام نشد؛ هیچ داده‌ای تغییر نکرد.";
}

// پشتیبان رمزشده (اختیاری). گذرواژه فقط در حافظه‌ی همین صفحه است و ذخیره یا ارسال نمی‌شود.
async function exportEncryptedData() {
  const pw = $("#backupPassword").value;
  const pw2 = $("#backupPassword2").value;
  if (pw !== pw2) return setBackupMsg("گذرواژه و تکرار آن یکی نیستند.", true);
  setBackupMsg("در حال رمزنگاری…", false);
  try {
    const payload = await backupPayload();
    const text = await BackupCrypto.encryptBackup(JSON.stringify(payload, null, 2), pw);
    downloadText("dokhtyar-backup-encrypted.json", text);
    noteBackupDone();
    $("#backupPassword").value = "";
    $("#backupPassword2").value = "";
    setBackupMsg("فایل رمزشده دانلود شد. گذرواژه را جای امنی نگه دارید؛ بدون آن این فایل قابل بازیابی نیست.", false);
  } catch (err) {
    setBackupMsg(backupErrorText(err), true);
  }
}

// آخرین فایلی که با موفقیت بررسی شده؛ بازگردانی فقط همین محتوای بررسی‌شده را استفاده می‌کند (دوباره خوانده نمی‌شود)
let verifiedBackup = null;

let restoreRenderSeq = 0; // هر درخواست نمایش شماره می‌گیرد تا پاسخ دیرِ قدیمی، وضعیت تازه را پس نزند

async function renderRestoreControls() {
  const seq = ++restoreRenderSeq;
  const btn = $("#backupRestoreBtn");
  const note = $("#backupRestoreNote");
  const wanted = REMOTE ? "server" : "local";
  const usable = Boolean(verifiedBackup) && verifiedBackup.kind === wanted;
  const blocked = usable && !REMOTE ? await LocalStore.restoreGate() : null;
  if (seq !== restoreRenderSeq) return;
  btn.hidden = !usable;
  btn.disabled = Boolean(blocked);
  btn.textContent = REMOTE ? "بازگردانی روی سرور…" : "بازگردانی از این فایل…";
  note.textContent = blocked || "";
  note.hidden = !blocked;
}

// بررسی فایل پشتیبان (ساده یا رمزشده). فقط می‌خواند؛ هیچ‌چیز در داده‌ی برنامه نوشته یا جایگزین نمی‌شود.
async function checkBackupFile() {
  const input = $("#backupCheckFile");
  const file = input.files && input.files[0];
  verifiedBackup = null;
  renderRestoreControls();
  if (!file) return setBackupMsg("ابتدا فایل پشتیبان را انتخاب کنید.", true);
  if (file.size > 50 * 1024 * 1024) return setBackupMsg("فایل بیش از حد بزرگ است.", true);
  setBackupMsg("در حال بررسی…", false);
  try {
    const text = await file.text();
    let r;
    try {
      r = { ...(await BackupCrypto.decryptBackup(text, $("#backupCheckPassword").value)), encrypted: true };
    } catch (err) {
      if (err.code !== "not_encrypted") throw err;
      r = { ...BackupCrypto.parseBackup(text), encrypted: false };
    }
    const c = r.counts;
    // فایل محلی پیش از نمایش «معتبر است» با همان بررسی بازگردانی سنجیده می‌شود (نام تکراری، سفارش بی‌مشتری و…)
    if (!REMOTE && r.kind !== "server") {
      const pre = CustomerLink.prepareRestore(r.data, () => Sync.uuid());
      if (!pre.ok) {
        verifiedBackup = null;
        renderRestoreControls();
        return setBackupMsg(`این فایل بازگردانی نمی‌شود؛ هیچ داده‌ای تغییر نکرد. دلیل: ${pre.reasons.join("؛")}. ادغام خودکار انجام نمی‌شود.`, true);
      }
    }
    const kindText = REMOTE
      ? (r.kind === "server"
        ? "این فایل از پشتیبان همین سرور است و می‌توانید از آن بازگردانی کنید. پیش از بازگردانی، داده‌ی فعلی سرور در نسخه‌ی محافظت‌شده ذخیره می‌شود."
        : "این فایل حالت محلی است و در حالت سرور بازگردانی نمی‌شود.")
      : (r.kind === "server"
        ? "این فایل پشتیبان حالت سرور است و در حالت محلی بازگردانی نمی‌شود."
        : "می‌توانید از همین فایل بازگردانی کنید.");
    setBackupMsg(
      `فایل ${r.encrypted ? "رمزشده" : "ساده"} معتبر است: ${c.customers} مشتری، ${c.orders} سفارش، ${c.staff} همکار، ${c.transactions} تراکنش. ` +
      `هیچ داده‌ای تغییر نکرد. ${kindText}`,
      false,
    );
    verifiedBackup = { kind: r.kind, data: r.data, counts: c };
    renderRestoreControls();
  } catch (err) {
    setBackupMsg(backupErrorText(err), true);
  }
}

// بازگردانی از فایلی که همین حالا بررسی شده. داده‌ی فعلی پیش از آن در پشتیبان محافظت‌شده می‌ماند.
async function restoreVerifiedBackup() {
  if (REMOTE) return restoreOnServer();
  if (!verifiedBackup || verifiedBackup.kind !== "local") return;
  const blocked = await LocalStore.restoreGate();
  if (blocked) return setBackupMsg(blocked, true);
  const c = verifiedBackup.counts;
  if (!confirm(`داده‌ی فعلی با این فایل جایگزین می‌شود (مشتری ${c.customers}، سفارش ${c.orders}). داده‌ی فعلی در پشتیبان محافظت‌شده نگه داشته می‌شود و هیچ‌چیز حذف نمی‌شود. ادامه می‌دهید؟`)) return;
  if (prompt("برای تأیید، کلمه‌ی «بازگردانی» را بنویسید:") !== "بازگردانی") return setBackupMsg("بازگردانی انجام نشد؛ چیزی تغییر نکرد.", true);
  try {
    const prep = CustomerLink.prepareRestore(verifiedBackup.data, () => Sync.uuid());
    if (!prep.ok) return setBackupMsg("این فایل با مدل مشتری‌ها سازگار نیست و بازگردانی انجام نشد؛ چیزی تغییر نکرد: " + prep.reasons.join("؛"), true);
    await LocalStore.restoreBackup(prep.data);
    verifiedBackup = null;
    renderRestoreControls();
    await ensureCustomerIds({ explicit: true });
    renderAll();
    renderRecovery();
    setBackupMsg("داده از فایل بازگردانی شد. داده‌ی قبلی در پشتیبان محافظت‌شده است.", false);
  } catch (err) {
    setBackupMsg(backupErrorText(err), true);
    renderRestoreControls();
  }
}

// بازگردانی کامل روی سرور: پشتیبان سرور کامل اعتبارسنجی می‌شود و سرور پیش از جایگزینی نسخه می‌گیرد.
// اگر تغییری در صف آفلاین مانده باشد بازگردانی انجام نمی‌شود، چون با داده‌ی جدید ناسازگار می‌شود.
async function restoreOnServer() {
  if (!verifiedBackup || verifiedBackup.kind !== "server") return;
  if ((await Sync.pendingCount()) > 0) {
    return setBackupMsg("ابتدا تغییرهای همگام‌نشده را ارسال کنید؛ در غیر این صورت با بازگردانی از بین می‌روند. چیزی تغییر نکرد.", true);
  }
  const c = verifiedBackup.counts;
  if (!confirm(`همه‌ی داده‌ی این مزون روی سرور با این فایل جایگزین می‌شود (مشتری ${c.customers}، سفارش ${c.orders}، همکار ${c.staff}، تراکنش ${c.transactions}). داده‌ی فعلی پیش از آن روی سرور ذخیره می‌شود. ادامه می‌دهید؟`)) return;
  if (prompt("برای تأیید، کلمه‌ی «بازگردانی» را بنویسید:") !== "بازگردانی") return setBackupMsg("بازگردانی انجام نشد؛ چیزی تغییر نکرد.", true);
  setBackupMsg("در حال بازگردانی روی سرور…", false);
  try {
    const result = await Api.replaceFromBackup(verifiedBackup.data);
    verifiedBackup = null;
    renderRestoreControls();
    await loadRemote();
    renderAll();
    setBackupMsg(`داده از فایل بازگردانی شد. نسخه‌ی پیش از بازگردانی روی سرور ذخیره شد (شناسه: ${result.snapshot_id}).`, false);
  } catch (err) {
    setBackupMsg(err.status === 401 ? "نشست شما پایان یافته است؛ دوباره وارد شوید. چیزی تغییر نکرد." : (err.message || backupErrorText(err)), true);
    renderRestoreControls();
  }
}

// آخرین نسخه‌ی پیش از بازگردانی را به همان شکل پشتیبان دانلود می‌کند
async function downloadLatestSnapshot() {
  try {
    const { items } = await Api.snapshots();
    if (!items.length) return setBackupMsg("هنوز نسخه‌ای پیش از بازگردانی ذخیره نشده است.", true);
    const payload = await Api.snapshot(items[0].id);
    downloadText(`dokhtyar-snapshot-${String(items[0].created_at).slice(0, 10)}.json`, JSON.stringify(payload, null, 2));
    setBackupMsg("نسخه‌ی پیش از آخرین بازگردانی دانلود شد.", false);
  } catch (err) {
    setBackupMsg(err.message || backupErrorText(err), true);
  }
}

// بازگردانی داده‌های نمونه از همان مسیر ایمن بازگردانی فایل: داده‌ی فعلی پیش از آن در پشتیبان محافظت‌شده می‌ماند
async function resetData() {
  if (REMOTE) return;
  const blocked = await LocalStore.restoreGate();
  if (blocked) return toast(blocked);
  if (!confirm("داده‌ها به حالت نمونه برمی‌گردند. داده‌ی فعلی در پشتیبان محافظت‌شده نگه داشته می‌شود و حذف نمی‌شود. ادامه می‌دهید؟")) return;
  try {
    await LocalStore.restoreBackup(cloneSeed());
    renderAll();
    toast("داده‌ها به حالت نمونه برگشتند. داده‌ی قبلی در پشتیبان محافظت‌شده است.");
  } catch (err) {
    toast(err.message || "بازگردانی داده‌ی نمونه انجام نشد؛ چیزی تغییر نکرد.");
  }
}

/* ---------- مودال‌ها ---------- */

const MODALS = { order: "orderForm", payment: "paymentForm", void: "voidForm", customer: "customerForm", rename: "renameCustomerForm", measures: "customerMeasuresForm", staff: "staffForm", tx: "txForm", wage: "wagePayForm", assign: "assignForm" };

function openModal(which) {
  $("#modalBackdrop").classList.add("open");
  Object.entries(MODALS).forEach(([k, id]) => $("#" + id).classList.toggle("show", k === which));
  if (which === "order") { refreshCustomerOptions(); syncOrderTypeHint(); }
  if (which === "tx") syncTxCategories();
  $("#" + MODALS[which] + " input, #" + MODALS[which] + " select")?.focus();
}

function closeModal() {
  clearOrderPhotoDrafts();
  clearOrderFieldErrors();
  clearPayErrors();
  clearVoidErrors();
  setOrderFormMode(null);
  paymentOrderUid = null;
  voidOrderUid = null;
  voidPaymentId = null;
  staffEditId = null;
  renameCustomerId = null;
  measuresCustomerId = null;
  wageStaffId = null;
  assignOrderUid = null;
  assignEditStaffId = null;
  $("#modalBackdrop").classList.remove("open");
  $$(".modal").forEach((m) => {
    m.classList.remove("show");
    m.reset();
  });
}

/* ---------- ثبت داده‌ی جدید ---------- */

// تاریخ شمسی فرم → ISO؛ خالی = null؛ نامعتبر = undefined
function formDateToIso(value) {
  const v = String(value || "").trim();
  if (!v) return null;
  const iso = Jalali.jalaliStringToISO(v);
  return iso || undefined;
}

// مبلغ عدد صحیح و نامنفی است؛ خالی یعنی ۰. ورودی نامعتبر (متن، اعشار، منفی) null می‌دهد و هرگز بی‌صدا ۰ نمی‌شود.
function parseWholeAmount(raw) {
  const s = toEnDigits(String(raw ?? "")).replace(/[,٬\s]/g, "");
  if (s === "") return 0;
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

// خطای هر فیلد زیر خودش نشان داده می‌شود و فرم پر نگه داشته می‌شود تا اطلاعات گم نشود
function setOrderFieldError(name, message) {
  const form = $("#orderForm");
  const input = form.elements[name];
  const el = form.querySelector(`[data-err-for="${name}"]`);
  if (el) el.textContent = message || "";
  if (input) input.setAttribute("aria-invalid", message ? "true" : "false");
  return null;
}

function clearOrderFieldErrors() {
  $$("#orderForm [data-err-for]").forEach((el) => setOrderFieldError(el.dataset.errFor, ""));
}

function focusOrderField(name) {
  const input = $("#orderForm").elements[name];
  if (input) input.focus();
}

// توصیف فرم بر اساس نوع: متن نمونه‌ی شرح سفارش با نوع (دوخت یا تعمیر) هماهنگ می‌شود
function syncOrderTypeHint() {
  const type = $("#orderForm [name=type]").value;
  $("#orderForm [name=description]").placeholder = type === "repair" ? "مثلاً تعویض زیپ شلوار" : "مثلاً دوخت مانتو";
  syncOrderMeasureSection(type);
}

function orderByUid(uid) {
  return uid ? state.orders.find((o) => o.orderUid === uid) || null : null;
}

// اندازه‌ها فقط برای دوخت (حالت محلی) دیده می‌شوند. اگر سفارش تعمیری اندازه‌ی ذخیره‌شده دارد،
// آن‌ها حذف نمی‌شوند؛ فقط پنهان‌اند و یادداشتی نشان داده می‌شود
// بخش اندازه‌ها در فرم سفارش: کارت خلاصه که پنل ویرایشگر را باز و بسته می‌کند؛ حالت سرور همیشه باز است
let orderMeasuresOpen = false;

function orderMeasureCountRaw(raw) {
  return Object.values(raw.values).filter((v) => String(v || "").trim()).length
    + raw.custom.filter((c) => String(c.name || "").trim() || String(c.value || "").trim()).length;
}

function updateOrderMeasureSummary() {
  const count = orderMeasureCountRaw(readMeasureEditorRaw($("#orderMeasureInputs")));
  $("#orderMeasureSummary").textContent = count ? `${toFaDigits(String(count))} اندازه ثبت شده` : "اندازه‌ای ثبت نشده";
}

function renderOrderMeasurePanel() {
  const sewing = !$("#orderMeasureInputs").hidden;
  const open = sewing && (REMOTE || orderMeasuresOpen);
  $("#orderMeasurePanel").hidden = !open;
  const btn = $("#orderMeasureOpen");
  btn.setAttribute("aria-expanded", String(open));
  btn.querySelector(".measure-card-chev").textContent = open ? "⌄" : "‹";
  updateOrderMeasureSummary();
}

function toggleOrderMeasurePanel() {
  orderMeasuresOpen = !orderMeasuresOpen;
  renderOrderMeasurePanel();
}

function syncOrderMeasureSection(type) {
  const stored = orderByUid(orderFormEditUid);
  const keepsStored = type !== "sewing" && OrderMeasures.hasData(stored);
  // در حالت سرور اندازه برای هر نوع سفارش (دوخت و تعمیر) ثبت می‌شود
  $("#orderMeasureField").hidden = !(REMOTE || type === "sewing" || keepsStored);
  $("#orderMeasureInputs").hidden = !(REMOTE || type === "sewing");
  $("#orderMeasureOpen").hidden = REMOTE || type !== "sewing";
  renderOrderMeasurePanel();
  const note = $("#orderMeasureNote");
  note.hidden = REMOTE || !keepsStored;
  note.textContent = keepsStored
    ? "این سفارش تعمیری است؛ اندازه‌های ثبت‌شده‌ی آن حفظ می‌شوند و در تعمیر نمایش داده نمی‌شوند. اگر دوباره دوخت شود، همان اندازه‌ها برمی‌گردند."
    : "";
}

/* ---------- ویرایشگر اندازه‌ها (فرم سفارش و پروفایل مشتری) ---------- */

// شکل خام فرم: همه‌ی مقدارها رشته‌اند تا ورودی کاربر دست‌نخورده بماند
function emptyMeasureRaw() { return { values: {}, notes: {}, custom: [] }; }

// از داده‌ی ذخیره‌شده (مشتری یا سفارش) به شکل خام فرم
function measureRawFrom(src, { copyIds = false } = {}) {
  const raw = emptyMeasureRaw();
  OrderMeasures.FIELDS.forEach((f) => {
    const v = src && src.measures ? src.measures[f.key] : undefined;
    if (typeof v === "number") raw.values[f.key] = toFaDigits(String(v));
    const n = src && src.measureNotes ? src.measureNotes[f.key] : undefined;
    if (typeof n === "string" && n) raw.notes[f.key] = n;
  });
  (Array.isArray(src && src.customMeasures) ? src.customMeasures : []).forEach((c) => {
    raw.custom.push({
      id: copyIds || !c.id ? Sync.uuid() : c.id,
      name: c.name || "",
      value: typeof c.value === "number" ? toFaDigits(String(c.value)) : "",
      unit: c.unit || OrderMeasures.DEFAULT_UNIT,
      note: c.note || "",
    });
  });
  return raw;
}

function isEmptyMeasureRaw(raw) {
  return raw.custom.length === 0
    && Object.values(raw.values).every((v) => !String(v || "").trim())
    && Object.values(raw.notes).every((v) => !String(v || "").trim());
}

function measureEditorHtml(raw) {
  const std = OrderMeasures.FIELDS.map((f) => `
    <div class="m-row">
      <label>${esc(f.label)}<input name="${f.input}" type="text" inputmode="decimal" placeholder="سانتی‌متر" value="${esc(raw.values[f.key] || "")}"></label>
      <input type="hidden" name="n_${f.key}" value="${esc(raw.notes[f.key] || "")}">
      <small class="field-err" data-err-for="${f.input}" role="alert"></small>
    </div>`).join("");
  const custom = raw.custom.map((c) => {
    const id = esc(c.id);
    return `
    <div class="m-row m-custom" data-custom="${id}">
      <label>نام اندازه<input name="cn_${id}" type="text" maxlength="${OrderMeasures.NAME_MAX}" placeholder="مثلاً قد فاق" value="${esc(c.name)}"></label>
      <label>مقدار<input name="cv_${id}" type="text" inputmode="decimal" placeholder="سانتی‌متر" value="${esc(c.value)}"></label>
      <input type="hidden" name="cu_${id}" value="${esc(c.unit || OrderMeasures.DEFAULT_UNIT)}">
      <input type="hidden" name="cnote_${id}" value="${esc(c.note)}">
      <small class="field-err" data-err-for="cn_${id}" role="alert"></small>
      <small class="field-err" data-err-for="cv_${id}" role="alert"></small>
      <button class="chip m-wide" type="button" data-m-remove="${id}">حذف این اندازه</button>
    </div>`;
  }).join("");
  return `<div class="m-std">${std}</div>
    <div class="m-custom-list">${custom}</div>
    <p><button class="chip" type="button" data-m-add>＋ افزودن اندازه جدید</button></p>`;
}

// نمایش ویرایشگر اندازه‌ها؛ همان فرم در حالت محلی و سرور
function renderMeasureEditor(container, raw) {
  container.innerHTML = measureEditorHtml(raw);
}

function readMeasureEditorRaw(container) {
  const get = (n) => { const el = container.querySelector(`[name="${n}"]`); return el ? el.value : ""; };
  const raw = emptyMeasureRaw();
  OrderMeasures.FIELDS.forEach((f) => {
    raw.values[f.key] = get(f.input);
    raw.notes[f.key] = get("n_" + f.key);
  });
  container.querySelectorAll("[data-custom]").forEach((row) => {
    const id = row.dataset.custom;
    raw.custom.push({ id, name: get("cn_" + id), value: get("cv_" + id), unit: get("cu_" + id) || OrderMeasures.DEFAULT_UNIT, note: get("cnote_" + id) });
  });
  return raw;
}

// اعتبارسنجی کل ویرایشگر. خروجی: errors (کلید = نام فیلد) و saved (فقط بخش‌های لازم)
function validateMeasureRaw(raw) {
  const errors = {};
  const measures = {};
  const notes = {};
  OrderMeasures.FIELDS.forEach((f) => {
    const r = OrderMeasures.parseMeasure(raw.values[f.key]);
    if (r.error) errors[f.input] = r.error;
    else if (r.value !== null) measures[f.key] = r.value;
    const n = OrderMeasures.parseNote(raw.notes[f.key]);
    if (n.error) errors["n_" + f.key] = n.error;
    else if (n.value) notes[f.key] = n.value;
  });
  const customMeasures = [];
  const seen = new Set();
  const fieldOf = { name: "cn_", value: "cv_", unit: "cu_", note: "cnote_" };
  raw.custom.forEach((c) => {
    const r = OrderMeasures.validateCustom(c);
    if (r.empty) return;
    if (r.errors) {
      Object.entries(r.errors).forEach(([k, msg]) => { errors[fieldOf[k] + c.id] = msg; });
      return;
    }
    const k = CustomerMatch.key(r.item.name);
    if (seen.has(k)) { errors["cn_" + c.id] = "اندازه‌ی سفارشی با این نام تکراری است."; return; }
    seen.add(k);
    customMeasures.push({ id: c.id, ...r.item });
  });
  const saved = {};
  if (Object.keys(measures).length) saved.measures = measures;
  if (Object.keys(notes).length) saved.measureNotes = notes;
  if (customMeasures.length) saved.customMeasures = customMeasures;
  return { errors, saved };
}

// بخش‌های اندازه‌ی یک سفارش یا مشتری را از روی خروجی اعتبارسنجی جایگزین یا پاک می‌کند
function applyMeasureSaved(target, saved) {
  ["measures", "measureNotes", "customMeasures"].forEach((k) => {
    if (saved[k] !== undefined) target[k] = saved[k];
    else delete target[k];
  });
}

// فهرست نمایشی اندازه‌ها برای کارت سفارش و پنل مشتری
function measuresDlHtml(src, emptyText) {
  const rows = OrderMeasures.presentAll(src);
  if (!rows.length) return `<p class="od-muted">${esc(emptyText)}</p>`;
  return `<dl class="od-measures">${rows.map((r) => `<div><dt>${esc(r.label)}</dt><dd>${r.value === null ? "—" : toFaDigits(String(r.value))}${r.custom ? " " + esc(r.unitLabel) : ""}</dd></div>`).join("")}</dl>`;
}

// کلیک‌های افزودن و حذف اندازه‌ی سفارشی؛ مقدارهای واردشده حفظ می‌شوند
function onMeasureEditorClick(e) {
  const container = e.currentTarget;
  const add = e.target.closest("[data-m-add]");
  const rm = e.target.closest("[data-m-remove]");
  if (!add && !rm) return;
  const raw = readMeasureEditorRaw(container);
  if (add) raw.custom.push({ id: Sync.uuid(), name: "", value: "", unit: OrderMeasures.DEFAULT_UNIT, note: "" });
  if (rm) raw.custom = raw.custom.filter((c) => c.id !== rm.dataset.mRemove);
  renderMeasureEditor(container, raw);
  if (container.id === "orderMeasureInputs") updateOrderMeasureSummary();
}

// فرم سفارش جدید از صفر: نام، اندازه‌ها و پیشنهاد مشتری پاک می‌شوند
function resetOrderFormForNew() {
  $("#orderForm").reset();
  clearOrderFieldErrors();
  $("#orderCustomerInfo").hidden = true;
  pickedCustomerId = null;
  orderMeasuresOpen = false;
  renderMeasureEditor($("#orderMeasureInputs"), emptyMeasureRaw());
  syncRemoteCustomerPhone();
}

/* ---------- انتخاب مشتری موجود در فرم سفارش (حالت محلی) ---------- */

let pickedCustomerId = null; // برای اینکه اندازه‌های پروفایل فقط وقتی انتخاب عوض می‌شود پر شوند

// پیشنهاد نام مشتری‌های زنده در فهرست فرم سفارش
function refreshCustomerOptions() {
  pickedCustomerId = null;
  const dl = $("#orderCustomerOptions");
  if (!dl) return;
  if (REMOTE) { dl.innerHTML = ""; return; }
  dl.innerHTML = liveCustomers().map((c) => `<option value="${esc(c.name)}"></option>`).join("");
}

// هر وقت نام وارد‌شده با یک مشتری زنده یکی باشد، او انتخاب می‌شود (با تطبیق ی/ي، ک/ك و فاصله)
// حالت سرور: شماره‌ی مشتری موجود از پروفایلش پر می‌شود و قابل ویرایش است؛ تغییر هنگام ثبت ذخیره می‌شود
function syncRemoteCustomerPhone() {
  const form = $("#orderForm");
  const field = $("#orderCustomerPhoneField");
  if (!field) return;
  field.hidden = !REMOTE;
  if (!REMOTE) return;
  const typed = String(form.elements.customer.value || "").trim();
  const found = typed ? state.customers.find((c) => c.name === typed) : null;
  if (found) form.elements.customerPhone.value = found.phone || "";
}

function syncCustomerPick() {
  if (REMOTE) {
    syncRemoteCustomerPhone();
    // در حالت سرور: اگر نام یک مشتری موجود باشد، اندازه‌های پروفایلش در فرم سفارش جدید پر می‌شود
    const typedName = $("#orderForm").elements.customer.value;
    const found = orderFormEditUid ? null : state.customers.find((c) => !c.deletedAt && c.name === typedName);
    if (found && pickedCustomerId !== found.uuid) {
      pickedCustomerId = found.uuid;
      applyProfileToOrderForm(found);
    }
    if (!found) pickedCustomerId = null;
    return;
  }
  const form = $("#orderForm");
  const info = $("#orderCustomerInfo");
  const typed = form.elements.customer.value;
  const hits = CustomerMatch.liveByName(state.customers, typed);
  if (hits.length > 1) {
    form.elements.customerId.value = "";
    info.textContent = "چند مشتری با این نام وجود دارد؛ پیش از ثبت سفارش آن‌ها را بررسی کنید.";
    info.hidden = false;
    pickedCustomerId = null;
    return;
  }
  const c = hits[0] || null;
  form.elements.customerId.value = c ? c.id : "";
  if (!c) {
    info.hidden = true;
    info.textContent = "";
    pickedCustomerId = null;
    return;
  }
  const count = state.orders.filter((o) => !o.deletedAt && o.customerId === c.id).length;
  let text = `مشتری موجود: ${c.name}`;
  if (c.phone) text += ` · ☎ ${toFaDigits(c.phone)}`;
  text += ` · ${toFaDigits(String(count))} سفارش قبلی`;
  if (pickedCustomerId !== c.id) {
    pickedCustomerId = c.id;
    if (applyProfileToOrderForm(c)) text += ". اندازه‌ها از پروفایل او پر شد؛ می‌توانید تغییر دهید. پروفایل خودش تغییر نمی‌کند.";
  }
  info.textContent = text;
  info.hidden = false;
}

// پر کردن اندازه‌های فرم سفارش جدید از پروفایل مشتری؛ فقط وقتی فیلدها خالی‌اند و نوع دوخت است
function applyProfileToOrderForm(c) {
  if (orderFormEditUid || !OrderMeasures.hasData(c)) return false;
  const f = $("#orderForm");
  if (!REMOTE && f.elements.type.value !== "sewing") return false;
  const container = $("#orderMeasureInputs");
  if (!isEmptyMeasureRaw(readMeasureEditorRaw(container))) return false;
  renderMeasureEditor(container, measureRawFrom(c, { copyIds: true }));
  updateOrderMeasureSummary();
  return true;
}

// حالت فرم: ثبت جدید (null) یا ویرایش یک سفارش محلی. وضعیت و عکس‌ها در ویرایش دیده نمی‌شوند
function setOrderFormMode(order) {
  const editing = Boolean(order);
  orderFormEditUid = editing ? (REMOTE ? order.uuid : order.orderUid) : null;
  // در حالت سرور تغییر مشتری یک سفارش موجود پشتیبانی نمی‌شود؛ نام فقط نمایش داده می‌شود
  $("#orderForm").elements.customer.readOnly = editing && REMOTE;
  syncRemoteCustomerPhone();
  $("#orderFormTitle").textContent = editing ? `ویرایش سفارش ${order.id}` : "ثبت سفارش جدید";
  $("#orderSubmitBtn").textContent = editing ? "ذخیره تغییرات" : "ثبت سفارش";
  $("#orderStatusField").hidden = editing;
  $("#orderPhotoField").hidden = editing || !orderPhotosEnabled();
  $("#orderDepositField").hidden = editing; // بیعانه فقط هنگام ثبت جدید؛ بعدش از «ثبت پرداخت» ثبت می‌شود
}

// پر کردن فرم با داده‌ی سفارش موجود؛ همان فرم ثبت استفاده می‌شود
const PENDING_ORDER_MSG = "این سفارش هنوز همگام نشده است؛ پس از اتصال به اینترنت ویرایش و پرداخت فعال می‌شود.";

function openOrderEdit(o) {
  if (!o) return;
  if (o.pending) { toast(PENDING_ORDER_MSG); return; }
  if (isOrderLocked(o)) { toast("مشتری این سفارش حذف شده است؛ ابتدا او را بازگردانید."); return; }
  if (!REMOTE && migrationBlocked()) return refuseMigration();
  const f = $("#orderForm");
  f.reset();
  setOrderFormMode(o);
  f.elements.customer.value = o.customer || "";
  f.elements.type.value = o.type === "repair" ? "repair" : "sewing";
  f.elements.description.value = o.desc || "";
  f.elements.due.value = o.due && o.due !== "تعیین نشده" ? o.due : "";
  f.elements.price.value = o.price ?? "";
  if (REMOTE) f.elements.status.value = o.status; // در ویرایش دیده نمی‌شود؛ فقط برای سازگاری با فرم
  renderMeasureEditor($("#orderMeasureInputs"), measureRawFrom(o));
  orderMeasuresOpen = false;
  openModal("order");
}

let orderFormBusy = false; // جلوگیری از ثبت دوباره‌ی همان سفارش با دوبار کلیک

async function submitOrder(e) {
  e.preventDefault();
  if (orderFormBusy) return;
  orderFormBusy = true;
  const btn = $("#orderForm button[type=submit]");
  btn.disabled = true;
  try {
    await saveOrderForm(e);
  } finally {
    orderFormBusy = false;
    btn.disabled = false;
  }
}

async function saveOrderForm(e) {
  clearOrderFieldErrors();
  const d = new FormData(e.target);
  const customerName = String(d.get("customer")).trim();
  const description = String(d.get("description")).trim();
  const type = d.get("type");
  const status = d.get("status");
  // همه‌ی خطاهای فرم یک‌جا نشان داده می‌شوند؛ اولین فیلد خطادار فوکوس می‌گیرد
  const errors = {};
  if (!customerName) errors.customer = "نام مشتری را وارد کنید.";
  // شماره‌ی مشتری (حالت سرور): اگر با شماره‌ی پروفایل فرق داشته باشد، هنگام ثبت روی پروفایل ذخیره می‌شود
  let customerPhone = null;
  if (REMOTE) {
    const ph = StaffWages.parsePhone(d.get("customerPhone"));
    if (ph.error) errors.customerPhone = ph.error;
    else customerPhone = ph.value || null;
  }
  if (!description) errors.description = "شرح سفارش را وارد کنید.";
  const price = parseWholeAmount(d.get("price"));
  if (price === null) errors.price = "قیمت باید عدد صحیح و بدون اعشار باشد.";
  const dueRaw = String(d.get("due") || "").trim();
  let dueIso = null; // تاریخ میلادی ISO؛ خالی یعنی «تعیین نشده» (فقط حالت محلی)
  if (REMOTE) {
    dueIso = formDateToIso(d.get("due"));
    if (dueIso === undefined) errors.due = "تاریخ تحویل باید به شکل ۱۴۰۵/۰۹/۲۰ باشد.";
  } else if (dueRaw) {
    dueIso = Jalali.jalaliStringToISO(dueRaw);
    if (!dueIso) errors.due = "تاریخ تحویل باید معتبر و به شکل ۱۴۰۵/۰۹/۲۰ باشد.";
  }
  let deposit = 0;
  if (!orderFormEditUid) {
    const dep = OrderPayments.parseDeposit(d.get("deposit"));
    if (dep.error) errors.deposit = dep.error;
    else {
      deposit = dep.value;
      if (price !== null && deposit > price) errors.deposit = "بیعانه نمی‌تواند از مبلغ کل بیشتر باشد.";
    }
  }
  let measureData = { errors: {}, saved: {} };
  if (type === "sewing" || REMOTE) {
    measureData = validateMeasureRaw(readMeasureEditorRaw($("#orderMeasureInputs")));
    Object.assign(errors, measureData.errors);
  }
  const errorNames = Object.keys(errors);
  if (errorNames.length) {
    errorNames.forEach((name) => setOrderFieldError(name, errors[name]));
    focusOrderField(errorNames[0]);
    return;
  }
  if (!REMOTE && migrationBlocked()) return refuseMigration();

  if (REMOTE && orderFormEditUid) return saveRemoteOrderEdit({ description, type, price, dueIso, saved: measureData.saved, customerPhone });

  if (REMOTE) {
    if (orderPhotoBusy > 0) { toast("پردازش عکس‌ها هنوز تمام نشده است."); return; }
    const photos = orderPhotoDrafts.map((d) => bytesToBase64(d.bytes));
    const ok = await run(async () => {
      const found = state.customers.find((c) => c.name === customerName);
      let queued = false;
      let customerId = found ? found.uuid : null;
      if (!customerId) {
        customerId = Sync.uuid();
        queued = (await w("POST", "/customers", { id: customerId, name: customerName, ...(customerPhone ? { phone: customerPhone } : {}) }, { title: `مشتری: ${customerName}`, detail: customerPhone || "" })) || queued;
      } else if (customerPhone && customerPhone !== toEnDigits(found.phone || "")) {
        queued = (await w("PATCH", `/customers/${customerId}`, { phone: customerPhone, version: found.version }, { title: `مشتری: ${customerName}`, detail: customerPhone })) || queued;
      }
      const orderId = Sync.uuid();
      queued = (await w("POST", "/orders", {
        id: orderId, customer_id: customerId, type, description, price, due_on: dueIso, status,
        ...remoteMeasureBody(measureData.saved),
      }, { title: `سفارش: ${customerName}`, detail: description || type })) || queued;
      if (deposit > 0) {
        queued = (await w("POST", `/orders/${orderId}/payments`, { amount: deposit, note: "بیعانه" }, { title: `بیعانه: ${customerName}`, detail: String(deposit) })) || queued;
      }
      for (const data of photos) {
        queued = (await w("POST", `/orders/${orderId}/photos`, { data }, { title: `عکس: ${customerName}`, detail: "" })) || queued;
      }
      return queued;
    }, "سفارش جدید با موفقیت ثبت شد.");
    if (ok) { closeModal(); go("orders"); }
    return;
  }

  if (orderFormEditUid) return saveOrderEdit({ customerName, description, type, price, dueIso, measureSaved: measureData.saved });

  // تاریخ تحویل محلی باید تاریخ شمسی معتبر باشد؛ خالی یعنی «تعیین نشده»
  const dueText = dueIso ? toFaDigits(Jalali.isoToJalaliString(dueIso)) : "تعیین نشده";

  // نام فقط برای یافتن مشتری در لحظه‌ی ثبت است؛ سفارش به شناسه‌ی او وصل می‌شود
  const link = CustomerLink.resolveCustomerForOrder(state, customerName, () => Sync.uuid());
  if (link.error) { setOrderFieldError("customer", link.error); focusOrderField("customer"); return; }
  let orderUid;
  try { orderUid = newOrderUid(); } catch (err) { toast(err.message); return; }
  const order = {
    orderUid,
    id: nextOrderId(),
    customerId: link.customer.id,
    customer: link.customer.name,
    type,
    desc: description,
    created: todayJalaliText(),
    due: dueText,
    status,
    price,
    history: [OrderHistory.createdEntry(new Date().toISOString())],
  };
  if (type === "sewing") applyMeasureSaved(order, measureData.saved);
  if (deposit > 0) order.payments = [OrderPayments.makePayment(order, { amount: deposit, date: todayJalaliText(), note: "بیعانه" })];
  // بدون عکس و بدون بخش عکس (اسکریپت‌ها نیامده‌اند): رفتار قبلی؛ در غیر این صورت بررسی عکس باقی‌مانده هم انجام می‌شود
  if (orderPhotoDrafts.length === 0 && !orderPhotosEnabled()) {
    state.orders.unshift(order);
    if (!(await persist())) { state.orders = state.orders.filter((x) => x !== order); return; }
    closeModal();
    go("orders");
    renderDashboard();
    toast("سفارش جدید با موفقیت ثبت شد.");
    return;
  }
  return submitOrderWithPhotos(order);
}

// ویرایش سفارش محلی: id و orderUid ثابت‌اند؛ وضعیت، عکس‌ها و تاریخ ثبت دست‌نخورده می‌مانند.
// اگر ذخیره ناموفق باشد، سفارش و مشتری تازه‌ساخته‌شده به حالت قبل برمی‌گردند و فرم باز می‌ماند.
async function saveOrderEdit({ customerName, description, type, price, dueIso, measureSaved }) {
  const order = orderByUid(orderFormEditUid);
  if (!order || order.deletedAt) {
    toast("این سفارش پیدا نشد یا حذف شده است.");
    closeModal();
    return;
  }
  if (isOrderLocked(order)) { toast("مشتری این سفارش حذف شده است؛ ابتدا او را بازگردانید."); return; }
  const priceCheck = OrderPayments.checkPrice(order, price);
  if (priceCheck.error) { setOrderFieldError("price", priceCheck.error); focusOrderField("price"); return; }

  const customersBefore = state.customers.slice(); // resolver ممکن است مشتری تازه اضافه کند
  const link = CustomerLink.resolveCustomerForOrder(state, customerName, () => Sync.uuid());
  if (link.error) {
    state.customers = customersBefore;
    setOrderFieldError("customer", link.error);
    focusOrderField("customer");
    return;
  }

  const before = JSON.parse(JSON.stringify(order));
  order.customerId = link.customer.id;
  order.customer = link.customer.name;
  order.type = type;
  order.desc = description;
  order.due = dueIso ? toFaDigits(Jalali.isoToJalaliString(dueIso)) : "تعیین نشده";
  order.price = price;
  if (type === "sewing") {
    // همه‌ی اندازه‌ها در فرم خالی شده‌اند؛ این نتیجه‌ی تصمیم صریح کاربر است
    applyMeasureSaved(order, measureSaved);
  } // تعمیر: اندازه‌های ذخیره‌شده دست‌نخورده می‌مانند
  // فقط مقدارهای واقعاً عوض‌شده ثبت می‌شوند؛ اگر ذخیره ناموفق باشد، فهرست قبلی با snapshot برمی‌گردد
  const changes = OrderHistory.diff(before, order, new Date().toISOString());
  if (changes.length) order.history = OrderHistory.append(before.history, changes);

  if (!(await persist())) {
    Object.keys(order).forEach((k) => { delete order[k]; });
    Object.assign(order, before);
    state.customers = customersBefore;
    return; // فرم با همه‌ی مقدارها باز می‌ماند
  }
  closeModal();
  renderOrders();
  renderCustomers();
  renderDashboard();
  renderOrderDetail();
  toast("تغییرات سفارش ذخیره شد.");
}

/* ---------- پرداخت‌های سفارش (حالت محلی) ---------- */
let paymentOrderUid = null;
let paymentBusy = false;

function setPayFieldError(name, message) {
  const form = $("#paymentForm");
  const el = form.querySelector(`[data-err-for="${name}"]`);
  if (el) el.textContent = message || "";
  const input = form.elements[name];
  if (input) input.setAttribute("aria-invalid", message ? "true" : "false");
}

function clearPayErrors() {
  $$("#paymentForm [data-err-for]").forEach((el) => setPayFieldError(el.dataset.errFor, ""));
}

function openPaymentForm(o) {
  if (!o) return;
  if (REMOTE) return openRemotePaymentForm(o);
  if (isOrderLocked(o)) { toast("مشتری این سفارش حذف شده است؛ ابتدا او را بازگردانید."); return; }
  if (migrationBlocked()) return refuseMigration();
  if (o.status === "cancelled") { toast("این سفارش لغو شده است؛ پرداخت جدید ثبت نمی‌شود."); return; }
  if (OrderPayments.balance(o) <= 0) { toast("این سفارش تسویه شده است؛ پرداخت دیگری لازم نیست."); return; }
  const f = $("#paymentForm");
  f.reset();
  clearPayErrors();
  paymentOrderUid = o.orderUid;
  $("#paymentTitle").textContent = `ثبت پرداخت برای سفارش ${o.id}`;
  $("#paymentBalance").textContent = `مانده‌ی حساب: ${formatMoney(OrderPayments.balance(o))} تومان`;
  f.elements.date.value = todayJalaliText();
  openModal("payment");
}

async function submitPayment(e) {
  e.preventDefault();
  if (paymentBusy) return;
  paymentBusy = true;
  const btn = $("#paymentSubmitBtn");
  btn.disabled = true;
  try {
    await savePayment(e);
  } finally {
    paymentBusy = false;
    btn.disabled = false;
  }
}

// ثبت پرداخت: فقط به همان سفارش اضافه می‌شود؛ اگر ذخیره ناموفق باشد، فهرست پرداخت‌ها به حالت قبل برمی‌گردد و فرم باز می‌ماند
async function savePayment(e) {
  clearPayErrors();
  if (REMOTE) return saveRemotePayment(e);
  const d = new FormData(e.target);
  const order = orderByUid(paymentOrderUid);
  if (!order || order.deletedAt) {
    toast("این سفارش پیدا نشد یا حذف شده است.");
    closeModal();
    return;
  }
  if (isOrderLocked(order)) { toast("مشتری این سفارش حذف شده است؛ ابتدا او را بازگردانید."); return; }
  if (migrationBlocked()) return refuseMigration();

  const errors = {};
  const amount = OrderPayments.parseAmount(d.get("amount"));
  if (amount.error) errors.amount = amount.error;
  else {
    const fits = OrderPayments.checkNewPayment(order, amount.value);
    if (fits.error) errors.amount = fits.error;
  }
  const dateRaw = String(d.get("date") || "").trim();
  let dateText = "";
  if (!dateRaw) errors.date = "تاریخ پرداخت را وارد کنید.";
  else {
    const iso = Jalali.jalaliStringToISO(dateRaw);
    if (!iso) errors.date = "تاریخ پرداخت باید معتبر و به شکل ۱۴۰۵/۰۹/۲۰ باشد.";
    else dateText = toFaDigits(Jalali.isoToJalaliString(iso));
  }
  const note = OrderPayments.parseNote(d.get("note"));
  if (note.error) errors.note = note.error;

  const names = Object.keys(errors);
  if (names.length) {
    names.forEach((n) => setPayFieldError(n, errors[n]));
    const input = $("#paymentForm").elements[names[0]];
    if (input) input.focus();
    return;
  }

  const hadField = Object.prototype.hasOwnProperty.call(order, "payments");
  const before = hadField ? order.payments.slice() : null;
  const payment = OrderPayments.makePayment(order, { amount: amount.value, date: dateText, note: note.value });
  order.payments = [...OrderPayments.payments(order), payment];
  if (!(await persist())) {
    if (hadField) order.payments = before;
    else delete order.payments;
    return; // فرم با همه‌ی مقدارها باز می‌ماند
  }
  closeModal();
  renderOrderDetail();
  renderOrders();
  renderDashboard();
  toast(`پرداخت ${formatMoney(amount.value)} تومان ثبت شد.`);
}

// یک ردیف سابقه‌ی پرداخت؛ پرداخت باطل‌شده با دلیلش دیده می‌شود و دکمه‌ی باطل کردن ندارد
function paymentRowHtml(p, locked) {
  const note = p.note ? " · " + esc(p.note) : "";
  if (OrderPayments.isVoided(p)) {
    return `<li class="voided"><div><b>${formatMoney(p.amount)} <i>تومان</i></b> <span class="pay-badge voided">باطل‌شده</span><small>${esc(p.date || "")}${note} · دلیل: ${esc(p.voidReason || "")} · باطل‌شده در ${esc(p.voidedAt)}</small></div></li>`;
  }
  const btn = locked ? "" : `<button class="chip" type="button" data-pay-void="${esc(p.id)}">باطل کردن</button>`;
  const printBtn = REMOTE ? "" : `<button class="chip" type="button" data-print-payment="${esc(p.id)}">چاپ رسید</button>`;
  return `<li><div><b>${formatMoney(p.amount)} <i>تومان</i></b><small>${esc(p.date || "")}${note}</small></div><div class="pay-actions">${printBtn}${btn}</div></li>`;
}

/* ---------- چاپ رسید سفارش و پرداخت (فقط حالت محلی) ---------- */

function receiptCardHtml() {
  return `<section class="panel od-card receipt-card">
        <h2 class="od-h">رسید</h2>
        <p class="od-muted">رسید سفارش شامل مشخصات، پرداخت‌ها و مانده‌ی حساب است.</p>
        <button class="secondary-btn" type="button" data-print-order>چاپ رسید سفارش</button>
      </section>`;
}

function receiptEnv() {
  return {
    money: formatMoney,
    digits: toFaDigits,
    esc,
    typeLabel: (t) => ORDER_TYPE[t] ?? "—",
    statusLabel: (s) => ORDER_STATUS[s] ?? "—",
  };
}

function receiptShop() {
  const s = state.settings || {};
  return { name: s.shopName || "دوخت‌یار", owner: s.ownerName || "", phone: s.phone || "", address: s.address || "", currency: s.currency || "تومان" };
}

// چاپ: محتوای رسید در #receiptArea گذاشته می‌شود و فقط همان در حالت چاپ دیده می‌شود
function printReceipt(html) {
  const area = $("#receiptArea");
  area.innerHTML = html;
  const clear = () => { area.innerHTML = ""; window.removeEventListener("afterprint", clear); };
  window.addEventListener("afterprint", clear);
  try {
    window.print();
  } catch (err) {
    clear();
    toast("چاپ در این مرورگر انجام نشد.");
  }
}

// جمع‌های رسید: محلی از حافظه، سرور از خود سفارش (همان عددهای کارت پرداخت)
function receiptTotals(o) {
  if (REMOTE) return { price: Number(o.price) || 0, paid: Number(o.paid) || 0, balance: Number(o.balance) || 0 };
  return { price: OrderPayments.price(o), paid: OrderPayments.paidTotal(o), balance: OrderPayments.balance(o) };
}

// پرداخت‌های سرور به شکل رسید؛ شماره‌ی پرداخت ترتیب ثبت روی همین سفارش است
async function remoteReceiptItems(o) {
  const res = await Api.orderPayments(o.uuid);
  return res.items.map((p, i) => ({
    id: p.id,
    number: i + 1,
    date: p.paid_on ? toFaDigits(Jalali.isoToJalaliString(p.paid_on)) : "",
    amount: Number(p.amount) || 0,
    note: p.note || "",
    voided: Boolean(p.voided_at),
  }));
}

function buildOrderReceipt(o, active, voidedCount) {
  const shop = receiptShop();
  const cust = customerForOrder(o);
  const t = receiptTotals(o);
  return Receipt.orderReceiptHtml({
    shop,
    currency: shop.currency,
    order: { id: o.id, created: o.created, due: o.due, desc: o.desc, type: o.type, status: o.status },
    customer: { name: (cust && cust.name) || o.customer || "", phone: (cust && cust.phone) || "" },
    payments: active.map((p) => ({ date: p.date, amount: p.amount, note: p.note })),
    voidedCount,
    price: t.price,
    paid: t.paid,
    balance: t.balance,
    printedAt: todayJalaliText(),
    env: receiptEnv(),
  });
}

function buildPaymentReceipt(o, p) {
  const shop = receiptShop();
  const cust = customerForOrder(o);
  const t = receiptTotals(o);
  return Receipt.paymentReceiptHtml({
    shop,
    currency: shop.currency,
    order: { id: o.id, due: o.due, desc: o.desc, type: o.type, status: o.status },
    customer: { name: (cust && cust.name) || o.customer || "", phone: (cust && cust.phone) || "" },
    payment: { id: p.id, number: p.number, date: p.date, amount: p.amount, note: p.note },
    price: t.price,
    paid: t.paid,
    balance: t.balance,
    printedAt: todayJalaliText(),
    env: receiptEnv(),
  });
}

// حالت سرور: پرداخت‌ها تازه از سرور خوانده می‌شوند و بعد چاپ می‌شود
async function printRemoteReceipt(o, build) {
  if (o.pending) { toast(PENDING_ORDER_MSG); return; }
  let html;
  try {
    html = build(await remoteReceiptItems(o));
  } catch (err) {
    toast("سابقه‌ی پرداخت الان در دسترس نیست؛ رسید چاپ نشد.");
    return;
  }
  if (html) printReceipt(html);
}

function printOrderReceipt(o) {
  if (!o) return;
  if (REMOTE) {
    printRemoteReceipt(o, (items) => {
      const active = items.filter((p) => !p.voided);
      return buildOrderReceipt(o, active, items.length - active.length);
    });
    return;
  }
  const active = OrderPayments.activePayments(o).map((p) => ({ id: p.id, date: p.date, amount: p.amount, note: p.note }));
  printReceipt(buildOrderReceipt(o, active, OrderPayments.voidedPayments(o).length));
}

function printPaymentReceipt(o, paymentId) {
  if (!o) return;
  if (REMOTE) {
    printRemoteReceipt(o, (items) => {
      const p = items.find((x) => x.id === paymentId && !x.voided);
      if (!p) { toast("این پرداخت برای چاپ رسید در دسترس نیست."); return null; }
      return buildPaymentReceipt(o, p);
    });
    return;
  }
  const p = OrderPayments.activePayments(o).find((x) => x.id === paymentId);
  if (!p) { toast("این پرداخت برای چاپ رسید در دسترس نیست."); return; }
  printReceipt(buildPaymentReceipt(o, { id: p.id, date: p.date, amount: p.amount, note: p.note }));
}

// باطل کردن پرداخت: فقط با دلیل و تأیید صریح؛ رکورد نمی‌ماند مگر علامت باطل‌شده، و هیچ‌چیز حذف نمی‌شود
let voidOrderUid = null;
let voidPaymentId = null;
let voidBusy = false;

function setVoidFieldError(name, message) {
  const form = $("#voidForm");
  const el = form.querySelector(`[data-err-for="${name}"]`);
  if (el) el.textContent = message || "";
  const input = form.elements[name];
  if (input) input.setAttribute("aria-invalid", message ? "true" : "false");
}

function clearVoidErrors() {
  $$("#voidForm [data-err-for]").forEach((el) => setVoidFieldError(el.dataset.errFor, ""));
}

function openVoidForm(o, paymentId) {
  if (!o) return;
  if (REMOTE) return openRemoteVoidForm(o, paymentId);
  if (isOrderLocked(o)) { toast("مشتری این سفارش حذف شده است؛ ابتدا او را بازگردانید."); return; }
  if (migrationBlocked()) return refuseMigration();
  const found = OrderPayments.findVoidable(o, paymentId);
  if (found.error) { toast(found.error); return; }
  const p = found.payment;
  const f = $("#voidForm");
  f.reset();
  clearVoidErrors();
  voidOrderUid = o.orderUid;
  voidPaymentId = p.id;
  $("#voidSummary").innerHTML = `سفارش <b>${esc(o.id)}</b> — پرداخت <b>${formatMoney(p.amount)} تومان</b> به تاریخ ${esc(p.date || "")}${p.note ? "، یادداشت: " + esc(p.note) : ""}`;
  openModal("void");
}

async function submitVoid(e) {
  e.preventDefault();
  if (voidBusy) return;
  voidBusy = true;
  const btn = $("#voidSubmitBtn");
  btn.disabled = true;
  try {
    await saveVoid(e);
  } finally {
    voidBusy = false;
    btn.disabled = false;
  }
}

// ذخیره‌ی باطل کردن: اگر ناموفق باشد، پرداخت دقیقاً به حالت قبل برمی‌گردد و فرم با دلیل باز می‌ماند
async function saveVoid(e) {
  clearVoidErrors();
  if (REMOTE) return saveRemoteVoid(e);
  const d = new FormData(e.target);
  const o = orderByUid(voidOrderUid);
  if (!o || o.deletedAt) {
    toast("این سفارش پیدا نشد یا حذف شده است.");
    closeModal();
    return;
  }
  if (isOrderLocked(o)) { toast("مشتری این سفارش حذف شده است؛ ابتدا او را بازگردانید."); return; }
  if (migrationBlocked()) return refuseMigration();

  const found = OrderPayments.findVoidable(o, voidPaymentId);
  if (found.error) {
    toast(found.error);
    closeModal();
    renderOrderDetail();
    return;
  }

  const errors = {};
  const reason = OrderPayments.parseVoidReason(d.get("reason"));
  if (reason.error) errors.reason = reason.error;
  if (!d.get("confirm")) errors.confirm = "برای باطل کردن، تأیید را علامت بزنید.";
  const names = Object.keys(errors);
  if (names.length) {
    names.forEach((n) => setVoidFieldError(n, errors[n]));
    const input = $("#voidForm").elements[names[0]];
    if (input) input.focus();
    return;
  }

  const p = found.payment;
  const snapshot = { ...p };
  OrderPayments.markVoided(p, { date: todayJalaliText(), reason: reason.value });
  if (!(await persist())) {
    Object.keys(p).forEach((k) => { delete p[k]; });
    Object.assign(p, snapshot);
    return; // فرم با دلیل باز می‌ماند
  }
  closeModal();
  renderOrderDetail();
  renderOrders(); // پنل مشتری هم در renderOrders تازه می‌شود
  renderDashboard();
  toast("پرداخت باطل شد و در سابقه باقی ماند.");
}

function paymentCardHtml(o, locked) {
  const list = OrderPayments.payments(o);
  const st = OrderPayments.statusOf(o);
  const left = OrderPayments.balance(o);
  const voidedCount = OrderPayments.voidedPayments(o).length;
  const rows = list.length
    ? `<ul class="pay-list">${list.map((p) => paymentRowHtml(p, locked)).join("")}</ul>`
    : '<p class="od-muted">هنوز پرداختی ثبت نشده است.</p>';
  const voidNote = voidedCount ? `<p class="od-muted">${toFaDigits(voidedCount)} پرداخت باطل‌شده در سابقه ثبت است و در جمع‌ها حساب نمی‌شود.</p>` : "";
  const action = locked ? "" : (left > 0
    ? '<button class="primary-btn od-pay" type="button" data-od-pay>ثبت پرداخت</button>'
    : '<p class="od-muted">این سفارش تسویه شده است.</p>');
  return `<section class="panel od-card">
        <h2 class="od-h">پرداخت‌ها</h2>
        <span class="pay-badge ${st}">${OrderPayments.STATUS_LABEL[st]}</span>
        <dl class="pay-sum" style="margin-top:12px">
          <div><dt>مبلغ کل</dt><dd>${formatMoney(OrderPayments.price(o))}</dd></div>
          <div><dt>پرداخت‌شده</dt><dd>${formatMoney(OrderPayments.paidTotal(o))}</dd></div>
          <div><dt>مانده</dt><dd>${formatMoney(left)}</dd></div>
        </dl>
        ${rows}
        ${voidNote}
        ${action}
      </section>`;
}

// خط کوتاه وضعیت پرداخت در فهرست سفارش‌ها (فقط حالت محلی)
function orderPayLineHtml(o) {
  if (REMOTE) {
    const paid = Number(o.paid) || 0;
    const left = Number(o.balance) || 0;
    const rst = paid <= 0 ? "unpaid" : (left > 0 ? "partial" : "settled");
    return `<span class="pay-line ${rst}">${OrderPayments.STATUS_LABEL[rst]}${left > 0 ? " · مانده " + formatMoney(left) : ""}</span>`;
  }
  const st = OrderPayments.statusOf(o);
  const left = OrderPayments.balance(o);
  return `<span class="pay-line ${st}">${OrderPayments.STATUS_LABEL[st]}${left > 0 ? " · مانده " + formatMoney(left) : ""}</span>`;
}

/* ---------- اندازه، پرداخت و باطل‌کردن در حالت سرور (فقط آنلاین) ----------
 * این عملیات مستقیم به API می‌روند و از صف آفلاین نمی‌گذرند: مانده و قفل را سرور زیر تراکنش بررسی می‌کند. */

let remotePayItems = [];
let remotePayToken = 0;

function remotePaymentCardHtml(o, locked) {
  const paid = Number(o.paid) || 0;
  const left = Number(o.balance) || 0;
  const st = paid <= 0 ? "unpaid" : (left > 0 ? "partial" : "settled");
  const action = o.pending ? '<p class="od-muted">پس از همگام‌شدن سفارش، پرداخت ثبت می‌شود.</p>' : locked ? "" : (left > 0
    ? '<button class="primary-btn od-pay" type="button" data-od-pay>ثبت پرداخت</button>'
    : '<p class="od-muted">این سفارش تسویه شده است.</p>');
  return `<section class="panel od-card">
        <h2 class="od-h">پرداخت‌ها</h2>
        <span class="pay-badge ${st}">${OrderPayments.STATUS_LABEL[st]}</span>
        <dl class="pay-sum" style="margin-top:12px">
          <div><dt>مبلغ کل</dt><dd>${formatMoney(o.price)}</dd></div>
          <div><dt>پرداخت‌شده</dt><dd>${formatMoney(paid)}</dd></div>
          <div><dt>مانده</dt><dd>${formatMoney(left)}</dd></div>
        </dl>
        <div id="odRemotePayBody" aria-live="polite"><p class="od-muted">در حال بارگذاری سابقه‌ی پرداخت…</p></div>
        ${action}
      </section>`;
}

function remotePaymentRowHtml(p, locked) {
  const when = p.paid_on ? toFaDigits(Jalali.isoToJalaliString(p.paid_on)) : "";
  const note = p.note ? " · " + esc(p.note) : "";
  if (p.voided_at) {
    return `<li class="voided"><div><b>${formatMoney(p.amount)} <i>تومان</i></b> <span class="pay-badge voided">باطل‌شده</span><small>${esc(when)}${note} · دلیل: ${esc(p.void_reason || "")}</small></div></li>`;
  }
  const btn = locked ? "" : `<button class="chip" type="button" data-pay-void="${esc(p.id)}">باطل کردن</button>`;
  const printBtn = `<button class="chip" type="button" data-print-payment="${esc(p.id)}">چاپ رسید</button>`;
  return `<li><div><b>${formatMoney(p.amount)} <i>تومان</i></b><small>${esc(when)}${note}</small></div><div class="pay-actions">${printBtn}${btn}</div></li>`;
}

// سابقه‌ی پرداخت از سرور؛ توکن جلوی پاسخ دیرهنگام یک سفارش قبلی را می‌گیرد
async function loadRemotePayments() {
  const token = ++remotePayToken;
  const o = findOrderByKey(state.detailKey);
  const body = $("#odRemotePayBody");
  if (!o || !body) return;
  if (o.pending) { body.innerHTML = '<p class="od-muted">سابقه‌ی پرداخت پس از همگام‌شدن سفارش نمایش داده می‌شود.</p>'; return; }
  try {
    const res = await Api.orderPayments(o.uuid);
    if (token !== remotePayToken) return;
    remotePayItems = res.items;
    const locked = isOrderLocked(o);
    const voided = res.items.filter((p) => p.voided_at).length;
    const list = res.items.length
      ? `<ul class="pay-list">${res.items.map((p) => remotePaymentRowHtml(p, locked)).join("")}</ul>`
      : '<p class="od-muted">هنوز پرداختی ثبت نشده است.</p>';
    const note = voided ? `<p class="od-muted">${toFaDigits(String(voided))} پرداخت باطل‌شده در سابقه ثبت است و در جمع‌ها حساب نمی‌شود.</p>` : "";
    body.innerHTML = list + note;
  } catch (err) {
    if (token !== remotePayToken) return;
    body.innerHTML = '<p class="od-note" role="status">سابقه‌ی پرداخت الان در دسترس نیست. مبلغ‌های بالا از آخرین داده‌ی همگام‌شده است.</p>';
  }
}

function openRemotePaymentForm(o) {
  if (o.pending) { toast(PENDING_ORDER_MSG); return; }
  if (isOrderLocked(o)) { toast("مشتری این سفارش حذف شده است؛ ابتدا او را بازگردانید."); return; }
  if ((Number(o.balance) || 0) <= 0) { toast("این سفارش تسویه شده است؛ پرداخت دیگری لازم نیست."); return; }
  const f = $("#paymentForm");
  f.reset();
  clearPayErrors();
  paymentOrderUid = o.uuid;
  $("#paymentTitle").textContent = `ثبت پرداخت برای سفارش ${o.id}`;
  $("#paymentBalance").textContent = `مانده‌ی حساب: ${formatMoney(o.balance)} تومان`;
  f.elements.date.value = todayJalaliText();
  openModal("payment");
}

async function saveRemotePayment(e) {
  const d = new FormData(e.target);
  const o = state.orders.find((x) => x.uuid === paymentOrderUid);
  if (!o) { toast("این سفارش پیدا نشد یا حذف شده است."); closeModal(); return; }
  if (isOrderLocked(o)) { toast("مشتری این سفارش حذف شده است؛ ابتدا او را بازگردانید."); return; }
  const errors = {};
  const amount = OrderPayments.parseAmount(d.get("amount"));
  if (amount.error) errors.amount = amount.error;
  else if (amount.value > o.balance) errors.amount = `مبلغ بیشتر از مانده‌ی حساب است (مانده: ${OrderPayments.money(o.balance)} تومان).`;
  const dateRaw = String(d.get("date") || "").trim();
  let paidOn = null;
  if (!dateRaw) errors.date = "تاریخ پرداخت را وارد کنید.";
  else {
    paidOn = Jalali.jalaliStringToISO(dateRaw);
    if (!paidOn) errors.date = "تاریخ پرداخت باید معتبر و به شکل ۱۴۰۵/۰۹/۲۰ باشد.";
  }
  const note = OrderPayments.parseNote(d.get("note"));
  if (note.error) errors.note = note.error;
  const names = Object.keys(errors);
  if (names.length) {
    names.forEach((n) => setPayFieldError(n, errors[n]));
    const input = $("#paymentForm").elements[names[0]];
    if (input) input.focus();
    return;
  }
  const ok = await runDirect(
    () => Api.addOrderPayment(o.uuid, { amount: amount.value, paid_on: paidOn, note: note.value, version: o.version }),
    `پرداخت ${formatMoney(amount.value)} تومان ثبت شد.`
  );
  if (ok) closeModal();
}

function openRemoteVoidForm(o, paymentId) {
  const p = remotePayItems.find((x) => x.id === paymentId);
  if (!p || p.voided_at) { toast("این پرداخت پیدا نشد یا قبلاً باطل شده است."); return; }
  if (isOrderLocked(o)) { toast("مشتری این سفارش حذف شده است؛ ابتدا او را بازگردانید."); return; }
  const f = $("#voidForm");
  f.reset();
  clearVoidErrors();
  voidOrderUid = o.uuid;
  voidPaymentId = p.id;
  const when = p.paid_on ? toFaDigits(Jalali.isoToJalaliString(p.paid_on)) : "";
  $("#voidSummary").innerHTML = `سفارش <b>${esc(o.id)}</b> — پرداخت <b>${formatMoney(p.amount)} تومان</b> به تاریخ ${esc(when)}${p.note ? "، یادداشت: " + esc(p.note) : ""}`;
  openModal("void");
}

async function saveRemoteVoid(e) {
  const d = new FormData(e.target);
  const errors = {};
  const reason = OrderPayments.parseVoidReason(d.get("reason"));
  if (reason.error) errors.reason = reason.error;
  if (!d.get("confirm")) errors.confirm = "برای باطل کردن، تأیید را علامت بزنید.";
  const names = Object.keys(errors);
  if (names.length) {
    names.forEach((n) => setVoidFieldError(n, errors[n]));
    const input = $("#voidForm").elements[names[0]];
    if (input) input.focus();
    return;
  }
  const o = state.orders.find((x) => x.uuid === voidOrderUid);
  if (!o) { toast("این سفارش پیدا نشد یا حذف شده است."); closeModal(); return; }
  if (isOrderLocked(o)) { toast("مشتری این سفارش حذف شده است؛ ابتدا او را بازگردانید."); return; }
  const ok = await runDirect(
    () => Api.voidOrderPayment(o.uuid, voidPaymentId, { reason: reason.value, version: o.version }),
    "پرداخت باطل شد."
  );
  if (ok) closeModal();
}

// ویرایش سفارش در حالت سرور: نام مشتری و وضعیت تغییر نمی‌کنند؛ اندازه‌ها فقط برای دوخت فرستاده می‌شوند
async function saveRemoteOrderEdit({ description, type, price, dueIso, saved, customerPhone }) {
  const o = state.orders.find((x) => x.uuid === orderFormEditUid);
  if (!o) { toast("این سفارش پیدا نشد یا حذف شده است."); closeModal(); return; }
  if (isOrderLocked(o)) { toast("مشتری این سفارش حذف شده است؛ ابتدا او را بازگردانید."); return; }
  const body = { description, type, price, due_on: dueIso, version: o.version };
  Object.assign(body, remoteMeasureBody(saved));
  const cust = state.customers.find((c) => c.uuid === o.customer_id);
  const phoneChanged = Boolean(cust && customerPhone && customerPhone !== toEnDigits(cust.phone || ""));
  const ok = await runDirect(async () => {
    if (phoneChanged) await Api.call("PATCH", `/customers/${cust.uuid}`, { phone: customerPhone, version: cust.version });
    await Api.patchOrder(o.uuid, body);
  }, "اطلاعات سفارش ذخیره شد.");
  if (ok) closeModal();
}

// اندازه‌های دوخت به شکل API: همه‌ی اندازه‌ی پیش‌فرض (خالی = null) و فهرست کامل اندازه‌های سفارشی
function remoteMeasureBody(saved) {
  const measures = {};
  OrderMeasures.FIELDS.forEach((f) => {
    const v = saved.measures ? saved.measures[f.key] : undefined;
    measures[f.key] = typeof v === "number" ? v : null;
  });
  const custom_measures = (saved.customMeasures || []).map(({ name, value, unit, note }) => ({ name, value, unit, note }));
  return { measures, custom_measures };
}

/* ---------- همکاران و دستمزد در حالت سرور (فقط مدیر، آنلاین) ----------
 * همه‌ی تغییرها مستقیم به API می‌روند و از صف آفلاین نمی‌گذرند؛ سرور جمع‌ها را زیر قفل بررسی می‌کند. */

let remoteWageToken = 0;
let remoteWageDetail = null;      // پاسخ /staff/:id/wages برای همکار صفحه‌ی جزئیات
let remoteAssignState = { orderId: null, items: [] };
let remoteAssignToken = 0;
const PENDING_STAFF_MSG = "این همکار هنوز همگام نشده است؛ پس از اتصال به اینترنت این کار فعال می‌شود.";

function isAdminUser() { return currentRole === "admin"; }

function remoteOrderNo(orderNo) {
  return "۱۴۰۵-" + toFaDigits(pad2(orderNo).padStart(3, "0"));
}

function renderRemoteStaffDetail(s) {
  const body = $("#staffDetailBody");
  const t = (state.wageTotals && state.wageTotals[s.id]) || { agreed: 0, paid: 0, remaining: 0, orders: 0, unset: 0 };
  $("#sdTitle").textContent = s.name;
  body.innerHTML = `
    <div class="od-layout">
      <div class="od-main">
        <section class="panel od-card">
          <div class="cf-metrics">
            <div>سفارش‌ها<b>${toFaDigits(t.orders)}</b></div>
            <div>دستمزد توافق‌شده<b>${formatMoney(t.agreed)}</b></div>
            <div>پرداخت‌شده<b>${formatMoney(t.paid)}</b></div>
            <div>باقی‌مانده<b>${formatMoney(t.remaining)}</b></div>
          </div>
          ${t.unset ? `<p class="od-muted">${toFaDigits(t.unset)} سفارش هنوز دستمزد توافق‌شده ندارد.</p>` : ""}
        </section>
        <div id="sdRemoteLists" aria-live="polite"><p class="od-muted">در حال بارگذاری…</p></div>
      </div>
      <aside class="od-side">
        <section class="panel od-card">
          <h2 class="od-h">اطلاعات همکار</h2>
          <dl class="od-facts">
            <div><dt>نقش</dt><dd>${esc(s.role || "—")}</dd></div>
            <div><dt>شماره تماس</dt><dd dir="ltr">${esc(s.phone || "—")}</dd></div>
            <div><dt>وضعیت</dt><dd>${s.active ? "فعال" : "غیرفعال"}</dd></div>
          </dl>
        </section>
        <section class="panel od-card">
          <h2 class="od-h">عملیات</h2>
          <button class="primary-btn od-cta" type="button" data-sd-pay>ثبت پرداخت دستمزد</button>
          <button class="secondary-btn od-edit" type="button" data-sd-edit>ویرایش اطلاعات</button>
          <button class="secondary-btn od-edit" type="button" data-sd-toggle>${s.active ? "غیرفعال کردن همکار" : "فعال کردن همکار"}</button>
          <p class="od-muted">غیرفعال‌کردن، سوابق سفارش و پرداخت را نگه می‌دارد و فقط تخصیص سفارش جدید را می‌بندد.</p>
        </section>
      </aside>
    </div>`;
  loadRemoteWageDetail(s.id);
}

async function loadRemoteWageDetail(staffId) {
  const token = ++remoteWageToken;
  const box = $("#sdRemoteLists");
  if (!box) return;
  try {
    const d = await Api.staffWageDetail(staffId);
    if (token !== remoteWageToken || String(staffDetailId) !== String(staffId)) return;
    remoteWageDetail = d;
    const orderRows = d.assignments.map((a) => {
      const wage = typeof a.agreed_wage === "number" ? `${formatMoney(a.agreed_wage)} تومان` : "بدون دستمزد توافق‌شده";
      const tag = a.order_deleted ? ' <span class="pay-badge voided">سفارش حذف‌شده</span>' : "";
      return `<li class="as-row"><button class="cf-open" type="button" data-sd-order="${esc(a.order_id)}"><b>${esc(remoteOrderNo(a.order_no))}</b> <span>${esc(a.customer_name)} · ${esc(a.description)}</span><small>${wage}</small></button>${tag}</li>`;
    }).join("");
    const payRows = d.payments.slice().reverse().map((p) => {
      const when = p.paid_on ? toFaDigits(Jalali.isoToJalaliString(p.paid_on)) : "";
      return `<li class="as-row"><div><b>${formatMoney(p.amount)} تومان</b><small>${esc(when)}${p.note ? " · " + esc(p.note) : ""}</small></div></li>`;
    }).join("");
    box.innerHTML = `
      <section class="panel od-card">
        <h2 class="od-h">سفارش‌های این همکار</h2>
        ${d.assignments.length ? `<ul class="as-list">${orderRows}</ul>` : '<p class="od-muted">هنوز سفارشی به این همکار اختصاص داده نشده است.</p>'}
      </section>
      <section class="panel od-card">
        <h2 class="od-h">سابقه‌ی پرداخت دستمزد</h2>
        ${d.payments.length ? `<ul class="as-list">${payRows}</ul>` : '<p class="od-muted">هنوز پرداخت دستمزدی ثبت نشده است.</p>'}
      </section>`;
  } catch (err) {
    if (token !== remoteWageToken) return;
    box.innerHTML = '<p class="od-note" role="status">فهرست سفارش‌ها و پرداخت‌ها الان در دسترس نیست.</p>';
  }
}

function openRemoteWagePayForm(s) {
  if (s.pending) { toast(PENDING_STAFF_MSG); return; }
  const t = (state.wageTotals && state.wageTotals[s.id]) || { remaining: 0 };
  if (t.remaining <= 0) { toast("دستمزد باقی‌مانده‌ای برای پرداخت وجود ندارد؛ ابتدا دستمزد توافق‌شده را ثبت کنید."); return; }
  const f = $("#wagePayForm");
  f.reset();
  swClearErrs("wagePayForm");
  wageStaffId = s.id;
  $("#wagePayTitle").textContent = `پرداخت دستمزد به ${s.name}`;
  $("#wagePayBalance").textContent = `دستمزد باقی‌مانده: ${formatMoney(t.remaining)} تومان`;
  f.elements.date.value = todayJalaliText();
  openModal("wage");
}

async function saveRemoteWagePayment(e) {
  const d = new FormData(e.target);
  const s = swById(wageStaffId);
  if (!s) { toast("این همکار پیدا نشد."); closeModal(); return; }
  const t = (state.wageTotals && state.wageTotals[s.id]) || { remaining: 0 };
  const errors = {};
  const amount = StaffWages.parsePayment(d.get("amount"));
  if (amount.error) errors.amount = amount.error;
  else if (amount.value > t.remaining) errors.amount = `مبلغ بیشتر از دستمزد باقی‌مانده است (باقی‌مانده: ${StaffWages.money(t.remaining)} تومان).`;
  const raw = String(d.get("date") || "").trim();
  let paidOn = null;
  if (!raw) errors.date = "تاریخ پرداخت را وارد کنید.";
  else {
    paidOn = Jalali.jalaliStringToISO(raw);
    if (!paidOn) errors.date = "تاریخ پرداخت باید معتبر و به شکل ۱۴۰۵/۰۹/۲۰ باشد.";
  }
  const note = StaffWages.parseNote(d.get("note"));
  if (note.error) errors.note = note.error;
  const names = Object.keys(errors);
  if (names.length) {
    names.forEach((n) => swSetErr("wagePayForm", n, errors[n]));
    $("#wagePayForm").elements[names[0]]?.focus();
    return;
  }
  const ok = await runDirect(
    () => Api.addWagePayment(s.id, { amount: amount.value, paid_on: paidOn, note: note.value }),
    `پرداخت ${formatMoney(amount.value)} تومان ثبت شد.`
  );
  if (ok) { closeModal(); refreshStaffViews(); }
}

async function saveRemoteStaffEdit(name, role, phone) {
  const s = swById(staffEditId);
  if (!s) { toast("این همکار پیدا نشد."); closeModal(); return; }
  if (s.pending) { toast(PENDING_STAFF_MSG); return; }
  if (!requireOnline("ویرایش همکار")) return;
  const ok = await runDirect(
    () => Api.patchStaff(s.id, { name, role_title: role, phone: phone || null, version: s.version }),
    "اطلاعات همکار ذخیره شد."
  );
  if (ok) { closeModal(); refreshStaffViews(); }
}

// تخصیص‌های فعال این سفارش از سرور (فقط مدیر)؛ توکن پاسخ دیرهنگام سفارش قبلی را کنار می‌گذارد
async function loadRemoteAssignments() {
  const token = ++remoteAssignToken;
  const o = findOrderByKey(state.detailKey);
  const body = $("#odRemoteAsBody");
  if (!o || !body) return;
  if (o.pending) { body.innerHTML = '<p class="od-muted">همکاران این سفارش پس از همگام‌شدن نمایش داده می‌شوند.</p>'; return; }
  try {
    const res = await Api.orderAssignments(o.uuid);
    if (token !== remoteAssignToken) return;
    remoteAssignState = { orderId: o.uuid, items: res.items };
    const editable = !isOrderLocked(o);
    const rows = res.items.map((a) => {
      const wage = typeof a.agreed_wage === "number" ? `${formatMoney(a.agreed_wage)} تومان` : "هنوز توافق نشده";
      const btns = editable
        ? `<span class="as-actions"><button class="chip" type="button" data-as-edit="${esc(a.staff_id)}">دستمزد</button> <button class="chip" type="button" data-as-remove="${esc(a.staff_id)}">حذف</button></span>`
        : "";
      return `<li class="as-row"><div><b>${esc(a.staff_name || "همکار")}</b><small>${wage}</small></div>${btns}</li>`;
    }).join("");
    body.innerHTML = res.items.length ? `<ul class="as-list">${rows}</ul>` : '<p class="od-muted">هنوز همکاری به این سفارش اختصاص داده نشده است.</p>';
  } catch (err) {
    if (token !== remoteAssignToken) return;
    body.innerHTML = '<p class="od-note" role="status">همکاران این سفارش الان در دسترس نیستند.</p>';
  }
}

function remoteAssignmentCardHtml(o, locked) {
  if (!isAdminUser()) return "";
  const editable = !locked && !o.pending;
  const note = locked
    ? '<p class="od-note">سفارش یا مشتری آن حذف شده است؛ تا بازگردانی، همکاران قابل تغییر نیستند.</p>'
    : (o.pending ? '<p class="od-note">این سفارش هنوز همگام نشده است؛ همکاران پس از همگام‌سازی قابل تغییرند.</p>' : "");
  return `<section class="panel od-card">
        <h2 class="od-h">همکاران این سفارش</h2>
        <div id="odRemoteAsBody" aria-live="polite"><p class="od-muted">در حال بارگذاری…</p></div>
        ${editable ? '<button class="secondary-btn od-edit" type="button" data-as-add>افزودن همکار</button>' : ""}
        ${note}
      </section>`;
}

function openRemoteAssignForm(o, editStaffId) {
  if (o.pending) { toast(PENDING_ORDER_MSG); return; }
  if (isOrderLocked(o)) { toast("این سفارش قابل تغییر نیست؛ ابتدا مشتری آن را بازگردانید."); return; }
  const f = $("#assignForm");
  f.reset();
  swClearErrs("assignForm");
  assignOrderUid = o.uuid;
  assignEditStaffId = editStaffId ?? null;
  const items = remoteAssignState.orderId === o.uuid ? remoteAssignState.items : [];
  const sel = f.elements.staffId;
  if (assignEditStaffId === null) {
    const taken = new Set(items.map((a) => String(a.staff_id)));
    const options = liveStaff().filter((s) => s.active && !s.pending && !taken.has(String(s.id)));
    if (!options.length) { toast("همکار فعال و آزادی برای این سفارش وجود ندارد."); return; }
    sel.innerHTML = options.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("");
    sel.disabled = false;
    $("#assignTitle").textContent = `افزودن همکار به سفارش ${o.id}`;
  } else {
    const s = swById(assignEditStaffId);
    const a = items.find((x) => String(x.staff_id) === String(assignEditStaffId));
    if (!s || !a) { toast("این تخصیص پیدا نشد."); return; }
    sel.innerHTML = `<option value="${esc(s.id)}">${esc(s.name)}</option>`;
    sel.disabled = true;
    f.elements.wage.value = typeof a.agreed_wage === "number" ? toFaDigits(String(a.agreed_wage)) : "";
    $("#assignTitle").textContent = `دستمزد ${s.name} در سفارش ${o.id}`;
  }
  openModal("assign");
}

async function saveRemoteAssignment(e) {
  const d = new FormData(e.target);
  const order = state.orders.find((o) => o.uuid === assignOrderUid);
  if (!order) { toast("این سفارش پیدا نشد یا حذف شده است."); closeModal(); return; }
  const editing = assignEditStaffId !== null;
  const errors = {};
  const s = swById(editing ? assignEditStaffId : d.get("staffId"));
  if (!s) errors.staffId = "همکار انتخاب‌شده پیدا نشد.";
  const wage = StaffWages.parseWage(d.get("wage"));
  if (wage.error) errors.wage = wage.error;
  const names = Object.keys(errors);
  if (names.length) {
    names.forEach((n) => swSetErr("assignForm", n, errors[n]));
    $("#assignForm").elements[names[0]]?.focus();
    return;
  }
  let ok;
  if (editing) {
    const a = remoteAssignState.items.find((x) => String(x.staff_id) === String(s.id));
    if (!a) { toast("این تخصیص پیدا نشد."); closeModal(); return; }
    ok = await runDirect(() => Api.patchAssignment(order.uuid, a.id, { wage: wage.value, version: a.version }), "دستمزد به‌روز شد.");
  } else {
    ok = await runDirect(() => Api.addAssignment(order.uuid, { staff_id: s.id, wage: wage.value }), "همکار به سفارش اضافه شد.");
  }
  if (ok) { closeModal(); refreshStaffViews(); }
}

async function removeRemoteAssignment(order, staffId) {
  const a = remoteAssignState.items.find((x) => String(x.staff_id) === String(staffId));
  if (!a) { toast("این تخصیص پیدا نشد."); return; }
  if (!requireOnline("حذف همکار از سفارش")) return;
  if (!confirm(`«${a.staff_name}» از این سفارش حذف شود؟ دستمزد توافق‌شده‌ی این سفارش از حساب او کم می‌شود.`)) return;
  await runDirect(() => Api.deleteAssignment(order.uuid, a.id, a.version), "همکار از این سفارش حذف شد.");
}

/* ---------- عکس‌های فرم سفارش (PR C، فقط حالت محلی) ---------- */
const ORDER_PHOTO_MAX = 5;
let orderPhotoDrafts = []; // {key, bytes, url}: هنوز ذخیره نشده‌اند
let orderPhotoBusy = 0; // پردازش‌های در حال اجرا؛ هر کدام یک جای ظرفیت را رزرو می‌کند
let orderPhotoSession = 0; // با هر بستن فرم بالا می‌رود تا نتیجه‌ی پردازش‌های دیرهنگام دور ریخته شود
let orderPhotoSeq = 0;
let orderSubmitting = false;
let orderFormEditUid = null; // orderUid سفارشی که در حال ویرایش است؛ null یعنی ثبت جدید

function orderPhotosEnabled() {
  return typeof ImagePrep === "object" && typeof OrderPhotos === "object" && (REMOTE || typeof PhotoStore === "object");
}

function setOrderPhotoMsg(text, isError = false) {
  const el = $("#orderPhotoMsg");
  el.textContent = text || "";
  el.dataset.error = isError ? "true" : "false";
}

// آزادسازی: هر پیش‌نمایش URL موقت خودش را دارد که باید revoke شود
function clearOrderPhotoDrafts() {
  orderPhotoSession += 1;
  orderPhotoDrafts.forEach((d) => URL.revokeObjectURL(d.url));
  orderPhotoDrafts = [];
  orderPhotoBusy = 0;
  setOrderPhotoMsg("");
  renderOrderPhotos();
}

function renderOrderPhotos() {
  const grid = $("#orderPhotoGrid");
  const room = OrderPhotos ? OrderPhotos.capacity(orderPhotoDrafts.length + orderPhotoBusy, ORDER_PHOTO_MAX) : 0;
  $("#orderPhotoCount").textContent = `${toFaDigits(orderPhotoDrafts.length)} از ${toFaDigits(ORDER_PHOTO_MAX)}`;
  $("#orderPhotoRoom").textContent = orderPhotoBusy
    ? "در حال پردازش…"
    : (room ? `ظرفیت باقی‌مانده: ${toFaDigits(room)}` : "ظرفیت پر است");
  grid.innerHTML = "";
  orderPhotoDrafts.forEach((d, i) => {
    const li = document.createElement("li");
    li.className = "photo-item";
    const img = document.createElement("img");
    img.src = d.url;
    img.alt = `عکس ${toFaDigits(i + 1)}`;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "photo-remove";
    btn.dataset.removePhoto = d.key;
    btn.setAttribute("aria-label", `حذف عکس ${toFaDigits(i + 1)}`);
    btn.textContent = "×";
    li.append(img, btn);
    grid.append(li);
  });
  for (let i = 0; i < orderPhotoBusy; i += 1) {
    const li = document.createElement("li");
    li.className = "photo-item";
    li.textContent = "…";
    grid.append(li);
  }
  grid.hidden = orderPhotoDrafts.length + orderPhotoBusy === 0;
}

// افزودن از دستگاه: پردازش یکی‌یکی؛ ظرفیت قبل از پردازش رزرو می‌شود
async function addOrderPhotos(fileList) {
  const files = Array.from(fileList || []);
  $("#orderPhotoInput").value = "";
  if (!orderPhotosEnabled() || files.length === 0) return;
  const room = OrderPhotos.capacity(orderPhotoDrafts.length + orderPhotoBusy, ORDER_PHOTO_MAX);
  if (room === 0) { setOrderPhotoMsg(OrderPhotos.messageFor("too_many"), true); return; }
  const accepted = files.slice(0, room);
  if (files.length > room) {
    setOrderPhotoMsg(`فقط ${toFaDigits(room)} عکس دیگر جا دارد؛ ${toFaDigits(files.length - room)} عکس کنار گذاشته شد.`, true);
  } else {
    setOrderPhotoMsg("");
  }
  const session = orderPhotoSession;
  for (const file of accepted) {
    orderPhotoBusy += 1;
    renderOrderPhotos();
    try {
      const out = await ImagePrep.prepareImage(file);
      if (session !== orderPhotoSession) continue; // فرم بسته شده؛ نتیجه دور ریخته می‌شود
      orderPhotoSeq += 1;
      orderPhotoDrafts.push({
        key: "d" + orderPhotoSeq,
        bytes: out.bytes,
        url: URL.createObjectURL(new Blob([out.bytes], { type: out.mime })),
      });
    } catch (err) {
      if (session === orderPhotoSession) {
        setOrderPhotoMsg(`«${file.name}»: ${OrderPhotos.messageFor(err && err.code, ImagePrep.MESSAGES)}`, true);
      }
    } finally {
      if (session === orderPhotoSession) orderPhotoBusy -= 1;
      renderOrderPhotos();
    }
  }
}

// حذف پیش از ثبت: عکس هنوز در Photo Store نیست، پس فقط پیش‌نمایش آزاد می‌شود
function removeOrderPhoto(key) {
  const d = orderPhotoDrafts.find((x) => x.key === key);
  if (!d) return;
  URL.revokeObjectURL(d.url);
  orderPhotoDrafts = orderPhotoDrafts.filter((x) => x !== d);
  setOrderPhotoMsg("");
  renderOrderPhotos();
}

// ثبت سفارش همراه عکس (R3a): مالکیت با uid سفارش؛ ترتیب و برگرداندن ثبت در order-photos.js است
async function submitOrderWithPhotos(order) {
  if (orderPhotoBusy > 0) { toast("پردازش عکس‌ها هنوز تمام نشده است."); return; }
  if (orderSubmitting) return;
  orderSubmitting = true;
  setOrderPhotoMsg("");
  try {
    const count = orderPhotoDrafts.length;
    if (count === 0) {
      // بدون عکس: همان نوشتن قبلی با هشدار؛ سفارش فقط پس از تأیید نوشتن در صفحه می‌ماند
      state.orders.unshift(order);
      if (!(await persist())) {
        const i0 = state.orders.indexOf(order);
        if (i0 >= 0) state.orders.splice(i0, 1);
        return;
      }
      closeModal();
      go("orders");
      renderDashboard();
      toast("سفارش جدید با موفقیت ثبت شد.");
      return;
    }
    const res = await OrderPhotos.saveOrderPhotos({
      LocalStore,
      PhotoStore,
      ownerUid: order.orderUid,
      photos: orderPhotoDrafts.map((d) => d.bytes),
      applyState: async (tx) => {
        state.orders.unshift(order);
        try {
          await tx.commit(state); // نقطه‌ی تثبیت سفارش؛ اگر ناموفق باشد خطا می‌دهد
        } catch (err) {
          const i = state.orders.indexOf(order);
          if (i >= 0) state.orders.splice(i, 1);
          throw err;
        }
      },
    });
    if (!res.ok) {
      setOrderPhotoMsg(res.message, true);
      toast(res.message);
      return;
    }
      closeModal();
    go("orders");
    renderDashboard();
    toast(`سفارش جدید با ${toFaDigits(count)} عکس ثبت شد.`);
  } finally {
    orderSubmitting = false;
  }
}

// ── بررسی عکس‌ها (R4): طبقه‌بندی و اقدام‌های تأییدشده. هیچ عکسی خودکار حذف یا وصل نمی‌شود ──
const PHOTO_CLASS_LABEL = {
  B: "سفارش این عکس در فهرست نیست (سفارش حذف یا ناقص شده)",
  C: "ثبت ناتمام؛ منتظر بازیابی در راه‌اندازی بعدی (اقدامی لازم نیست)",
  D: "ارجاع بی‌عکس: عکسی که این سفارش به آن اشاره می‌کند وجود ندارد",
  E: "عکس آسیب‌دیده یا مالک نادرست؛ فقط حذف ممکن است",
  F: "عکس بدون سفارش",
};
let photoCheck = null;      // آخرین طبقه‌بندی؛ revision آن برای CAS اقدام‌ها استفاده می‌شود
let photoPending = null;    // اقدامی که منتظر تأیید است: { kind, id }

function photoItemHtml(i, n, orderNo, options) {
  const where = i.uid ? (orderNo.get(i.uid) ? "سفارش " + esc(orderNo.get(i.uid)) : "سفارش نامعلوم") : (i.legacy ? "نسخه‌ی قدیمی" : "بدون سفارش");
  const name = "عکس " + toFaDigits(String(n + 1));
  const pend = photoPending && photoPending.id === i.id ? photoPending.kind : null;
  let actions = "";
  if (pend === "delete") {
    actions = `<button class="secondary-btn danger" type="button" data-act="confirm-delete" data-id="${i.id}">تأیید حذف دائمی</button><button class="secondary-btn" type="button" data-act="cancel">انصراف</button>`;
  } else if (pend === "attach") {
    actions = `<label>سفارش مقصد <select data-target>${options}</select></label><button class="secondary-btn" type="button" data-act="confirm-attach" data-id="${i.id}">تأیید وصل</button><button class="secondary-btn" type="button" data-act="cancel">انصراف</button>`;
  } else {
    if (["B", "F"].includes(i.class)) actions += `<button class="secondary-btn" type="button" data-act="attach" data-id="${i.id}">وصل به سفارش…</button>`;
    if (["B", "D", "E", "F"].includes(i.class)) actions += `<button class="secondary-btn danger" type="button" data-act="delete" data-id="${i.id}">حذف</button>`;
  }
  return `<li><strong>${esc(name)} · ${where}</strong><small>${esc(PHOTO_CLASS_LABEL[i.class] || "")}</small>${actions ? `<div class="photo-actions">${actions}</div>` : ""}</li>`;
}

async function renderPhotoCheck() {
  const card = $("#photoCheckCard");
  if (!card) return;
  // کارت فقط وقتی دیده می‌شود که چیزی برای بررسی باشد؛ در وضعیت سالم، چیدمان چهار کارت تنظیمات حفظ می‌شود
  if (!orderPhotosEnabled()) { card.hidden = true; return; }
  const r = await OrderPhotos.classify({ LocalStore, PhotoStore });
  photoCheck = r.ok ? r : null;
  const sum = $("#photoCheckSummary");
  const list = $("#photoCheckList");
  const jbox = $("#photoJournalBox");
  if (!r.ok) {
    card.hidden = false;
    sum.textContent = OrderPhotos.messageFor(r.code);
    list.innerHTML = "";
    jbox.hidden = true;
    return;
  }
  const c = r.counts;
  card.hidden = c.B + c.C + c.D + c.E + c.F === 0 && r.journal !== "unreadable";
  sum.textContent = `سالم: ${toFaDigits(c.A)} · نیاز به بررسی: ${toFaDigits(c.B + c.D + c.E + c.F)} · در انتظار بازیابی: ${toFaDigits(c.C)}`;
  const orderNo = new Map(state.orders.filter((o) => OrderPhotos.isUid(o.orderUid)).map((o) => [o.orderUid, o.id]));
  // مقصد وصل: سفارش‌های زنده‌ی دارای uid، و سفارش‌های قدیمی زنده‌ی بدون uid (هنگام وصل uid تازه می‌گیرند)
  const live = state.orders.filter((o) => !o.deletedAt);
  const options = live.filter((o) => OrderPhotos.isUid(o.orderUid)).map((o) => `<option value="${o.orderUid}">${esc(o.id)}</option>`).join("")
    + live.filter((o) => !o.orderUid).map((o) => `<option value="L:${esc(o.id)}">${esc(o.id)} (قدیمی)</option>`).join("");
  const rows = [...r.items.filter((i) => i.class !== "A"), ...r.orphans];
  if (photoPending && photoPending.kind !== "archive" && !rows.some((i) => i.id === photoPending.id)) photoPending = null; // ردیف دیگر نیست
  list.innerHTML = rows.length
    ? rows.map((i, n) => photoItemHtml(i, n, orderNo, options)).join("")
    : '<li class="muted">همه‌ی عکس‌های ثبت‌شده سالم‌اند.</li>';
  if (r.journal === "unreadable") {
    const pend = photoPending && photoPending.kind === "archive";
    jbox.hidden = false;
    jbox.innerHTML = `<p>دفتر ثبت عکس‌ها خراب است و بازیابی خودکار انجام نمی‌شود. با بایگانی، دفتر خراب کپی‌برداری و از مسیر اصلی برداشته می‌شود؛ چیزی حذف یا بازنویسی نمی‌شود.</p><div class="photo-actions">${pend
      ? '<button class="secondary-btn danger" type="button" data-act="confirm-archive">تأیید بایگانی دفتر</button><button class="secondary-btn" type="button" data-act="cancel">انصراف</button>'
      : '<button class="secondary-btn" type="button" data-act="archive">بایگانی دفتر خراب…</button>'}</div>`;
  } else {
    jbox.hidden = true;
    jbox.innerHTML = "";
  }
}

// سفارش قدیمی بدون uid: uid تازه را می‌گیرد و state را همان‌جا تثبیت می‌کند (داخل قفل مشترک وصل عکس).
// شناسه‌ی سفارش باید دقیقاً یک سفارش زنده و بدون uid باشد؛ در غیر این صورت هیچ‌چیز تغییر نمی‌کند.
async function assignLegacyOrderUid(tx, legacyId, uid) {
  const matches = state.orders.filter((o) => o.id === legacyId && !o.deletedAt);
  if (matches.length !== 1 || matches[0].orderUid) return { ok: false, code: "target_missing" };
  const o = matches[0];
  o.orderUid = uid;
  try {
    await tx.commit(state);
  } catch (err) {
    delete o.orderUid;
    throw err;
  }
  return { ok: true };
}

async function finishPhotoAction(r, okMsg) {
  photoPending = null;
  if (!r.ok) toast(OrderPhotos.messageFor(r.code));
  else if (r.archived === false) toast("دفتری برای بایگانی نیست.");
  else if (r.cleanup === "old_row_kept") toast(okMsg + " ردیف قدیمی پاک نشد؛ در بررسی بعدی دیده می‌شود.");
  else toast(okMsg);
  await renderPhotoCheck();
}

async function onPhotoCheckClick(e) {
  const b = e.target.closest("[data-act]");
  if (!b) return;
  const act = b.dataset.act;
  const id = b.dataset.id;
  if (act === "cancel") { photoPending = null; await renderPhotoCheck(); return; }
  if (act === "delete" || act === "attach") { photoPending = { kind: act, id }; await renderPhotoCheck(); return; }
  if (act === "archive") { photoPending = { kind: "archive" }; await renderPhotoCheck(); return; }
  if (!photoCheck) { await renderPhotoCheck(); return; }
  if (act === "confirm-delete") {
    const r = await OrderPhotos.deleteItem({ LocalStore, PhotoStore, id, expectedRefsRev: photoCheck.refsRev, confirmed: true });
    await finishPhotoAction(r, "عکس حذف شد.");
  } else if (act === "confirm-attach") {
    const sel = b.closest("li").querySelector("select[data-target]");
    const v = sel ? sel.value : "";
    const target = v.startsWith("L:") ? { toLegacyId: v.slice(2), assignUid: assignLegacyOrderUid } : { toUid: v };
    const r = await OrderPhotos.attachItem({ LocalStore, PhotoStore, id, ...target, expectedRefsRev: photoCheck.refsRev, confirmed: true });
    await finishPhotoAction(r, "عکس به سفارش وصل شد.");
  } else if (act === "confirm-archive") {
    const r = await OrderPhotos.archiveJournal({ LocalStore, confirmed: true });
    await finishPhotoAction(r, "دفتر خراب بایگانی شد.");
  }
}

// بازیابی ثبت‌های نیمه‌کاره‌ی عکس در راه‌اندازی؛ فقط ثبت‌های همین برنامه که در دفتر بوده‌اند
async function recoverPhotosOnBoot() {
  // همین تابع داخل LocalStore.init (beforeReady) اجرا می‌شود؛ در این مرحله isReady() هنوز false است
  if (!orderPhotosEnabled() || !LocalStore.getStatus().persistent) return;
  const r = await OrderPhotos.recoverPending({ LocalStore, PhotoStore });
  if (!r.ok) {
    toast("بازیابی ثبت عکس‌ها کامل نشد. تا بررسی بعدی، ثبت سفارش با عکس و بازگردانی پشتیبان متوقف است؛ چیزی حذف نشد.");
  } else if (r.rolledBack > 0) {
    toast("یک ثبت ناتمام عکس برگردانده شد؛ فقط عکس‌های همان ثبت که در دفتر ثبت بودند حذف شدند.");
  }
}

// ---------- تغییر نام مشتری (فقط حالت محلی) ----------
// شناسه و پیوند سفارش‌ها ثابت می‌ماند؛ فقط نام تغییر می‌کند. اگر ذخیره ناموفق باشد، تغییرات برگردانده می‌شوند.
let renameCustomerId = null;

/* ---------- اندازه‌های پروفایل مشتری (حالت محلی) ---------- */

let measuresCustomerId = null;

function setMeasuresFormError(name, msg) {
  const el = $(`#customerMeasuresForm [data-err-for="${name}"]`);
  if (el) el.textContent = msg || "";
}

function clearMeasuresFormErrors() {
  $$("#customerMeasuresForm [data-err-for]").forEach((el) => { el.textContent = ""; });
}

function openCustomerMeasures(id) {
  if (!REMOTE && migrationBlocked()) return refuseMigration();
  const c = state.customers.find((x) => (REMOTE ? x.uuid : x.id) === id);
  if (!c || c.deletedAt) { toast("این مشتری قابل ویرایش نیست."); return; }
  measuresCustomerId = id;
  $("#customerMeasuresForm").reset();
  renderMeasureEditor($("#customerMeasureEditor"), measureRawFrom(c));
  $("#customerMeasuresTitle").textContent = `اندازه‌های «${c.name}»`;
  clearMeasuresFormErrors();
  openModal("measures");
}

async function submitCustomerMeasures(e) {
  e.preventDefault();
  if (!REMOTE && migrationBlocked()) return refuseMigration();
  const c = state.customers.find((x) => (REMOTE ? x.uuid : x.id) === measuresCustomerId);
  if (!c || c.deletedAt) { toast("این مشتری قابل ویرایش نیست."); closeModal(); return; }
  clearMeasuresFormErrors();
  const v = validateMeasureRaw(readMeasureEditorRaw($("#customerMeasureEditor")));
  const errorNames = Object.keys(v.errors);
  if (errorNames.length) {
    errorNames.forEach((name) => setMeasuresFormError(name, v.errors[name]));
    e.target.elements[errorNames[0]].focus();
    return;
  }
  if (REMOTE) {
    // فرم فقط در صورت موفقیت بسته می‌شود تا ورودی کاربر از دست نرود
    let saved = false;
    await runDirect(async () => {
      await Api.call("PATCH", `/customers/${c.uuid}`, { ...remoteMeasureBody(v.saved), version: c.version });
      saved = true;
    }, "اندازه‌های مشتری ذخیره شد. اندازه‌های سفارش‌های قبلی تغییر نمی‌کنند.");
    if (!saved) return;
    closeModal();
    const fresh = state.customers.find((x) => x.uuid === c.uuid);
    if (fresh) renderCustomerDetail(fresh);
    return;
  }
  const r = CustomerLink.setCustomerMeasures(state, c.id, v.saved);
  if (!r.ok) { toast(r.reason); return; }
  if (!(await persist())) {
    // ذخیره نشد: پروفایل به حالت قبل برمی‌گردد و فرم باز می‌ماند
    CustomerLink.restoreCustomerMeasures(c, r.prev);
    toast("اندازه‌ها ذخیره نشد؛ دوباره تلاش کنید.");
    return;
  }
  closeModal();
  refreshCustomerDetail();
  toast("اندازه‌های مشتری ذخیره شد. اندازه‌های سفارش‌های قبلی تغییر نمی‌کنند.");
}

function setRenameError(msg) {
  const el = $('#renameCustomerForm [data-err-for="name"]');
  if (el) el.textContent = msg;
}

function openRenameCustomer(id) {
  if (REMOTE) return;
  if (migrationBlocked()) return refuseMigration();
  const c = state.customers.find((x) => x.id === id);
  if (!c || c.deletedAt) { toast("این مشتری قابل ویرایش نیست."); return; }
  renameCustomerId = id;
  const f = $("#renameCustomerForm");
  f.reset();
  f.elements.name.value = c.name;
  $("#renameCustomerTitle").textContent = `ویرایش نام «${c.name}»`;
  setRenameError("");
  openModal("rename");
}

async function submitRenameCustomer(e) {
  e.preventDefault();
  if (REMOTE) return;
  if (migrationBlocked()) return refuseMigration();
  const c = state.customers.find((x) => x.id === renameCustomerId);
  if (!c || c.deletedAt) { toast("این مشتری قابل ویرایش نیست."); closeModal(); return; }
  const name = String(new FormData(e.target).get("name") || "").trim();
  const oldName = c.name;
  const affected = state.orders.filter((o) => o.customerId === c.id).map((o) => ({ o, customer: o.customer }));
  const r = CustomerLink.renameCustomer(state, c.id, name);
  if (!r.ok) { setRenameError(r.reason); return; }
  if (!(await persist())) {
    c.name = oldName;
    affected.forEach(({ o, customer }) => { o.customer = customer; });
    setRenameError("نام ذخیره نشد؛ دوباره تلاش کنید.");
    return;
  }
  closeModal();
  renderAll();
  toast("نام مشتری تغییر کرد. سفارش‌ها همچنان به همین مشتری متصل‌اند.");
}

async function submitCustomer(e) {
  e.preventDefault();
  const d = new FormData(e.target);
  const name = REMOTE ? String(d.get("name")).trim() : CustomerMatch.clean(d.get("name")); // حالت سرور بدون تغییر
  const phone = String(d.get("phone")).trim();
  const note = String(d.get("note") || "").trim();
  if (!name) { toast("نام مشتری را وارد کنید."); return; }

  if (REMOTE) {
    const ok = await run(() => w("POST", "/customers", { id: Sync.uuid(), name, phone, note }, { title: `مشتری: ${name}`, detail: phone }), "مشتری جدید اضافه شد.");
    if (ok) { closeModal(); go("customers"); }
    return;
  }

  if (migrationBlocked()) return refuseMigration();
  // حالت محلی: نام تکراری (حتی حذف‌شده) ثبت نمی‌شود تا سفارش‌های
  // مشتری حذف‌شده به مشتری فعال تازه وصل نشوند.
  const same = CustomerMatch.sameName(state.customers, name)[0];
  if (same) {
    toast(same.deletedAt
      ? "یک مشتری حذف‌شده با همین نام وجود دارد؛ آن را از بخش «حذف‌شده‌ها» بازگردانید."
      : "مشتری دیگری با همین نام ثبت شده است.");
    return;
  }
  const newCustomer = { id: Sync.uuid(), name, phone: toFaDigits(phone), count: 0, last: "—", state: "فعال", note };
  state.customers.unshift(newCustomer);
  if (!(await persist())) { state.customers = state.customers.filter((x) => x !== newCustomer); return; }
  closeModal();
  go("customers");
  toast("مشتری جدید اضافه شد.");
}

async function submitStaff(e) {
  e.preventDefault();
  const d = new FormData(e.target);
  const name = String(d.get("name")).trim();
  const role = String(d.get("role") || "").trim();
  const phone = String(d.get("phone") || "").trim();
  if (!name) { toast("نام همکار را وارد کنید."); return; }

  if (!REMOTE) {
    const ph = StaffWages.parsePhone(phone);
    if (ph.error) { toast(ph.error); return; }
    if (staffEditId !== null) return saveStaffEdit(name, role, ph.value);
  }

  if (REMOTE && staffEditId !== null) return saveRemoteStaffEdit(name, role, phone);

  if (REMOTE) {
    const ok = await run(() => w("POST", "/staff", { id: Sync.uuid(), name, role_title: role, phone }, { title: `همکار: ${name}`, detail: role || "" }), "همکار جدید اضافه شد.");
    if (ok) { closeModal(); go("coworkers"); }
    return;
  }

  const newStaff = { id: nextId(state.staff), name, role: role || "—", phone: toFaDigits(StaffWages.parsePhone(phone).value), active: true };
  state.staff.unshift(newStaff);
  if (!(await persist())) { state.staff = state.staff.filter((x) => x !== newStaff); return; }
  closeModal();
  go("coworkers");
  toast("همکار جدید اضافه شد.");
}

// دسته‌های درآمد و هزینه جدا هستند؛ با تغییر نوع، فهرست دسته‌ها عوض می‌شود
const INCOME_CATEGORIES = ["فروش", "خدمات", "فروش الگو", "فروش محصول", "پرداخت‌های متفرقه", "سایر"];
function syncTxCategories() {
  const form = $("#txForm");
  const list = form.elements.kind.value === "income" ? INCOME_CATEGORIES : TRANSACTION_CATEGORIES;
  const sel = form.elements.category;
  const prev = sel.value;
  sel.innerHTML = list.map((c) => `<option>${esc(c)}</option>`).join("");
  sel.value = list.includes(prev) ? prev : list[0];
}

async function submitTransaction(e) {
  e.preventDefault();
  const d = new FormData(e.target);
  const amount = parseWholeAmount(d.get("amount"));
  if (amount === null || amount <= 0) {
    toast("مبلغ باید عدد صحیح و بزرگ‌تر از صفر باشد.");
    return;
  }

  if (REMOTE) {
    const dayIso = formDateToIso(d.get("date"));
    if (dayIso === undefined) { toast("تاریخ باید به شکل ۱۴۰۵/۰۸/۱۶ باشد."); return; }
    const ok = await run(() => w("POST", "/transactions", {
      id: Sync.uuid(),
      kind: d.get("kind"),
      category: d.get("category"),
      amount,
      occurred_on: dayIso,
      note: String(d.get("note") || "").trim(),
    }, { title: `تراکنش: ${toFaDigits(String(amount))} تومان`, detail: String(d.get("note") || "").trim() }), "تراکنش ثبت شد.");
    if (ok) { closeModal(); go("finance"); }
    return;
  }

  // تاریخ محلی تراکنش باید معتبر باشد؛ خالی یعنی امروز
  const dateRaw = String(d.get("date") || "").trim();
  let dateText = todayJalaliText();
  if (dateRaw) {
    const dayIso = Jalali.jalaliStringToISO(dateRaw);
    if (!dayIso) { toast("تاریخ باید معتبر و به شکل ۱۴۰۵/۰۸/۱۶ باشد."); return; }
    dateText = toFaDigits(Jalali.isoToJalaliString(dayIso));
  }

  const newTx = {
    id: nextId(state.transactions),
    date: dateText,
    kind: d.get("kind"),
    category: d.get("category"),
    amount,
    note: String(d.get("note") || "").trim(),
  };
  state.transactions.push(newTx);
  if (!(await persist())) { state.transactions = state.transactions.filter((x) => x !== newTx); return; }
  closeModal();
  go("finance");
  toast("تراکنش ثبت شد.");
}

/* ---------- انتقال داده‌های این مرورگر به سرور (یک‌باره) ---------- */

// داده‌ی ساده‌ی محلی پیش از پاک شدن حالت سرور (فقط خواندنی؛ از نسخه‌ی رمزشده یا قدیمی)
let legacyData = null;
let currentRole = null;

function legacyCounts() {
  const d = legacyData || {};
  const n = (k) => (Array.isArray(d[k]) ? d[k].length : 0);
  return { customers: n("customers"), orders: n("orders"), staff: n("staff"), transactions: n("transactions") };
}

function serverIsEmpty() {
  return !state.customers.length && !state.orders.length && !state.staff.length && !state.transactions.length;
}

function renderImport() {
  const btn = $("#importBtn");
  if (!btn) return;
  const c = legacyCounts();
  const total = c.customers + c.orders + c.staff + c.transactions;
  const show = REMOTE && currentRole === "admin" && !!legacyData && total > 0 && serverIsEmpty();
  btn.hidden = !show;
  if (show) {
    btn.textContent = `وارد کردن داده‌های این مرورگر (${toFaDigits(c.customers)} مشتری، ${toFaDigits(c.orders)} سفارش)`;
  }
}

// تاریخ شمسی ذخیره‌شده → ISO؛ «تعیین نشده» یا نامعتبر = null
function legacyDateToIso(text) {
  const v = String(text || "").trim();
  if (!v || v === "تعیین نشده") return null;
  return Jalali.jalaliStringToISO(v) || null;
}

const LEGACY_TIER = { VIP: "vip", "فعال": "active", "معمولی": "regular" };

async function importLegacy() {
  const d = legacyData;
  if (!d) return;
  if (offlineMode) { toast("برای انتقال داده باید به اینترنت وصل باشید."); return; }
  if (!serverIsEmpty()) {
    toast("سرور قبلاً داده دارد؛ انتقال دوباره انجام نمی‌شود.");
    return;
  }
  const c = legacyCounts();
  const ok = confirm(
    `این داده‌ها به سرور منتقل شوند؟\n` +
    `${c.customers} مشتری، ${c.orders} سفارش، ${c.staff} همکار، ${c.transactions} تراکنش.\n\n` +
    `شماره و تاریخ ایجاد سفارش‌ها حفظ می‌شوند.`
  );
  if (!ok) return;

  const errors = [];
  const attempt = async (label, fn) => {
    try { return await fn(); } catch (err) { errors.push(`${label}: ${err.message || "خطا"}`); return null; }
  };
  const customerIdByName = {};
  const orderIdByKey = {};  // کلید محلی سفارش (StaffWages.orderKey) → شناسه‌ی سرور
  const staffIdByLocal = {}; // شناسه‌ی محلی همکار → شناسه‌ی سرور
  const deactivate = [];     // همکاران غیرفعال پس از انتقال تخصیص‌ها و پرداخت‌ها

  for (const cu of d.customers || []) {
    const created = await attempt(`مشتری «${cu.name}»`, () => Api.createCustomer({
      name: String(cu.name || "").trim(),
      phone: toEnDigits(cu.phone || "").replace(/\s/g, "") || undefined,
      note: cu.note || undefined,
      tier: LEGACY_TIER[cu.state] || "regular",
    }));
    if (created) customerIdByName[created.name] = created.id;
  }

  for (const o of d.orders || []) {
    let customerId = customerIdByName[o.customer];
    if (!customerId) {
      const created = await attempt(`مشتری «${o.customer}»`, () => Api.createCustomer({ name: String(o.customer || "").trim() }));
      if (!created) continue;
      customerId = customerIdByName[created.name] = created.id;
    }
    // شماره‌ی اصلی از شناسه‌ی نمایشی «۱۴۰۵-۰۱۷» خوانده می‌شود
    const legacyNo = parseInt(toEnDigits(String(o.id || "")).split("-")[1], 10);
    const createdOrder = await attempt(`سفارش «${o.desc}»`, () => Api.createOrder({
      customer_id: customerId,
      type: o.type,
      description: String(o.desc || "").trim() || "-",
      price: Math.max(0, Math.round(Number(toEnDigits(String(o.price ?? 0))) || 0)),
      due_on: legacyDateToIso(o.due),
      status: o.status,
      order_no: Number.isInteger(legacyNo) && legacyNo > 0 ? legacyNo : undefined,
      created_on: legacyDateToIso(o.created) || undefined,
    }));
    if (createdOrder) orderIdByKey[StaffWages.orderKey(o)] = createdOrder.id;
  }

  for (const st of d.staff || []) {
    const created = await attempt(`همکار «${st.name}»`, () => Api.createStaff({
      name: String(st.name || "").trim(),
      role_title: st.role || "",
      phone: toEnDigits(st.phone || "") || undefined,
    }));
    if (created) staffIdByLocal[String(st.id)] = created.id;
    if (created && st.active === false) deactivate.push({ id: created.id, name: st.name, version: created.version });
  }

  // تخصیص‌ها و پرداخت دستمزد پیش از غیرفعال‌کردن همکاران (تخصیص به همکار غیرفعال رد می‌شود)
  for (const o of d.orders || []) {
    const orderId = orderIdByKey[StaffWages.orderKey(o)];
    if (!orderId) continue;
    for (const a of StaffWages.assignmentsOf(o)) {
      const staffId = staffIdByLocal[String(a.staffId)];
      if (!staffId) continue;
      await attempt(`تخصیص «${o.desc}»`, () => Api.addAssignment(orderId, { staff_id: staffId, wage: a.wage ?? null }));
    }
  }
  for (const st of d.staff || []) {
    const staffId = staffIdByLocal[String(st.id)];
    if (!staffId) continue;
    for (const p of StaffWages.wagePaymentsOf(st)) {
      await attempt(`پرداخت دستمزد «${st.name}»`, () => Api.addWagePayment(staffId, {
        amount: Math.round(Number(toEnDigits(String(p.amount ?? 0)))),
        paid_on: legacyDateToIso(p.date) || undefined,
        note: String(p.note || ""),
      }));
    }
  }
  for (const st of deactivate) {
    await attempt(`غیرفعال‌سازی «${st.name}»`, () => Api.patchStaff(st.id, { active: false, version: st.version }));
  }

  for (const t of d.transactions || []) {
    const amount = Math.round(Number(toEnDigits(String(t.amount ?? 0))));
    if (!(amount > 0)) {
      errors.push(`تراکنش ${t.date || ""}: مبلغ نامعتبر`);
      continue;
    }
    await attempt(`تراکنش ${t.date || ""}`, () => Api.createTransaction({
      kind: t.kind,
      category: String(t.category || "سایر"),
      amount,
      occurred_on: legacyDateToIso(t.date),
      note: String(t.note || ""),
    }));
  }

  const s = d.settings || {};
  await attempt("تنظیمات", () => Api.saveSettings({
    shop_name: String(s.shopName || "").trim() || undefined,
    owner_name: String(s.ownerName || "").trim(),
    phone: toEnDigits(s.phone || ""),
    address: String(s.address || "").trim(),
    currency: String(s.currency || "").trim() || undefined,
  }));

  await loadRemote();
  renderAll();
  if (errors.length) {
    alert("بعضی موارد منتقل نشدند:\n\n" + errors.slice(0, 10).join("\n") + (errors.length > 10 ? `\n… و ${errors.length - 10} مورد دیگر` : ""));
    toast("انتقال با خطا کامل شد؛ موارد ناموفق در پیام نمایش داده شدند.");
  } else {
    toast("داده‌های این مرورگر با موفقیت به سرور منتقل شدند.");
  }
}

/* ---------- اتصال رویدادها ---------- */

function bindEvents() {
  $("#loginForm").addEventListener("submit", submitLogin);
  $("#registerForm").addEventListener("submit", submitRegister);
  $("#onboardForm").addEventListener("submit", submitOnboarding);
  document.querySelectorAll("[data-auth-switch]").forEach((btn) => {
    btn.addEventListener("click", () => showAuthMode(btn.dataset.authSwitch));
  });
  $("#logoutBtn").addEventListener("click", logout);
  $("#importBtn").addEventListener("click", importLegacy);

  $$(".nav-item").forEach((b) => b.addEventListener("click", () => go(b.dataset.page)));
  $$("[data-goto]").forEach((b) => b.addEventListener("click", () => go(b.dataset.goto)));
  // منوی موبایل (Stitch): باز/بستن با همبرگر، بستن با Escape و پس از انتخاب صفحه
  const mNavBtn = $("#mNavBtn"), mNavDrawer = $("#mNavDrawer");
  if (mNavBtn && mNavDrawer) {
    const setMNav = (open) => { mNavDrawer.hidden = !open; mNavBtn.setAttribute("aria-expanded", String(open)); };
    mNavBtn.addEventListener("click", () => setMNav(mNavDrawer.hidden));
    $$("#mNavDrawer [data-goto]").forEach((b) => b.addEventListener("click", () => setMNav(false)));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !mNavDrawer.hidden) setMNav(false); });
  }
  $("#navMore").addEventListener("click", () => setMoreOpen($("#moreSheet").hidden));
  $$(".more-item").forEach((b) => b.addEventListener("click", () => go(b.dataset.page)));
  $$(".round-btn[data-page]").forEach((b) => b.addEventListener("click", () => go(b.dataset.page)));
  $("#calendar").addEventListener("click", onCalendarClick);
  $$("[data-close-more]").forEach((b) => b.addEventListener("click", () => setMoreOpen(false)));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#moreSheet").hidden) setMoreOpen(false); });

  // کلیک روی مورد نوار: فیلترها و جستجو ریست می‌شوند، صفحه‌ی سفارش‌ها باز می‌شود و ردیف مشخص می‌شود
  $("#attentionStrip").addEventListener("click", (e) => {
    const item = e.target.closest(".attention-item");
    if (!item) return;
    resetOrderFilters({ clearSearch: true });
    go("orders");
    focusOrderRow(item.dataset.orderKey);
  });

  // کلیک روی عکس در جزئیات سفارش: نمایش بزرگ‌تر
  $("#orderDetailBody").addEventListener("click", (e) => {
    const img = e.target.closest(".od-photo-grid img");
    if (img) openPhotoViewer(img.src, img.alt);
    const del = e.target.closest("[data-od-photo-del]");
    if (del) deleteRemoteOrderPhoto(del.dataset.odPhotoDel);
  });
  $("#orderDetailBody").addEventListener("change", (e) => {
    if (e.target.id === "odPhotoAdd") {
      const files = [...e.target.files];
      e.target.value = "";
      addRemoteOrderPhotos(files);
    }
  });

  $("#ordersBody").addEventListener("click", (e) => {
    const del = e.target.closest("[data-delete-order]");
    if (del) return deleteOrderRecord(del.dataset.deleteOrder);
    const det = e.target.closest("[data-order-detail]");
    if (det) openOrderDetail(det.dataset.orderDetail);
  });

  $("#orderDetailBack").addEventListener("click", () => go("orders"));
  $("#orderDetailBody").addEventListener("click", (e) => {
    if (e.target.closest("[data-od-back]")) return go("orders");
    const stBtn = e.target.closest("[data-od-status]");
    if (stBtn && state.detailKey) changeOrderStatus(state.detailKey, stBtn.dataset.odStatus || "next");
    if (e.target.closest("[data-od-edit]")) openOrderEdit(findOrderByKey(state.detailKey));
    if (e.target.closest("[data-od-pay]")) openPaymentForm(findOrderByKey(state.detailKey));
    if (e.target.closest("[data-print-order]")) printOrderReceipt(findOrderByKey(state.detailKey));
    const printPay = e.target.closest("[data-print-payment]");
    if (printPay) printPaymentReceipt(findOrderByKey(state.detailKey), printPay.dataset.printPayment);
    const voidBtn = e.target.closest("[data-pay-void]");
    if (voidBtn) openVoidForm(findOrderByKey(state.detailKey), voidBtn.dataset.payVoid);
    const od = findOrderByKey(state.detailKey);
    if (e.target.closest("[data-as-add]")) openAssignForm(od, null);
    const asEdit = e.target.closest("[data-as-edit]");
    if (asEdit) openAssignForm(od, asEdit.dataset.asEdit);
    const asRemove = e.target.closest("[data-as-remove]");
    if (asRemove) removeAssignment(od, asRemove.dataset.asRemove);
  });

  $("#customersBody").addEventListener("click", (e) => {
    const del = e.target.closest("[data-delete-customer]");
    if (del) return deleteCustomerRecord(del.dataset.deleteCustomer);
    const detailBtn = e.target.closest("[data-detail]");
    const row = e.target.closest("[data-customer]");
    if (detailBtn) showCustomer(+detailBtn.dataset.detail);
    else if (row) showCustomer(+row.dataset.customer);
  });

  $("#staffBody").addEventListener("click", (e) => {
    const det = e.target.closest("[data-staff-detail]");
    if (det) return openStaffDetail(det.dataset.staffDetail);
    const ed = e.target.closest("[data-edit-staff]");
    if (ed) return openStaffForm(swById(ed.dataset.editStaff));
    const del = e.target.closest("[data-delete-staff]");
    if (del) return deleteStaffRecord(del.dataset.deleteStaff);
    const btn = e.target.closest("[data-toggle-staff]");
    if (btn) toggleStaff(btn.dataset.toggleStaff);
  });

  $("#custDeletedBody").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-restore-customer]");
    if (btn) restoreRecord("customer", btn.dataset.restoreCustomer);
  });
  $("#orderDeletedBody").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-restore-order]");
    if (btn) restoreRecord("order", btn.dataset.restoreOrder);
  });
  $("#staffDeletedBody").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-restore-staff]");
    if (btn) restoreRecord("staff", btn.dataset.restoreStaff);
  });

  $("#txBody").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-delete-tx]");
    if (btn) deleteTransaction(btn.dataset.deleteTx);
  });

  $$(".chip[data-filter]").forEach((b) =>
    b.addEventListener("click", () => {
      $$(".chip[data-filter]").forEach((x) => x.classList.remove("selected"));
      b.classList.add("selected");
      activeOrderFilter = b.dataset.filter;
      renderOrders();
    })
  );

  $$(".chip[data-tx-filter]").forEach((b) =>
    b.addEventListener("click", () => {
      $$(".chip[data-tx-filter]").forEach((x) => x.classList.remove("selected"));
      b.classList.add("selected");
      activeTxFilter = b.dataset.txFilter;
      renderFinance();
    })
  );

  $("#orderSearch").addEventListener("input", renderOrders);
  $$('input[name="status"], input[name="kind"]').forEach((x) => x.addEventListener("change", renderOrders));

  $("#dueOnly").addEventListener("change", renderOrders);
  $("#resetFilters").addEventListener("click", () => {
    resetOrderFilters();
    renderOrders();
  });

  $("#customerSearch").addEventListener("input", renderCustomers);

  $("#addOrderBtn").addEventListener("click", () => { resetOrderFormForNew(); openModal("order"); });
  $("#addCustomerBtn").addEventListener("click", () => openModal("customer"));
  $("#addStaffBtn").addEventListener("click", () => openStaffForm(null));
  $("#reportsContent").addEventListener("change", onFinanceControl);
  $("#reportsContent").addEventListener("input", onFinanceControl);
  $("#reportsContent").addEventListener("click", (e) => { if (e.target.closest("#frApply")) renderReports(); });
  $("#staffDetailBack").addEventListener("click", () => go("coworkers"));
  $("#staffDetailBody").addEventListener("click", (e) => {
    if (e.target.closest("[data-sd-edit]")) return openStaffForm(swById(staffDetailId));
    if (e.target.closest("[data-sd-toggle]")) return toggleStaff(staffDetailId).then(refreshStaffViews);
    if (e.target.closest("[data-sd-pay]")) return openWagePayForm(swById(staffDetailId));
    const ord = e.target.closest("[data-sd-order]");
    if (ord) openOrderDetail(ord.dataset.sdOrder);
  });
  $("#wagePayForm").addEventListener("submit", submitWagePayment);
  $("#assignForm").addEventListener("submit", submitAssignment);
  $("#addTxBtn").addEventListener("click", () => openModal("tx"));
  // کارت‌های «ثبت سفارش جدید» داشبورد باید مثل دکمه‌ی «سفارش جدید» فرم را از صفر بسازند:
  // بدون این بازنشانی ویرایشگر اندازه‌ها خالی می‌ماند یا اندازه‌های سفارش قبلی را نشان می‌دهد
  $$("[data-new-order]").forEach((b) =>
    b.addEventListener("click", () => {
      resetOrderFormForNew();
      $("#orderForm [name=type]").value = b.dataset.newOrder;
      openModal("order");
    })
  );

  $$("[data-close]").forEach((b) => b.addEventListener("click", closeModal));
  $("#modalBackdrop").addEventListener("click", (e) => {
    if (e.target.id === "modalBackdrop") closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("#modalBackdrop").classList.contains("open")) closeModal();
  });

  $("#orderForm").addEventListener("submit", submitOrder);
  $("#orderForm").elements.customer.addEventListener("input", syncCustomerPick);
  $("#orderMeasureInputs").addEventListener("click", onMeasureEditorClick);
  $("#orderMeasureInputs").addEventListener("input", updateOrderMeasureSummary);
  $("#orderMeasureOpen").addEventListener("click", toggleOrderMeasurePanel);
  $("#customerMeasureEditor").addEventListener("click", onMeasureEditorClick);
  $("#customerMeasuresForm").addEventListener("submit", submitCustomerMeasures);
  $("#customerMeasuresForm").addEventListener("input", (e) => { if (e.target.name) setMeasuresFormError(e.target.name, ""); });
  $("#orderForm [name=type]").addEventListener("change", syncOrderTypeHint);
  $("#orderForm").addEventListener("input", (e) => {
    if (e.target.name) setOrderFieldError(e.target.name, "");
  });
  $("#orderPhotoInput").addEventListener("change", (e) => addOrderPhotos(e.target.files));
  $("#paymentForm").addEventListener("submit", submitPayment);
  $("#voidForm").addEventListener("submit", submitVoid);
  $("#voidForm").addEventListener("input", (e) => {
    if (e.target.name) setVoidFieldError(e.target.name, "");
  });
  $("#customerDetail").addEventListener("click", (e) => {
    const rn = e.target.closest("[data-rename-customer]");
    if (rn) return openRenameCustomer(rn.dataset.renameCustomer);
    const em = e.target.closest("[data-edit-measures]");
    if (em) return openCustomerMeasures(em.dataset.editMeasures);
    const b = e.target.closest("[data-cust-order]");
    if (b) openOrderDetail(b.dataset.custOrder);
  });
  $("#renameCustomerForm").addEventListener("submit", submitRenameCustomer);
  $("#renameCustomerForm").addEventListener("input", () => setRenameError(""));
  $("#paymentForm").addEventListener("input", (e) => {
    if (e.target.name) setPayFieldError(e.target.name, "");
  });
  $("#orderPhotoGrid").addEventListener("click", (e) => {
    const b = e.target.closest("[data-remove-photo]");
    if (b) removeOrderPhoto(b.dataset.removePhoto);
  });
  $("#orderPhotoField").hidden = !orderPhotosEnabled(); // در حالت سرور بخش عکس اصلاً نمایش داده نمی‌شود
  $("#photoCheckList").addEventListener("click", onPhotoCheckClick);
  $("#photoJournalBox").addEventListener("click", onPhotoCheckClick);
  $("#photoCheckRefresh").addEventListener("click", () => renderPhotoCheck());
  renderOrderPhotos();
  $("#customerForm").addEventListener("submit", submitCustomer);
  $("#staffForm").addEventListener("submit", submitStaff);
  $("#txForm").addEventListener("submit", submitTransaction);
  $("#txForm [name=kind]").addEventListener("change", syncTxCategories);
  $("#settingsForm").addEventListener("submit", submitSettings);
  $("#exportBtn").addEventListener("click", exportData);
  $("#exportEncryptedBtn").addEventListener("click", exportEncryptedData);
  $("#backupCheckBtn").addEventListener("click", checkBackupFile);
  $("#backupRestoreBtn").addEventListener("click", restoreVerifiedBackup);
  $("#monthlyRange").addEventListener("change", renderMonthlyChart);
  $("#backupCheckFile").addEventListener("change", () => { verifiedBackup = null; renderRestoreControls(); });
  $("#backupCheckFile").addEventListener("change", () => {
    const f = $("#backupCheckFile").files[0];
    $("#backupFileName").textContent = f ? f.name : "هنوز فایلی انتخاب نشده است";
  });
  $("#resetBtn").addEventListener("click", resetData);
  $("#downloadSnapshotBtn").hidden = !REMOTE;
  $("#downloadSnapshotBtn").addEventListener("click", downloadLatestSnapshot);
  $("#txDeletedBody").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-restore-tx]");
    if (btn) restoreTransaction(btn.dataset.restoreTx);
  });

  $("#globalSearch").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      go("orders");
      $("#orderSearch").value = e.target.value;
      renderOrders();
    }
  });
}

// حالت محلی: داده‌ی رمزشده قبل از هر رندر و قبل از فعال شدن رویدادها خوانده می‌شود،
// تا هیچ تغییری روی داده‌ی نمونه (قبل از خواندن واقعی) ذخیره نشود.
async function bootLocal() {
  const st = await LocalStore.init({
    storage: localStorage,
    target: state,
    seed: cloneSeed,
    onError: () => toast(STORE_ERROR_MSG),
    // پیش از آماده‌شدن: ثبت‌های نیمه‌کاره‌ی عکس بررسی می‌شوند و تا پایان آن هیچ نوشتنی پذیرفته نمی‌شود
    beforeReady: recoverPhotosOnBoot,
  });
  bindEvents();
  // اعداد ثابت و غیرواقعی (درصد رشد و شمارش‌های بدون معیار) فقط در حالت محلی حذف می‌شوند
  document.querySelectorAll("[data-static-figure]").forEach((el) => el.remove());
  document.body.dataset.ready = "true"; // رویدادها فعال شده‌اند؛ پیش از این کلیک‌ها نادیده گرفته می‌شوند
  // اگر نوشتنی هنوز به localStorage نرسیده، یا تغییری فقط در حالت فقط‌نشست مانده، بستن صفحه از بین می‌رود؛ مرورگر تأیید می‌خواهد
  window.addEventListener("beforeunload", (e) => {
    if (LocalStore.pendingCount() > 0 || LocalStore.getStatus().sessionDirty) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  LocalStore.subscribe(renderSaveIndicator); // وضعیت واقعی نوشتن؛ «ذخیره شد» فقط بعد از بازخوانی موفق
  renderBackupReminder();
  $("#recoveryImport").addEventListener("click", importLegacyData);
  $("#recoveryUndo").addEventListener("click", undoRecovery);
  $("#internalCheckBtn").addEventListener("click", checkInternalBackup);
  $("#releasePrepareBtn").addEventListener("click", prepareInternalRelease);
  $("#releaseVerifyBtn").addEventListener("click", verifyInternalRelease);
  $("#releaseConfirm").addEventListener("change", refreshRelease);
  $("#releaseFile").addEventListener("change", onVerifyInputChanged);
  $("#releaseVerifyPass").addEventListener("input", onVerifyInputChanged);
  $("#releaseReleaseBtn").addEventListener("click", releaseInternalBackup);
  $("#releaseCancelBtn").addEventListener("click", cancelInternalRelease);
  refreshPersistence(); // درخواست ماندگاری؛ غیرهمزمان و بدون توقف برنامه
  if (st.locked) {
    showLocalLock(st);
    return;
  }
  renderSessionBanner(st.sessionOnly, st.reason === "key_unpersistable" ? KEY_UNPERSISTABLE_TEXT : LOCAL_SESSION_TEXT);
  if (st.migrationPending) toast("انتقال به حالت رمزشده کامل نشد؛ نسخه‌ی ساده‌ی قبلی دست‌نخورده مانده است.");
  if (st.staleLegacy) toast("یک نسخه‌ی ساده‌ی قدیمی از داده روی این دستگاه مانده و دست‌نخورده است. از بخش «بازیابی» در تنظیمات می‌توانید آن را بررسی کنید.");
  if (st.legacyKept && st.sessionOnly) toast("نسخه‌ی ساده‌ی قدیمی روی این دستگاه دست‌نخورده مانده و در این مرورگر منتقل نشده است.");
  await ensureCustomerIds();
  renderAll();
  renderRecovery();
  renderSnapshots();
}

// مهاجرت شناسه‌ی پایدار مشتری (حالت محلی). قبل از هر نوشتن، نسخه‌ی رمزشده‌ی داده‌ی فعلی گرفته و تأیید می‌شود.
// اگر داده مبهم باشد یا پشتیبان تأیید نشود، هیچ تغییری انجام نمی‌شود و تغییر مشتری و سفارش متوقف می‌ماند.
// نشانه‌ی ساده‌ی این‌که این دستگاه قبلاً مهاجرت شده است. فقط یک زمان است، بدون محتوای داده.
const MIGRATED_MARK_KEY = "dokhtyar.customerIds.v1";
function readMigratedMark() {
  try { return localStorage.getItem(MIGRATED_MARK_KEY) !== null; } catch (err) { return false; }
}
function writeMigratedMark() {
  // از مسیر دروازه‌ی نوشتن (قفل و بازخوانی). بدون آن فقط محافظ کم‌پوشش‌تر است.
  return LocalStore.setAuxMarker(MIGRATED_MARK_KEY, JSON.stringify({ at: Date.now() })).then(() => {}, () => {});
}

// explicit: فقط برای بازیابی‌هایی که کاربر صریحاً انجام داده (فایل، نسخه‌ی پیش از مهاجرت، ورود داده‌ی قدیمی، جابه‌جایی)
async function ensureCustomerIds(opts = {}) {
  if (REMOTE) return;
  const p = CustomerLink.plan(state, () => Sync.uuid());
  if (p.status === "migrated") {
    writeMigratedMark();
    localMigration = { status: "ok", reasons: [] };
  } else if (p.status === "blocked") {
    localMigration = { status: "blocked", reasons: p.reasons };
  } else {
    if (CustomerLink.staleWriteBlocked(p.status, readMigratedMark(), Boolean(opts.explicit))) {
      // داده‌ی قبلاً مهاجرت‌شده حالا قدیمی است: احتمالاً یک تب قدیمی روی آن نوشته. چیزی تغییر نمی‌کند.
      localMigration = {
        status: "blocked",
        reasons: ["این داده قبلاً به ساختار جدید رفته بود، اما الان ساختار قدیمی دارد. احتمالاً یک تب قدیمی برنامه روی آن نوشته است. هیچ تغییری انجام نشد. برای ادامه، از «تنظیمات › نسخه‌های پیش از مهاجرت» یک نسخه را بازیابی کنید"],
      };
      return renderMigration();
    }
    try {
      await LocalStore.snapshotBeforeMigration(new Date().toISOString().replace(/[:.]/g, "-"));
    } catch (err) {
      localMigration = { status: "blocked", reasons: [err.message || "مهاجرت انجام نشد"] };
      return renderMigration();
    }
    // داده‌ی قبلی تا تأیید نوشتن در حافظه می‌ماند؛ اگر نوشتن تأیید نشود، همان برگردانده می‌شود
    const previous = { customers: state.customers, orders: state.orders };
    state.customers = p.customers;
    state.orders = p.orders;
    const saved = await LocalStore.saveConfirmed(state);
    if (saved) {
      writeMigratedMark();
      localMigration = { status: "ok", reasons: [] };
      toast("شناسه‌ی پایدار برای مشتری‌ها ساخته شد. نسخه‌ی پیش از مهاجرت نگه داشته شد.");
    } else {
      state.customers = previous.customers;
      state.orders = previous.orders;
      const reason = LocalStore.getWriteStatus().error || "ذخیره نشد";
      localMigration = { status: "blocked", reasons: [`ذخیره‌ی داده‌ی مهاجرت‌یافته تأیید نشد؛ داده‌ی قبلی سر جایش است (${reason})`] };
    }
  }
  renderMigration();
}

// نسخه‌های پیش از مهاجرت: فهرست، شمارش (فقط خواندن) و بازیابی با دو تأیید صریح
function renderSnapshots() {
  const box = $("#snapshotList");
  if (!box) return;
  box.innerHTML = "";
  const list = REMOTE ? [] : LocalStore.listSnapshots();
  box.hidden = list.length === 0;
  for (const item of list) {
    const row = document.createElement("div");
    row.className = "snapshot-row";
    const label = document.createElement("span");
    label.textContent = item.when ? `نسخه‌ی ${new Date(item.when).toLocaleString("fa-IR", { timeZone: "Asia/Tehran" })}` : "نسخه‌ی بدون زمان";
    const info = document.createElement("span");
    info.className = "muted";
    info.textContent = "در حال خواندن…";
    const btn = document.createElement("button");
    btn.className = "secondary-btn";
    btn.type = "button";
    btn.textContent = "بازیابی از این نسخه…";
    btn.addEventListener("click", () => restoreSnapshot(item.key));
    row.append(label, info, btn);
    box.append(row);
    LocalStore.snapshotSummary(item.key).then(
      (c) => { info.textContent = `مشتری ${toFaDigits(c.customers)} · سفارش ${toFaDigits(c.orders)}`; },
      () => { info.textContent = "این نسخه قابل خواندن نیست"; btn.disabled = true; },
    );
  }
}

// بازیابی از نسخه‌ی پیش از مهاجرت. هیچ‌چیز خودکار نیست: با دو تأیید صریح، و داده‌ی فعلی پیش از آن محافظت می‌شود.
async function restoreSnapshot(key) {
  const blocked = await LocalStore.restoreGate();
  if (blocked) return setBackupMsg(blocked, true);
  let c;
  try { c = await LocalStore.snapshotSummary(key); } catch (err) { return setBackupMsg(err.message, true); }
  if (!confirm(`داده‌ی فعلی با نسخه‌ی پیش از مهاجرت جایگزین می‌شود (مشتری ${c.customers}، سفارش ${c.orders}). تغییرهایی که بعد از مهاجرت ثبت شده‌اند از داده‌ی فعلی برداشته می‌شوند. خود داده‌ی فعلی در پشتیبان محافظت‌شده نگه داشته می‌شود و هیچ‌چیز حذف نمی‌شود. ادامه می‌دهید؟`)) {
    return setBackupMsg("بازیابی انجام نشد؛ چیزی تغییر نکرد.", true);
  }
  if (prompt("برای تأیید، کلمه‌ی «بازیابی» را بنویسید:") !== "بازیابی") {
    return setBackupMsg("بازیابی انجام نشد؛ چیزی تغییر نکرد.", true);
  }
  try {
    await LocalStore.restoreFromSnapshot(key);
    await ensureCustomerIds({ explicit: true }); // داده‌ی قدیمی دوباره با ساختار جدید مهاجرت می‌شود؛ شناسه‌ها تازه ساخته می‌شوند
    renderAll();
    renderRecovery();
    renderSnapshots();
    const migrated = localMigration.status === "ok";
    setBackupMsg(`داده از نسخه‌ی پیش از مهاجرت بازیابی شد${migrated ? " و با ساختار جدید دوباره مهاجرت شد" : ""}. داده‌ی قبلی در پشتیبان محافظت‌شده است.`, false);
  } catch (err) {
    setBackupMsg(err.message || "بازیابی انجام نشد؛ چیزی تغییر نکرد.", true);
  }
}

function renderMigration() {
  const el = $("#migrationText");
  if (!el) return;
  const blocked = localMigration.status === "blocked";
  el.hidden = !blocked;
  el.textContent = blocked
    ? "تغییر مشتری و سفارش متوقف است: " + localMigration.reasons.join("؛ ") + ". داده‌ها دست‌نخورده‌اند. پشتیبان JSON بگیرید و موضوع را بررسی کنید."
    : "";
}

const SAVE_TEXT = {
  saving: "در حال ذخیره…",
  busy: "در حال بازیابی…",
  saved: "ذخیره شد",
  session: "فقط در این صفحه",
};

function renderSaveIndicator(st) {
  const el = $("#saveIndicator");
  const text = st.state === "error" ? (st.error || "ذخیره نشد") : SAVE_TEXT[st.state];
  el.hidden = !text;
  el.textContent = text || "";
  el.dataset.state = st.state;
}

const LOCAL_SESSION_TEXT = "ذخیره‌ی دائمی در این مرورگر فعال نیست؛ داده فقط تا بستن این صفحه می‌ماند. پیش از خروج، پشتیبان JSON بگیرید.";
const KEY_UNPERSISTABLE_TEXT = "این مرورگر نمی‌تواند کلید رمزنگاری را روی این دستگاه نگه دارد؛ داده فقط تا بستن این صفحه می‌ماند. پیش از خروج، پشتیبان JSON یا رمزشده بگیرید.";
const SERVER_SESSION_TEXT = "این مرورگر IndexedDB ندارد؛ تغییرات آفلاین فقط تا بستن این صفحه نگه داشته می‌شوند و پیش از خروج همگام نشده‌اند.";

function renderSessionBanner(on, text) {
  const banner = $("#sessionBanner");
  banner.hidden = !on;
  $("#sessionBannerText").textContent = text;
}

// وضعیت ماندگاری داده در بخش «داده‌ها» تنظیمات (فقط حالت محلی)
const PERSIST_TEXT = {
  granted: "ماندگاری داده: فعال است. مرورگر داده را خودکار پاک نمی‌کند؛ با این حال پشتیبان JSON را منظم نگه دارید.",
  denied: "ماندگاری داده: مرورگر اجازه‌ی ماندگاری دائمی نداد. داده ممکن است در شرایط کمبود فضا پاک شود؛ پشتیبان JSON را منظم دانلود کنید.",
  unsupported: "ماندگاری داده: این مرورگر درخواست ماندگاری را پشتیبانی نمی‌کند. پشتیبان JSON را منظم دانلود کنید.",
};
async function refreshPersistence() {
  const info = await LocalStore.requestPersistence();
  const el = $("#persistText");
  if (!el) return;
  el.textContent = PERSIST_TEXT[!info.supported ? "unsupported" : info.persisted ? "granted" : "denied"];
  el.hidden = false;
}

// بخش بازیابی: داده‌ی قدیمی مانده یا پشتیبان موجود است
function renderRecovery() {
  const panel = $("#recoveryPanel");
  const info = LocalStore.recoveryInfo();
  panel.hidden = !info;
  if (!info) return;
  const counts = (c) => (c ? `مشتری ${c.customers} · سفارش ${c.orders} · همکار ${c.staff} · تراکنش ${c.transactions}` : "—");
  $("#recoveryText").textContent = info.legacyPresent
    ? (info.legacyCorrupt
      ? "یک نسخه‌ی ساده‌ی قدیمی خراب روی این دستگاه مانده و دست‌نخورده است."
      : "یک نسخه‌ی ساده‌ی قدیمی از داده روی این دستگاه مانده است. ممکن است تغییراتی باشد که بعد از مهاجرت در یک زبانه‌ی قدیمی ثبت شده.")
    : "یک پشتیبان از داده‌ی قبلی در این مرورگر نگه داشته شده است.";
  $("#recoveryCounts").textContent = `داده‌ی فعلی: ${counts(info.currentCounts)}` + (info.legacyCounts ? `\nنسخه‌ی قدیمی: ${counts(info.legacyCounts)}` : "");
  $("#recoveryImport").hidden = !info.legacyPresent || info.legacyCorrupt || info.backupExists;
  $("#recoveryUndo").hidden = !info.backupExists;
  $("#internalCheckBtn").hidden = !info.backupExists;
  if (!info.backupExists) {
    $("#internalState").hidden = true;
    $("#releaseBox").hidden = true;
  }
}

/* ---------- پشتیبان داخلی: بررسی و آزادسازی امن (P0 تا P2) ----------
   فقط با درخواست کاربر اجرا می‌شود؛ هنگام راه‌اندازی هیچ‌چیز بررسی یا تغییر نمی‌شود. */
const INTERNAL_STATE_TEXT = {
  S0: "پشتیبان داخلی وجود ندارد.",
  S1: "پشتیبان داخلی با داده‌ی فعلی یکسان است. بازگردانی از فایل‌ها ممکن است و هیچ داده‌ای از بین نمی‌رود.",
  S2: "پشتیبان داخلی با داده‌ی فعلی فرق دارد و تنها نسخه‌ی داخلی داده‌ی قبلی است. تا وقتی فایل نگهداری آن را بررسی نکرده‌اید، حذف نمی‌شود.",
  S3: "فقط یک پشتیبان داخلی مانده و داده‌ی فعلی نیست. از این بخش بازگردانی انجام نمی‌شود.",
  S4: "پشتیبان داخلی قابل‌خواندن نیست و دست‌نخورده مانده است. داده‌ی فعلی سالم است.",
  S5: "وضعیت پشتیبان داخلی الان قابل‌تشخیص نیست؛ چیزی تغییر نکرد. کمی بعد دوباره بررسی کنید.",
  S6: "داده‌ی فعلی قابل‌خواندن نیست؛ بازگردانی انجام نمی‌شود.",
};
const RELEASE_PASS_HINT = "گذرواژه‌ی فایل نگهداری روی این دستگاه ذخیره نمی‌شود. اگر آن را فراموش کنید، این فایل دیگر باز نمی‌شود.";

function fmtCounts(c) {
  return c ? `مشتری ${c.customers} · سفارش ${c.orders} · همکار ${c.staff} · تراکنش ${c.transactions}` : "—";
}

function releaseMsg(text, isError) {
  const el = $("#releaseMsg");
  el.textContent = text;
  el.dataset.error = isError ? "1" : "0";
}

// تأیید فقط در همین نشست صفحه معتبر است. با تغییر فایل یا گذرواژه‌ی بررسی، باطل می‌شود و دوباره باید بررسی شود.
let releaseSessionSha = null;

async function checkInternalBackup() {
  const el = $("#internalState");
  el.hidden = false;
  let st;
  try {
    st = await LocalStore.backupState();
  } catch (err) {
    st = { state: "S5" };
  }
  let text = INTERNAL_STATE_TEXT[st.state] || INTERNAL_STATE_TEXT.S5;
  if (st.state === "S1" || st.state === "S2") {
    text += `\nداده‌ی فعلی: ${fmtCounts(st.v3Counts)}\nپشتیبان داخلی: ${fmtCounts(st.bakCounts)}`;
  }
  el.textContent = text;
  $("#releaseBox").hidden = st.state !== "S2";
  if (st.state === "S2") await refreshRelease();
}

async function refreshRelease() {
  let s = await LocalStore.pendingReleaseStatus();
  if (s.status === "verified" && releaseSessionSha !== s.fileSha256) {
    // تأیید مربوط به نشست قبلی صفحه است؛ باید دوباره انجام شود
    try { await LocalStore.revokePendingVerification(); } catch (err) { /* وضعیت بعدی را می‌خوانیم */ }
    s = await LocalStore.pendingReleaseStatus();
  }
  if (s.cleaned) toast("یک رکورد آماده‌سازی قبلی که پشتیبانش دیگر نبود پاک شد؛ داده‌ها دست‌نخورده‌اند.");
  const TEXT = {
    none: "هنوز فایل نگهداری ساخته نشده است.",
    pending: `فایل «${s.fileName || ""}» ساخته شده و هنوز بررسی نشده است. فایل را انتخاب و بررسی کنید.`,
    verified: `فایل «${s.fileName || ""}» در همین نشست بررسی و تأیید شده است. برای آزادسازی، تیک تأیید را بزنید.`,
    invalid: "رکورد آماده‌سازی قبلی معتبر نیست (کلید مرورگر تغییر کرده یا رکورد خراب است). داده‌ها دست‌نخورده‌اند؛ دوباره فایل نگهداری بسازید.",
    unknown: "وضعیت آماده‌سازی الان قابل‌تشخیص نیست؛ چیزی تغییر نکرد. دوباره تلاش کنید.",
  };
  $("#releasePendingText").textContent = TEXT[s.status] || TEXT.unknown;
  $("#releaseCancelBtn").hidden = s.status === "none" || s.status === "unknown";
  const verifiedNow = s.status === "verified" && releaseSessionSha === s.fileSha256;
  if (!verifiedNow) $("#releaseConfirm").checked = false;
  $("#releaseConfirm").disabled = !verifiedNow;
  $("#releaseReleaseBtn").disabled = !(verifiedNow && $("#releaseConfirm").checked);
}

// تغییر فایل یا گذرواژه‌ی بررسی: تأیید همین نشست باطل می‌شود
async function onVerifyInputChanged() {
  if (releaseSessionSha === null) return;
  releaseSessionSha = null;
  $("#releaseConfirm").checked = false;
  try { await LocalStore.revokePendingVerification(); } catch (err) { /* وضعیت بعدی را می‌خوانیم */ }
  releaseMsg("فایل یا گذرواژه‌ی بررسی تغییر کرد؛ تأیید قبلی باطل شد. دوباره فایل را بررسی کنید.", true);
  await refreshRelease();
}

async function prepareInternalRelease() {
  const p1 = $("#releasePass1").value;
  const p2 = $("#releasePass2").value;
  const min = BackupCrypto.MIN_PASSWORD_CHARS;
  if (p1 !== p2) return releaseMsg("دو گذرواژه یکسان نیستند.", true);
  if ([...p1].length < min) return releaseMsg(`گذرواژه باید حداقل ${toFaDigits(min)} نویسه باشد.`, true);
  if (!confirm(`یک فایل نگهداری رمزدار ساخته و دانلود می‌شود. ${RELEASE_PASS_HINT} ادامه می‌دهید؟`)) return;
  releaseSessionSha = null; // رکورد جدید جایگزین هر تأیید قبلی می‌شود
  try {
    const prep = await LocalStore.pendingReleasePrepare();
    const fileName = `dokhtyar-backup-internal-${new Date().toISOString().slice(0, 10)}.json`;
    const text = await BackupCrypto.encryptBackup(prep.plainText, p1);
    const fileSha256 = await LocalStore.sha256Hex(new TextEncoder().encode(text));
    // رکورد باید پیش از دانلود ثبت شود؛ اگر ثبت شکست بخورد، فایلی دانلود نمی‌شود
    await LocalStore.registerPendingRelease({
      fileSha256,
      fileName,
      plainDigest: prep.plainDigest,
      counts: prep.counts,
      createdAt: new Date().toISOString(),
    });
    downloadText(fileName, text);
    $("#releasePass1").value = "";
    $("#releasePass2").value = "";
    releaseMsg("فایل ساخته و دانلود شد. آن را در جای امنی نگه دارید، سپس همان فایل را در همین بخش انتخاب و بررسی کنید. برنامه نمی‌تواند تضمین کند فایل در محل امن شما باقی می‌ماند.", false);
  } catch (err) {
    releaseMsg(err.message || "فایل نگهداری ساخته نشد؛ چیزی تغییر نکرد.", true);
  } finally {
    await refreshRelease();
  }
}

async function verifyInternalRelease() {
  const file = $("#releaseFile").files[0];
  const pass = $("#releaseVerifyPass").value;
  if (!file) return releaseMsg("ابتدا همان فایل نگهداری را انتخاب کنید.", true);
  if (file.size > 50 * 1024 * 1024) return releaseMsg("فایل بیش از حد بزرگ است.", true);
  if (!pass) return releaseMsg("گذرواژه‌ی همان فایل را وارد کنید.", true);
  releaseSessionSha = null;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const decoded = await BackupCrypto.decryptBackup(new TextDecoder().decode(bytes), pass);
    const r = await LocalStore.verifyPendingRelease({ fileBytes: bytes, plainText: decoded.plainText });
    $("#releaseVerifyPass").value = "";
    if ($("#releaseFile").files[0] !== file) {
      // فایل در حین بررسی عوض شده: تأیید این فایل معتبر نیست
      try { await LocalStore.revokePendingVerification(); } catch (err) { /* وضعیت بعدی را می‌خوانیم */ }
      releaseMsg("فایل انتخاب‌شده در این مدت تغییر کرد؛ تأیید باطل شد. دوباره بررسی کنید.", true);
    } else {
      releaseSessionSha = r.fileSha256;
      releaseMsg(`فایل بررسی و تأیید شد (${fmtCounts(r.counts)}). هیچ داده‌ای تغییر نکرد. برای آزادسازی، تیک تأیید را بزنید.`, false);
    }
  } catch (err) {
    releaseMsg(err instanceof BackupCrypto.BackupError ? backupErrorText(err) : (err.message || "بررسی انجام نشد؛ چیزی تغییر نکرد."), true);
  } finally {
    await refreshRelease();
  }
}

async function releaseInternalBackup() {
  if (!$("#releaseConfirm").checked || releaseSessionSha === null) return refreshRelease();
  if (!confirm("پشتیبان داخلی حذف می‌شود. داده‌ی قبلی فقط در فایل نگهداری شما باقی می‌ماند. ادامه می‌دهید؟")) return;
  try {
    await LocalStore.releasePendingBackup(releaseSessionSha);
    releaseSessionSha = null;
    $("#releaseConfirm").checked = false;
    releaseMsg("پشتیبان داخلی آزاد شد. از این به بعد بازگردانی دوباره ممکن است.", false);
    await checkInternalBackup();
    renderRecovery();
    renderRestoreControls();
  } catch (err) {
    releaseMsg(err.message || "آزادسازی انجام نشد؛ چیزی حذف نشد.", true);
    await refreshRelease();
  }
}

async function cancelInternalRelease() {
  releaseSessionSha = null;
  try {
    await LocalStore.cancelPendingRelease();
    $("#releaseConfirm").checked = false;
    releaseMsg("آماده‌سازی لغو شد. پشتیبان داخلی دست‌نخورده است.", false);
  } catch (err) {
    releaseMsg(err.message || "لغو انجام نشد.", true);
  }
  await refreshRelease();
}

async function importLegacyData() {
  if (!confirm("داده‌ی فعلی با نسخه‌ی ساده‌ی قدیمی جایگزین می‌شود. داده‌ی فعلی پیش از آن، رمزشده در پشتیبان نگه داشته می‌شود و هیچ‌چیز حذف نمی‌شود. ادامه می‌دهید؟")) return;
  if (prompt("برای تأیید، کلمه‌ی «ورود» را بنویسید:") !== "ورود") {
    toast("بازیابی انجام نشد.");
    return;
  }
  try {
    const counts = await LocalStore.importLegacy();
    await ensureCustomerIds({ explicit: true });
    renderAll();
    toast(`داده‌ی قدیمی بازیابی شد (مشتری ${counts.customers}). داده‌ی قبلی در پشتیبان است.`);
  } catch (err) {
    toast(err.message);
  }
  renderRecovery();
}

async function undoRecovery() {
  if (!confirm("داده‌ی فعلی و پشتیبان جابه‌جا می‌شوند. هیچ‌چیز حذف نمی‌شود. ادامه می‌دهید؟")) return;
  try {
    await LocalStore.swapWithBackup();
    await ensureCustomerIds({ explicit: true });
    renderAll();
    toast("جابه‌جایی انجام شد.");
  } catch (err) {
    toast(err.message);
  }
  renderRecovery();
}

const LOCK_REASON = {
  key_missing: "کلید رمزنگاری این مرورگر پیدا نشد.",
  decrypt_failed: "داده‌ی رمزشده با کلید این مرورگر باز نمی‌شود.",
  corrupt: "ساختار داده‌ی ذخیره‌شده خراب است.",
  no_vault: "این مرورگر IndexedDB ندارد، پس داده‌ی رمزشده‌ی ذخیره‌شده را نمی‌توان باز کرد. با مرورگری که IndexedDB دارد باز کنید؛ هیچ‌چیز حذف نشده است.",
  vault_unavailable: "مرورگر در این لحظه به کلید رمزنگاری دسترسی ندارد. صفحه را دوباره باز کنید؛ هیچ داده‌ای حذف نشده است.",
};

function showLocalLock(st) {
  $("#localLockReason").textContent = LOCK_REASON[st.reason] || "داده‌ی ذخیره‌شده قابل خواندن نیست.";
  // خطای موقت دسترسی به کلید، حذف را پیشنهاد نمی‌کند
  $("#localDeleteBtn").hidden = st.reason === "vault_unavailable" || st.reason === "no_vault";
  $("#localLock").hidden = false;
  $("#localDeleteBtn").addEventListener("click", deleteLocalUnreadable);
}

// حذف فقط پاکت رمزشده‌ی ناخوانا؛ با دو تأیید جداگانه، و تنها وقتی که داده واقعاً قابل‌خواندن نیست
async function deleteLocalUnreadable() {
  if (!confirm("هشدار: داده‌ی رمزشده‌ی این مرورگر با کلید فعلی باز نمی‌شود. با حذف آن، این داده برای همیشه از بین می‌رود و قابل بازیابی نیست. داده‌ی قابل‌خواندن یا نسخه‌ی ساده‌ی قدیمی حذف نمی‌شود. ادامه می‌دهید؟")) return;
  const typed = prompt("برای تأیید نهایی، کلمه‌ی «حذف» را دقیقاً وارد کنید:");
  if (typed !== "حذف") { toast("حذف انجام نشد."); return; }
  try {
    await LocalStore.deleteUnreadable();
  } catch (err) {
    toast(err.message || "حذف انجام نشد.");
    return;
  }
  location.reload();
}

async function boot() {
  if (!REMOTE) {
    await bootLocal();
    return;
  }
  bindEvents();
  document.body.dataset.ready = "true";
  // حالت سرور: داده‌ی محلی برای انتقال نگه داشته می‌شود و نمایش داده نمی‌شود.
  // مهاجرت ساده→رمزشده همین‌جا هم انجام می‌شود (بدون اعمال روی state).
  await LocalStore.init({ storage: localStorage, target: null, seed: cloneSeed, onError: () => {} }).catch(() => {});
  if (!Sync.isPersistent()) {
    renderSessionBanner(true, SERVER_SESSION_TEXT);
    // بدون IndexedDB، تغییرهای در صف‌مانده فقط در همین صفحه‌اند؛ پیش از بستن صفحه هشدار بده
    window.addEventListener("beforeunload", (e) => {
      if (Sync.unsentSessionCount() > 0) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
  }
  legacyData = await LocalStore.readPlain().catch(() => null);
  state.orders = [];
  state.customers = [];
  state.staff = [];
  state.transactions = [];
  renderAll();
  // داده‌ی قدیمی ساده را یک‌بار رمز کن (ایمن و تکرارشونده)، سپس خروج‌های ناتمام را با نشست قدیمی کامل کن
  await Sync.migrateLocalData().catch(() => {});
  await Sync.finishPendingLogouts().catch(() => {});
  let online = true;
  try {
    const me = await Api.me();
    currentRole = me.user?.role || null;
    if (await Sync.hasPendingLogout(me.user?.id)) {
      // خروج قبلی هنوز ثبت نشده: کاربر را دوباره وارد نمی‌کنیم
      showGate();
      renderAll();
      toast("خروج قبلی هنوز روی سرور ثبت نشده؛ با اتصال دوباره تلاش می‌شود.");
      return;
    }
    await Sync.beginSession(me.user?.id);
  } catch (err) {
    if (!Sync.isNetworkError(err)) {
      // نشست پایان یافته: نشانه‌ی کاربر پاک می‌شود، داده‌ی صف حذف نمی‌شود
      await Sync.endSession();
      showGate();
      renderAll();
      return;
    }
    online = false;
    // بدون اینترنت فقط داده‌ی کاربر آخرین نشست نمایش داده می‌شود
    const last = await Sync.lastScope();
    if (!last) {
      showGate();
      renderAll();
      toast("برای ورود به اینترنت نیاز است.");
      return;
    }
    Sync.restoreScope(last);
  }
  try {
    await loadRemote();
    await finishAuthGate();
  } catch (err) {
    showGate();
    if (Sync.isNetworkError(err)) toast("اتصال به اینترنت نیست و نسخه‌ی ذخیره‌شده‌ای روی این دستگاه نیست.");
  }
  renderAll();
  renderSync().catch(() => {});
  if (online) syncNow();
}

/* ---------- فاز ۳: PWA ---------- */

// به‌روزرسانی سرویس‌ورکر هرگز صفحه را خودکار بارگذاری مجدد نمی‌کند. کاربر فقط با دکمه‌ی «تازه‌سازی» اعمال می‌کند.
function registerServiceWorker() {
  if (!("serviceWorker" in navigator) || !/^https?:$/.test(location.protocol)) return;
  $("#updateRefreshBtn")?.addEventListener("click", refreshForUpdate);
  let hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    // فقط وقتی صفحه از قبل کنترل می‌شد: کدِ در حال اجرا ممکن است از نسخه‌ی کنونی سرویس‌ورکر عقب باشد
    if (hadController) showUpdateBanner();
    hadController = true;
  });
  navigator.serviceWorker.register("sw.js").then(
    (reg) => {
      reg.addEventListener("updatefound", () => {
        const worker = reg.installing;
        worker?.addEventListener("statechange", () => {
          if (worker.state === "installed" && navigator.serviceWorker.controller) {
            toast("نسخه‌ی جدید دوخت‌یار آماده است؛ با تازه‌سازی اعمال می‌شود.");
            showUpdateBanner();
          }
        });
      });
    },
    () => {}
  );
}

function showUpdateBanner() {
  const banner = $("#updateBanner");
  if (banner) banner.hidden = false;
}

// مواردی که با بارگذاری مجدد از بین می‌روند؛ اگر چیزی باشد، کاربر باید صریح تأیید کند
function unsavedWorkReasons() {
  const reasons = [];
  const st = LocalStore.getStatus();
  if ($("#modalBackdrop").classList.contains("open")) reasons.push("فرم باز");
  if (orderPhotoDrafts.length > 0) reasons.push(`${toFaDigits(orderPhotoDrafts.length)} عکس انتخاب‌شده`);
  const pending = LocalStore.pendingCount();
  if (pending > 0) reasons.push(`${toFaDigits(pending)} تغییر در انتظار ذخیره`);
  if (st.sessionDirty) reasons.push("تغییرهای حالت موقت که ذخیره نشده‌اند");
  return reasons;
}

async function refreshForUpdate() {
  // ابتدا نوشتن‌های در صف تمام می‌شوند؛ سپس موارد باقی‌مانده فهرست می‌شوند
  try { await LocalStore.flush(); } catch (_) {}
  const reasons = unsavedWorkReasons();
  if (reasons.length > 0 && !confirm(`با تازه‌سازی این موارد از بین می‌روند: ${reasons.join("، ")}. ادامه می‌دهید؟`)) return;
  location.reload();
}

function bindConnectionStatus() {
  const show = () => {
    const offline = !navigator.onLine;
    document.body.classList.toggle("is-offline", offline);
    if (offline) toast("اتصال اینترنت قطع است؛ تغییرات روی این دستگاه ذخیره می‌شوند.");
  };
  window.addEventListener("offline", show);
  window.addEventListener("online", () => {
    toast("اتصال برقرار شد.");
    // خروج ناتمام کاربری که از صفحه‌ی ورود خارج شده هم اینجا کامل می‌شود
    Sync.finishPendingLogouts().catch(() => {});
    syncNow();
  });
  if (!navigator.onLine) show();
}

registerServiceWorker();
bindConnectionStatus();
bindSyncPanel();
boot();

// بعد از به‌روزرسانی، سرویس‌ورکر تب‌های باز را با ?nv=<نسخه> دوباره بارگذاری می‌کند. این‌جا پیام می‌دهیم و نشانی را تمیز می‌کنیم.
function announceUpdate() {
  let url;
  try { url = new URL(location.href); } catch (err) { return; }
  const version = url.searchParams.get("nv");
  if (!version) return;
  url.searchParams.delete("nv");
  try { history.replaceState(null, "", url.pathname + url.search + url.hash); } catch (err) { /* نشانی همان می‌ماند */ }
  setTimeout(() => toast(`نسخه‌ی جدید (${version}) بارگذاری شد. نسخه‌ی قدیمی برنامه که در تب دیگری باز بود، بسته شد.`), 400);
}
announceUpdate();

