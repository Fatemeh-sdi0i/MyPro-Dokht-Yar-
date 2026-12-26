/*
 * داده‌های نمونه (seed)، ذخیره‌سازی محلی و توابع کمکی مشترک.
 * فاز ۲: داده‌ها در localStorage ذخیره می‌شوند (فقط همین مرورگر). از نسخه‌ی رمزشده‌ی v3 (local-store.js) خوانده و نوشته می‌شوند.
 * در فاز بعدی (بک‌اند) این بخش با API جایگزین می‌شود.
 */

// فقط برای داده‌ی نمونه و فیکسچر تست. برنامه تاریخ امروز را از todayJalaliText می‌گیرد (ساعت دستگاه).
const TODAY_JALALI = "۱۴۰۵/۰۸/۲۶"; // ۱۴۰۵/۰۸/۲۶ = ۲۰۲۶-۱۱-۱۷

// امروز شمسی با ارقام فارسی بر اساس ساعت دستگاه
function todayJalaliText(now = new Date()) {
  return toFaDigits(Jalali.todayJalali(now));
}

const ORDER_STATUS = {
  waiting: "در انتظار شروع",
  progress: "در حال دوخت",
  ready: "آماده تحویل",
  delivered: "تحویل شده",
  cancelled: "لغو شده",
};

const ORDER_TYPE = { sewing: "دوخت لباس", repair: "تعمیرات" };

// گردش حالت محلی: فقط یک قدم به جلو، لغو، و بازگشت صریح (با تأیید) از «تحویل شده» و «لغو شده».
// حالت سرور همچنان از NEXT_STATUS استفاده می‌کند و تغییری نکرده است.
const LOCAL_STATUS_ACTIONS = {
  waiting: { next: "progress", cancel: "cancelled" },
  progress: { next: "ready", cancel: "cancelled" },
  ready: { next: "delivered", cancel: "cancelled" },
  delivered: { reopen: "ready" },
  cancelled: { restore: "waiting" },
};

const NEXT_STATUS = {
  waiting: "progress",
  progress: "ready",
  ready: "delivered",
  delivered: "waiting",
};

const PERSIAN_MONTHS = [
  "فروردین", "اردیبهشت", "خرداد", "تیر", "مرداد", "شهریور",
  "مهر", "آبان", "آذر", "دی", "بهمن", "اسفند",
];

const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

const SEED = {
  orders: [
    { id: "۱۴۰۵-۰۲۱", customer: "مریم احمدی", customerId: "cust-01", type: "sewing", desc: "دوخت لباس مجلسی", created: "۱۴۰۵/۰۸/۱۰", due: "۱۴۰۵/۰۸/۱۴", status: "progress", price: 8500000 },
    { id: "۱۴۰۵-۰۲۰", customer: "نگار رضایی", customerId: "cust-02", type: "repair", desc: "تعمیر و اصلاح مانتو", created: "۱۴۰۵/۰۸/۰۹", due: "۱۴۰۵/۰۸/۱۲", status: "ready", price: 450000 },
    { id: "۱۴۰۵-۰۱۹", customer: "سارا موسوی", customerId: "cust-03", type: "sewing", desc: "دوخت مانتو", created: "۱۴۰۵/۰۸/۰۷", due: "۱۴۰۵/۰۸/۱۵", status: "delivered", price: 6200000 },
    { id: "۱۴۰۵-۰۱۸", customer: "الهام کریمی", customerId: "cust-04", type: "repair", desc: "کوتاهی و اصلاح لباس", created: "۱۴۰۵/۰۸/۰۶", due: "۱۴۰۵/۰۸/۱۳", status: "waiting", price: 380000 },
    { id: "۱۴۰۵-۰۱۷", customer: "پریا کاوه", customerId: "cust-05", type: "sewing", desc: "دوخت کت و دامن", created: "۱۴۰۵/۰۸/۰۵", due: "۱۴۰۵/۰۸/۱۶", status: "progress", price: 7400000 },
  ],
  customers: [
    { id: "cust-01", name: "مریم احمدی", phone: "۰۹۱۲۳۴۵۶۷۸۹", count: 5, last: "۱۴۰۵/۰۸/۱۴", state: "فعال", note: "مشتری دائمی و بسیار خوش‌سلیقه است." },
    { id: "cust-02", name: "نگار رضایی", phone: "۰۹۳۵۸۷۶۵۴۳۲", count: 7, last: "۱۴۰۵/۰۸/۱۰", state: "VIP", note: "ترجیح می‌دهد قبل از شروع کار، مدل نهایی تأیید شود." },
    { id: "cust-03", name: "سارا موسوی", phone: "۰۹۱۱۷۶۵۴۳۲۱", count: 2, last: "۱۴۰۵/۰۸/۰۹", state: "معمولی", note: "" },
    { id: "cust-04", name: "الهام کریمی", phone: "۰۹۸۷۶۵۴۳۲۱", count: 3, last: "۱۴۰۵/۰۸/۰۵", state: "فعال", note: "" },
    { id: "cust-05", name: "پریا کاوه", phone: "۰۹۳۷۸۹۱۲۳۴۵", count: 4, last: "۱۴۰۵/۰۸/۰۱", state: "معمولی", note: "" },
  ],
  staff: [
    { id: 1, name: "فاطمه سعیدی", role: "مدیر مزون", phone: "۰۹۱۰۱۱۱۲۲۳۳", active: true },
    { id: 2, name: "زهرا نوری", role: "خیاط ارشد", phone: "۰۹۱۲۵۵۵۶۶۷۷", active: true },
    { id: 3, name: "لیلا احمدی", role: "طراح لباس", phone: "۰۹۳۵۸۸۸۹۹۰۰", active: false },
  ],
  transactions: [
    { id: 1, date: "۱۴۰۵/۰۸/۰۲", kind: "expense", category: "پارچه", amount: 2400000, note: "خرید پارچه کرپ" },
    { id: 2, date: "۱۴۰۵/۰۸/۰۵", kind: "income", category: "سایر", amount: 500000, note: "فروش الگو" },
    { id: 3, date: "۱۴۰۵/۰۸/۰۸", kind: "expense", category: "اجاره", amount: 3000000, note: "اجاره‌ی ماهانه‌ی مغازه" },
  ],
  settings: { shopName: "مزون دوخت‌یار", ownerName: "فاطمه سعیدی", phone: "", address: "", currency: "تومان" },
};

const TRANSACTION_CATEGORIES = ["پارچه", "اجاره", "حقوق", "ابزار", "حمل‌ونقل", "قبض و انرژی", "لوازم مصرفی", "تبلیغات", "تعمیر و نگهداری", "مالیات و عوارض", "سایر"];

/* ---------- ذخیره‌سازی (با try/catch برای حالت‌های بدون دسترسی به localStorage) ---------- */

function cloneSeed() {
  return JSON.parse(JSON.stringify(SEED));
}

// وضعیت در حافظه‌ی صفحه؛ بعد از راه‌اندازی LocalStore.init آن را از حافظه‌ی رمزشده پر می‌کند
const state = cloneSeed();

// نوشتن رمزشده (ترتیب‌دار). اگر هنوز راه‌اندازی تمام نشده یا داده قفل است، false برمی‌گرداند.
// نتیجه‌ی واقعی نوشتن حالت (Promise<boolean>). حالت فقط‌نشست: داده در حافظه می‌ماند و true برمی‌گردد.
function saveState() {
  return LocalStore.saveAsync(state);
}

// شناسه‌ی پایدار سفارش: تصادفی امن (CSPRNG) و غیرقابل‌تغییر. بدون fallback ضعیف؛ اگر مرورگر نتواند، خطا می‌دهد.
function newOrderUid() {
  const c = globalThis.crypto;
  if (!c || typeof c.getRandomValues !== "function") {
    const e = new Error("امکان ساخت شناسه‌ی امن نیست؛ ثبت انجام نشد.");
    e.code = "uid_unavailable";
    throw e;
  }
  const bytes = new Uint8Array(16);
  c.getRandomValues(bytes);
  if (bytes.every((b) => b === 0)) {
    const e = new Error("امکان ساخت شناسه‌ی امن نیست؛ ثبت انجام نشد.");
    e.code = "uid_unavailable";
    throw e;
  }
  return "u" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/* ---------- توابع کمکی عددی و امنیتی ---------- */

// تبدیل ارقام فارسی/عربی به انگلیسی
function toEnDigits(str) {
  return String(str)
    .replace(/[۰-۹]/g, (d) => FA_DIGITS.indexOf(d))
    .replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x0660);
}

// تبدیل ارقام انگلیسی به فارسی
function toFaDigits(value) {
  return String(value).replace(/[0-9]/g, (d) => FA_DIGITS[+d]);
}

// قالب پول: ۲۴,۸۸۵,۰۰۰
function formatMoney(n) {
  return toFaDigits(Math.round(Number(n) || 0).toLocaleString("en-US"));
}

// جلوگیری از تزریق HTML هنگام نمایش داده‌های کاربر
function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// نام ماه فارسی از تاریخ جلالی به شکل ۱۴۰۵/۰۸/۱۴
function jalaliMonthName(dateStr) {
  const month = parseInt(toEnDigits(dateStr).split("/")[1], 10);
  return PERSIAN_MONTHS[month - 1] || "";
}

// شماره سفارش بعدی بر اساس بیشترین شماره موجود
function nextOrderId() {
  const max = state.orders.reduce((m, o) => Math.max(m, parseInt(toEnDigits(o.id).split("-")[1], 10) || 0), 0);
  return "۱۴۰۵-" + toFaDigits(String(max + 1).padStart(3, "0"));
}

// شناسه‌ی عددی یکتا برای رکوردهای جدید
function nextId(list) {
  return list.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0) + 1;
}
