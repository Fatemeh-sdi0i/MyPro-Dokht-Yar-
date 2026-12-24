const {
  verifyPassword, DUMMY_HASH, createSession, requireUser, loginLimiter, cookieAttrs, hashPassword,
} = require('../auth');
const { HttpError, normalizePhone } = require('../util');
const { withTx } = require('../db');

const userView = (u) => ({ id: u.id, email: u.email, full_name: u.full_name, role: u.role });

// مسیرهای عمومی: ورود
async function publicAuthRoutes(app, { db, loginMax }) {
  const limit = loginLimiter({ max: loginMax || 10 });
  app.post('/auth/login', {
    schema: {
      body: {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string', minLength: 3, maxLength: 254 },
          password: { type: 'string', minLength: 1, maxLength: 200 },
        },
      },
    },
  }, async (req, reply) => {
    limit(req.ip);
    const email = req.body.email.trim().toLowerCase();
    const { rows } = await db.query(
      'SELECT id, shop_id, email, full_name, role, password_hash FROM users WHERE email = $1 AND disabled_at IS NULL',
      [email]
    );
    const user = rows[0];
    // همیشه یک بار هش بررسی می‌شود تا زمان پاسخ کاربر وجود داشتن را لو ندهد
    const ok = await verifyPassword(req.body.password, user ? user.password_hash : DUMMY_HASH);
    if (!user || !ok) throw new HttpError(401, 'invalid_credentials', 'ایمیل یا گذرواژه درست نیست');

    const token = await createSession(db, user.id);
    await db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
    reply.header('Set-Cookie', `sid=${encodeURIComponent(token)}; ${cookieAttrs(30 * 24 * 3600)}`);
    return { user: userView(user) };
  });
  // ثبت‌نام مزون جدید: یک مزون خالی و اولین کاربر مدیر را در یک تراکنش می‌سازد
  const registerLimit = loginLimiter({ max: loginMax || 5 });
  app.post('/auth/register', {
    schema: {
      body: {
        type: 'object',
        required: ['shop_name', 'full_name', 'email', 'password'],
        additionalProperties: false,
        properties: {
          shop_name: { type: 'string', minLength: 1, maxLength: 120 },
          full_name: { type: 'string', minLength: 1, maxLength: 120 },
          phone: { type: ['string', 'null'], maxLength: 30 },
          email: { type: 'string', minLength: 3, maxLength: 254 },
          password: { type: 'string', minLength: 10, maxLength: 200 },
        },
      },
    },
  }, async (req, reply) => {
    registerLimit(req.ip);
    const email = req.body.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'invalid_email', 'ایمیل معتبر نیست');
    const phone = normalizePhone(req.body.phone);
    if (phone === undefined) throw new HttpError(400, 'invalid_phone', 'شماره‌ی موبایل معتبر نیست');
    const hash = await hashPassword(req.body.password);
    let user;
    try {
      user = await withTx(db, async (c) => {
        const shop = await c.query(
          'INSERT INTO shops (name, owner_name, phone) VALUES ($1, $2, $3) RETURNING id',
          [req.body.shop_name.trim(), req.body.full_name.trim(), phone || '']
        );
        const { rows } = await c.query(
          `INSERT INTO users (shop_id, email, password_hash, full_name, role)
           VALUES ($1, $2, $3, $4, 'admin') RETURNING id, shop_id, email, full_name, role`,
          [shop.rows[0].id, email, hash, req.body.full_name.trim()]
        );
        return rows[0];
      });
    } catch (err) {
      if (err.code === '23505') throw new HttpError(409, 'email_taken', 'این ایمیل قبلاً ثبت شده است');
      throw err;
    }
    const token = await createSession(db, user.id);
    reply.header('Set-Cookie', `sid=${encodeURIComponent(token)}; ${cookieAttrs(30 * 24 * 3600)}`);
    reply.code(201);
    return { user: userView(user) };
  });
}

// مسیرهای محافظت‌شده: خروج و کاربر جاری
async function protectedAuthRoutes(app, { db }) {
  app.post('/auth/logout', async (req, reply) => {
    await db.query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [req.user.session_id]);
    reply.header('Set-Cookie', `sid=; ${cookieAttrs(0)}`);
    return { ok: true };
  });

  app.get('/auth/me', async (req) => ({ user: userView(req.user) }));
}

module.exports = { publicAuthRoutes, protectedAuthRoutes, requireUser };
