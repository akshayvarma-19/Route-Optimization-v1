const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const { query } = require('../db');
const pw = require('../lib/password');
const v = require('../lib/validate');
const { HttpError, bad, wrap } = require('../lib/errors');
const { sign, authenticate } = require('../middleware/auth');
const { serializeUser } = require('../lib/serializers');

const limiter = rateLimit({
  windowMs: 15 * 60e3,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many attempts. Try again in a few minutes.', error: { message: 'Too many attempts. Try again in a few minutes.', code: 'rate_limited' } }
});

router.post('/login', limiter, wrap(async (req, res) => {
  const email = v.email(req.body.email);
  const password = String(req.body.password || '');
  const { rows: [u] } = await query('SELECT * FROM users WHERE email=$1', [email]);
  if (u && !u.password_hash && u.status === 'invited') {
    throw new HttpError(403, 'This account has not been set up yet. Use the setup link your administrator gave you.', 'invited');
  }
  const ok = u && await pw.verify(password, u.password_hash);
  if (!ok) throw new HttpError(401, 'That email and password do not match an account.', 'bad_credentials');
  if (u.status === 'inactive') {
    throw new HttpError(403, 'This account is deactivated. Ask your administrator to re-enable it.', 'inactive');
  }
  await query('UPDATE users SET last_login=now() WHERE id=$1', [u.id]);
  const user = serializeUser({ ...u, last_login: new Date().toISOString() });
  const token = sign(u);
  res.json({ ...user, token, user });
}));

router.post('/logout', (req, res) => res.status(204).end());

/**
 * Two ways in:
 *  1. Signed in with a temp password:  Bearer token + (new_password || password) [+ optional current_password]
 *  2. Invitation:                      email + token + (new_password || password)
 */
router.post('/set-password', limiter, wrap(async (req, res) => {
  const newPassword = req.body.new_password || req.body.password;
  const { current_password, token } = req.body;
  let user;
  if (token) {
    const email = v.email(req.body.email);
    const { rows: [u] } = await query(
      `SELECT * FROM users WHERE email=$1 AND invite_token_hash=$2 AND invite_expires_at > now()`,
      [email, pw.sha256(String(token))]);
    if (!u) throw new HttpError(400, 'This invitation is invalid or has expired. Ask your administrator for a new one.', 'bad_invite');
    user = u;
  } else {
    await new Promise((ok, no) => authenticate({ allowPendingPassword: true })(req, res, e => (e ? no(e) : ok())));
    const { rows: [u] } = await query('SELECT * FROM users WHERE id=$1', [req.user.id]);
    if (current_password !== undefined) {
      if (!await pw.verify(String(current_password || ''), u.password_hash)) throw bad('Current password is incorrect.');
      if (current_password === newPassword) throw bad('Choose a password different from the temporary one.');
    }
    user = u;
  }
  pw.assertStrong(newPassword, user.email);
  const { rows: [saved] } = await query(
    `UPDATE users SET password_hash=$2, must_change_password=false, invite_token_hash=NULL, invite_expires_at=NULL,
       status = CASE WHEN status='inactive' THEN 'inactive' ELSE 'active' END
     WHERE id=$1 RETURNING *`,
    [user.id, await pw.hash(newPassword)]);
  const pub = serializeUser(saved);
  res.json({ ...pub, token: sign(saved), user: pub });
}));

router.post('/forgot-password', limiter, wrap(async (req, res) => {
  v.email(req.body.email);
  res.status(202).json({
    sent: false,
    message: 'No mail service is connected yet. Ask your branch admin — or the super admin, if you are one — to issue a new temporary password.'
  });
}));

router.get('/me', authenticate(), (req, res) => {
  const pub = serializeUser(req.user);
  res.json({ ...pub, user: pub });
});

module.exports = router;
