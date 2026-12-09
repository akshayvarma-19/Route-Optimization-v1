const router = require('express').Router();
const { query } = require('../db');
const { forbidden, notFound, wrap } = require('../lib/errors');
const { authenticate, branchScope } = require('../middleware/auth');
const { serializeRoute } = require('../lib/serializers');

router.use(authenticate());

async function withStops(routes) {
  if (!routes.length) return [];
  const { rows: stops } = await query(
    `SELECT id,route_id,sequence,customer_name,area,address,lat,lng,load,status,eta,window_start,window_end
     FROM orders WHERE route_id = ANY($1) AND status <> 'cancelled' ORDER BY sequence`,
    [routes.map(r => r.id)]);
  return routes.map(r => serializeRoute(r, stops.filter(s => s.route_id === r.id)));
}

router.get('/', wrap(async (req, res) => {
  const p = [], w = ['r.active'];
  if (req.user.role === 'driver') {
    p.push(req.user.id);
    w.push(`r.driver_id=$${p.length}`);
  } else {
    const br = branchScope(req, { optional: true });
    if (br) { p.push(br); w.push(`r.branch_id=$${p.length}`); }
    if (req.query.driver_id) { p.push(req.query.driver_id); w.push(`r.driver_id=$${p.length}`); }
  }
  const { rows } = await query(
    `SELECT r.*, u.name AS driver_name, b.depot_name, b.depot_address, b.depot_lat, b.depot_lng
     FROM routes r JOIN users u ON u.id=r.driver_id JOIN branches b ON b.id=r.branch_id
     WHERE ${w.join(' AND ')} ORDER BY r.created_at DESC`, p);
  const out = await withStops(rows);
  if (req.query.driver_id) {
    return res.json(out[0] || null);
  }
  res.json(out);
}));

router.get('/:id', wrap(async (req, res) => {
  const { rows: [r] } = await query(
    `SELECT r.*, u.name AS driver_name, b.depot_name, b.depot_address, b.depot_lat, b.depot_lng
     FROM routes r JOIN users u ON u.id=r.driver_id JOIN branches b ON b.id=r.branch_id WHERE r.id=$1`, [req.params.id]);
  if (!r) throw notFound('Route not found.');
  if (req.user.role === 'driver' && r.driver_id !== req.user.id) throw forbidden();
  if (req.user.role === 'branch_admin' && r.branch_id !== req.user.branch_id) throw forbidden();
  res.json((await withStops([r]))[0]);
}));

module.exports = router;
