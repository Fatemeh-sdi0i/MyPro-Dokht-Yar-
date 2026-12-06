const { test } = require('node:test');
const assert = require('node:assert/strict');
const D = require('../js/due-status.js');

// تاریخ نمونه: ۲۰ مارس ۲۰۲۶ = ۳۰ اسفند ۱۴۰۴ = ۱ فروردین ۱۴۰۵ در اولین روز.
const T = '2026-03-20';

test('سفارش تحویل‌شده هرگز دیرکرد یا نزدیک نیست', () => {
  assert.equal(D.dueStatus('۱۴۰۴/۱۲/۲۹', 'delivered', T).kind, 'done');
  assert.equal(D.dueStatus('۱۴۰۵/۰۱/۰۱', 'delivered', T).kind, 'done');
});

test('روز امروز، دیرکرد و بازه‌ی نزدیک با آستانه‌ی ۳ روز', () => {
  // ۱۴۰۴/۱۲/۲۹ = ۲۰ مارس = امروز
  assert.deepEqual(D.dueStatus('۱۴۰۴/۱۲/۲۹', 'progress', T), { kind: 'today', days: 0, iso: '2026-03-20' });
  // یک روز گذشته
  assert.equal(D.dueStatus('۱۴۰۴/۱۲/۲۸', 'progress', T).kind, 'late');
  assert.equal(D.dueStatus('۱۴۰۴/۱۲/۲۸', 'progress', T).days, -1);
  // ۱ تا ۳ روز مانده: نزدیک
  assert.equal(D.dueStatus('۱۴۰۵/۰۱/۰۰', 'progress', T).kind, 'none'); // روز صفر نامعتبر است
  assert.equal(D.dueStatus('۱۴۰۵/۰۱/۰۱', 'progress', T).kind, 'near'); // ۲۱ مارس، ۱ روز
  assert.equal(D.dueStatus('۱۴۰۵/۰۱/۰۳', 'progress', T).days, 3);
  assert.equal(D.dueStatus('۱۴۰۵/۰۱/۰۳', 'progress', T).kind, 'near'); // مرز: ۳ روز هنوز نزدیک است
  // ۴ روز مانده: عادی
  assert.equal(D.dueStatus('۱۴۰۵/۰۱/۰۴', 'progress', T).kind, 'ok');
  assert.equal(D.dueStatus('۱۴۰۵/۰۱/۰۴', 'progress', T).days, 4);
});

test('مرز سال شمسی: آخر اسفند و اول فروردین', () => {
  // ۲۹ اسفند ۱۴۰۴ = ۲۰ مارس ۲۰۲۶؛ ۱ فروردین ۱۴۰۵ = ۲۱ مارس ۲۰۲۶
  assert.equal(D.dueStatus('۱۴۰۴/۱۲/۲۹', 'waiting', '2026-03-20').kind, 'today');
  assert.equal(D.dueStatus('۱۴۰۵/۰۱/۰۱', 'waiting', '2026-03-20').kind, 'near');
  assert.equal(D.dueStatus('۱۴۰۴/۱۲/۲۹', 'waiting', '2026-03-21').kind, 'late');
});

test('ارقام انگلیسی و فارسی یک‌جور تفسیر می‌شوند', () => {
  assert.deepEqual(D.dueStatus('1405/01/01', 'ready', T), D.dueStatus('۱۴۰۵/۰۱/۰۱', 'ready', T));
  assert.deepEqual(D.dueStatus(' ۱۴۰۵/۰۱/۰۱ ', 'ready', T), D.dueStatus('۱۴۰۵/۰۱/۰۱', 'ready', T));
});

test('تاریخ خالی، «تعیین نشده» و نامعتبر هیچ برچسبی نمی‌گیرند', () => {
  for (const v of ['', '   ', null, undefined, 'تعیین نشده', '۱۴۰۵/۱۳/۰۱', '۱۴۰۵/۰۷/۳۱', '۱۴۰۵-۰۱-۰۱', 'abc', '۱۴۰۵/۰۱']) {
    assert.deepEqual(D.dueStatus(v, 'progress', T), { kind: 'none', days: null, iso: null }, `ورودی: ${v}`);
  }
});

test('todayIso بر اساس ساعت محلی و مرز نیمه‌شب است', () => {
  assert.equal(D.todayIso(new Date(2026, 2, 20, 23, 59, 59)), '2026-03-20');
  assert.equal(D.todayIso(new Date(2026, 2, 21, 0, 0, 1)), '2026-03-21');
  assert.equal(D.todayIso(new Date(2026, 0, 5, 12, 0, 0)), '2026-01-05');
});

test('dayDiff بین مرز ماه و سال درست است', () => {
  assert.equal(D.dayDiff('2026-03-01', '2026-02-28'), 1);
  assert.equal(D.dayDiff('2027-01-01', '2026-12-31'), 1);
  assert.equal(D.dayDiff('2026-02-28', '2026-03-01'), -1);
});

test('نزدیک شدن تحویل با تغییر روز محلی همیشه با ساعت دستگاه سنجیده می‌شود', () => {
  // ساعت ۲۳:۵۹ روز ۲۰ مارس: تحویل ۲۱ مارس (۱ فروردین) یک روز مانده است
  const today = D.todayIso(new Date(2026, 2, 20, 23, 59));
  assert.equal(D.dueStatus('۱۴۰۵/۰۱/۰۱', 'progress', today).kind, 'near');
  // ساعت ۰۰:۰۱ روز ۲۱ مارس: همان تحویل امروز است
  const next = D.todayIso(new Date(2026, 2, 21, 0, 1));
  assert.equal(D.dueStatus('۱۴۰۵/۰۱/۰۱', 'progress', next).kind, 'today');
});

test('attentionItems: فقط دیرکرد، امروز و نزدیک؛ با ترتیب اولویت', () => {
  const orders = [
    { id: 'near3', due: '۱۴۰۵/۰۱/۰۳', status: 'progress' },
    { id: 'late2', due: '۱۴۰۴/۱۲/۲۸', status: 'progress' },
    { id: 'today', due: '۱۴۰۴/۱۲/۲۹', status: 'ready' },
    { id: 'ok4', due: '۱۴۰۵/۰۱/۰۴', status: 'progress' },
    { id: 'done', due: '۱۴۰۴/۱۲/۱۰', status: 'delivered' },
    { id: 'bad', due: '۱۴۰۵/۱۳/۰۱', status: 'progress' },
    { id: 'empty', due: '', status: 'progress' },
    { id: 'deleted', due: '۱۴۰۴/۱۲/۲۹', status: 'progress', deletedAt: '2026-03-01T00:00:00Z' },
    { id: 'late5', due: '۱۴۰۴/۱۲/۲۵', status: 'waiting' },
  ];
  const ids = D.attentionItems(orders, T).map((x) => x.order.id);
  assert.deepEqual(ids, ['late5', 'late2', 'today', 'near3']);
});

test('attentionItems با ورودی خالی یا نامعتبر خطا نمی‌دهد', () => {
  assert.deepEqual(D.attentionItems(undefined, T), []);
  assert.deepEqual(D.attentionItems([null, {}], T), []);
});
