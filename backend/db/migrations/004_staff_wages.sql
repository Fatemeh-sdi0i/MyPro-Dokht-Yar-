-- دوخت‌یار — مهاجرت ۰۰۴: اختصاص سفارش به همکار و پرداخت دستمزد در حالت سرور
-- * order_assignments: هر ردیف یک همکار را به یک سفارش وصل می‌کند با دستمزد توافق‌شده (NULL = هنوز توافق نشده).
--   حذف تخصیص نرم است (removed_at)؛ ردیف نگه داشته می‌شود تا سابقه‌ی مالی گم نشود.
-- * staff_wage_payments: پرداخت دستمزد به همکار؛ هرگز حذف نمی‌شود.
-- * داده‌ی قدیمی: جدول‌ها خالی شروع می‌شوند؛ هیچ سفارش یا همکار موجودی تغییر نمی‌کند.

BEGIN;

CREATE TABLE order_assignments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id     uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  order_id    uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  staff_id    uuid NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  agreed_wage bigint CHECK (agreed_wage IS NULL OR agreed_wage > 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  removed_at  timestamptz,
  removed_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  version     integer NOT NULL DEFAULT 1
);
-- هر همکار در هر سفارش فقط یک تخصیص فعال دارد؛ تخصیص حذف‌شده کنار آن می‌ماند
CREATE UNIQUE INDEX order_assignments_active_key ON order_assignments (order_id, staff_id) WHERE removed_at IS NULL;
CREATE INDEX order_assignments_staff_idx ON order_assignments (staff_id) WHERE removed_at IS NULL;
CREATE TRIGGER order_assignments_touch BEFORE UPDATE ON order_assignments FOR EACH ROW EXECUTE FUNCTION touch_row();

CREATE TABLE staff_wage_payments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id     uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  staff_id    uuid NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  amount      bigint NOT NULL CHECK (amount > 0),
  paid_on     date NOT NULL DEFAULT current_date,
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 80),
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX staff_wage_payments_staff_idx ON staff_wage_payments (staff_id, created_at);

COMMIT;
