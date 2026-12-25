// نقطه‌ی ورود API روی Vercel. قاعده‌ی rewrites در vercel.json همه‌ی /api/... را به اینجا می‌فرستد.
const { createPool } = require('../backend/src/db');
const { buildApp } = require('../backend/src/app');
const { runMigrations } = require('../backend/src/migrate');

let ready;

function init() {
  if (!ready) {
    ready = (async () => {
      const db = createPool();
      await runMigrations(db);
      const app = buildApp({ db, logger: false, trustProxy: true });
      await app.ready();
      return app;
    })().catch((err) => {
      ready = undefined;
      throw err;
    });
  }
  return ready;
}

module.exports = async (req, res) => {
  // برای عیب‌یابی: مسیری که Vercel به تابع داده را در لاگ ثبت می‌کنیم
  console.log('incoming', req.method, req.url, req.headers['x-matched-path'] || '');
  try {
    const app = await init();
    app.server.emit('request', req, res);
  } catch (err) {
    console.error('API init failed:', err && err.message);
    res.statusCode = 500;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'internal', message: 'خطای داخلی سرور' }));
  }
};
