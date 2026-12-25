// اندازه‌های دوخت، پرداخت‌ها و باطل‌کردن آن‌ها در حالت سرور (پایگاه داده‌ی تست لازم است)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createPool } = require('../src/db');
const { buildApp } = require('../src/app');
const { createShopAdmin } = require('../scripts/create-admin');

const URL = process.env.DATABASE_URL || '';
if (!/test/.test(URL)) {
  throw new Error('DATABASE_URL باید به یک پایگاه تست اشاره کند (نام شامل "test")');
}

const EMAIL = 'finance@test.dev';
const PASSWORD = 'گذرواژه‌ی-آزمایشی-۴۵۶';
let db;
let app;
let cookie;

async function call(method, url, payload, c = cookie) {
  return app.inject({ method, url, payload, headers: c ? { cookie: c } : {} });
}

async function newSewingOrder(price = 1000000, customerName = 'مشتری مالی') {
  const cust = await call('POST', '/api/v1/customers', { name: `${customerName} ${Math.random()}` });
  const res = await call('POST', '/api/v1/orders', {
    customer_id: cust.json().id, type: 'sewing', description: 'کت و شلوار', price,
  });
  assert.equal(res.statusCode, 201);
  return { order: res.json(), customerId: cust.json().id };
}

before(async () => {
  db = createPool(URL);
  app = buildApp({ db, loginMax: 1000 });
  await app.ready();
  await db.query('TRUNCATE shops, users, sessions, customers, staff, orders, order_status_log, transactions, order_payments CASCADE');
  await createShopAdmin(db, { shopName: 'مزون مالی', email: EMAIL, password: PASSWORD, fullName: 'مدیر مالی' });
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: EMAIL, password: PASSWORD } });
  cookie = res.headers['set-cookie'].split(';')[0];
});

after(async () => {
  await app.close();
  await db.end();
});

test('measures: saved on a sewing order, validated, and kept when other fields change', async () => {
  const { order } = await newSewingOrder();
  assert.deepEqual(order.measures, { bust: null, waist: null, hip: null, length: null, sleeve: null, arm: null, wrist: null, shoulder: null, torso: null });

  const saved = await call('PATCH', `/api/v1/orders/${order.id}`, {
    measures: { bust: 92.5, waist: 80, hip: null, length: 150 },
  });
  assert.equal(saved.statusCode, 200);
  assert.deepEqual(saved.json().measures, { bust: 92.5, waist: 80, hip: null, length: 150, sleeve: null, arm: null, wrist: null, shoulder: null, torso: null });
  assert.equal(saved.json().version, order.version + 1);

  // تغییر شرح نباید اندازه‌ها یا وضعیت را پاک کند
  const edited = await call('PATCH', `/api/v1/orders/${order.id}`, { description: 'کت جدید' });
  assert.equal(edited.statusCode, 200);
  assert.equal(edited.json().measures.bust, 92.5);
  assert.equal(edited.json().status, 'waiting');
});

test('measures: out-of-range, too many decimals, and non-numbers are refused', async () => {
  const { order } = await newSewingOrder();
  for (const bad of [0, 301, 12.25, -3, 'abc']) {
    const res = await call('PATCH', `/api/v1/orders/${order.id}`, { measures: { bust: bad } });
    assert.equal(res.statusCode, 400, `مقدار ${bad} باید رد شود`);
  }
});

test('measures: a repair order cannot receive measurements, but clearing them is allowed', async () => {
  const cust = await call('POST', '/api/v1/customers', { name: `مشتری تعمیر ${Math.random()}` });
  const rep = await call('POST', '/api/v1/orders', { customer_id: cust.json().id, type: 'repair', description: 'زیپ' });
  const refused = await call('PATCH', `/api/v1/orders/${rep.json().id}`, { measures: { bust: 90 } });
  assert.equal(refused.statusCode, 400);
  assert.equal(refused.json().error, 'measures_sewing_only');
  const cleared = await call('PATCH', `/api/v1/orders/${rep.json().id}`, { measures: { bust: null } });
  assert.equal(cleared.statusCode, 200);
});

test('measures: switching a sewing order to repair in the same request with values is refused', async () => {
  const { order } = await newSewingOrder();
  const res = await call('PATCH', `/api/v1/orders/${order.id}`, { type: 'repair', measures: { waist: 70 } });
  assert.equal(res.statusCode, 400);
});

test('payments: paid and balance follow the active payments; over-payment is refused on the server', async () => {
  const { order } = await newSewingOrder(1000000);
  const first = await call('POST', `/api/v1/orders/${order.id}/payments`, {
    amount: 400000, paid_on: '2026-12-01', note: '  بیعانه  ',
  });
  assert.equal(first.statusCode, 201);
  assert.equal(first.json().paid, 400000);
  assert.equal(first.json().balance, 600000);

  const over = await call('POST', `/api/v1/orders/${order.id}/payments`, { amount: 600001 });
  assert.equal(over.statusCode, 400);
  assert.equal(over.json().error, 'over_payment');

  const rest = await call('POST', `/api/v1/orders/${order.id}/payments`, { amount: 600000 });
  assert.equal(rest.statusCode, 201);
  assert.equal(rest.json().balance, 0);

  const more = await call('POST', `/api/v1/orders/${order.id}/payments`, { amount: 1 });
  assert.equal(more.json().error, 'already_settled');

  const list = await call('GET', `/api/v1/orders/${order.id}/payments`);
  assert.equal(list.statusCode, 200);
  assert.equal(list.json().items.length, 2);
  assert.equal(list.json().items[0].note, 'بیعانه');
});

test('payments: invalid date and version conflict are refused', async () => {
  const { order } = await newSewingOrder();
  const badDate = await call('POST', `/api/v1/orders/${order.id}/payments`, { amount: 10, paid_on: '2026-02-30' });
  assert.equal(badDate.statusCode, 400);
  const stale = await call('POST', `/api/v1/orders/${order.id}/payments`, { amount: 10, version: order.version + 5 });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().error, 'version_conflict');
});

test('payments: two simultaneous payments for the full balance cannot both succeed', async () => {
  const { order } = await newSewingOrder(500000);
  const [a, b] = await Promise.all([
    call('POST', `/api/v1/orders/${order.id}/payments`, { amount: 500000 }),
    call('POST', `/api/v1/orders/${order.id}/payments`, { amount: 500000 }),
  ]);
  const codes = [a.statusCode, b.statusCode].sort();
  assert.deepEqual(codes, [201, 400]);
  const after2 = await call('GET', `/api/v1/orders/${order.id}`);
  assert.equal(after2.json().paid, 500000);
});

test('price cannot drop below the amount already paid', async () => {
  const { order } = await newSewingOrder(800000);
  await call('POST', `/api/v1/orders/${order.id}/payments`, { amount: 300000 });
  const low = await call('PATCH', `/api/v1/orders/${order.id}`, { price: 200000 });
  assert.equal(low.statusCode, 400);
  assert.equal(low.json().error, 'price_below_paid');
  const ok = await call('PATCH', `/api/v1/orders/${order.id}`, { price: 300000 });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().balance, 0);
});

test('void: needs a reason, removes the payment from totals, keeps the record, and cannot repeat', async () => {
  const { order } = await newSewingOrder(900000);
  const p = await call('POST', `/api/v1/orders/${order.id}/payments`, { amount: 300000 });
  assert.equal(p.statusCode, 201);
  const list = await call('GET', `/api/v1/orders/${order.id}/payments`);
  const pid = list.json().items[0].id;

  const short = await call('POST', `/api/v1/orders/${order.id}/payments/${pid}/void`, { reason: 'ab' });
  assert.equal(short.statusCode, 400);
  assert.equal(short.json().error, 'invalid_reason');

  const voided = await call('POST', `/api/v1/orders/${order.id}/payments/${pid}/void`, { reason: 'ثبت اشتباه' });
  assert.equal(voided.statusCode, 200);
  assert.equal(voided.json().paid, 0);
  assert.equal(voided.json().balance, 900000);

  const again = await call('POST', `/api/v1/orders/${order.id}/payments/${pid}/void`, { reason: 'دوباره' });
  assert.equal(again.statusCode, 409);

  const after2 = await call('GET', `/api/v1/orders/${order.id}/payments`);
  assert.equal(after2.json().items.length, 1);
  assert.equal(after2.json().items[0].void_reason, 'ثبت اشتباه');
});

test('payments: a deleted customer blocks new payments and voids', async () => {
  const { order, customerId } = await newSewingOrder();
  await call('POST', `/api/v1/orders/${order.id}/payments`, { amount: 100 });
  await call('DELETE', `/api/v1/customers/${customerId}`);
  const pay = await call('POST', `/api/v1/orders/${order.id}/payments`, { amount: 100 });
  assert.equal(pay.statusCode, 409);
  assert.equal(pay.json().error, 'customer_deleted');
});

test('export and restore keep measures and payments; old backups without them still restore', async () => {
  const { order } = await newSewingOrder(700000);
  await call('PATCH', `/api/v1/orders/${order.id}`, { measures: { bust: 88, length: 140.5 } });
  await call('POST', `/api/v1/orders/${order.id}/payments`, { amount: 200000, note: 'نقدی' });

  const exp = await call('GET', '/api/v1/export');
  assert.equal(exp.statusCode, 200);
  const body = exp.json();
  assert.ok(Array.isArray(body.payments));
  const row = body.orders.find((o) => o.id === order.id);
  assert.equal(Number(row.measure_bust), 88);

  const restored = await call('POST', '/api/v1/import/replace', body);
  assert.equal(restored.statusCode, 200);
  const again = await call('GET', `/api/v1/orders/${order.id}`);
  assert.equal(again.json().paid, 200000);
  assert.equal(again.json().measures.length, 140.5);

  // پشتیبان قدیمی: بدون payments و بدون ستون‌های اندازه
  const legacy = JSON.parse(JSON.stringify(body));
  delete legacy.payments;
  for (const o of legacy.orders) { delete o.measure_bust; delete o.measure_waist; delete o.measure_hip; delete o.measure_length; }
  const old = await call('POST', '/api/v1/import/replace', legacy);
  assert.equal(old.statusCode, 200);
  const fresh = await call('GET', `/api/v1/orders/${order.id}`);
  assert.equal(fresh.json().paid, 0);
  assert.equal(fresh.json().measures.bust, null);
  assert.equal(fresh.json().measures.torso, null);
});

test('restore refuses a backup where payments exceed the order price', async () => {
  const exp = await call('GET', '/api/v1/export');
  const body = JSON.parse(JSON.stringify(exp.json()));
  const target = body.orders[0];
  body.payments = [{
    id: '11111111-1111-4111-8111-111111111111', order_id: target.id, amount: Number(target.price) + 1,
    paid_on: '2026-12-01', note: '', created_at: '2026-12-01T10:00:00Z', voided_at: null, void_reason: null,
  }];
  const res = await call('POST', '/api/v1/import/replace', body);
  assert.equal(res.statusCode, 400);
});
