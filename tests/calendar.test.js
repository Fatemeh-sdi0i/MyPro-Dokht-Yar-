// تست واحد تقویم کاری: شبکه‌ی ماه شمسی، هفته از شنبه، طول ماه، گروه‌بندی سفارش‌ها و فیلترها.
const test = require("node:test");
const assert = require("node:assert/strict");
const Cal = require("../js/calendar.js");
const Jal = require("../js/jalali.js");

const T = "2026-12-19"; // امروز ثابت برای تست‌ها

test("طول ماه‌های شمسی درست است؛ اسفند ۱۴۰۳ کبیسه (۳۰) و ۱۴۰۴ غیرکبیسه (۲۹) است", () => {
  assert.equal(Cal.monthLength(1405, 1), 31);
  assert.equal(Cal.monthLength(1405, 6), 31);
  assert.equal(Cal.monthLength(1405, 7), 30);
  assert.equal(Cal.monthLength(1405, 11), 30);
  assert.equal(Cal.monthLength(1403, 12), 30);
  assert.equal(Cal.monthLength(1404, 12), 29);
});

test("شبکه‌ی ماه از شنبه شروع می‌شود، مضرب ۷ است و روزهای ماه کامل و درست‌اند", () => {
  for (const [jy, jm] of [[1405, 9], [1405, 6], [1404, 12], [1403, 12], [1405, 1]]) {
    const m = Cal.buildMonth(jy, jm, T);
    assert.equal(m.cells.length % 7, 0, `${jy}/${jm} شبکه کامل است`);
    const inMonth = m.cells.filter((c) => c.inMonth);
    assert.equal(inMonth.length, Cal.monthLength(jy, jm), `${jy}/${jm} تعداد روز درست`);
    assert.deepEqual(inMonth.map((c) => c.jd), Array.from({ length: inMonth.length }, (_, i) => i + 1));
    // اولین خانه‌ی ماه در ستون درست: شاخص شنبه = 0 با تقویم مستقل JS
    const first = m.cells.find((c) => c.inMonth);
    const [gy, gm, gd] = first.iso.split("-").map(Number);
    const jsWeekday = (new Date(gy, gm - 1, gd).getDay() + 1) % 7;
    assert.equal(m.cells.indexOf(first) % 7, jsWeekday, `${jy}/${jm} روز اول در ستون درست`);
  }
});

test("امروز در شبکه علامت می‌خورد و عنوان ماه فارسی است", () => {
  const m = Cal.buildMonth(1405, 9, T);
  const today = m.cells.filter((c) => c.isToday);
  assert.equal(today.length, 1);
  assert.equal(today[0].iso, T);
  assert.equal(m.label, "آذر 1405");
});

test("هفته از شنبه شروع می‌شود و هفت روز پیوسته دارد", () => {
  const days = Cal.weekDays(T, T);
  assert.equal(days.length, 7);
  assert.equal(days[0].weekday, "شنبه");
  assert.equal(days[6].weekday, "جمعه");
  assert.equal(days.filter((d) => d.isToday).length, 1);
  for (let i = 1; i < 7; i++) assert.equal(Cal.addDaysIso(days[i - 1].iso, 1), days[i].iso);
});

test("جابه‌جایی ماه از اسفند به فروردین سال بعد درست است", () => {
  assert.deepEqual(Cal.shiftMonth(1404, 12, 1), { jy: 1405, jm: 1 });
  assert.deepEqual(Cal.shiftMonth(1405, 1, -1), { jy: 1404, jm: 12 });
  assert.deepEqual(Cal.shiftMonth(1405, 9, 0), { jy: 1405, jm: 9 });
});

const ord = (over) => ({ id: "x", orderUid: "u", customer: "مشتری", type: "sewing", desc: "دوخت", status: "waiting", due: "۱۴۰۵/۰۹/۲۸", ...over });

test("سفارش‌ها در روز تحویل درست قرار می‌گیرند؛ شمسی با ارقام فارسی و انگلیسی یکسان است", () => {
  const iso = Jal.jalaliStringToISO("1405/09/28");
  const map = Cal.entriesByDate([ord({ id: "a", due: "۱۴۰۵/۰۹/۲۸" }), ord({ id: "b", due: "1405/09/28" })], T);
  assert.equal(map.get(iso).length, 2);
  assert.deepEqual(map.get(iso).map((x) => x.order.id).sort(), ["a", "b"]);
});

test("دیرکرد، امروز، نزدیک و آینده برچسب درست می‌گیرند؛ دیرکرد اول فهرست روز می‌آید", () => {
  const today = T;
  const map = Cal.entriesByDate([
    ord({ id: "late", due: Jal.isoToJalaliString(Cal.addDaysIso(today, -2)) }),
    ord({ id: "now", due: Jal.isoToJalaliString(today) }),
    ord({ id: "near", due: Jal.isoToJalaliString(Cal.addDaysIso(today, 2)) }),
    ord({ id: "far", due: Jal.isoToJalaliString(Cal.addDaysIso(today, 20)) }),
  ], today);
  const kinds = [...map.values()].flat().map((x) => [x.order.id, x.due.kind]);
  assert.deepEqual(kinds.sort(), [["far", "ok"], ["late", "late"], ["near", "near"], ["now", "today"]].sort());
  const sameDay = Cal.entriesByDate([ord({ id: "d1", due: Jal.isoToJalaliString(today), status: "delivered" }), ord({ id: "d2", due: Jal.isoToJalaliString(today) })], today);
  const list = sameDay.get(today);
  assert.equal(list[0].order.id, "d2", "سفارش باز پیش از تحویل‌شده");
  assert.equal(list[1].due.kind, "done");
});

test("سفارش لغوشده، حذف‌شده و بدون تاریخ معتبر در تقویم نیست؛ تحویل‌شده هست", () => {
  const d = Jal.isoToJalaliString(Cal.addDaysIso(T, 3));
  const map = Cal.entriesByDate([
    ord({ id: "cancel", due: d, status: "cancelled" }),
    ord({ id: "gone", due: d, deletedAt: "2026-12-01T00:00:00Z" }),
    ord({ id: "nodue", due: "تعیین نشده" }),
    ord({ id: "empty", due: "" }),
    ord({ id: "bad", due: "۱۴۰۵/۰۷/۳۱" }),
    ord({ id: "done", due: d, status: "delivered" }),
  ], T);
  const ids = [...map.values()].flat().map((x) => x.order.id);
  assert.deepEqual(ids, ["done"]);
});

test("فیلتر نوع (دوخت/تعمیر) و وضعیت (باز/تحویل‌شده) درست کار می‌کند", () => {
  const d = Jal.isoToJalaliString(T);
  const orders = [
    ord({ id: "s-open", due: d, type: "sewing" }),
    ord({ id: "r-open", due: d, type: "repair" }),
    ord({ id: "s-done", due: d, type: "sewing", status: "delivered" }),
  ];
  const ids = (opts) => [...Cal.entriesByDate(orders, T, opts).values()].flat().map((x) => x.order.id).sort();
  assert.deepEqual(ids({ kind: "all" }), ["r-open", "s-done", "s-open"]);
  assert.deepEqual(ids({ kind: "sewing" }), ["s-done", "s-open"]);
  assert.deepEqual(ids({ kind: "repair" }), ["r-open"]);
  assert.deepEqual(ids({ state: "open" }), ["r-open", "s-open"]);
  assert.deepEqual(ids({ state: "delivered" }), ["s-done"]);
  assert.deepEqual(ids({ kind: "repair", state: "delivered" }), []);
});

test("لیست دیرکرد فقط تحویل‌نشده‌های گذشته را دارد، با بیشترین تأخیر اول", () => {
  const orders = [
    ord({ id: "l2", due: Jal.isoToJalaliString(Cal.addDaysIso(T, -2)) }),
    ord({ id: "l9", due: Jal.isoToJalaliString(Cal.addDaysIso(T, -9)) }),
    ord({ id: "l-done", due: Jal.isoToJalaliString(Cal.addDaysIso(T, -5)), status: "delivered" }),
    ord({ id: "future", due: Jal.isoToJalaliString(Cal.addDaysIso(T, 1)) }),
  ];
  assert.deepEqual(Cal.lateItems(orders, T).map((x) => x.order.id), ["l9", "l2"]);
});

test("شلوغی از آستانه‌ی مشخص شروع می‌شود", () => {
  assert.equal(Cal.isBusy(Cal.BUSY_THRESHOLD - 1), false);
  assert.equal(Cal.isBusy(Cal.BUSY_THRESHOLD), true);
});
