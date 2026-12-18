// دستمزد همکاران: تخصیص سفارش به همکار با دستمزد توافق‌شده، و پرداخت دستمزد.
// همه‌ی این مسیرها فقط برای مدیر است (اطلاعات مالی همکاران). هر نوشتن زیر قفل ردیف انجام می‌شود:
//   ترتیب قفل: سفارش (FOR UPDATE، همان lockOrderForWrite) → تخصیص → همکار (FOR UPDATE).
//   پرداخت دستمزد فقط همکار را قفل می‌کند، پس با هیچ قفل دیگری حلقه نمی‌سازد.
const { withTx } = require('../db');
const { HttpError } = require('../util');
const { lockOrderForWrite } = require('./orders');

const requireAdmin = async (req) => {
  if (req.user.role !== 'admin') throw new HttpError(403, 'forbidden', 'این کار فقط برای مدیر مجاز است');
};
const idParam = { type: 'object', properties: { id: { type: 'string', format: 'uuid' } } };
const assignParams = {
  type: 'object',
  properties: { id: { type: 'string', format: 'uuid' }, aid: { type: 'string', format: 'uuid' } },
};
const MAX_MONEY = 1000000000000;
const WAGE = { type: ['integer', 'null'], minimum: 1, maximum: MAX_MONEY };
const VERSION_QUERY = { type: 'object', properties: { version: { type: 'integer', minimum: 1 } } };

const num = (v) => Number(v) || 0;
const versionConflict = () => new HttpError(409, 'version_conflict', 'این تخصیص هم‌زمان تغییر کرده است؛ صفحه را تازه کنید');

// جمع‌ها: دستمزد توافق‌شده فقط از تخصیص‌های فعال؛ پرداخت‌شده از همه‌ی پرداخت‌ها
async function totalsOf(q, staffId) {
  const { rows } = await q.query(
    `SELECT COALESCE((SELECT SUM(agreed_wage) FROM order_assignments WHERE staff_id = $1 AND removed_at IS NULL), 0)::bigint AS agreed,
            (SELECT COUNT(*)::int FROM order_assignments WHERE staff_id = $1 AND removed_at IS NULL) AS orders,
            (SELECT COUNT(*)::int FROM order_assignments WHERE staff_id = $1 AND removed_at IS NULL AND agreed_wage IS NULL) AS unset,
            COALESCE((SELECT SUM(amount) FROM staff_wage_payments WHERE staff_id = $1), 0)::bigint AS paid`,
    [staffId]
  );
  const r = rows[0];
  const agreed = num(r.agreed);
  const paid = num(r.paid);
  return { agreed, paid, remaining: agreed - paid, orders: r.orders, unset: r.unset };
}

// قفل همکار؛ حذف‌شده یا از مزون دیگر یعنی ۴۰۴
async function lockStaff(tx, shopId, staffId) {
  const { rows } = await tx.query(
    'SELECT id, active FROM staff WHERE id = $1 AND shop_id = $2 AND deleted_at IS NULL FOR UPDATE',
    [staffId, shopId]
  );
  if (!rows[0]) throw new HttpError(404, 'not_found', 'همکار پیدا نشد');
  return rows[0];
}

const assignOut = (a) => ({
  id: a.id, order_id: a.order_id, staff_id: a.staff_id, staff_name: a.staff_name ?? null,
  agreed_wage: a.agreed_wage === null || a.agreed_wage === undefined ? null : Number(a.agreed_wage),
  version: a.version,
});
const payOut = (p) => ({ id: p.id, amount: Number(p.amount), paid_on: p.paid_on, note: p.note, created_at: p.created_at });

const ASSIGN_SELECT = `SELECT a.id, a.order_id, a.staff_id, a.agreed_wage, a.version, s.name AS staff_name
  FROM order_assignments a JOIN staff s ON s.id = a.staff_id`;

async function assignmentsOfOrder(q, orderId) {
  const { rows } = await q.query(
    `${ASSIGN_SELECT} WHERE a.order_id = $1 AND a.removed_at IS NULL ORDER BY s.name, a.id`, [orderId]
  );
  return rows.map(assignOut);
}

// خلاصه‌ی یک همکار برای صفحه‌ی جزئیات دستمزد
async function staffSummary(q, shopId, staffId) {
  const { rows } = await q.query(
    'SELECT id, name, active FROM staff WHERE id = $1 AND shop_id = $2 AND deleted_at IS NULL', [staffId, shopId]
  );
  if (!rows[0]) throw new HttpError(404, 'not_found', 'همکار پیدا نشد');
  const totals = await totalsOf(q, staffId);
  const assigns = await q.query(
    `SELECT a.id, a.order_id, a.agreed_wage, a.version, o.order_no, o.description, o.status,
            (o.deleted_at IS NOT NULL) AS order_deleted, c.name AS customer_name
       FROM order_assignments a
       JOIN orders o ON o.id = a.order_id
       JOIN customers c ON c.id = o.customer_id
      WHERE a.staff_id = $1 AND a.removed_at IS NULL
      ORDER BY o.order_no DESC, a.id`,
    [staffId]
  );
  const pays = await q.query(
    'SELECT id, amount, paid_on, note, created_at FROM staff_wage_payments WHERE staff_id = $1 ORDER BY created_at, id',
    [staffId]
  );
  return {
    staff: { id: rows[0].id, name: rows[0].name, active: rows[0].active },
    ...totals,
    assignments: assigns.rows.map((a) => ({
      id: a.id, order_id: a.order_id, order_no: a.order_no, description: a.description, status: a.status,
      order_deleted: Boolean(a.order_deleted), customer_name: a.customer_name,
      agreed_wage: a.agreed_wage === null ? null : Number(a.agreed_wage), version: a.version,
    })),
    payments: pays.rows.map(payOut),
  };
}

function validDay(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

module.exports = async function wagesRoutes(app, { db }) {
  // فهرست جمع‌ها برای همه‌ی همکاران (فقط مدیر)؛ پیش از /staff/:id تعریف می‌شود
  app.get('/staff/wages', { preHandler: requireAdmin }, async (req) => {
    const { rows } = await db.query(
      `SELECT s.id, s.name, s.active,
              COALESCE((SELECT SUM(a.agreed_wage) FROM order_assignments a WHERE a.staff_id = s.id AND a.removed_at IS NULL), 0)::bigint AS agreed,
              COALESCE((SELECT SUM(p.amount) FROM staff_wage_payments p WHERE p.staff_id = s.id), 0)::bigint AS paid,
              (SELECT COUNT(*)::int FROM order_assignments a WHERE a.staff_id = s.id AND a.removed_at IS NULL) AS orders,
              (SELECT COUNT(*)::int FROM order_assignments a WHERE a.staff_id = s.id AND a.removed_at IS NULL AND a.agreed_wage IS NULL) AS unset
         FROM staff s
        WHERE s.shop_id = $1 AND s.deleted_at IS NULL
        ORDER BY s.active DESC, s.name`,
      [req.user.shop_id]
    );
    return {
      items: rows.map((r) => {
        const agreed = num(r.agreed);
        const paid = num(r.paid);
        return { id: r.id, name: r.name, active: r.active, agreed, paid, remaining: agreed - paid, orders: r.orders, unset: r.unset };
      }),
    };
  });

  app.get('/staff/:id/wages', { preHandler: requireAdmin, schema: { params: idParam } },
    async (req) => staffSummary(db, req.user.shop_id, req.params.id));

  // پرداخت دستمزد: زیر قفل همکار بررسی می‌شود تا دو پرداخت هم‌زمان از مانده رد نشوند
  app.post('/staff/:id/wage-payments', {
    preHandler: requireAdmin,
    schema: {
      params: idParam,
      body: {
        type: 'object', required: ['amount'], additionalProperties: false,
        properties: {
          amount: { type: 'integer', minimum: 1, maximum: MAX_MONEY },
          paid_on: { type: 'string' },
          note: { type: 'string', maxLength: 80 },
        },
      },
    },
  }, async (req, reply) => {
    const shopId = req.user.shop_id;
    const staffId = req.params.id;
    if (req.body.paid_on !== undefined && !validDay(req.body.paid_on)) {
      throw new HttpError(400, 'invalid_date', 'تاریخ پرداخت باید به شکل YYYY-MM-DD باشد');
    }
    const note = (req.body.note || '').replace(/\s+/g, ' ').trim();
    await withTx(db, async (tx) => {
      await lockStaff(tx, shopId, staffId);
      const t = await totalsOf(tx, staffId);
      if (t.remaining <= 0) throw new HttpError(400, 'nothing_to_pay', 'دستمزد باقی‌مانده‌ای برای پرداخت وجود ندارد؛ ابتدا دستمزد توافق‌شده را ثبت کنید');
      if (req.body.amount > t.remaining) {
        throw new HttpError(400, 'over_wage_payment', `مبلغ بیشتر از دستمزد باقی‌مانده است (باقی‌مانده: ${t.remaining.toLocaleString('en-US')} تومان)`);
      }
      await tx.query(
        `INSERT INTO staff_wage_payments (shop_id, staff_id, amount, paid_on, note, created_by)
         VALUES ($1, $2, $3, COALESCE($4::date, current_date), $5, $6)`,
        [shopId, staffId, req.body.amount, req.body.paid_on ?? null, note, req.user.id]
      );
    });
    reply.code(201);
    return staffSummary(db, shopId, staffId);
  });

  // تخصیص‌های فعال یک سفارش (فقط مدیر)
  app.get('/orders/:id/assignments', { preHandler: requireAdmin, schema: { params: idParam } }, async (req) => {
    const shopId = req.user.shop_id;
    const { rows } = await db.query('SELECT id FROM orders WHERE id = $1 AND shop_id = $2 AND deleted_at IS NULL', [req.params.id, shopId]);
    if (!rows[0]) throw new HttpError(404, 'not_found', 'سفارش پیدا نشد');
    return { items: await assignmentsOfOrder(db, req.params.id) };
  });

  // اختصاص همکار به سفارش با دستمزد توافق‌شده (null یعنی هنوز توافق نشده)
  app.post('/orders/:id/assignments', {
    preHandler: requireAdmin,
    schema: {
      params: idParam,
      body: {
        type: 'object', required: ['staff_id'], additionalProperties: false,
        properties: { staff_id: { type: 'string', format: 'uuid' }, wage: WAGE },
      },
    },
  }, async (req, reply) => {
    const shopId = req.user.shop_id;
    const orderId = req.params.id;
    await withTx(db, async (tx) => {
      await lockOrderForWrite(tx, shopId, orderId);
      const s = await lockStaff(tx, shopId, req.body.staff_id);
      if (!s.active) throw new HttpError(400, 'staff_inactive', 'همکار غیرفعال را نمی‌توان به سفارش اختصاص داد');
      const dup = await tx.query(
        'SELECT id FROM order_assignments WHERE order_id = $1 AND staff_id = $2 AND removed_at IS NULL',
        [orderId, req.body.staff_id]
      );
      if (dup.rows[0]) throw new HttpError(409, 'already_assigned', 'این همکار قبلاً به این سفارش اختصاص داده شده است');
      await tx.query(
        'INSERT INTO order_assignments (shop_id, order_id, staff_id, agreed_wage) VALUES ($1, $2, $3, $4)',
        [shopId, orderId, req.body.staff_id, req.body.wage ?? null]
      );
    });
    reply.code(201);
    return { items: await assignmentsOfOrder(db, orderId) };
  });

  // تغییر دستمزد: اگر مانده منفی شود (یعنی پرداخت‌ها از دستمزد توافق‌شده بیشتر شوند) رد می‌شود
  app.patch('/orders/:id/assignments/:aid', {
    preHandler: requireAdmin,
    schema: {
      params: assignParams,
      body: {
        type: 'object', required: ['wage'], additionalProperties: false,
        properties: { wage: WAGE, version: { type: 'integer', minimum: 1 } },
      },
    },
  }, async (req) => {
    const shopId = req.user.shop_id;
    const { id: orderId, aid } = req.params;
    await withTx(db, async (tx) => {
      await lockOrderForWrite(tx, shopId, orderId);
      const { rows } = await tx.query(
        'SELECT id, staff_id, agreed_wage, version FROM order_assignments WHERE id = $1 AND order_id = $2 AND removed_at IS NULL FOR UPDATE',
        [aid, orderId]
      );
      const a = rows[0];
      if (!a) throw new HttpError(404, 'not_found', 'تخصیص پیدا نشد');
      if (req.body.version !== undefined && req.body.version !== a.version) throw versionConflict();
      await lockStaff(tx, shopId, a.staff_id);
      const t = await totalsOf(tx, a.staff_id);
      const next = t.agreed - num(a.agreed_wage) + num(req.body.wage);
      if (next - t.paid < 0) {
        throw new HttpError(400, 'wage_below_paid', `این تغییر باعث می‌شود پرداخت‌های این همکار (${t.paid.toLocaleString('en-US')} تومان) از دستمزد توافق‌شده بیشتر شود`);
      }
      await tx.query('UPDATE order_assignments SET agreed_wage = $2 WHERE id = $1', [aid, req.body.wage]);
    });
    return { items: await assignmentsOfOrder(db, orderId) };
  });

  // حذف تخصیص: نرم است و سابقه می‌ماند؛ اگر مانده منفی شود رد می‌شود
  app.delete('/orders/:id/assignments/:aid', {
    preHandler: requireAdmin,
    schema: { params: assignParams, querystring: VERSION_QUERY },
  }, async (req) => {
    const shopId = req.user.shop_id;
    const { id: orderId, aid } = req.params;
    await withTx(db, async (tx) => {
      await lockOrderForWrite(tx, shopId, orderId);
      const { rows } = await tx.query(
        'SELECT id, staff_id, agreed_wage, version FROM order_assignments WHERE id = $1 AND order_id = $2 AND removed_at IS NULL FOR UPDATE',
        [aid, orderId]
      );
      const a = rows[0];
      if (!a) throw new HttpError(404, 'not_found', 'تخصیص پیدا نشد');
      if (req.query.version !== undefined && req.query.version !== a.version) throw versionConflict();
      await lockStaff(tx, shopId, a.staff_id);
      const t = await totalsOf(tx, a.staff_id);
      const next = t.agreed - num(a.agreed_wage);
      if (next - t.paid < 0) {
        throw new HttpError(400, 'assignment_has_payments', `حذف این تخصیص باعث می‌شود پرداخت‌های این همکار (${t.paid.toLocaleString('en-US')} تومان) از دستمزد توافق‌شده بیشتر شود`);
      }
      await tx.query(
        'UPDATE order_assignments SET removed_at = now(), removed_by = $2 WHERE id = $1',
        [aid, req.user.id]
      );
    });
    return { ok: true };
  });
};

module.exports.totalsOf = totalsOf;
