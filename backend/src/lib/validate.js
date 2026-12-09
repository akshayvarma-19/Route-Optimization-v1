const { bad } = require('./errors');
const str = (v, name, { max = 200, required = true } = {}) => {
  if (v == null || String(v).trim() === '') { if (required) throw bad(`${name} is required.`); return null; }
  const s = String(v).trim();
  if (s.length > max) throw bad(`${name} is too long.`);
  return s;
};
const email = v => {
  const s = str(v, 'Email', { max: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw bad('Enter a valid email address.');
  return s;
};
const num = (v, name, { min = -Infinity, max = Infinity, int = false, required = true } = {}) => {
  if (v == null || v === '') { if (required) throw bad(`${name} is required.`); return null; }
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max || (int && !Number.isInteger(n))) throw bad(`${name} is invalid.`);
  return n;
};
const date = (v, name) => {
  if (v == null || v === '') return null;
  const d = new Date(v);
  if (isNaN(d)) throw bad(`${name} is not a valid date.`);
  return d.toISOString();
};
const oneOf = (v, list, name) => { if (!list.includes(v)) throw bad(`${name} must be one of: ${list.join(', ')}.`); return v; };
const coords = (lat, lng) => ({
  lat: num(lat, 'Latitude', { min: -90, max: 90 }),
  lng: num(lng, 'Longitude', { min: -180, max: 180 })
});
module.exports = { str, email, num, date, oneOf, coords };
