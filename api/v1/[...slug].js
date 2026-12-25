// نقطه‌ی ورود API روی Vercel: همه‌ی مسیرهای /api/v1/* به همان برنامه‌ی Fastify داده می‌شوند.
const { createPool } = require('../../backend/src/db');
const { buildApp } = require('../../backend/src/app');
const { runMigrations } = require('../../backend/src/migrate');

let ready;

// هر نمونه‌ی سرد یک‌بار اتصال، مهاجرت‌های نشده و آماده‌سازی برنامه را انجام می‌دهد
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
