-- نام کاربری جداگانه برای ورود؛ ایمیل دیگر اجباری نیست
ALTER TABLE users ADD COLUMN username text;
UPDATE users SET username = email WHERE username IS NULL;
ALTER TABLE users ALTER COLUMN username SET NOT NULL;
ALTER TABLE users ADD CONSTRAINT users_username_lower CHECK (username = lower(username));
CREATE UNIQUE INDEX users_username_key ON users (username);
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
