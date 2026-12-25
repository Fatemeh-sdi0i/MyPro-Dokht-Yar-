-- دوخت‌یار — مهاجرت ۰۰۸: عکس‌های سفارش در حالت سرور
-- قواعد:
--   * هر عکس JPEG است و بعد از فشرده‌سازی در مرورگر ذخیره می‌شود (حداکثر ~۱.۲ مگابایت)
--   * با حذف سفارش، عکس‌هایش هم حذف می‌شوند؛ عکس‌ها فقط در همان مزون دیده می‌شوند

BEGIN;

CREATE TABLE order_photos (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id     uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  order_id    uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  bytes       bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 1200000),
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX order_photos_order_idx ON order_photos (order_id, created_at);

COMMIT;
