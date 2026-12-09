// Creates the first super admin (there is no sign-up page, so something has to).
const { pool } = require('./db');
const pw = require('./lib/password');
(async () => {
  const email = (process.env.SEED_SUPER_EMAIL || '').toLowerCase(), password = process.env.SEED_SUPER_PASSWORD;
  if (!email || !password) throw new Error('Set SEED_SUPER_EMAIL and SEED_SUPER_PASSWORD');
  pw.assertStrong(password, email);
  await pool.query(
    `INSERT INTO users(email,name,role,status,password_hash,must_change_password) VALUES ($1,'Super Admin','super_admin','active',$2,true)
     ON CONFLICT (email) DO NOTHING`, [email, await pw.hash(password)]);
  console.log(`Super admin ready: ${email} (you will be asked to change the password at first sign-in)`);
  await pool.end();
})().catch(e => { console.error(e.message); process.exit(1); });
