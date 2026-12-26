-- دوخت‌یار — مهاجرت ۰۱۰: اندازه‌های پروفایل مشتری در حالت سرور
-- * همان ۹ اندازه‌ی استاندارد سفارش و اندازه‌های سفارشی، روی جدول customers.
-- * مشتری‌های قدیمی NULL و [] می‌مانند؛ اندازه‌ی سفارش‌های قبلی تغییر نمی‌کند.

BEGIN;

ALTER TABLE customers
  ADD COLUMN measure_bust     numeric(5,1) CHECK (measure_bust     IS NULL OR (measure_bust     >= 1 AND measure_bust     <= 300)),
  ADD COLUMN measure_waist    numeric(5,1) CHECK (measure_waist    IS NULL OR (measure_waist    >= 1 AND measure_waist    <= 300)),
  ADD COLUMN measure_hip      numeric(5,1) CHECK (measure_hip      IS NULL OR (measure_hip      >= 1 AND measure_hip      <= 300)),
  ADD COLUMN measure_length   numeric(5,1) CHECK (measure_length   IS NULL OR (measure_length   >= 1 AND measure_length   <= 300)),
  ADD COLUMN measure_sleeve   numeric(5,1) CHECK (measure_sleeve   IS NULL OR (measure_sleeve   >= 1 AND measure_sleeve   <= 300)),
  ADD COLUMN measure_arm      numeric(5,1) CHECK (measure_arm      IS NULL OR (measure_arm      >= 1 AND measure_arm      <= 300)),
  ADD COLUMN measure_wrist    numeric(5,1) CHECK (measure_wrist    IS NULL OR (measure_wrist    >= 1 AND measure_wrist    <= 300)),
  ADD COLUMN measure_shoulder numeric(5,1) CHECK (measure_shoulder IS NULL OR (measure_shoulder >= 1 AND measure_shoulder <= 300)),
  ADD COLUMN measure_torso    numeric(5,1) CHECK (measure_torso    IS NULL OR (measure_torso    >= 1 AND measure_torso    <= 300)),
  ADD COLUMN custom_measures  jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(custom_measures) = 'array');

COMMIT;
