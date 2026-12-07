const { test } = require('node:test');
const assert = require('node:assert/strict');
const J = require('../js/jalali.js');

const iso = ({ gy, gm, gd }) => `${gy}-${String(gm).padStart(2, '0')}-${String(gd).padStart(2, '0')}`;

test('Nowruz (1 Farvardin) dates match the known Gregorian dates', () => {
  assert.equal(iso(J.jalaliToGregorian(1399, 1, 1)), '2020-03-20');
  assert.equal(iso(J.jalaliToGregorian(1400, 1, 1)), '2021-03-21');
  assert.equal(iso(J.jalaliToGregorian(1403, 1, 1)), '2024-03-20');
  assert.equal(iso(J.jalaliToGregorian(1404, 1, 1)), '2025-03-21');
  assert.equal(iso(J.jalaliToGregorian(1405, 1, 1)), '2026-03-21');
});

test('last day of Esfand 1404 is the day before Nowruz 1405', () => {
  assert.equal(iso(J.jalaliToGregorian(1404, 12, 29)), '2026-03-20');
});

test('round trip d2g(g2d(x)) is the identity over a long range', () => {
  for (let n = 736000; n < 740000; n += 7) {
    const g = J.d2g(n);
    assert.equal(J.g2d(g.gy, g.gm, g.gd), n);
  }
});

test('Persian and English digits both work; invalid input returns null or throws', () => {
  assert.equal(J.jalaliStringToISO('۱۴۰۵/۰۸/۱۴'), '2026-11-05');
  assert.equal(J.jalaliStringToISO('1405/08/14'), '2026-11-05');
  assert.equal(J.jalaliStringToISO('abc'), null);
  assert.throws(() => J.jalaliToGregorian(1405, 13, 1), RangeError);
});

test('today (2026-11-17) is 1405/08/26 — the prototype constant 1405/08/16 was 10 days off', () => {
  assert.equal(iso(J.jalaliToGregorian(1405, 8, 26)), '2026-11-17');
  assert.equal(iso(J.jalaliToGregorian(1405, 8, 16)), '2026-11-07');
});

test('gregorian → jalali is the inverse of jalali → gregorian', () => {
  for (let jy = 1400; jy < 1410; jy++) {
    for (let jm = 1; jm <= 12; jm++) {
      for (const jd of [1, 15, 29]) {
        const g = J.jalaliToGregorian(jy, jm, jd);
        const back = J.gregorianToJalali(g.gy, g.gm, g.gd);
        assert.deepEqual([back.jy, back.jm, back.jd], [jy, jm, jd]);
      }
    }
  }
});

test('isoToJalaliString formats today correctly', () => {
  assert.equal(J.isoToJalaliString('2026-11-17'), '1405/08/26');
  assert.equal(J.isoToJalaliString('2026-03-21'), '1405/01/01');
});

test('اعتبارسنجی تقویمی: روزهای ناموجود ماه شمسی رد می‌شوند و خطا پرتاب نمی‌شود', () => {
  // ماه‌های ۱ تا ۶ تا ۳۱ روز، ۷ تا ۱۱ تا ۳۰ روز
  assert.notEqual(J.jalaliStringToISO('۱۴۰۵/۰۱/۳۱'), null, 'فروردین ۳۱ دارد');
  assert.equal(J.jalaliStringToISO('۱۴۰۵/۰۷/۳۱'), null, 'مهر ۳۰ روز دارد');
  assert.equal(J.jalaliStringToISO('۱۴۰۵/۰۸/۳۱'), null, 'آبان ۳۰ روز دارد');
  assert.equal(J.jalaliStringToISO('۱۴۰۵/۱۲/۳۱'), null, 'اسفند هرگز ۳۱ روز ندارد');
  assert.equal(J.jalaliStringToISO('۱۴۰۴/۱۲/۳۰'), null, '۱۴۰۴ کبیسه نیست؛ اسفند ۲۹ روز');
  assert.notEqual(J.jalaliStringToISO('۱۴۰۳/۱۲/۳۰'), null, '۱۴۰۳ کبیسه است');
  // ماه نامعتبر، بدون پرتاب خطا
  assert.equal(J.jalaliStringToISO('۱۴۰۵/۱۳/۰۱'), null);
  assert.equal(J.jalaliStringToISO('۱۴۰۵/۰۰/۰۱'), null);
  assert.equal(J.jalaliStringToISO('۱۴۰۵/۰۸/۰۰'), null);
});

// امروز شمسی از ساعت دستگاه (تاریخ محلی): ساعت ثابت، عبور از روز، ماه و سال
test('todayJalali: تاریخ امروز از ساعت دستگاه و با تغییر روز، ماه و سال درست عوض می‌شود', () => {
  const at = (y, mo, d, h = 12, mi = 0) => new Date(y, mo - 1, d, h, mi);
  assert.equal(J.todayJalali(at(2026, 11, 17)), '1405/08/26', 'روز عادی');
  assert.equal(J.todayJalali(at(2026, 11, 17, 0, 1)), '1405/08/26', 'نیمه‌شب اول روز');
  assert.equal(J.todayJalali(at(2026, 11, 17, 23, 59)), '1405/08/26', 'آخر روز');
  assert.equal(J.todayJalali(at(2026, 11, 16, 23, 59)), '1405/08/25', 'روز قبل، لحظه‌ی آخر');
  assert.equal(J.todayJalali(at(2026, 11, 18, 0, 0)), '1405/08/27', 'عبور از نیمه‌شب');
  assert.equal(J.todayJalali(at(2026, 4, 20)), '1405/01/31', 'آخرین روز فروردین');
  assert.equal(J.todayJalali(at(2026, 4, 21)), '1405/02/01', 'تغییر ماه به اردیبهشت');
  assert.equal(J.todayJalali(at(2026, 3, 20, 23, 59)), '1404/12/29', 'آخرین لحظه‌ی سال ۱۴۰۴');
  assert.equal(J.todayJalali(at(2026, 3, 21, 0, 1)), '1405/01/01', 'نوروز ۱۴۰۵ و تغییر سال');
  assert.equal(J.todayJalali(at(2026, 12, 6)), '1405/09/15', 'امروز پروژه (۶ آذر ۱۴۰۵)');
});

test('todayJalali با isoToJalaliString همخوان است و ورودی بدون now تاریخ امروز دستگاه را می‌دهد', () => {
  const iso = '2026-11-17';
  assert.equal(J.todayJalali(new Date(2026, 10, 17, 9)), J.isoToJalaliString(iso));
  const now = new Date();
  const expected = J.isoToJalaliString(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`);
  assert.equal(J.todayJalali(), expected);
});
