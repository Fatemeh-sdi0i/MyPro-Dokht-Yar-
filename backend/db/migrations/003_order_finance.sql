-- دوخت‌یار — مهاجرت ۰۰۳: اندازه‌های دوخت و پرداخت‌های مشتری در حالت سرور
-- * اندازه‌ها ستون‌های اختیاری روی orders هستند (سانتی‌متر، یک رقم اعشار، ۱ تا ۳۰۰)؛ سفارش‌های قدیمی NULL می‌مانند.
-- * پرداخت‌ها در order_payments ثبت می‌شوند و هرگز حذف نمی‌شوند؛ باطل‌کردن فقط علامت می‌زند.
-- * مانده‌ی حساب در پاسخ API از جمع پرداخت‌های باطل‌نشده محاسبه می‌شود و ذخیره نمی‌شود.

BEGIN;

ALTER TABLE orders
  ADD COLUMN measure_bust   numeric(5,1) CHECK (measure_bust   IS NULL OR (measure_bust   >= 1 AND measure_bust   <= 300)),
  ADD COLUMN measure_waist  numeric(5,1) CHECK (measure_waist  IS NULL OR (measure_waist  >= 1 AND measure_waist  <= 300)),
  ADD COLUMN measure_hip    numeric(5,1) CHECK (measure_hip    IS NULL OR (measure_hip    >= 1 AND measure_hip    <= 300)),
  ADD COLUMN measure_length numeric(5,1) CHECK (measure_length IS NULL OR (measure_length >= 1 AND measure_length <= 300));

CREATE TABLE order_payments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id     uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  order_id    uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  amount      bigint NOT NULL CHECK (amount > 0),
  paid_on     date NOT NULL DEFAULT current_date,
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 80),
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  voided_at   timestamptz,
  voided_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  void_reason text CHECK (void_reason IS NULL OR length(btrim(void_reason)) BETWEEN 3 AND 120),
  CHECK ((voided_at IS NULL) = (void_reason IS NULL))
);
CREATE INDEX order_payments_order_idx ON order_payments (order_id, created_at);

COMMIT;
