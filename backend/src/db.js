const { Pool } = require('pg');
const cfg = require('./config');
const pool = new Pool({
  connectionString: cfg.DATABASE_URL,
  ssl: cfg.DATABASE_SSL ? { rejectUnauthorized: false } : false
});
const query = (text, params) => pool.query(text, params);
async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { c.release(); }
}
module.exports = { pool, query, tx };
