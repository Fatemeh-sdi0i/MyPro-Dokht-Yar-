-- دوخت‌یار — مهاجرت ۰۰۹: همه‌ی اندازه‌های سفارش در حالت سرور
-- * پنج اندازه‌ی پیش‌فرض باقی‌مانده (قد آستین، دور بازو، دور مچ، سرشانه، قد بالاتنه) ستون‌های اختیاری‌اند؛ سفارش‌های قدیمی NULL می‌مانند.
-- * اندازه‌های سفارشی در custom_measures (آرایه‌ی {name, value, unit, note}) ذخیره می‌شوند.
-- * اندازه‌ها فقط روی همان سفارش‌اند؛ اندازه‌ی مشتری در این مهاجرت تغییر نمی‌کند.

BEGIN;

ALTER TABLE orders
  ADD COLUMN measure_sleeve   numeric(5,1) CHECK (measure_sleeve   IS NULL OR (measure_sleeve   >= 1 AND measure_sleeve   <= 300)),
  ADD COLUMN measure_arm      numeric(5,1) CHECK (measure_arm      IS NULL OR (measure_arm      >= 1 AND measure_arm      <= 300)),
  ADD COLUMN measure_wrist    numeric(5,1) CHECK (measure_wrist    IS NULL OR (measure_wrist    >= 1 AND measure_wrist    <= 300)),
  ADD COLUMN measure_shoulder numeric(5,1) CHECK (measure_shoulder IS NULL OR (measure_shoulder >= 1 AND measure_shoulder <= 300)),
  ADD COLUMN measure_torso    numeric(5,1) CHECK (measure_torso    IS NULL OR (measure_torso    >= 1 AND measure_torso    <= 300)),
  ADD COLUMN custom_measures  jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(custom_measures) = 'array');

COMMIT;
