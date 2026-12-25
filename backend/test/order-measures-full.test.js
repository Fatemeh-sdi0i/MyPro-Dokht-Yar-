// همه‌ی اندازه‌های سفارش در حالت سرور: پیش‌فرض‌های تازه، اندازه‌ی سفارشی، توضیح و پشتیبان (پایگاه داده‌ی تست لازم است)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createPool } = require('../src/db');
const { buildApp } = require('../src/app');
const { createShopAdmin } = require('../scripts/create-admin');

const URL = process.env.DATABASE_URL || '';
if (!/test/.test(URL)) {
  throw new Error('DATABASE_URL باید به یک پایگاه تست اشاره کند (نام شامل "test")');
}

const EMAIL = 'measures-full@test.dev';
const PASSWORD = 'گذرواژه‌ی-آزمایشی-۴۵۶';
let db;
let app;
let cookie;

async function call(method, url, payload) {
  return app.inject({ method, url, payload, headers: cookie ? { cookie } : {} });
}

async function customerId() {
  const res = await call('POST', '/api/v1/customers', { name: `مشتری اندازه ${Math.random()}` });
  assert.equal(res.statusCode, 201);
  return res.json().id;
}

const FULL = {
  bust: 92.5, waist: 70, hip: 98, length: 150, sleeve: 61.5, arm: 30, wrist: 16, shoulder: 42, torso: 45,
};

before(async () => {
  db = createPool(URL);
  app = buildApp({ db, loginMax: 1000 });
  await app.ready();
  await db.query('TRUNCATE shops, users, sessions, customers, staff, orders, order_status_log, transactions, order_payments CASCADE');
  await createShopAdmin(db, { shopName: 'مزون اندازه', email: EMAIL, password: PASSWORD, fullName: 'مدیر اندازه' });
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: EMAIL, password: PASSWORD } });
  cookie = res.headers['set-cookie'].split(';')[0];
});

after(async () => {
  await app.close();
  await db.end();
});

test('create: all nine standard measures and custom measures are stored and returned', async () => {
  const res = await call('POST', '/api/v1/orders', {
    customer_id: await customerId(), type: 'sewing', description: 'کت', price: 1000000,
    measures: FULL,
    custom_measures: [{ name: 'قد فاق', value: 20, unit: 'cm', note: 'روی زانو' }],
  });
  assert.equal(res.statusCode, 201);
  const order = res.json();
  assert.deepEqual(order.measures, FULL);
  assert.deepEqual(order.custom_measures, [{ name: 'قد فاق', value: 20, unit: 'cm', note: 'روی زانو' }]);

  const again = await call('GET', `/api/v1/orders/${order.id}`);
  assert.deepEqual(again.json().measures, FULL);
  assert.equal(again.json().custom_measures[0].name, 'قد فاق');
});

test('patch: the custom measure list is replaced as a whole; an empty list clears it', async () => {
  const created = await call('POST', '/api/v1/orders', { customer_id: await customerId(), type: 'sewing', description: 'شلوار', price: 0 });
  const id = created.json().id;

  const set = await call('PATCH', `/api/v1/orders/${id}`, {
    measures: { sleeve: 60 },
    custom_measures: [{ name: 'عرض پاچه', value: 18, unit: 'cm' }, { name: 'طول فاق', value: 9.5, unit: 'inch' }],
  });
  assert.equal(set.statusCode, 200);
  assert.equal(set.json().measures.sleeve, 60);
  assert.equal(set.json().custom_measures.length, 2);

  const replaced = await call('PATCH', `/api/v1/orders/${id}`, { custom_measures: [{ name: 'عرض پاچه', value: 19, unit: 'cm' }] });
  assert.equal(replaced.statusCode, 200);
  assert.deepEqual(replaced.json().custom_measures, [{ name: 'عرض پاچه', value: 19, unit: 'cm', note: '' }]);
  assert.equal(replaced.json().measures.sleeve, 60, 'فرستاده نشدن اندازه‌ی پیش‌فرض آن را تغییر نمی‌دهد');

  const cleared = await call('PATCH', `/api/v1/orders/${id}`, { custom_measures: [] });
  assert.deepEqual(cleared.json().custom_measures, []);
});

test('custom measures: a standard name, a duplicate name, or a bad unit is refused with a Persian message', async () => {
  const id = (await call('POST', '/api/v1/orders', { customer_id: await customerId(), type: 'sewing', description: 'کت', price: 0 })).json().id;
  const clash = await call('PATCH', `/api/v1/orders/${id}`, { custom_measures: [{ name: 'سرشانه', value: 40, unit: 'cm' }] });
  assert.equal(clash.statusCode, 400);
  assert.equal(clash.json().error, 'invalid_measure');
  const dup = await call('PATCH', `/api/v1/orders/${id}`, { custom_measures: [{ name: 'الف', value: 4, unit: 'cm' }, { name: 'الف', value: 5, unit: 'cm' }] });
  assert.equal(dup.json().error, 'invalid_measure');
  const unit = await call('PATCH', `/api/v1/orders/${id}`, { custom_measures: [{ name: 'ب', value: 4, unit: 'yard' }] });
  assert.equal(unit.statusCode, 400);
});

test('repair orders cannot receive custom measures, but clearing them is allowed', async () => {
  const id = (await call('POST', '/api/v1/orders', { customer_id: await customerId(), type: 'repair', description: 'تعمیر', price: 0 })).json().id;
  const refused = await call('PATCH', `/api/v1/orders/${id}`, { custom_measures: [{ name: 'الف', value: 4, unit: 'cm' }] });
  assert.equal(refused.json().error, 'measures_sewing_only');
  const cleared = await call('PATCH', `/api/v1/orders/${id}`, { measures: { bust: null }, custom_measures: [] });
  assert.equal(cleared.statusCode, 200);
});

test('create: a repair order with custom measures is refused before the order is written', async () => {
  const cid = await customerId();
  const res = await call('POST', '/api/v1/orders', {
    customer_id: cid, type: 'repair', description: 'تعمیر', price: 0, custom_measures: [{ name: 'الف', value: 4, unit: 'cm' }],
  });
  assert.equal(res.json().error, 'measures_sewing_only');
  const { rows } = await db.query('SELECT COUNT(*)::int AS n FROM orders o JOIN customers c ON c.id = o.customer_id WHERE c.id = $1', [cid]);
  assert.equal(rows[0].n, 0);
});

test('export and restore keep the new measures; an old backup without them still restores', async () => {
  const created = await call('POST', '/api/v1/orders', {
    customer_id: await customerId(), type: 'sewing', description: 'کت', price: 0,
    measures: { torso: 44, arm: 29 }, custom_measures: [{ name: 'قد فاق', value: 20, unit: 'cm' }],
  });
  const id = created.json().id;
  const exp = await call('GET', '/api/v1/export');
  assert.equal(exp.statusCode, 200);
  const body = exp.json();
  const row = body.orders.find((o) => o.id === id);
  assert.equal(Number(row.measure_torso), 44);
  assert.deepEqual(row.custom_measures, [{ name: 'قد فاق', value: 20, unit: 'cm', note: '' }]);

  const restored = await call('POST', '/api/v1/import/replace', body);
  assert.equal(restored.statusCode, 200);
  const again = await call('GET', `/api/v1/orders/${id}`);
  assert.equal(again.json().measures.torso, 44);
  assert.equal(again.json().custom_measures[0].name, 'قد فاق');

  const legacy = JSON.parse(JSON.stringify(body));
  for (const o of legacy.orders) {
    for (const k of ['measure_sleeve', 'measure_arm', 'measure_wrist', 'measure_shoulder', 'measure_torso', 'custom_measures']) delete o[k];
  }
  const old = await call('POST', '/api/v1/import/replace', legacy);
  assert.equal(old.statusCode, 200);
  const fresh = await call('GET', `/api/v1/orders/${id}`);
  assert.equal(fresh.json().measures.torso, null);
  assert.deepEqual(fresh.json().custom_measures, []);
});
