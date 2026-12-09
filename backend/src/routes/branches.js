const router = require('express').Router();
const { query, tx } = require('../db');
const v = require('../lib/validate');
const { HttpError, notFound, wrap } = require('../lib/errors');
const { authenticate, requireRole } = require('../middleware/auth');
const { serializeBranch } = require('../lib/serializers');

router.use(authenticate());

router.get('/', wrap(async (req, res) => {
  const sql = req.user.role === 'super_admin'
    ? ['SELECT * FROM branches ORDER BY name', []]
    : ['SELECT * FROM branches WHERE id=$1', [req.user.branch_id]];
  let rows = (await query(...sql)).rows.map(serializeBranch);
  if (req.query.active !== undefined) {
    const want = String(req.query.active) === 'true';
    rows = rows.filter(b => b.active === want);
  }
  res.json(rows);
}));

router.get('/summary', requireRole('super_admin'), wrap(async (req, res) => {
  const { rows } = await query(`
    SELECT b.*,
      (SELECT COUNT(*) FROM users u WHERE u.branch_id=b.id AND u.role='branch_admin')::int AS admins,
      (SELECT COUNT(*) FROM users u JOIN drivers d ON d.user_id=u.id WHERE u.branch_id=b.id AND u.status='active')::int AS drivers,
      (SELECT COUNT(*) FROM users u JOIN drivers d ON d.user_id=u.id WHERE u.branch_id=b.id AND d.on_duty)::int AS drivers_on_duty,
      (SELECT COUNT(*) FROM users u JOIN drivers d ON d.user_id=u.id WHERE u.branch_id=b.id AND d.licence_status <> 'verified')::int AS licences_pending,
      (SELECT COUNT(*) FROM orders o WHERE o.branch_id=b.id)::int AS orders,
      (SELECT COUNT(*) FROM orders o WHERE o.branch_id=b.id AND o.status='pending')::int AS pending_orders,
      (SELECT COUNT(*) FROM orders o WHERE o.branch_id=b.id AND o.status='delivered')::int AS delivered
    FROM branches b ORDER BY b.name`);
  res.json(rows.map(r => ({
    ...serializeBranch(r),
    admins: r.admins,
    drivers: r.drivers,
    drivers_on_duty: r.drivers_on_duty,
    licences_pending: r.licences_pending,
    orders: r.orders,
    pending_orders: r.pending_orders,
    delivered: r.delivered
  })));
}));

router.get('/:id', wrap(async (req, res) => {
  if (req.user.role !== 'super_admin' && req.params.id !== req.user.branch_id) {
    throw notFound('Branch not found.');
  }
  const { rows: [row] } = await query('SELECT * FROM branches WHERE id=$1', [req.params.id]);
  if (!row) throw notFound('Branch not found.');
  res.json(serializeBranch(row));
}));

router.post('/', requireRole('super_admin'), wrap(async (req, res) => {
  const b = req.body;
  const name = v.str(b.name, 'Branch name', { max: 100 });
  const rawCode = b.code ? v.str(b.code, 'Short code', { max: 10 }).toUpperCase() : name.slice(0, 3).toUpperCase();
  const city = v.str(b.city, 'City', { max: 100, required: false });
  const depotName = v.str(b.depot_name, 'Depot name', { max: 100, required: false });
  const depotAddress = v.str(b.depot_address, 'Depot address', { max: 250, required: false });
  let lat = null, lng = null;
  if (b.depot_lat != null || b.depot_lng != null) {
    ({ lat, lng } = v.coords(b.depot_lat, b.depot_lng));
  }
  const row = await tx(async c => {
    const { rows: [{ n }] } = await c.query(`SELECT nextval('branch_seq') n`);
    const id = /^[A-Z]{2,5}$/.test(rawCode) ? 'BR-' + rawCode : 'BR-' + String(n).padStart(3, '0');
    return (await c.query(
      `INSERT INTO branches(id,name,code,city,depot_name,depot_address,depot_lat,depot_lng) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [id, name, rawCode, city, depotName, depotAddress, lat, lng])).rows[0];
  });
  res.status(201).json(serializeBranch(row));
}));

router.put('/:id', requireRole('super_admin'), wrap(async (req, res) => {
  const { rows: [cur] } = await query('SELECT * FROM branches WHERE id=$1', [req.params.id]);
  if (!cur) throw notFound('Branch not found.');
  const b = req.body;
  const name = b.name !== undefined ? v.str(b.name, 'Branch name', { max: 100 }) : cur.name;
  const city = b.city !== undefined ? v.str(b.city, 'City', { max: 100, required: false }) : cur.city;
  const depotName = b.depot_name !== undefined ? v.str(b.depot_name, 'Depot name', { max: 100, required: false }) : cur.depot_name;
  const depotAddress = b.depot_address !== undefined ? v.str(b.depot_address, 'Depot address', { max: 250, required: false }) : cur.depot_address;
  let lat = cur.depot_lat, lng = cur.depot_lng;
  if (b.depot_lat != null || b.depot_lng != null) {
    ({ lat, lng } = v.coords(b.depot_lat, b.depot_lng));
  }
  const { rows: [row] } = await query(
    `UPDATE branches SET name=$2,city=$3,depot_name=$4,depot_address=$5,depot_lat=$6,depot_lng=$7 WHERE id=$1 RETURNING *`,
    [req.params.id, name, city, depotName, depotAddress, lat, lng]);
  res.json(serializeBranch(row));
}));

router.post('/:id/active', requireRole('super_admin'), wrap(async (req, res) => {
  const active = !!req.body.active;
  if (!active) {
    const { rows: [{ cnt }] } = await query(
      `SELECT COUNT(*)::int AS cnt FROM users WHERE branch_id=$1 AND role='branch_admin' AND status='active'`,
      [req.params.id]);
    if (cnt > 0) {
      throw new HttpError(409, `Deactivate or move the ${cnt} branch admin account(s) on this branch first.`, 'active_admins_exist');
    }
  }
  const { rows: [row] } = await query('UPDATE branches SET active=$2 WHERE id=$1 RETURNING *', [req.params.id, active]);
  if (!row) throw notFound('Branch not found.');
  res.json(serializeBranch(row));
}));

module.exports = router;
