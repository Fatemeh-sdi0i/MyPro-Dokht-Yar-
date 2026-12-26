// داده‌ی خام گزارش مالی (GET /reports/finance-data): شکل، حذف‌شده‌ها و باطل‌شده‌ها (پایگاه داده‌ی تست لازم است)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createPool } = require('../src/db');
const { buildApp } = require('../src/app');
const { createShopAdmin } = require('../scripts/create-admin');

const URL = process.env.DATABASE_URL || '';
if (!/test/.test(URL)) throw new Error('DATABASE_URL باید به یک پایگاه تست اشاره کند (نام شامل "test")');

const EMAIL = 'finance-data@test.dev';
const PASSWORD = 'گذرواژه‌ی-آزمایشی-۴۵۶';
let db, app, cookie;

const call = (method, url, payload) => app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });

before(async () => {
  db = createPool(URL);
  app = buildApp({ db, loginMax: 1000 });
  await app.ready();
  await db.query('TRUNCATE shops, users, sessions, customers, staff, orders, order_status_log, transactions, order_payments, staff_wage_payments CASCADE');
  await createShopAdmin(db, { shopName: 'مزون گزارش', email: EMAIL, password: PASSWORD, fullName: 'مدیر گزارش' });
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: EMAIL, password: PASSWORD } });
  cookie = res.headers['set-cookie'].split(';')[0];
});

after(async () => { await app.close(); await db.end(); });

test('داده‌ی گزارش: سفارش با پرداخت (و پرداخت باطل‌شده)، تراکنش دستی و تراکنش حذف‌شده', async () => {
  const cust = await call('POST', '/api/v1/customers', { name: 'مشتری گزارش' });
  const order = await call('POST', '/api/v1/orders', { customer_id: cust.json().id, type: 'sewing', description: 'کت', price: 900000 });
  const oid = order.json().id;
  const pay = await call('POST', `/api/v1/orders/${oid}/payments`, { amount: 300000, note: 'نقدی' });
  const pay2 = await call('POST', `/api/v1/orders/${oid}/payments`, { amount: 100000, note: 'اشتباه' });
  // ثبت پرداخت، کل سفارش را برمی‌گرداند؛ شناسه‌ی پرداخت از سابقه‌ی پرداخت خوانده می‌شود
  const list = await call('GET', `/api/v1/orders/${oid}/payments`);
  const pid2 = list.json().items.find((p) => p.amount === 100000).id;
  const voidRes = await call('POST', `/api/v1/orders/${oid}/payments/${pid2}/void`, { reason: 'ثبت اشتباه' });
  assert.equal(voidRes.statusCode, 200, 'باطل کردن پرداخت باید موفق باشد');
  const tx = await call('POST', '/api/v1/transactions', { kind: 'expense', category: 'پارچه', amount: 50000 });
  await call('DELETE', `/api/v1/transactions/${tx.json().id}`);

  const res = await call('GET', '/api/v1/reports/finance-data');
  assert.equal(res.statusCode, 200);
  const data = res.json();
  const o = data.orders.find((x) => x.id === oid);
  assert.equal(o.price, 900000);
  assert.equal(o.orderUid, oid);
  assert.equal(o.payments.length, 2, 'پرداخت باطل‌شده هم می‌آید تا گزارش آن را بشناسد');
  assert.equal(o.payments.find((p) => p.amount === 100000).voidedAt !== null, true);
  assert.equal(o.payments.find((p) => p.amount === 300000).voidedAt, null);
  assert.match(o.created, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(o.payments[0].date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(pay.statusCode, 201);
  assert.equal(pay2.statusCode, 201);

  const t = data.transactions.find((x) => x.id === tx.json().id);
  assert.equal(t.amount, 50000);
  assert.notEqual(t.deletedAt, null, 'تراکنش حذف‌شده با deletedAt می‌آید');
  assert.ok(Array.isArray(data.staff));
});
