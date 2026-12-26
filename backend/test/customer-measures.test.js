// اندازه‌های پروفایل مشتری در حالت سرور: ثبت، خواندن، ویرایش و جداسازی مزون‌ها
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

async function shopAdmin(username, name) {
  const reg = await call('POST', '/api/v1/auth/register', {
    shop_name: name, full_name: name, username, password: PASSWORD,
  });
  assert.equal(reg.statusCode, 201);
  return cookieOf(reg);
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

test('اندازه‌های مشتری هنگام ثبت ذخیره و در خواندن برمی‌گردند', async () => {
  const cookie = await shopAdmin('cm-a', 'مزون اندازه');
  const created = await call('POST', '/api/v1/customers', {
    name: 'مریم',
    measures: { bust: 90, waist: 70, hip: null, length: null, sleeve: 58, arm: null, wrist: 16, shoulder: null, torso: null },
    custom_measures: [{ name: 'قد پا', value: 100, unit: 'cm', note: '' }],
  }, cookie);
  assert.equal(created.statusCode, 201);
  const body = created.json();
  assert.equal(body.measures.bust, 90);
  assert.equal(body.measures.sleeve, 58);
  assert.equal(body.measures.hip, null);
  assert.equal(body.custom_measures.length, 1);

  const read = await call('GET', `/api/v1/customers/${body.id}`, undefined, cookie);
  assert.equal(read.json().measures.waist, 70);
});

test('ویرایش اندازه‌های مشتری با نسخه‌ی فعلی انجام می‌شود', async () => {
  const cookie = await shopAdmin('cm-b', 'مزون ویرایش');
  const created = await call('POST', '/api/v1/customers', { name: 'نرگس' }, cookie);
  const c = created.json();
  const patched = await call('PATCH', `/api/v1/customers/${c.id}`, {
    measures: { bust: 85, waist: null, hip: null, length: null, sleeve: null, arm: null, wrist: null, shoulder: null, torso: null },
    custom_measures: [],
    version: c.version,
  }, cookie);
  assert.equal(patched.statusCode, 200);
  assert.equal(patched.json().measures.bust, 85);
  assert.deepEqual(patched.json().custom_measures, []);
});

test('اندازه‌ی خارج از بازه پذیرفته نمی‌شود', async () => {
  const cookie = await shopAdmin('cm-c', 'مزون بازه');
  const res = await call('POST', '/api/v1/customers', { name: 'سارا', measures: { bust: 999 } }, cookie);
  assert.equal(res.statusCode, 400);
});

test('اندازه‌های مشتری مزون دیگر دیده نمی‌شوند', async () => {
  const cookieA = await shopAdmin('cm-d', 'مزون الف اندازه');
  const cookieB = await shopAdmin('cm-e', 'مزون ب اندازه');
  const c = (await call('POST', '/api/v1/customers', { name: 'لیلا', measures: { bust: 88 } }, cookieA)).json();
  const res = await call('GET', `/api/v1/customers/${c.id}`, undefined, cookieB);
  assert.equal(res.statusCode, 404);
});
