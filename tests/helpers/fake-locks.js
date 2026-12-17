// قفل ساختگی Web Locks برای آزمون‌های واحد: درخواست‌ها به ترتیب و یکی‌یکی اجرا می‌شوند.
// این قفل در Node وجود ندارد؛ local-store بدون قفل عمداً فقط‌خواندنی می‌شود (fail-closed).
function fakeLocks() {
  let tail = Promise.resolve();
  return {
    request(_name, fn) {
      const run = tail.then(() => fn());
      tail = run.catch(() => {});
      return run;
    },
  };
}
module.exports = { fakeLocks };
