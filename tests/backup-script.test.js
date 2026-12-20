// تست رفتاری backup.sh با pg_dump جعلی (openssl و gzip واقعی).
// بررسی می‌کند: پشتیبان معتبر منتشر شود؛ خروجی خراب، ناقص، خالی یا شکست pg_dump منتشر نشود؛
// کلید خالی یا ناموجود مانع ساخت شود؛ فایل ناقص قبلی پاک شود.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

const BACKUP = path.join(__dirname, '..', 'backend', 'deploy', 'backup.sh');
const KEY_TEXT = 'کلید-آزمایشی-فقط-برای-تست-0123456789\n';

const PG_DUMP_STUB = `#!/usr/bin/env bash
case "$PGDUMP_MODE" in
  good)
    printf '%s\\n' '--' '-- PostgreSQL database dump' '--' 'CREATE TABLE t (x int);' 'INSERT INTO t VALUES (1);' '--' '-- PostgreSQL database dump complete' '--'
    ;;
  truncated)
    printf '%s\\n' '--' '-- PostgreSQL database dump' '--' 'CREATE TABLE t (x int);'
    ;;
  garbage)
    echo 'THIS IS NOT A DATABASE DUMP'
    ;;
  empty)
    exit 0
    ;;
  fail)
    echo 'pg_dump: could not connect to server' >&2
    exit 1
    ;;
esac
`;

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dokhtyar-backup-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  const dest = path.join(dir, 'dest');
  fs.mkdirSync(bin);
  fs.mkdirSync(dest);
  fs.writeFileSync(path.join(bin, 'pg_dump'), PG_DUMP_STUB, { mode: 0o755 });
  const key = path.join(dir, 'backup.key');
  fs.writeFileSync(key, KEY_TEXT);
  return { dir, bin, dest, key };
}

function runBackup(f, { mode = 'good', key = f.key } = {}) {
  return spawnSync('bash', [BACKUP], {
    encoding: 'utf8',
    env: {
      PATH: `${f.bin}:${process.env.PATH}`,
      DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/dokhtyar',
      BACKUP_KEY_FILE: key,
      BACKUP_DIR: f.dest,
      PGDUMP_MODE: mode,
    },
  });
}

const listDest = (f) => fs.readdirSync(f.dest).sort();

// رمزگشایی با کلید مشخص و بازگرداندن متن؛ فقط برای بررسی در تست
function decrypt(keyFile, encFile) {
  return execFileSync(
    'bash',
    ['-c', 'openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$1" -in "$2" | gzip -dc', 'bash', keyFile, encFile],
    { encoding: 'utf8' }
  );
}

test('پشتیبان معتبر ساخته و منتشر می‌شود؛ فقط یک فایل رمزنگاری‌شده، با مجوز ۶۰۰', (t) => {
  const f = fixture(t);
  const r = runBackup(f, { mode: 'good' });
  assert.equal(r.status, 0, r.stderr);
  const files = listDest(f);
  assert.equal(files.length, 1, `فایل‌های خروجی: ${files.join(', ')}`);
  assert.match(files[0], /^dokhtyar-.*\.sql\.gz\.enc$/);
  const enc = path.join(f.dest, files[0]);
  assert.equal(fs.statSync(enc).mode & 0o777, 0o600);
  assert.match(decrypt(f.key, enc), /-- PostgreSQL database dump complete/);
});

test('شکست pg_dump: هیچ فایل نهایی یا ناقص باقی نمی‌ماند و اسکریپت شکست می‌خورد', (t) => {
  const f = fixture(t);
  const r = runBackup(f, { mode: 'fail' });
  assert.notEqual(r.status, 0);
  assert.deepEqual(listDest(f), []);
});

test('pg_dump خروجی خالی بدهد: پشتیبان منتشر نمی‌شود', (t) => {
  const f = fixture(t);
  const r = runBackup(f, { mode: 'empty' });
  assert.notEqual(r.status, 0);
  assert.deepEqual(listDest(f), []);
});

test('خروجی غیر PostgreSQL (متن نامربوط) تأیید نمی‌شود و منتشر نمی‌شود', (t) => {
  const f = fixture(t);
  const r = runBackup(f, { mode: 'garbage' });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /اعتبارسنجی پشتیبان ناموفق/);
  assert.deepEqual(listDest(f), []);
});

test('خروجی ناقص (بدون نشانه‌ی پایان dump) تأیید نمی‌شود و منتشر نمی‌شود', (t) => {
  const f = fixture(t);
  const r = runBackup(f, { mode: 'truncated' });
  assert.notEqual(r.status, 0);
  assert.deepEqual(listDest(f), []);
});

test('کلید ناموجود: پشتیبان ساخته نمی‌شود (fail-closed)', (t) => {
  const f = fixture(t);
  const r = runBackup(f, { key: path.join(f.dir, 'missing.key') });
  assert.notEqual(r.status, 0);
  assert.deepEqual(listDest(f), []);
});

test('کلید خالی: پشتیبان ساخته نمی‌شود (fail-closed)', (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.key, '');
  const r = runBackup(f);
  assert.notEqual(r.status, 0);
  assert.deepEqual(listDest(f), []);
});

test('فایل ناقص مانده از اجرای قبلی پاک می‌شود و منتشر نمی‌شود', (t) => {
  const f = fixture(t);
  const stale = path.join(f.dest, 'dokhtyar-19700101T000000Z.sql.gz.enc.partial');
  fs.writeFileSync(stale, 'ناقص');
  const r = runBackup(f, { mode: 'good' });
  assert.equal(r.status, 0, r.stderr);
  const files = listDest(f);
  assert.equal(files.length, 1);
  assert.ok(files[0].endsWith('.sql.gz.enc'));
  assert.equal(fs.existsSync(stale), false);
});

test('رمزنگاری: پشتیبان با کلید دیگری رمزگشایی نمی‌شود', (t) => {
  const f = fixture(t);
  const r = runBackup(f, { mode: 'good' });
  assert.equal(r.status, 0, r.stderr);
  const enc = path.join(f.dest, listDest(f)[0]);
  const wrong = path.join(f.dir, 'wrong.key');
  fs.writeFileSync(wrong, 'کلید-دیگر-اشتباه\n');
  assert.throws(() => decrypt(wrong, enc));
});
