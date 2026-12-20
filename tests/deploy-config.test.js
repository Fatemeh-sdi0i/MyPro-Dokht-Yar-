// تست ایستای پیکربندی استقرار: پیش از اجرای واقعی Pages یا سرور، ترتیب و وابستگی‌ها را بررسی می‌کند.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Pages فقط بعد از CI بک‌اند موفق روی main منتشر می‌شود', () => {
  const yml = read('.github/workflows/pages.yml');
  assert.match(yml, /workflow_run:/);
  assert.match(yml, /workflows: \["Backend CI"\]/);
  assert.match(yml, /types: \[completed\]/);
  assert.match(yml, /conclusion == 'success'/);
  assert.match(yml, /head_branch == 'main'/);
  // نباید مستقیماً روی push منتشر شود (بدون انتظار برای CI)
  const onBlock = yml.split(/^on:/m)[1].split(/^permissions:/m)[0];
  assert.doesNotMatch(onBlock, /^\s{2}push:/m);
});

test('گیت دستی هم نتیجه‌ی CI همان commit را بررسی می‌کند', () => {
  const yml = read('.github/workflows/pages.yml');
  assert.match(yml, /backend-ci\.yml\/runs/);
  assert.match(yml, /select\(\.head_sha == env\.SHA and \.conclusion == "success"\)/);
});

test('Backend CI روی push به main هم اجرا می‌شود', () => {
  const yml = read('.github/workflows/backend-ci.yml');
  const pushBlock = yml.split(/^  push:/m)[1].split(/^  pull_request:/m)[0];
  assert.match(pushBlock, /branches: \[main,/);
});

test('deploy.sh پیش از مهاجرت پشتیبان می‌گیرد و بدون پشتیبان متوقف می‌شود', () => {
  const sh = read('backend/deploy/deploy.sh');
  const backupAt = sh.indexOf('backup.sh');
  const migrateAt = sh.indexOf('"$DIR/backend/db/migrate.sh"');
  assert.ok(backupAt > 0, 'backup.sh فراخوانی نشده');
  assert.ok(migrateAt > backupAt, 'پشتیبان باید پیش از مهاجرت باشد');
  assert.match(sh, /ALLOW_NO_BACKUP/);
  const guard = sh.slice(sh.indexOf('BACKUP_KEY_FILE:-'), migrateAt);
  assert.match(guard, /exit 1/);
});

test('نمونه‌ی Vercel Rewrite برای /api به Backend معتبر است', () => {
  const cfg = JSON.parse(read('backend/deploy/vercel.json.example'));
  const rule = cfg.rewrites.find((r) => r.source === '/api/:path*');
  assert.ok(rule, 'قانون /api/:path* وجود ندارد');
  assert.match(rule.destination, /^https:\/\//);
  assert.match(rule.destination, /\/api\/:path\*$/);
});
