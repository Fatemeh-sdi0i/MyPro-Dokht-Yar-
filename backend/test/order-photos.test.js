// عکس‌های سفارش در حالت سرور: آپلود، فهرست، نمایش، حد تعداد، حذف و جداسازی مزون‌ها
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createPool } = require('../src/db');
const { buildApp } = require('../src/app');
const { createShopAdmin } = require('../scripts/create-admin');

const URL = process.env.DATABASE_URL || '';
if (!/test/.test(URL)) throw new Error('DATABASE_URL باید به یک پایگاه تست اشاره کند');

const PASSWORD = 'گذرواژه‌ی-آزمایشی-۱۲۳';
// یک JPEG کوچک معتبر (امضای FF D8 FF)
const JPEG_B64 = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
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
  return { cookie, orderId: order.json().id };
}

before(async () => {
  db = createPool(URL);
  app = buildApp({ db, loginMax: 1000 });
  await app.ready();
  await db.query('TRUNCATE shops, users, sessions, customers, staff, orders, order_status_log, transactions, shop_snapshots, order_photos CASCADE');
  await createShopAdmin(db, { shopName: 'مزون اول', email: 'first@test.dev', password: PASSWORD, fullName: 'مدیر اول' });
});

after(async () => { await app.close(); await db.end(); });

test('فهرست سفارش‌ها عکس نمایشی هر سفارش را می‌دهد (null وقتی عکسی نیست)', async () => {
  const { cookie, orderId } = await shopWithOrder('photo-cover', 'مزون عکس نمایشی');
  const before = await call('GET', '/api/v1/orders', undefined, cookie);
  assert.equal(before.json().items.find((o) => o.id === orderId).cover_photo_id, null);

  const up = await call('POST', `/api/v1/orders/${orderId}/photos`, { data: JPEG_B64 }, cookie);
  const after = await call('GET', '/api/v1/orders', undefined, cookie);
  assert.equal(after.json().items.find((o) => o.id === orderId).cover_photo_id, up.json().id);
});

test('آپلود JPEG، فهرست و نمایش همان بایت‌ها', async () => {
  const { cookie, orderId } = await shopWithOrder('photo-a', 'مزون عکس الف');
  const up = await call('POST', `/api/v1/orders/${orderId}/photos`, { data: JPEG_B64 }, cookie);
  assert.equal(up.statusCode, 201);
  const pid = up.json().id;

  const list = await call('GET', `/api/v1/orders/${orderId}/photos`, undefined, cookie);
  assert.equal(list.statusCode, 200);
  assert.equal(list.json().items.length, 1);
  assert.equal(list.json().items[0].id, pid);

  const img = await call('GET', `/api/v1/orders/${orderId}/photos/${pid}`, undefined, cookie);
  assert.equal(img.statusCode, 200);
  assert.equal(img.headers['content-type'], 'image/jpeg');
  assert.equal(img.rawPayload.toString('base64'), JPEG_B64);
});

test('فایل غیر JPEG و داده‌ی نامعتبر رد می‌شوند', async () => {
  const { cookie, orderId } = await shopWithOrder('photo-b', 'مزون عکس ب');
  const png = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0, 0, 0, 0]).toString('base64');
  const notJpeg = await call('POST', `/api/v1/orders/${orderId}/photos`, { data: png }, cookie);
  assert.equal(notJpeg.statusCode, 400);
  assert.equal(notJpeg.json().error, 'invalid_photo');
  const broken = await call('POST', `/api/v1/orders/${orderId}/photos`, { data: 'not base64!!' }, cookie);
  assert.equal(broken.statusCode, 400);
});

test('حداکثر ۵ عکس برای هر سفارش', async () => {
  const { cookie, orderId } = await shopWithOrder('photo-c', 'مزون عکس ج');
  for (let i = 0; i < 5; i += 1) {
    const r = await call('POST', `/api/v1/orders/${orderId}/photos`, { data: JPEG_B64 }, cookie);
    assert.equal(r.statusCode, 201);
  }
  const sixth = await call('POST', `/api/v1/orders/${orderId}/photos`, { data: JPEG_B64 }, cookie);
  assert.equal(sixth.statusCode, 409);
  assert.equal(sixth.json().error, 'too_many_photos');
});

test('حذف عکس و جداسازی: مزون دیگر عکس را نمی‌بیند یا حذف نمی‌کند', async () => {
  const a = await shopWithOrder('photo-d', 'مزون عکس د');
  const b = await shopWithOrder('photo-e', 'مزون عکس ه');
  const up = await call('POST', `/api/v1/orders/${a.orderId}/photos`, { data: JPEG_B64 }, a.cookie);
  const pid = up.json().id;

  const peekList = await call('GET', `/api/v1/orders/${a.orderId}/photos`, undefined, b.cookie);
  assert.equal(peekList.statusCode, 404);
  const peekImg = await call('GET', `/api/v1/orders/${a.orderId}/photos/${pid}`, undefined, b.cookie);
  assert.equal(peekImg.statusCode, 404);
  const foreignDelete = await call('DELETE', `/api/v1/orders/${a.orderId}/photos/${pid}`, undefined, b.cookie);
  assert.equal(foreignDelete.statusCode, 404);

  const del = await call('DELETE', `/api/v1/orders/${a.orderId}/photos/${pid}`, undefined, a.cookie);
  assert.equal(del.statusCode, 200);
  const after = await call('GET', `/api/v1/orders/${a.orderId}/photos`, undefined, a.cookie);
  assert.equal(after.json().items.length, 0);
});

test('بدون ورود دسترسی ندارد', async () => {
  const res = await call('GET', `/api/v1/orders/${crypto.randomUUID()}/photos`);
  assert.equal(res.statusCode, 401);
});
