require('dotenv').config();
const db = require('./database');
(async () => {
  try {
    console.log('[CHECK] Testing DB connection...');
    const ok = await db.testConnection();
    console.log('[CHECK] testConnection ->', ok);
    const res = await db.query('SELECT COUNT(*) as count FROM users');
    console.log('[CHECK] users count ->', res.rows[0].count);
    await db.closePool();
  } catch (e) {
    console.error('[CHECK ERROR]', e.message);
    try { await db.closePool(); } catch (e2) {}
    process.exit(1);
  }
})();
