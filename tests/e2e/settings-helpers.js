// تست‌ها: بخش‌های بازشونده‌ی تنظیمات را باز می‌کند تا کنترل‌های داخل آن‌ها قابل کلیک باشند.
// کاربر همین کار را با یک لمس انجام می‌دهد؛ این کمک فقط برای آزمون است و رفتار برنامه را تغییر نمی‌دهد.
async function openSettingsDetails(page) {
  await page.evaluate(() => {
    document.querySelectorAll("#settings details").forEach((d) => { d.open = true; });
  });
}
module.exports = { openSettingsDetails };
