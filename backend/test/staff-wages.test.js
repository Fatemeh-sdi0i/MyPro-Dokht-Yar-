// دستمزد همکاران در حالت سرور: تخصیص، پرداخت، مانده، هم‌زمانی و سازگاری پشتیبان (پایگاه داده‌ی تست لازم است)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createPool } = require('../src/db');
const { buildApp } = require('../src/app');
const { createShopAdmin } = require('../scripts/create-admin');
const { hashPassword } = require('../src/auth');

const URL = process.env.DATABASE_URL || '';
if (!/test/.test(URL)) throw new Error('DATABASE_URL باید به یک پایگاه تست اشاره کند (نام شامل "test")');

const EMAIL = 'wages@test.dev';
const PASSWORD = 'گذرواژه‌ی-دستمزد-۷۸۹';
const OTHER_EMAIL = 'other-wages@test.dev';
let db, app, cookie, staffCookie, otherCookie, customerId, orderA, orderB;

async function call(method, url, payload, c = cookie) {
  return app.inject({ method, url, payload, headers: c ? { cookie: c } : {} });
}
async function login(email, password) {
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password } });
  return res.headers['set-cookie'].split(';')[0];
}
async function newStaff(name = 'خیاط', extra = {}) {
  const res = await call('POST', '/api/v1/staff', { name: `${name} ${Math.random()}`, ...extra });
  assert.equal(res.statusCode, 201);
  return res.json().id;
}
async function newOrder(price = 1000000) {
  const res = await call('POST', '/api/v1/orders', { customer_id: customerId, type: 'sewing', description: 'کت', price });
  assert.equal(res.statusCode, 201);
  return res.json().id;
}
async function assign(orderId, staffId, wage) {
  return call('POST', `/api/v1/orders/${orderId}/assignments`, { staff_id: staffId, wage });
}
async function summary(staffId) {
  return (await call('GET', `/api/v1/staff/${staffId}/wages`)).json();
}

before(async () => {
  db = createPool(URL);
  app = buildApp({ db, loginMax: 1000 });
  await app.ready();
  await db.query('TRUNCATE shops, users, sessions, customers, staff, orders, order_status_log, transactions, order_payments, order_assignments, staff_wage_payments, shop_snapshots CASCADE');
  await createShopAdmin(db, { shopName: 'مزون دستمزد', email: EMAIL, password: PASSWORD, fullName: 'مدیر' });
  await createShopAdmin(db, { shopName: 'مزون دیگر', email: OTHER_EMAIL, password: PASSWORD, fullName: 'مدیر دیگر' });
  cookie = await login(EMAIL, PASSWORD);
  otherCookie = await login(OTHER_EMAIL, PASSWORD);
  // کاربر با نقش همکار: باید به همه‌ی مسیرهای دستمزد دسترسی نداشته باشد
  const shopId = (await db.query("SELECT shop_id FROM users WHERE email = $1", [EMAIL])).rows[0].shop_id;
  await db.query(
    `INSERT INTO users (shop_id, email, password_hash, full_name, role) VALUES ($1, 'helper@test.dev', $2, 'همکار', 'staff')`,
    [shopId, await hashPassword(PASSWORD)]
  );
  staffCookie = await login('helper@test.dev', PASSWORD);
  const cust = await call('POST', '/api/v1/customers', { name: 'مشتری دستمزد' });
  customerId = cust.json().id;
  orderA = await newOrder(1000000);
  orderB = await newOrder(500000);
});

after(async () => {
  await app.close();
  await db.end();
});

test('assignment: wage is saved, totals reflect it, and a duplicate assignment is refused', async () => {
  const s = await newStaff();
  const r = await assign(orderA, s, 300000);
  assert.equal(r.statusCode, 201);
  assert.equal(r.json().items[0].agreed_wage, 300000);
  const sum = await summary(s);
  assert.equal(sum.agreed, 300000);
  assert.equal(sum.paid, 0);
  assert.equal(sum.remaining, 300000);
  assert.equal(sum.assignments.length, 1);
  const dup = await assign(orderA, s, 1000);
  assert.equal(dup.statusCode, 409);
  assert.equal(dup.json().error, 'already_assigned');
});

test('assignment: wage may stay unset, and an inactive staff member cannot be assigned', async () => {
  const s = await newStaff();
  const unset = await assign(orderB, s, null);
  assert.equal(unset.statusCode, 201);
  assert.equal(unset.json().items[0].agreed_wage, null);
  assert.equal((await summary(s)).remaining, 0);
  const inactive = await newStaff();
  await call('PATCH', `/api/v1/staff/${inactive}`, { active: false });
  const r = await assign(orderB, inactive, 10);
  assert.equal(r.statusCode, 400);
  assert.equal(r.json().error, 'staff_inactive');
});

test('payments: over the remaining amount is refused; nothing to pay is refused; a valid one is recorded with date and note', async () => {
  const s = await newStaff();
  await assign(orderA, s, 200000);
  const over = await call('POST', `/api/v1/staff/${s}/wage-payments`, { amount: 200001 });
  assert.equal(over.statusCode, 400);
  assert.equal(over.json().error, 'over_wage_payment');
  const ok = await call('POST', `/api/v1/staff/${s}/wage-payments`, { amount: 150000, paid_on: '2026-12-10', note: '  دستمزد اول  ' });
  assert.equal(ok.statusCode, 201);
  assert.equal(ok.json().paid, 150000);
  assert.equal(ok.json().remaining, 50000);
  assert.equal(ok.json().payments[0].note, 'دستمزد اول');
  assert.equal(ok.json().payments[0].paid_on, '2026-12-10');
  await call('POST', `/api/v1/staff/${s}/wage-payments`, { amount: 50000 });
  const none = await call('POST', `/api/v1/staff/${s}/wage-payments`, { amount: 1 });
  assert.equal(none.json().error, 'nothing_to_pay');
  const bad = await call('POST', `/api/v1/staff/${s}/wage-payments`, { amount: 10, paid_on: '2026-02-30' });
  assert.equal(bad.statusCode, 400);
});

test('payments: two simultaneous payments for the full remaining amount cannot both succeed', async () => {
  const s = await newStaff();
  await assign(orderA, s, 400000);
  const [a, b] = await Promise.all([
    call('POST', `/api/v1/staff/${s}/wage-payments`, { amount: 400000 }),
    call('POST', `/api/v1/staff/${s}/wage-payments`, { amount: 400000 }),
  ]);
  assert.deepEqual([a.statusCode, b.statusCode].sort(), [201, 400]);
  assert.equal((await summary(s)).paid, 400000);
});

test('wage change: lowering below what is already paid is refused; raising is allowed', async () => {
  const s = await newStaff();
  const a = (await assign(orderA, s, 300000)).json().items.find((x) => x.staff_id === s);
  await call('POST', `/api/v1/staff/${s}/wage-payments`, { amount: 200000 });
  const low = await call('PATCH', `/api/v1/orders/${orderA}/assignments/${a.id}`, { wage: 100000 });
  assert.equal(low.statusCode, 400);
  assert.equal(low.json().error, 'wage_below_paid');
  const up = await call('PATCH', `/api/v1/orders/${orderA}/assignments/${a.id}`, { wage: 350000, version: a.version });
  assert.equal(up.statusCode, 200);
  assert.equal((await summary(s)).agreed, 350000);
});

test('wage change: a stale version is refused', async () => {
  const s = await newStaff();
  const a = (await assign(orderB, s, 10000)).json().items.find((x) => x.staff_id === s);
  const res = await call('PATCH', `/api/v1/orders/${orderB}/assignments/${a.id}`, { wage: 20000, version: a.version + 9 });
  assert.equal(res.statusCode, 409);
  assert.equal(res.json().error, 'version_conflict');
});

test('removal: blocked when it would leave payments above the agreed total; allowed otherwise and keeps history', async () => {
  const s = await newStaff();
  const a = (await assign(orderA, s, 100000)).json().items.find((x) => x.staff_id === s);
  await call('POST', `/api/v1/staff/${s}/wage-payments`, { amount: 60000, note: 'بیعانه' });
  const blocked = await call('DELETE', `/api/v1/orders/${orderA}/assignments/${a.id}`);
  assert.equal(blocked.statusCode, 400);
  assert.equal(blocked.json().error, 'assignment_has_payments');
  // تخصیص دوم بدون پرداخت را می‌شود حذف کرد؛ مانده و پرداخت دست‌نخورده می‌مانند
  const b = (await assign(orderB, s, 40000)).json().items.find((x) => x.staff_id === s);
  const ok = await call('DELETE', `/api/v1/orders/${orderB}/assignments/${b.id}`);
  assert.equal(ok.statusCode, 200);
  const sum = await summary(s);
  assert.equal(sum.agreed, 100000);
  assert.equal(sum.paid, 60000);
  assert.equal(sum.assignments.length, 1);
  const rows = await db.query('SELECT count(*)::int AS n FROM order_assignments WHERE staff_id = $1', [s]);
  assert.equal(rows.rows[0].n, 2, 'تخصیص حذف‌شده در پایگاه داده می‌ماند');
});

test('staff with any order or payment history cannot be deleted; a clean staff member can', async () => {
  const withHistory = await newStaff();
  await assign(orderA, withHistory, null);
  const blocked = await call('DELETE', `/api/v1/staff/${withHistory}`);
  assert.equal(blocked.statusCode, 409);
  assert.equal(blocked.json().error, 'staff_has_history');
  const clean = await newStaff();
  const del = await call('DELETE', `/api/v1/staff/${clean}`);
  assert.equal(del.statusCode, 200);
});

test('isolation: another shop cannot see or touch these wages', async () => {
  const s = await newStaff();
  await assign(orderA, s, 1000);
  const peek = await call('GET', `/api/v1/staff/${s}/wages`, undefined, otherCookie);
  assert.equal(peek.statusCode, 404);
  const pay = await call('POST', `/api/v1/staff/${s}/wage-payments`, { amount: 1 }, otherCookie);
  assert.equal(pay.statusCode, 404);
  const assignForeign = await call('POST', `/api/v1/orders/${orderA}/assignments`, { staff_id: s, wage: 5 }, otherCookie);
  assert.equal(assignForeign.statusCode, 404);
});

test('roles: a non-admin user cannot read or change wages', async () => {
  const s = await newStaff();
  assert.equal((await call('GET', '/api/v1/staff/wages', undefined, staffCookie)).statusCode, 403);
  assert.equal((await call('GET', `/api/v1/staff/${s}/wages`, undefined, staffCookie)).statusCode, 403);
  assert.equal((await call('POST', `/api/v1/staff/${s}/wage-payments`, { amount: 1 }, staffCookie)).statusCode, 403);
  assert.equal((await assign(orderA, s, 5)).statusCode, 201);
  assert.equal((await call('POST', `/api/v1/orders/${orderA}/assignments`, { staff_id: s, wage: 5 }, staffCookie)).statusCode, 403);
});

test('assignments on a deleted customer are refused', async () => {
  const cust = await call('POST', '/api/v1/customers', { name: `مشتری حذفی ${Math.random()}` });
  const o = await call('POST', '/api/v1/orders', { customer_id: cust.json().id, type: 'sewing', description: 'x', price: 100 });
  await call('DELETE', `/api/v1/customers/${cust.json().id}`);
  const r = await assign(o.json().id, await newStaff(), 10);
  assert.equal(r.statusCode, 409);
  assert.equal(r.json().error, 'customer_deleted');
});

test('list: totals for all staff are visible to the admin', async () => {
  const s = await newStaff();
  await assign(orderA, s, 70000);
  const list = (await call('GET', '/api/v1/staff/wages')).json().items;
  const row = list.find((x) => x.id === s);
  assert.equal(row.agreed, 70000);
  assert.equal(row.remaining, 70000);
  assert.equal(row.orders, 1);
});

test('backup: export carries assignments and wage payments; restore keeps them; legacy backups still restore', async () => {
  const s = await newStaff();
  await assign(orderA, s, 90000);
  await call('POST', `/api/v1/staff/${s}/wage-payments`, { amount: 30000, note: 'نقدی' });
  const exp = (await call('GET', '/api/v1/export')).json();
  assert.ok(Array.isArray(exp.assignments) && Array.isArray(exp.wage_payments));
  const restored = await call('POST', '/api/v1/import/replace', exp);
  assert.equal(restored.statusCode, 200);
  const again = await summary(s);
  assert.equal(again.agreed, 90000);
  assert.equal(again.paid, 30000);
  assert.equal(again.payments[0].note, 'نقدی');

  const legacy = JSON.parse(JSON.stringify(exp));
  delete legacy.assignments;
  delete legacy.wage_payments;
  const old = await call('POST', '/api/v1/import/replace', legacy);
  assert.equal(old.statusCode, 200);
  assert.equal((await summary(s)).paid, 0);
});

test('restore refuses a backup where wage payments exceed the agreed wage', async () => {
  const exp = JSON.parse(JSON.stringify((await call('GET', '/api/v1/export')).json()));
  const staffRow = exp.staff[0];
  exp.assignments = [{
    id: '22222222-2222-4222-8222-222222222222', order_id: exp.orders[0].id, staff_id: staffRow.id,
    agreed_wage: 1000, created_at: '2026-12-01T10:00:00Z', removed_at: null,
  }];
  exp.wage_payments = [{
    id: '33333333-3333-4333-8333-333333333333', staff_id: staffRow.id, amount: 2000,
    paid_on: '2026-12-01', note: '', created_at: '2026-12-01T10:00:00Z',
  }];
  const res = await call('POST', '/api/v1/import/replace', exp);
  assert.equal(res.statusCode, 400);
});
