// ثبت‌نام مزون جدید، راه‌اندازی اولیه و جداسازی کامل داده‌ی مزون‌ها
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createPool } = require('../src/db');
const { buildApp } = require('../src/app');
const { createShopAdmin } = require('../scripts/create-admin');

const URL = process.env.DATABASE_URL || '';
if (!/test/.test(URL)) throw new Error('DATABASE_URL باید به یک پایگاه تست اشاره کند');

const PASSWORD = 'گذرواژه‌ی-آزمایشی-۱۲۳';
let db, app;

const call = (method, url, payload, cookie) =>
  app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });

async function register(overrides = {}) {
  return call('POST', '/api/v1/auth/register', {
    shop_name: 'مزون نرگس',
    full_name: 'نرگس رضایی',
    username: 'narges',
    password: PASSWORD,
    ...overrides,
  });
}
const cookieOf = (res) => res.headers['set-cookie'].split(';')[0];

before(async () => {
  db = createPool(URL);
  app = buildApp({ db, loginMax: 1000 });
  await app.ready();
  await db.query('TRUNCATE shops, users, sessions, customers, staff, orders, order_status_log, transactions, shop_snapshots CASCADE');
  // مزون اول، با داده‌ی واقعی خودش
  await createShopAdmin(db, { shopName: 'مزون اول', email: 'first@test.dev', password: PASSWORD, fullName: 'مدیر اول' });
});

after(async () => { await app.close(); await db.end(); });

test('register creates a shop, an admin and a session; password is hashed', async () => {
  const res = await register();
  assert.equal(res.statusCode, 201);
  const cookie = cookieOf(res);
  assert.ok(cookie.startsWith('sid='));
  const me = await call('GET', '/api/v1/auth/me', undefined, cookie);
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().user.role, 'admin');
  assert.equal(me.json().user.username, 'narges');
  const { rows } = await db.query('SELECT password_hash FROM users WHERE username = $1', ['narges']);
  assert.notEqual(rows[0].password_hash, PASSWORD);
  assert.ok(rows[0].password_hash.startsWith('scrypt$'));
});

test('register validates input and rejects duplicate username', async () => {
  assert.equal((await register({ username: 'ab' })).statusCode, 400);
  assert.equal((await register({ username: 'bad name' })).statusCode, 400);
  assert.equal((await register({ username: 'x2', password: 'short' })).statusCode, 400);
  const dup = await register({ username: 'NARGES' });
  assert.equal(dup.statusCode, 409);
  assert.equal(dup.json().error, 'username_taken');
});

test('a new shop starts empty: no customers, orders, staff or transactions', async () => {
  const cookie = cookieOf(await register({ shop_name: 'مزون خالی', username: 'empty' }));
  for (const url of ['/api/v1/customers', '/api/v1/orders', '/api/v1/staff', '/api/v1/transactions']) {
    const res = await call('GET', url, undefined, cookie);
    assert.equal(res.statusCode, 200, url);
    assert.deepEqual(res.json().items, [], url);
  }
});

test('onboarding: settings start incomplete and become complete once', async () => {
  const cookie = cookieOf(await register({ shop_name: 'مزون راه‌اندازی', username: 'setup' }));
  const before1 = await call('GET', '/api/v1/settings', undefined, cookie);
  assert.equal(before1.json().onboarded, false);
  const saved = await call('PUT', '/api/v1/settings', { address: 'تهران', owner_name: 'نرگس', onboarded: true }, cookie);
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json().onboarded, true);
  assert.equal(saved.json().address, 'تهران');
  const again = await call('PUT', '/api/v1/settings', { onboarded: true }, cookie);
  assert.equal(again.json().onboarded, true);
});

test('isolation: a shop never sees or touches another shop\'s records', async () => {
  const owner = cookieOf(await register({ shop_name: 'مزون الف', username: 'alpha' }));
  const other = cookieOf(await register({ shop_name: 'مزون ب', username: 'beta' }));

  const created = await call('POST', '/api/v1/customers', { name: 'مشتری محرمانه', phone: '09121111111' }, owner);
  assert.equal(created.statusCode, 201);
  const customerId = created.json().id;

  // مشتری مزون ب، فهرست مزون الف را نمی‌بیند
  const list = await call('GET', '/api/v1/customers', undefined, other);
  assert.deepEqual(list.json().items, []);

  // دسترسی مستقیم با شناسه هم باید ناکام بماند
  const direct = await call('GET', `/api/v1/customers/${customerId}`, undefined, other);
  assert.equal(direct.statusCode, 404);
  const patch = await call('PATCH', `/api/v1/customers/${customerId}`, { name: 'دست‌کاری' }, other);
  assert.equal(patch.statusCode, 404);
  const ownerStill = await call('GET', `/api/v1/customers/${customerId}`, undefined, owner);
  assert.equal(ownerStill.json().name, 'مشتری محرمانه');

  // تنظیمات هر مزون جداست
  await call('PUT', '/api/v1/settings', { shop_name: 'نام تغییریافته' }, other);
  const ownerSettings = await call('GET', '/api/v1/settings', undefined, owner);
  assert.equal(ownerSettings.json().shop_name, 'مزون الف');
});

test('login accepts the username; the CLI admin still logs in with its email', async () => {
  const byName = await call('POST', '/api/v1/auth/login', { email: 'narges', password: PASSWORD });
  assert.equal(byName.statusCode, 200);
  assert.equal(byName.json().user.username, 'narges');
  const byEmail = await call('POST', '/api/v1/auth/login', { email: 'first@test.dev', password: PASSWORD });
  assert.equal(byEmail.statusCode, 200);
  const wrong = await call('POST', '/api/v1/auth/login', { email: 'narges', password: PASSWORD + 'x' });
  assert.equal(wrong.statusCode, 401);
});

test('isolation: the first shop created by the CLI is unaffected by new signups', async () => {
  const first = await db.query("SELECT id FROM shops WHERE name = 'مزون اول'");
  const { rows } = await db.query('SELECT count(*)::int AS n FROM users WHERE shop_id = $1', [first.rows[0].id]);
  assert.equal(rows[0].n, 1);
});
