// تست ایستای پیکربندی استقرار: ترتیب و شرایط گیت‌ها را بررسی می‌کند.
// توجه: این تست متن فایل‌ها را بررسی می‌کند، نه رفتار اجرایی GitHub Actions یا deploy.sh را.
// رفتار backup.sh در tests/backup-script.test.js پوشش داده می‌شود.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Pages فقط با CI موفق روی Push مستقیم به همین مخزن، روی main، منتشر می‌شود', () => {
  const yml = read('.github/workflows/pages.yml');
  assert.match(yml, /workflow_run:/);
  assert.match(yml, /workflows: \["Backend CI"\]/);
  assert.match(yml, /types: \[completed\]/);
  assert.match(yml, /github\.event\.workflow_run\.conclusion == 'success'/);
  assert.match(yml, /github\.event\.workflow_run\.event == 'push'/);
  assert.match(yml, /github\.event\.workflow_run\.head_branch == 'main'/);
  assert.match(yml, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
  // نباید مستقیماً روی push منتشر شود (بدون انتظار برای CI)
  const onBlock = yml.split(/^on:/m)[1].split(/^permissions:/m)[0];
  assert.doesNotMatch(onBlock, /^\s{2}push:/m);
});

test('گیت SHA اجرای CI را با نوک فعلی main مقایسه و متوقف می‌کند', () => {
  const yml = read('.github/workflows/pages.yml');
  assert.match(yml, /repos\/\$GITHUB_REPOSITORY\/git\/ref\/heads\/main/);
  assert.match(yml, /if \[ "\$HEAD_SHA" != "\$SHA" \]; then/);
  // بعد از مقایسه باید exit 1 باشد
  const afterCompare = yml.split('if [ "$HEAD_SHA" != "$SHA" ]; then')[1].slice(0, 200);
  assert.match(afterCompare, /exit 1/);
});

test('گیت CI را فقط روی Push، روی main، و با SHA دقیق و نتیجه‌ی موفق می‌پذیرد', () => {
  const yml = read('.github/workflows/pages.yml');
  assert.match(yml, /backend-ci\.yml\/runs\?branch=main&event=push&status=completed/);
  assert.match(yml, /select\(\.head_sha == \$sha and \.conclusion == "success"\)/);
  assert.match(yml, /--arg sha "\$SHA"/);
});

test('اجرای دستی فقط روی refs/heads/main مجاز است و همان گیت‌ها را دارد', () => {
  const yml = read('.github/workflows/pages.yml');
  assert.match(yml, /workflow_dispatch/);
  assert.match(yml, /"\$EVENT" = "workflow_dispatch" \] && \[ "\$REF" != "refs\/heads\/main" \]/);
  assert.match(yml, /github\.event_name == 'workflow_dispatch'/);
});

test('Backend CI روی push به main هم اجرا می‌شود', () => {
  const yml = read('.github/workflows/backend-ci.yml');
  const pushBlock = yml.split(/^  push:/m)[1].split(/^  pull_request:/m)[0];
  assert.match(pushBlock, /branches: \[main,/);
});

test('deploy.sh پیش از مهاجرت پشتیبان می‌گیرد، شکست آن مهاجرت را متوقف می‌کند و راه عبور ندارد', () => {
  const sh = read('backend/deploy/deploy.sh');
  const backupAt = sh.indexOf('"$DIR/backend/deploy/backup.sh"');
  const migrateAt = sh.indexOf('"$DIR/backend/db/migrate.sh"');
  assert.ok(backupAt > 0, 'فراخوانی backup.sh پیدا نشد');
  assert.ok(migrateAt > backupAt, 'پشتیبان باید پیش از مهاجرت باشد');
  // شکست پشتیبان باید صریحاً خروج با کد غیرصفر باشد
  assert.match(sh, /backup\.sh" \|\| \{[^}]*exit 1; \}/);
  // بدون BACKUP_KEY_FILE هم باید متوقف شود
  const guard = sh.slice(sh.indexOf('if [ -z "${BACKUP_KEY_FILE:-}" ]'), backupAt);
  assert.match(guard, /exit 1/);
  // هیچ راه عبوری از پشتیبان نباید وجود داشته باشد
  assert.doesNotMatch(sh, /ALLOW_NO_BACKUP/);
});

test('backup.sh فایل ناقص را پاک می‌کند و قبل از انتشار رمزگشایی و اعتبارسنجی می‌کند', () => {
  const sh = read('backend/deploy/backup.sh');
  assert.match(sh, /trap 'rm -f "\$TMP"' EXIT/);
  assert.match(sh, /openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000/);
  assert.match(sh, /PostgreSQL database dump complete/);
  // اعتبارسنجی باید پیش از mv باشد
  assert.ok(sh.indexOf('openssl enc -d') < sh.indexOf('mv "$TMP" "$OUT"'));
});

test('نمونه‌ی Vercel Rewrite برای /api به Backend معتبر است', () => {
  const cfg = JSON.parse(read('backend/deploy/vercel.json.example'));
  const rule = cfg.rewrites.find((r) => r.source === '/api/:path*');
  assert.ok(rule, 'قانون /api/:path* وجود ندارد');
  assert.match(rule.destination, /^https:\/\//);
  assert.match(rule.destination, /\/api\/:path\*$/);
});
