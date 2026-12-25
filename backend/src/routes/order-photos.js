// عکس‌های سفارش در حالت سرور: آپلود (JPEG به‌صورت base64)، فهرست، نمایش و حذف.
// همه‌ی دسترسی‌ها با shop_id نشست محدود می‌شوند؛ عکس‌ها فقط زیر قفل سفارش تغییر می‌کنند.
const { withTx } = require('../db');
const { HttpError } = require('../util');
const { lockOrderForWrite } = require('./orders');

const MAX_PHOTOS = 5;
const MAX_BYTES = 1200000;
const UPLOAD_BODY_LIMIT = 2 * 1024 * 1024;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const idParam = { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } };
const photoParam = {
  type: 'object',
  properties: { id: { type: 'string', format: 'uuid' }, pid: { type: 'string', format: 'uuid' } },
};

// فقط JPEG واقعی پذیرفته می‌شود: امضای فایل از بایت‌های ابتدایی خوانده می‌شود، نه از نوع اعلام‌شده
function decodeJpeg(data) {
  if (typeof data !== 'string' || data.length === 0 || data.length % 4 !== 0 || !BASE64_RE.test(data)) {
    throw new HttpError(400, 'invalid_photo', 'داده‌ی عکس معتبر نیست');
  }
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length === 0 || bytes.length > MAX_BYTES) {
    throw new HttpError(400, 'photo_too_large', 'حجم عکس بیش از حد مجاز است');
  }
  if (!(bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF)) {
    throw new HttpError(400, 'invalid_photo', 'فقط عکس JPEG پذیرفته می‌شود');
  }
  return bytes;
}

module.exports = async function orderPhotosRoutes(app, { db }) {
  app.get('/orders/:id/photos', { schema: { params: idParam } }, async (req) => {
    const shopId = req.user.shop_id;
    const { rows: order } = await db.query(
      'SELECT id FROM orders WHERE id = $1 AND shop_id = $2 AND deleted_at IS NULL', [req.params.id, shopId]
    );
    if (!order[0]) throw new HttpError(404, 'not_found', 'سفارش پیدا نشد');
    const { rows } = await db.query(
      'SELECT id, created_at, octet_length(bytes) AS size FROM order_photos WHERE order_id = $1 AND shop_id = $2 ORDER BY created_at, id',
      [req.params.id, shopId]
    );
    return { items: rows.map((r) => ({ id: r.id, created_at: r.created_at, size: Number(r.size) })) };
  });

  app.get('/orders/:id/photos/:pid', { schema: { params: photoParam } }, async (req, reply) => {
    const { rows } = await db.query(
      'SELECT bytes FROM order_photos WHERE id = $1 AND order_id = $2 AND shop_id = $3',
      [req.params.pid, req.params.id, req.user.shop_id]
    );
    if (!rows[0]) throw new HttpError(404, 'not_found', 'عکس پیدا نشد');
    reply.type('image/jpeg').header('Cache-Control', 'private, max-age=86400');
    return reply.send(rows[0].bytes);
  });

  app.post('/orders/:id/photos', {
    bodyLimit: UPLOAD_BODY_LIMIT,
    schema: {
      params: idParam,
      body: {
        type: 'object', required: ['data'], additionalProperties: false,
        properties: { data: { type: 'string', minLength: 4, maxLength: 2 * 1024 * 1024 } },
      },
    },
  }, async (req, reply) => {
    const shopId = req.user.shop_id;
    const bytes = decodeJpeg(req.body.data);
    const photo = await withTx(db, async (tx) => {
      await lockOrderForWrite(tx, shopId, req.params.id);
      const { rows: count } = await tx.query(
        'SELECT COUNT(*)::int AS n FROM order_photos WHERE order_id = $1 AND shop_id = $2', [req.params.id, shopId]
      );
      if (count[0].n >= MAX_PHOTOS) throw new HttpError(409, 'too_many_photos', `حداکثر ${MAX_PHOTOS} عکس برای هر سفارش مجاز است`);
      const { rows } = await tx.query(
        `INSERT INTO order_photos (shop_id, order_id, bytes, created_by) VALUES ($1, $2, $3, $4)
         RETURNING id, created_at`,
        [shopId, req.params.id, bytes, req.user.id]
      );
      return rows[0];
    });
    reply.code(201);
    return { id: photo.id, created_at: photo.created_at, size: bytes.length };
  });

  app.delete('/orders/:id/photos/:pid', { schema: { params: photoParam } }, async (req) => {
    const shopId = req.user.shop_id;
    await withTx(db, async (tx) => {
      await lockOrderForWrite(tx, shopId, req.params.id);
      const { rowCount } = await tx.query(
        'DELETE FROM order_photos WHERE id = $1 AND order_id = $2 AND shop_id = $3',
        [req.params.pid, req.params.id, shopId]
      );
      if (!rowCount) throw new HttpError(404, 'not_found', 'عکس پیدا نشد');
    });
    return { ok: true };
  });
};
