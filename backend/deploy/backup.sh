#!/usr/bin/env bash
# پشتیبان‌گیری روزانه از PostgreSQL: فشرده‌سازی و رمزنگاری AES-256 با کلید در فایل جداگانه.
# پشتیبان بدون رمزنگاری ساخته نمی‌شود. کلید را جدا از پشتیبان‌ها و خارج از مخزن نگه دارید.
# پس از ساخت، فایل با همان کلید رمزگشایی و بررسی می‌شود؛ پشتیبان ناموفق منتشر نمی‌شود.
#
# استفاده (با cron یا systemd timer):
#   DATABASE_URL=postgres://... BACKUP_KEY_FILE=/etc/dokhtyar/backup.key ./backend/deploy/backup.sh
#
# متغیرهای اختیاری: BACKUP_DIR (پیش‌فرض /var/backups/dokhtyar)، BACKUP_RETAIN_DAYS (پیش‌فرض ۱۴)
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL لازم است}"
: "${BACKUP_KEY_FILE:?BACKUP_KEY_FILE لازم است؛ بدون کلید پشتیبان ساخته نمی‌شود}"
[ -s "$BACKUP_KEY_FILE" ] || { echo "فایل کلید خالی یا پیدا نشد: $BACKUP_KEY_FILE"; exit 1; }

DEST="${BACKUP_DIR:-/var/backups/dokhtyar}"
RETAIN_DAYS="${BACKUP_RETAIN_DAYS:-14}"

mkdir -p "$DEST"
chmod 700 "$DEST"
# فایل‌های ناقص مانده از اجراهای قبلی (مثلاً قطع برق) هرگز منتشر نمی‌شوند
find "$DEST" -maxdepth 1 -name 'dokhtyar-*.partial' -delete

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$DEST/dokhtyar-$STAMP.sql.gz.enc"
TMP="$OUT.partial"

# هر خروجی غیرنهایی، چه موفق و چه ناموفق، در پایان اسکریپت پاک می‌شود
trap 'rm -f "$TMP"' EXIT

# اگر pg_dump یا هر مرحله‌ی لوله‌کشی خطا بدهد، فایل ناقص منتشر نمی‌شود
pg_dump --no-owner --no-privileges "$DATABASE_URL" \
  | gzip -9 \
  | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass "file:$BACKUP_KEY_FILE" -out "$TMP"

[ -s "$TMP" ] || { echo "پشتیبان خالی ساخته شد؛ متوقف شد"; exit 1; }

# اعتبارسنجی: رمزگشایی با همین کلید، بعد بررسی اینکه خروجی یک pg_dump متنی کامل است
# (هدر «PostgreSQL database dump» در پنج سطر اول و سطر «dump complete» در کل فایل).
# متن رمزگشایی‌شده هرگز روی دیسک نوشته نمی‌شود؛ فقط از لوله‌ی awk عبور می‌کند.
if ! openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$BACKUP_KEY_FILE" -in "$TMP" \
    | gzip -dc \
    | awk 'NR <= 5 && /^-- PostgreSQL database dump$/ { header = 1 } /^-- PostgreSQL database dump complete$/ { complete = 1 } END { exit !(header && complete) }'; then
  echo "اعتبارسنجی پشتیبان ناموفق بود (کلید اشتباه، فایل خراب، ناقص یا خروجی غیر PostgreSQL)؛ منتشر نشد."
  exit 1
fi

mv "$TMP" "$OUT"
chmod 600 "$OUT"

find "$DEST" -maxdepth 1 -name 'dokhtyar-*.sql.gz.enc' -mtime +"$RETAIN_DAYS" -delete

echo "پشتیبان ساخته و اعتبارسنجی شد: $OUT"
