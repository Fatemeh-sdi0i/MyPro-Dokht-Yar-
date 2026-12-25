// آزمون‌های واحد قواعد اندازه‌ها (بدون پایگاه داده). داده‌ی نمونه است.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/measures');

const expectInvalid = (fn, msgPart) => {
  assert.throws(fn, (err) => err.statusCode === 400 && err.code === 'invalid_measure' && err.message.includes(msgPart));
};

test('measureValue: range 1..300 and at most one decimal', () => {
  assert.equal(M.measureValue(null), null);
  assert.equal(M.measureValue(92.5), 92.5);
  assert.equal(M.measureValue(1), 1);
  assert.equal(M.measureValue(0.9), undefined);
  assert.equal(M.measureValue(301), undefined);
  assert.equal(M.measureValue(90.25), undefined);
  assert.equal(M.measureValue('90'), undefined);
  assert.equal(M.measureValue(NaN), undefined);
});

test('standard measures: all nine keys are accepted, unknown values are refused', () => {
  const cols = M.measureChanges({ measures: { bust: 90, sleeve: 60, torso: null } }).cols;
  assert.deepEqual(cols, { measure_bust: 90, measure_sleeve: 60, measure_torso: null });
  assert.equal(M.STANDARD.length, 9);
  expectInvalid(() => M.measureChanges({ measures: { arm: 400 } }), 'اندازه باید عدد');
});

test('custom measures: names are trimmed, unique, and not a standard label', () => {
  const [item] = M.parseCustom([{ name: '  قد   فاق ', value: 20, unit: 'cm', note: ' ' }]);
  assert.deepEqual(item, { name: 'قد فاق', value: 20, unit: 'cm', note: '' });
  expectInvalid(() => M.parseCustom([{ name: 'دورسینه', value: 90, unit: 'cm' }]), 'پیش‌فرض');
  assert.throws(() => M.parseCustom([
    { name: 'قد فاق', value: 20, unit: 'cm' }, { name: 'قد  فاق', value: 21, unit: 'cm' },
  ]), (err) => err.message.includes('تکراری'));
  assert.throws(() => M.parseCustom([{ name: 'x'.repeat(41), value: 2, unit: 'cm' }]), (err) => err.message.includes('نباید بیشتر'));
});

test('custom measures: unit and range follow the unit', () => {
  const [mm] = M.parseCustom([{ name: 'فاصله', value: 500, unit: 'mm' }]);
  assert.equal(mm.value, 500);
  expectInvalid(() => M.parseCustom([{ name: 'فاصله', value: 301, unit: 'cm' }]), 'عدد باید بین ۱ تا ۳۰۰');
  expectInvalid(() => M.parseCustom([{ name: 'فاصله', value: 121, unit: 'inch' }]), 'عدد باید بین ۱ تا ۱۲۰');
  assert.throws(() => M.parseCustom([{ name: 'فاصله', value: 5, unit: 'yard' }]), (err) => err.message.includes('واحد'));
  assert.throws(() => M.parseCustom([{ name: 'فاصله', value: null, unit: 'cm' }]), (err) => err.message.includes('عدد باید'));
});

test('custom measures: at most 30 items and a note of at most 200 characters', () => {
  const many = Array.from({ length: 31 }, (_, i) => ({ name: `اندازه ${i}`, value: 5, unit: 'cm' }));
  assert.throws(() => M.parseCustom(many), (err) => err.message.includes('بیشتر از ۳۰'));
  assert.throws(() => M.parseCustom([{ name: 'الف', value: 5, unit: 'cm', note: 'ب'.repeat(201) }]), (err) => err.message.includes('توضیح'));
});

test('hasValue: clearing everything is not a value, so repair orders may clear', () => {
  assert.equal(M.measureChanges({ measures: { bust: null }, custom_measures: [] }).hasValue, false);
  assert.equal(M.measureChanges({ custom_measures: [{ name: 'الف', value: 2, unit: 'cm' }] }).hasValue, true);
});
