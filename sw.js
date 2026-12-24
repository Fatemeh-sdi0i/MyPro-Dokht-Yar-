/*
 * Service Worker دوخت‌یار — فاز ۳
 * استراتژی:
 *  - پوسته‌ی برنامه (HTML/CSS/JS/آیکون‌ها) هنگام نصب کش می‌شود (precache).
 *  - ناوبری: شبکه‌ی اول با کش به‌عنوان پشتیبان، تا همیشه آخرین نسخه‌ی ممکن باز شود.
 *  - فایل‌های استاتیک خودِ سایت: کش اول (cache-first) با به‌روزرسانی در پس‌زمینه.
 *
 * هنگام انتشار نسخه‌ی جدید، مقدار VERSION را افزایش دهید تا کش قدیمی حذف شود.
 * مسیرها نسبی هستند تا روی GitHub Pages زیرمسیر (/repo/) هم کار کنند.
 */
const VERSION = "v3.2.73";
const CACHE = `dokhtyar-${VERSION}`;
// کش «نسل قبلی» نگه داشته می‌شود تا تب‌های باز با کد قدیمی بعد از فعال‌شدن نسخه‌ی جدید، منابعشان را از دست ندهند.
// نام نسل فعال قبلی در کش جداگانه‌ی meta ذخیره می‌شود؛ فقط کش‌های قدیمی‌تر از آن حذف می‌شوند.
const META_CACHE = "sw-meta";
const CURRENT_MARKER = new URL("__dokhtyar_current_cache__", self.location.href).href;

const APP_SHELL = [
  "./",
  "./index.html",
  "./css/styles.css",
  "./css/home-stitch.css",
  "./css/orders-stitch.css",
  "./css/calendar-stitch.css",
  "./css/customers-stitch.css",
  "./css/staff-stitch.css",
  "./css/reports-stitch.css",
  "./css/finance-stitch.css",
  "./css/settings-stitch.css",
  "./css/mobile-header-stitch.css",
  "./css/mobile-nav-stitch.css",
  "./css/internal-stitch.css",
  "./css/home-kpi.css",
  "./assets/home/hero.jpg",
  "./assets/home/banner.jpg",
  "./js/config.js",
  "./js/version.js",
  "./js/jalali.js",
  "./js/api.js",
  "./js/sync.js",
  "./js/local-store.js",
  "./js/photo-store.js",
  "./js/image-prep.js",
  "./js/order-photos.js",
  "./js/order-measures.js",
  "./js/receipt.js",
  "./js/order-payments.js",
  "./js/staff-wages.js",
  "./js/finance-report.js",
  "./js/order-history.js",
  "./js/customer-match.js",
  "./js/customer-link.js",
  "./js/due-status.js",
  "./js/calendar.js",
  "./js/backup-crypto.js",
  "./js/data.js",
  "./js/app.js",
  "./manifest.webmanifest",
  "./icons/icon.svg",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

// فعال‌سازی: هیچ تبی بارگذاری مجدد نمی‌شود. تب‌ها فقط با تأیید صریح کاربر (دکمه‌ی تازه‌سازی در صفحه‌ی جدید) به نسخه‌ی جدید می‌روند.
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const meta = await caches.open(META_CACHE);
      const marker = await meta.match(CURRENT_MARKER);
      const previous = marker ? await marker.text() : null;
      const keys = await caches.keys();
      const keep = new Set([CACHE, META_CACHE]);
      if (previous) keep.add(previous);
      else keys.forEach((k) => keep.add(k)); // نخستین فعال‌سازی با این مکانیزم: هیچ کش قدیمی حذف نمی‌شود
      await Promise.all(keys.filter((k) => k.startsWith("dokhtyar-") && !keep.has(k)).map((k) => caches.delete(k)));
      await meta.put(CURRENT_MARKER, new Response(CACHE));
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // ناوبری (صفحه‌ها): شبکه اول، در صورت آفلاین بودن نسخه‌ی کش‌شده
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put("./index.html", copy));
          return res;
        })
        .catch(() => caches.match("./index.html"))
    );
    return;
  }

  // درخواست‌های API هرگز کش نمی‌شوند: داده‌ی هر مزون و کاربر باید همیشه از سرور و با نشست فعلی بیاید
  if (url.pathname.includes("/api/")) return;

  // CSS و JS خود سایت: شبکه اول، و فقط در آفلاین بودن از کش.
  // تا تغییرات ظاهری و کدی بلافاصله به گوشی برسند و فایل قدیمی نمایش داده نشود.
  if (url.origin === self.location.origin && /\.(css|js)$/.test(url.pathname)) {
    event.respondWith(
      fetch(req).then((res) => {
        if (res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone()));
        return res;
      }).catch(() => caches.match(req))
    );
    return;
  }

  // سایر دارایی‌های خود سایت (تصاویر، آیکون‌ها): کش اول با به‌روزرسانی در پس‌زمینه
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(req).then((cached) => {
        const network = fetch(req).then((res) => {
          if (res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone()));
          return res;
        }).catch(() => cached);
        return cached || network;
      })
    );
  }
});
