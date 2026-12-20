const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createPool } = require('../src/db');
const { buildApp } = require('../src/app');
const { createShopAdmin } = require('../scripts/create-admin');

const URL = process.env.DATABASE_URL || '';
if (!/test/.test(URL)) {
  throw new Error('DATABASE_URL باید به یک پایگاه تست اشاره کند (نام شامل "test")');
}

const EMAIL = 'customer-delete@test.dev';
const PASSWORD = 'گذرواژه‌ی-آزمایشی-۷۸۹';
let db;
let app;
let cookie;

async function call(method, url, payload, c = cookie) {
  return app.inject({ method, url, payload, headers: c ? { cookie: c } : {} });
}

async function newCustomer(name = 'مشتری حذف') {
  const res = await call('POST', '/api/v1/customers', { name: `${name} ${Math.random()}` });
  assert.equal(res.statusCode, 201);
  return res.json();
}

async function newOrder(customerId) {
  const res = await call('POST', '/api/v1/orders', {
    customer_id: customerId, type: 'sewing', description: 'مانتو', price: 500000,
  });
  assert.equal(res.statusCode, 201);
  return res.json();
}

async function liveOrderCount(customerId) {
  const { rows } = await db.query('SELECT count(*)::int AS n FROM orders WHERE customer_id = $1 AND deleted_at IS NULL', [customerId]);
  return rows[0].n;
}

before(async () => {
  db = createPool(URL);
  app = buildApp({ db, loginMax: 1000 });
  await app.ready();
  await db.query('TRUNCATE shops, users, sessions, customers, staff, orders, order_status_log, transactions, order_payments CASCADE');
  await createShopAdmin(db, { shopName: 'مزون حذف مشتری', email: EMAIL, password: PASSWORD, fullName: 'مدیر' });
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: EMAIL, password: PASSWORD } });
  cookie = res.headers['set-cookie'].split(';')[0];
});

after(async () => {
  await app.close();
  await db.end();
});

test('مشتری بدون سفارش حذف می‌شود', async () => {
  const c = await newCustomer();
  const res = await call('DELETE', `/api/v1/customers/${c.id}`);
  assert.equal(res.statusCode, 200);
  assert.equal((await call('GET', `/api/v1/customers/${c.id}`)).statusCode, 404);
});

test('مشتری دارای سفارش فعال حذف نمی‌شود و داده دست‌نخورده می‌ماند', async () => {
  const c = await newCustomer();
  const order = await newOrder(c.id);
  const res = await call('DELETE', `/api/v1/customers/${c.id}`);
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().error, 'customer_has_orders');
  assert.equal((await call('GET', `/api/v1/customers/${c.id}`)).statusCode, 200);
  assert.equal(await liveOrderCount(c.id), 1);
  assert.equal((await call('GET', `/api/v1/orders/${order.id}`)).statusCode, 200);
});

test('سفارش حذف‌شده مانع حذف مشتری نیست', async () => {
  const c = await newCustomer();
  const order = await newOrder(c.id);
  assert.equal((await call('DELETE', `/api/v1/orders/${order.id}`)).statusCode, 200);
  const res = await call('DELETE', `/api/v1/customers/${c.id}`);
  assert.equal(res.statusCode, 200);
});

test('نسخه‌ی قدیمی مشتری حذف را رد می‌کند (version_conflict)', async () => {
  const c = await newCustomer();
  const stale = c.version;
  await call('PATCH', `/api/v1/customers/${c.id}`, { note: 'تغییر', version: stale });
  const res = await call('DELETE', `/api/v1/customers/${c.id}?version=${stale}`);
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().error, 'version_conflict');
});

test('ثبت سفارش و حذف مشتری هم‌زمان: هیچ‌وقت مشتری حذف‌شده با سفارش فعال باقی نمی‌ماند', async () => {
  const c = await newCustomer();
  const [order, del] = await Promise.all([
    call('POST', '/api/v1/orders', { customer_id: c.id, type: 'repair', description: 'زیپ', price: 10000 }),
    call('DELETE', `/api/v1/customers/${c.id}`),
  ]);
  const live = await liveOrderCount(c.id);
  if (del.statusCode === 200) {
    // اگر حذف موفق شد، سفارشی که هم‌زمان ثبت شده باید دیده نشود یا ثبت نشده باشد
    assert.equal(live, 0, 'مشتری حذف شده اما سفارش فعال دارد');
  } else {
    assert.equal(del.statusCode, 409);
    assert.equal(del.json().error, 'customer_has_orders');
    assert.equal(order.statusCode, 201);
    assert.equal(live, 1);
  }
});
