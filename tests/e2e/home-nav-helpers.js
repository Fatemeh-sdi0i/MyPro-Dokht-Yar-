"use strict";
// صفحه‌ی خانه منوی کناری ندارد؛ منوی بالای صفحه (data-goto) یا منوی همبرگری جای آن را می‌گیرد.
// این تابع همان مسیری را طی می‌کند که کاربر واقعی می‌بیند.
async function goPage(page, name) {
  const side = page.locator(`.nav-item[data-page="${name}"]`);
  if (await side.isVisible()) return side.click();
  const top = page.locator(`button[data-goto="${name}"]:visible`).first();
  if (await top.count()) return top.click();
  await page.click("#mobileMenuBtn");
  return page.locator(`#mobileNav button[data-goto="${name}"]`).first().click();
}
module.exports = { goPage };
