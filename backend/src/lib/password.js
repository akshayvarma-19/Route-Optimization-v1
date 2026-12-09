const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { bad } = require('./errors');

const hash = pw => bcrypt.hash(pw, 12);
const verify = (pw, h) => (h ? bcrypt.compare(pw, h) : Promise.resolve(false));

function assertStrong(pw, emailAddr = '') {
  if (typeof pw !== 'string' || pw.length < 10) throw bad('Password must be at least 10 characters.');
  if (pw.length > 128) throw bad('Password is too long.');
  if (!/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/\d/.test(pw))
    throw bad('Password needs an uppercase letter, a lowercase letter and a number.');
  if (emailAddr && pw.toLowerCase().includes(emailAddr.split('@')[0].toLowerCase()))
    throw bad('Password must not contain your email name.');
}

// No look-alike characters (0/O, 1/l/I) so it can be read out over the phone
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
function tempPassword(len = 14) {
  const bytes = crypto.randomBytes(len * 2);
  let out = '';
  for (const b of bytes) { if (b < 224 && out.length < len) out += ALPHA[b % ALPHA.length]; } // 224 = 4*56, no modulo bias
  return out;
}
const newToken = () => crypto.randomBytes(32).toString('hex');
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');

module.exports = { hash, verify, assertStrong, tempPassword, newToken, sha256 };
