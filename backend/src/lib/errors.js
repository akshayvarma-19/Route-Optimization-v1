class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}
const bad = (m, code) => new HttpError(400, m, code);
const forbidden = (m = 'You do not have permission to do that.') => new HttpError(403, m, 'forbidden');
const notFound = (m = 'Not found.') => new HttpError(404, m, 'not_found');
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
module.exports = { HttpError, bad, forbidden, notFound, wrap };
