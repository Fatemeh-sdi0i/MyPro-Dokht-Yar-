// اجرای خودکار مهاجرت‌های نشده، با قفل مشاورتی تا چند نمونه‌ی هم‌زمان تداخل نکنند.
// هر فایل SQL خودش BEGIN/COMMIT دارد؛ پس همان‌طور که هست اجرا و سپس ثبت می‌شود (مثل migrate.sh).
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_DIR = path.join(__dirname, '..', 'db', 'migrations');
const LOCK_KEY = 'dokhtyar_migrations';

async function runMigrations(pool, dir = DEFAULT_DIR) {
  const client = await pool.connect();
  const applied = [];
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [LOCK_KEY]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name       text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    for (const name of files) {
      if (done.has(name)) continue;
      const sql = fs.readFileSync(path.join(dir, name), 'utf8');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
      applied.push(name);
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', [LOCK_KEY]).catch(() => {});
    client.release();
  }
  return applied;
}

module.exports = { runMigrations };
