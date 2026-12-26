const { withTx } = require('../db');
const { isoDate, HttpError, existingOwned, isIdRace } = require('../util');
const M = require('../measures');

const ORDER_TYPES = ['sewing', 'repair'];
const ORDER_STATUSES = ['waiting', 'progress', 'ready', 'delivered'];
const VERSION_QUERY = { type: 'object', properties: { version: { type: 'integer', minimum: 1 } } };
const versionConflict = () => new HttpError(409, 'version_conflict', 'این سفارش هم‌زمان تغییر کرده است؛ صفحه را تازه کنید');

// اندازه‌ها: قواعد و ستون‌ها در ../measures
const measureFields = () => ({
  measures: { type: 'object', additionalProperties: false, properties: M.standardSchema() },
  custom_measures: M.customSchema(),
});

const orderOut = (o) => ({
  id: o.id, order_no: o.order_no, customer_id: o.customer_id, customer_name: o.customer_name,
  customer_deleted: Boolean(o.customer_deleted),
  type: o.type, description: o.description, status: o.status, price: Number(o.price),
  created_on: o.created_on, due_on: o.due_on, version: o.version, updated_at: o.updated_at,
  ...M.measuresOut(o),
  // عکس نمایشی سفارش (اولین عکس)؛ null یعنی عکسی ندارد
  cover_photo_id: o.cover_photo_id || null,
  // پرداخت‌شده فقط از پرداخت‌های باطل‌نشده؛ مانده همیشه نامنفی است چون قیمت کمتر از پرداخت‌شده پذیرفته نمی‌شود
  paid: Number(o.paid) || 0,
  balance: Number(o.price) - (Number(o.paid) || 0),
});

const paymentOut = (p) => ({
  id: p.id, amount: Number(p.amount), paid_on: p.paid_on, note: p.note,
  created_at: p.created_at, voided_at: p.voided_at || null, void_reason: p.void_reason || null,
});

const baseSelect = `
  SELECT o.*, c.name AS customer_name, (c.deleted_at IS NOT NULL) AS customer_deleted,
         COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id = o.id AND p.voided_at IS NULL), 0)::bigint AS paid,
         (SELECT ph.id FROM order_photos ph WHERE ph.order_id = o.id ORDER BY ph.created_at, ph.id LIMIT 1) AS cover_photo_id
    FROM orders o JOIN customers c ON c.id = o.customer_id`;

// تاریخ واقعی YYYY-MM-DD (نه فقط شکل آن)
function validDay(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

// مانده‌ی حساب زیر قفل سفارش (پرداخت‌ها فقط زیر همین قفل نوشته می‌شوند)
async function paidUnderLock(tx, orderId) {
  const { rows } = await tx.query(
    'SELECT COALESCE(SUM(amount), 0)::bigint AS paid FROM order_payments WHERE order_id = $1 AND voided_at IS NULL',
    [orderId]
  );
  return Number(rows[0].paid);
}

// هر نوشتن مالی، ردیف سفارش را به‌روز می‌کند تا نسخه‌ی سفارش (version) جلو برود و تعارض دیده شود
async function touchOrder(tx, orderId) {
  await tx.query('UPDATE orders SET deleted_at = deleted_at WHERE id = $1', [orderId]);
}

// پیام ثابت برای هر سه عملیات نوشتن روی سفارش مشتری حذف‌شده
const CUSTOMER_DELETED_WRITE = 'مشتری این سفارش حذف شده است؛ تا بازگردانی مشتری، این سفارش فقط قابل مشاهده است';

// قفل سفارش (FOR UPDATE) و مشتری (FOR SHARE) در تراکنش فعلی.
// اگر مشتری حذف باشد ۴۰۹ می‌دهد؛ چون پیش از هر نوشتنی برمی‌گردد، هیچ ردیفی تغییر نمی‌کند.
// ترتیب قفل (اول سفارش، بعد مشتری) با بازگردانی سفارش یکی است تا بن‌بست پیش نیاید.
async function lockOrderForWrite(tx, shopId, id) {
  const { rows } = await tx.query(
    `SELECT o.id, o.customer_id, o.status, o.version, o.type, o.price
       FROM orders o
      WHERE o.id = $1 AND o.shop_id = $2 AND o.deleted_at IS NULL
      FOR UPDATE OF o`,
    [id, shopId]
  );
  const order = rows[0];
  if (!order) throw new HttpError(404, 'not_found', 'سفارش پیدا نشد');
  const cust = await tx.query('SELECT deleted_at FROM customers WHERE id = $1 FOR SHARE', [order.customer_id]);
  if (!cust.rows[0] || cust.rows[0].deleted_at) throw new HttpError(409, 'customer_deleted', CUSTOMER_DELETED_WRITE);
  order.paid = await paidUnderLock(tx, order.id);
  return order;
}

async function loadOrder(db, shopId, id) {
  const { rows } = await db.query(
    `${baseSelect} WHERE o.id = $1 AND o.shop_id = $2 AND o.deleted_at IS NULL`, [id, shopId]
  );
  if (!rows[0]) throw new HttpError(404, 'not_found', 'سفارش پیدا نشد');
  return rows[0];
}

const idParam = { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } };

module.exports = async function ordersRoutes(app, { db }) {
  app.get('/orders', {
    schema: {
      querystring: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ORDER_STATUSES },
          type: { type: 'string', enum: ORDER_TYPES },
          q: { type: 'string', maxLength: 100 },
        },
      },
    },
  }, async (req) => {
    const { status = null, type = null } = req.query;
    const q = (req.query.q || '').trim();
    const { rows } = await db.query(
      `${baseSelect}
        WHERE o.shop_id = $1 AND o.deleted_at IS NULL
          AND ($2::text IS NULL OR o.status = $2::order_status)
          AND ($3::text IS NULL OR o.type = $3::order_type)
          AND ($4 = '' OR o.description ILIKE '%' || $4 || '%' OR c.name ILIKE '%' || $4 || '%' OR o.order_no::text = $4)
        ORDER BY o.order_no DESC LIMIT 500`,
      [req.user.shop_id, status, type, q]
    );
    return { items: rows.map(orderOut) };
  });

  app.post('/orders', {
    schema: {
      body: {
        type: 'object',
        required: ['customer_id', 'type', 'description'],
        additionalProperties: false,
        properties: {
          customer_id: { type: 'string', format: 'uuid' },
          type: { type: 'string', enum: ORDER_TYPES },
          description: { type: 'string', minLength: 1, maxLength: 500 },
          price: { type: 'integer', minimum: 0, maximum: 1000000000000 },
          due_on: { type: ['string', 'null'] },
          status: { type: 'string', enum: ORDER_STATUSES },
          // فقط برای انتقال داده‌های قبلی (مدیر): شماره و تاریخ ایجاد اصلی
          order_no: { type: 'integer', minimum: 1, maximum: 1000000000 },
          created_on: { type: 'string' },
          id: { type: 'string', format: 'uuid' },
          ...measureFields(),
        },
      },
      // اعتبارسنجی نقش در preHandler انجام می‌شود (پیام فارسی یکسان با بقیه‌ی مسیرها)
    },
    preHandler: async (req) => {
      const importing = req.body && (req.body.order_no !== undefined || req.body.created_on !== undefined);
      if (importing && req.user.role !== 'admin') {
        throw new HttpError(403, 'forbidden', 'این کار فقط برای مدیر مجاز است');
      }
    },
  }, async (req, reply) => {
    const due = isoDate(req.body.due_on);
    if (due === undefined) throw new HttpError(400, 'invalid_date', 'تاریخ تحویل باید به شکل YYYY-MM-DD باشد');
    const created = req.body.created_on === undefined ? null : isoDate(req.body.created_on);
    if (created === undefined) throw new HttpError(400, 'invalid_date', 'تاریخ ایجاد باید به شکل YYYY-MM-DD باشد');
    const changes = M.measureChanges(req.body);
    if (changes.hasValue && req.body.type !== 'sewing') {
      throw new HttpError(400, 'measures_sewing_only', 'اندازه‌ها فقط برای سفارش دوخت ثبت می‌شوند');
    }
    const shopId = req.user.shop_id;
    if (req.body.id && await existingOwned(db, 'orders', req.body.id, shopId)) {
      // تکرار ارسال همان عملیات آفلاین: همان سفارش برمی‌گردد و شماره‌ی تازه مصرف نمی‌شود
      reply.code(200);
      const { rows } = await db.query(`${baseSelect} WHERE o.id = $1 AND o.shop_id = $2`, [req.body.id, shopId]);
      return orderOut(rows[0]);
    }

    const id = await withTx(db, async (tx) => {
      // قفل روی مزون: شماره‌ی سفارش بدون تکرار و بدون رقابت بین درخواست‌های هم‌زمان
      await tx.query('SELECT id FROM shops WHERE id = $1 FOR UPDATE', [shopId]);
      const cust = await tx.query(
        'SELECT id FROM customers WHERE id = $1 AND shop_id = $2 AND deleted_at IS NULL', [req.body.customer_id, shopId]
      );
      if (!cust.rows[0]) throw new HttpError(400, 'customer_not_found', 'مشتری پیدا نشد');
      // شماره‌ی صریح فقط در انتقال داده (مدیر) داده می‌شود؛ تکرار با قید یکتایی پایگاه داده رد می‌شود
      let orderNo = req.body.order_no;
      if (orderNo === undefined) {
        const next = await tx.query('SELECT COALESCE(MAX(order_no), 0) + 1 AS n FROM orders WHERE shop_id = $1', [shopId]);
        orderNo = next.rows[0].n;
      }
      const status = req.body.status || 'waiting';
      const ins = await tx.query(
        `INSERT INTO orders (id, shop_id, order_no, customer_id, type, description, status, price, due_on, created_on)
         VALUES (COALESCE($10::uuid, gen_random_uuid()), $1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::date, current_date)) RETURNING id`,
        [shopId, orderNo, req.body.customer_id, req.body.type, req.body.description.trim(),
          status, req.body.price || 0, due, created, req.body.id || null]
      );
      await tx.query(
        'INSERT INTO order_status_log (order_id, from_status, to_status, changed_by) VALUES ($1, NULL, $2, $3)',
        [ins.rows[0].id, status, req.user.id]
      );
      const pairs = M.measurePairs(changes);
      if (pairs.length) {
        await tx.query(
          `UPDATE orders SET ${pairs.map(([col], i) => `${col} = $${i + 1}`).join(', ')} WHERE id = $${pairs.length + 1} AND shop_id = $${pairs.length + 2}`,
          [...pairs.map(([, val]) => val), ins.rows[0].id, shopId]
        );
      }
      return ins.rows[0].id;
    }).catch(async (err) => {
      // هم‌زمانی روی همان شناسه: ردیف توسط درخواست دیگری ساخته شده؛ همان را برمی‌گردانیم
      if (!isIdRace(err, 'orders', req.body.id) || !(await existingOwned(db, 'orders', req.body.id, shopId))) throw err;
      return null;
    });
    if (id === null) {
      reply.code(200);
      const { rows } = await db.query(`${baseSelect} WHERE o.id = $1 AND o.shop_id = $2`, [req.body.id, shopId]);
      return orderOut(rows[0]);
    }
    reply.code(201);
    return orderOut(await loadOrder(db, shopId, id));
  });

  app.get('/orders/:id', { schema: { params: idParam } },
    async (req) => orderOut(await loadOrder(db, req.user.shop_id, req.params.id)));

  app.patch('/orders/:id', {
    schema: {
      params: idParam,
      body: {
        type: 'object',
        additionalProperties: false,
        properties: {
          type: { type: 'string', enum: ORDER_TYPES },
          description: { type: 'string', minLength: 1, maxLength: 500 },
          price: { type: 'integer', minimum: 0, maximum: 1000000000000 },
          due_on: { type: ['string', 'null'] },
          version: { type: 'integer', minimum: 1 },
          // measures: فقط کلیدهای فرستاده‌شده تغییر می‌کنند؛ null یعنی پاک‌کردن.
          // custom_measures: اگر بیاید، کل فهرست آن جایگزین می‌شود.
          ...measureFields(),
        },
      },
    },
  }, async (req) => {
    const shopId = req.user.shop_id;
    const id = req.params.id;
    await withTx(db, async (tx) => {
      const current = await lockOrderForWrite(tx, shopId, id);
      if (req.body.version !== undefined && req.body.version !== current.version) {
        throw new HttpError(409, 'version_conflict', 'این سفارش هم‌زمان تغییر کرده است؛ صفحه را تازه کنید');
      }
      const sets = [];
      const vals = [];
      const add = (col, val) => { vals.push(val); sets.push(`${col} = $${vals.length}`); };
      if (req.body.type !== undefined) add('type', req.body.type);
      if (req.body.description !== undefined) add('description', req.body.description.trim());
      if (req.body.price !== undefined) {
        // قیمت نباید از مبلغ پرداخت‌شده کمتر شود؛ مبلغ زیر قفل سفارش خوانده می‌شود
        if (req.body.price < current.paid) {
          throw new HttpError(400, 'price_below_paid', 'قیمت نمی‌تواند کمتر از مبلغ پرداخت‌شده باشد');
        }
        add('price', req.body.price);
      }
      if (req.body.due_on !== undefined) {
        const due = isoDate(req.body.due_on);
        if (due === undefined) throw new HttpError(400, 'invalid_date', 'تاریخ تحویل معتبر نیست');
        add('due_on', due);
      }
      if (req.body.measures !== undefined || req.body.custom_measures !== undefined) {
        const changes = M.measureChanges(req.body);
        // اندازه‌ی واقعی فقط برای دوخت؛ اگر نوع همین درخواست عوض شود، نوع تازه معتبر است
        const finalType = req.body.type !== undefined ? req.body.type : current.type;
        if (changes.hasValue && finalType !== 'sewing') {
          throw new HttpError(400, 'measures_sewing_only', 'اندازه‌ها فقط برای سفارش دوخت ثبت می‌شوند');
        }
        for (const [col, val] of M.measurePairs(changes)) add(col, val);
      }
      if (sets.length) {
        vals.push(id, shopId);
        await tx.query(
          `UPDATE orders SET ${sets.join(', ')} WHERE id = $${vals.length - 1} AND shop_id = $${vals.length}`, vals
        );
      }
    });
    return orderOut(await loadOrder(db, shopId, id));
  });

  // پرداخت‌های یک سفارش (شامل باطل‌شده‌ها، برای نمایش سابقه)
  app.get('/orders/:id/payments', { schema: { params: idParam } }, async (req) => {
    const shopId = req.user.shop_id;
    await loadOrder(db, shopId, req.params.id);
    const { rows } = await db.query(
      `SELECT id, amount, paid_on, note, created_at, voided_at, void_reason
         FROM order_payments WHERE order_id = $1 AND shop_id = $2 ORDER BY created_at, id`,
      [req.params.id, shopId]
    );
    return { items: rows.map(paymentOut) };
  });

  // تاریخچه‌ی تغییر وضعیت سفارش (فقط خواندنی)؛ سفارش باید متعلق به همین مزون باشد
  app.get('/orders/:id/history', { schema: { params: idParam } }, async (req) => {
    const shopId = req.user.shop_id;
    await loadOrder(db, shopId, req.params.id);
    const { rows } = await db.query(
      `SELECT l.from_status, l.to_status, l.changed_at, u.full_name AS changed_by_name
         FROM order_status_log l
         LEFT JOIN users u ON u.id = l.changed_by
        WHERE l.order_id = $1
        ORDER BY l.changed_at`,
      [req.params.id]
    );
    return {
      items: rows.map((r) => ({
        from: r.from_status, to: r.to_status, at: r.changed_at, by: r.changed_by_name || null,
      })),
    };
  });

  // ثبت پرداخت: مبلغ نباید از مانده بیشتر باشد؛ بررسی و درج زیر قفل سفارش انجام می‌شود تا دو پرداخت هم‌زمان از مانده رد نشوند
  app.post('/orders/:id/payments', {
    schema: {
      params: idParam,
      body: {
        type: 'object',
        required: ['amount'],
        additionalProperties: false,
        properties: {
          amount: { type: 'integer', minimum: 1, maximum: 1000000000000 },
          paid_on: { type: 'string' },
          note: { type: 'string', maxLength: 80 },
          version: { type: 'integer', minimum: 1 },
        },
      },
    },
  }, async (req, reply) => {
    const shopId = req.user.shop_id;
    const id = req.params.id;
    const paidOn = req.body.paid_on === undefined ? null : req.body.paid_on;
    if (paidOn !== null && !validDay(paidOn)) throw new HttpError(400, 'invalid_date', 'تاریخ پرداخت باید به شکل YYYY-MM-DD باشد');
    const note = (req.body.note || '').replace(/\s+/g, ' ').trim();
    await withTx(db, async (tx) => {
      const order = await lockOrderForWrite(tx, shopId, id);
      if (req.body.version !== undefined && req.body.version !== order.version) throw versionConflict();
      const remaining = Number(order.price) - order.paid;
      if (remaining <= 0) throw new HttpError(400, 'already_settled', 'این سفارش تسویه شده است؛ پرداخت دیگری لازم نیست');
      if (req.body.amount > remaining) {
        throw new HttpError(400, 'over_payment', `مبلغ بیشتر از مانده‌ی حساب است (مانده: ${remaining.toLocaleString('en-US')} تومان)`);
      }
      await tx.query(
        `INSERT INTO order_payments (shop_id, order_id, amount, paid_on, note, created_by)
         VALUES ($1, $2, $3, COALESCE($4::date, current_date), $5, $6)`,
        [shopId, id, req.body.amount, paidOn, note, req.user.id]
      );
      await touchOrder(tx, id);
    });
    reply.code(201);
    return orderOut(await loadOrder(db, shopId, id));
  });

  // باطل‌کردن پرداخت: رکورد نمی‌ماند مگر علامت باطل‌شده؛ هیچ‌چیز حذف نمی‌شود و دلیل الزامی است
  app.post('/orders/:id/payments/:pid/void', {
    schema: {
      params: {
        type: 'object',
        properties: { id: { type: 'string', format: 'uuid' }, pid: { type: 'string', format: 'uuid' } },
      },
      body: {
        type: 'object',
        required: ['reason'],
        additionalProperties: false,
        properties: {
          reason: { type: 'string', maxLength: 300 },
          version: { type: 'integer', minimum: 1 },
        },
      },
    },
  }, async (req) => {
    const shopId = req.user.shop_id;
    const { id, pid } = req.params;
    const reason = req.body.reason.replace(/\s+/g, ' ').trim();
    const len = [...reason].length;
    if (len < 3 || len > 120) throw new HttpError(400, 'invalid_reason', 'دلیل باطل کردن باید بین ۳ تا ۱۲۰ نویسه باشد');
    await withTx(db, async (tx) => {
      const order = await lockOrderForWrite(tx, shopId, id);
      if (req.body.version !== undefined && req.body.version !== order.version) throw versionConflict();
      const { rows } = await tx.query(
        'SELECT id, voided_at FROM order_payments WHERE id = $1 AND order_id = $2 AND shop_id = $3 FOR UPDATE',
        [pid, id, shopId]
      );
      if (!rows[0]) throw new HttpError(404, 'not_found', 'این پرداخت پیدا نشد');
      if (rows[0].voided_at) throw new HttpError(409, 'already_voided', 'این پرداخت قبلاً باطل شده است');
      await tx.query(
        'UPDATE order_payments SET voided_at = now(), voided_by = $2, void_reason = $3 WHERE id = $1',
        [pid, req.user.id, reason]
      );
      await touchOrder(tx, id);
    });
    return orderOut(await loadOrder(db, shopId, id));
  });

  // تغییر وضعیت: در همان تراکنش، تاریخچه ثبت می‌شود
  app.post('/orders/:id/status', {
    schema: {
      params: idParam,
      body: {
        type: 'object',
        // نسخه‌ی سفارشی که کلاینت دیده است الزامی است؛ اگر سفارش جلوتر باشد، ۴۰۹ می‌دهیم و چیزی را بازنویسی نمی‌کنیم
        required: ['to', 'version'],
        additionalProperties: false,
        properties: {
          to: { type: 'string', enum: ORDER_STATUSES },
          version: { type: 'integer', minimum: 1 },
        },
      },
    },
  }, async (req) => {
    const shopId = req.user.shop_id;
    await withTx(db, async (tx) => {
      const order = await lockOrderForWrite(tx, shopId, req.params.id);
      if (req.body.version !== undefined && req.body.version !== order.version) {
        throw new HttpError(409, 'version_conflict', 'وضعیت این سفارش هم‌زمان تغییر کرده است');
      }
      if (order.status === req.body.to) return;
      await tx.query('UPDATE orders SET status = $1 WHERE id = $2', [req.body.to, order.id]);
      await tx.query(
        'INSERT INTO order_status_log (order_id, from_status, to_status, changed_by) VALUES ($1, $2, $3, $4)',
        [order.id, order.status, req.body.to, req.user.id]
      );
    });
    return orderOut(await loadOrder(db, shopId, req.params.id));
  });

  // فهرست سفارش‌های حذف‌شده (برای بازگردانی)؛ پیش از /orders/:id تعریف می‌شود
  app.get('/orders/deleted', async (req) => {
    const { rows } = await db.query(
      `${baseSelect} WHERE o.shop_id = $1 AND o.deleted_at IS NOT NULL ORDER BY o.deleted_at DESC LIMIT 500`,
      [req.user.shop_id]
    );
    return { items: rows.map((o) => ({ ...orderOut(o), deleted_at: o.deleted_at })) };
  });

  // حذف نرم. اگر version فرستاده شود و با نسخه‌ی فعلی نخواند، ۴۰۹ و بدون تغییر.
  app.delete('/orders/:id', { schema: { params: idParam, querystring: VERSION_QUERY } }, async (req) => {
    const shopId = req.user.shop_id;
    const id = req.params.id;
    const expected = req.query.version;
    await withTx(db, async (tx) => {
      const current = await lockOrderForWrite(tx, shopId, id);
      if (expected !== undefined && expected !== current.version) throw versionConflict();
      await tx.query('UPDATE orders SET deleted_at = now() WHERE id = $1', [id]);
    });
    return { ok: true };
  });

  // بازگردانی سفارش حذف‌شده. اگر مشتری آن هنوز حذف است، ۴۰۹ `customer_deleted` و بدون تغییر.
  app.post('/orders/:id/restore', { schema: { params: idParam } }, async (req) => {
    const shopId = req.user.shop_id;
    const id = req.params.id;
    await withTx(db, async (tx) => {
      const { rows } = await tx.query(
        'SELECT id, customer_id FROM orders WHERE id = $1 AND shop_id = $2 AND deleted_at IS NOT NULL FOR UPDATE',
        [id, shopId]
      );
      const order = rows[0];
      if (!order) throw new HttpError(404, 'not_found', 'سفارش حذف‌شده‌ای با این شناسه پیدا نشد');
      // قفل اشتراکی روی مشتری تا حذف هم‌زمان او بین بررسی و بازگردانی انجام نشود
      const cust = await tx.query('SELECT deleted_at FROM customers WHERE id = $1 FOR SHARE', [order.customer_id]);
      if (!cust.rows[0] || cust.rows[0].deleted_at) {
        throw new HttpError(409, 'customer_deleted', 'مشتری این سفارش حذف شده است؛ ابتدا مشتری را بازگردانید');
      }
      await tx.query('UPDATE orders SET deleted_at = NULL WHERE id = $1', [order.id]);
    });
    return orderOut(await loadOrder(db, shopId, id));
  });
};

module.exports.lockOrderForWrite = lockOrderForWrite;
