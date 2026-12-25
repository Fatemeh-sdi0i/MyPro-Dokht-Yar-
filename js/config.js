/*
 * تنظیمات اجرا.
 * remote: false  → حالت محلی؛ داده‌ها در همین مرورگر ذخیره می‌شوند (پیش‌فرض روی localhost).
 * remote: true   → حالت سرور؛ داده‌ها از API دوخت‌یار خوانده و نوشته می‌شوند (پیش‌فرض روی دامنه‌ی عمومی).
 * apiBase: آدرس پایه‌ی API؛ خالی یعنی همان مبدأ (وقتی Nginx هم سایت و هم API را سرو می‌کند).
 * اگر پیش از این فایل مقداری تنظیم شده باشد (مثلاً در آزمون)، همان حفظ می‌شود.
 */
// پیش‌فرض: روی دامنه‌های عمومی (مثلاً Vercel) حالت سرور؛ روی میزبان محلی (localhost/127.0.0.1) حالت محلی.
var __localHost = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
window.DOKHTYAR_CONFIG = Object.assign({ remote: !__localHost, apiBase: "" }, window.DOKHTYAR_CONFIG || {});
