const jwt = require('jsonwebtoken');
const cfg = require('../config');
const { query } = require('../db');
const { HttpError, forbidden, bad } = require('../lib/errors');

const sign = user => jwt.sign({ sub: user.id }, cfg.JWT_SECRET, { expiresIn: cfg.JWT_EXPIRES_IN });

/** Verifies the token, then re-reads the user so deactivation takes effect immediately. */
function authenticate({ allowPendingPassword = false } = {}) {
  return async (req, res, next) => {
    try {
      const h = req.headers.authorization || '';
      if (!h.startsWith('Bearer ')) throw new HttpError(401, 'Sign in required.', 'unauthenticated');
      let payload;
      try { payload = jwt.verify(h.slice(7), cfg.JWT_SECRET); }
      catch { throw new HttpError(401, 'Session expired. Sign in again.', 'unauthenticated'); }
      const { rows: [u] } = await query(
        `SELECT id,email,name,phone,role,branch_id,status,must_change_password FROM users WHERE id=$1`, [payload.sub]);
      if (!u || u.status === 'inactive') throw new HttpError(401, 'This account is not active.', 'unauthenticated');
      if (u.must_change_password && !allowPendingPassword)
        throw new HttpError(403, 'Set a new password before continuing.', 'password_change_required');
      req.user = u;
      next();
    } catch (e) { next(e); }
  };
}

const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.user.role) ? next() : next(forbidden());

/**
 * The branch a request operates on.
 *  - branch_admin / driver: always their own branch, whatever the URL or body says.
 *  - super_admin: must name one (?branch=BR-001 or body.branch_id), unless `optional`.
 */
function branchScope(req, { optional = false } = {}) {
  if (req.user.role !== 'super_admin') return req.user.branch_id;
  const b = req.query.branch || req.query.branch_id || (req.body && req.body.branch_id);
  if (!b && !optional) throw bad('Choose a branch (branch=BR-XXX).');
  return b || null;
}

module.exports = { sign, authenticate, requireRole, branchScope };
