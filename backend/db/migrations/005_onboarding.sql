-- دوخت‌یار — مهاجرت ۰۰۵: ثبت‌نام خودکار مزون و راه‌اندازی اولیه
-- * onboarded_at: زمان تکمیل راه‌اندازی اولیه‌ی مزون. مزون‌های موجود (که پیش از این ساخته شده‌اند)
--   همین حالا تکمیل‌شده در نظر گرفته می‌شوند تا راه‌اندازی دوباره نمایش داده نشود.
ALTER TABLE shops ADD COLUMN onboarded_at timestamptz;
UPDATE shops SET onboarded_at = created_at WHERE onboarded_at IS NULL;
