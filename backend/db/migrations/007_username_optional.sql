-- نام کاربری برای کاربران قدیمی (ساخته‌شده با CLI یا تست‌ها) الزامی نیست؛ ثبت‌نام جدید آن را همیشه می‌گیرد
ALTER TABLE users ALTER COLUMN username DROP NOT NULL;
