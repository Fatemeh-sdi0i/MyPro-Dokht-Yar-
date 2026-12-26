// تاریخچه‌ی وضعیت سفارش در حالت سرور: فهرست تغییرات، نام کاربر و جداسازی مزون‌ها
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createPool } = require('../src/db');
const { buildApp } = require('../src/app');

const URL = process.env.DATABASE_URL || '';
if (!/test/.test(URL)) throw new Error('DATABASE_URL باید به یک پایگاه تست اشاره کند');

const PASSWORD = 'گذرواژه‌ی-آزمایشی-۱۲۳';
let db, app;

const call = (method, url, payload, cookie) =>
  app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });
const cookieOf = (res) => res.headers['set-cookie'].split(';')[0];

async function shopWithOrder(username, name) {
  const reg = await call('POST', '/api/v1/auth/register', {
    shop_name: name, full_name: name, username, password: PASSWORD,
  });
  assert.equal(reg.statusCode, 201);
  const cookie = cookieOf(reg);
  const cust = await call('POST', '/api/v1/customers', { name: 'مشتری ' + name }, cookie);
  assert.equal(cust.statusCode, 201);
  const order = await call('POST', '/api/v1/orders', {
    id: crypto.randomUUID(), customer_id: cust.json().id, type: 'sewing', description: 'کت', price: 100000,
  }, cookie);
  assert.equal(order.statusCode, 201);
  return { cookie, orderId: order.json().id, version: order.json().version };
}

before(async () => {
  db = createPool(URL);
  app = buildApp({ db, loginMax: 1000 });
  await app.ready();
  await db.query('TRUNCATE shops, users, sessions, customers, staff, orders, order_status_log, transactions, shop_snapshots, order_photos CASCADE');
});

after(async () => {
  await app.close();
  await db.end();
});

test('تاریخچه‌ی سفارش: ثبت اولیه و تغییر وضعیت با نام کاربر خوانده می‌شود', async () => {
  const a = await shopWithOrder('hist-a', 'مزون تاریخچه');
  const st = await call('POST', `/api/v1/orders/${a.orderId}/status`, { to: 'progress', version: a.version }, a.cookie);
  assert.equal(st.statusCode, 200);
  const res = await call('GET', `/api/v1/orders/${a.orderId}/history`, undefined, a.cookie);
  assert.equal(res.statusCode, 200);
  const items = res.json().items;
  assert.ok(items.length >= 2, 'باید حداقل ثبت اولیه و یک تغییر وضعیت باشد');
  const last = items[items.length - 1];
  assert.equal(last.to, 'progress');
  assert.equal(last.by, 'مزون تاریخچه');
});

test('تاریخچه‌ی سفارش مزون دیگر دیده نمی‌شود', async () => {
  const a = await shopWithOrder('hist-b', 'مزون الف');
  const b = await shopWithOrder('hist-c', 'مزون ب');
  const res = await call('GET', `/api/v1/orders/${a.orderId}/history`, undefined, b.cookie);
  assert.equal(res.statusCode, 404);
});
