const router = require('express').Router();
const { query } = require('../db');
const v = require('../lib/validate');
const { bad, forbidden, notFound, wrap } = require('../lib/errors');
const { authenticate, requireRole, branchScope } = require('../middleware/auth');
const { formatClock } = require('../lib/serializers');

router.use(authenticate());

router.post('/position', requireRole('driver'), wrap(async (req, res) => {
  const { lat, lng } = v.coords(req.body.lat, req.body.lng);
  const { rows: [d] } = await query('SELECT on_duty FROM drivers WHERE user_id=$1', [req.user.id]);
  if (!d || !d.on_duty) throw bad('Go on duty before sharing your location.');
  await query('INSERT INTO positions(driver_id,lat,lng,source) VALUES ($1,$2,$3,$4)', [req.user.id, lat, lng, 'gps']);
  res.status(201).json({ ok: true });
}));

router.get('/active', requireRole('super_admin', 'branch_admin'), wrap(async (req, res) => {
  const br = branchScope(req, { optional: true });
  const { rows } = await query(
    `SELECT u.id AS driver_id, u.name, u.branch_id, d.on_duty, p.lat, p.lng, p.source, p.recorded_at,
       (SELECT r.id FROM routes r WHERE r.driver_id=u.id AND r.active ORDER BY r.created_at DESC LIMIT 1) AS route_id,
       (SELECT COUNT(*) FROM orders o WHERE o.driver_id=u.id AND o.status IN ('assigned','picked_up','in_transit'))::int AS active_deliveries
     FROM users u JOIN drivers d ON d.user_id=u.id
     LEFT JOIN LATERAL (SELECT * FROM positions WHERE driver_id=u.id ORDER BY recorded_at DESC LIMIT 1) p ON true
     WHERE d.on_duty AND u.status='active' AND ($1::text IS NULL OR u.branch_id=$1) ORDER BY u.name`, [br]);

  const out = rows
    .filter(r => r.lat != null && r.lng != null)
    .map(r => ({
      driver_id: r.driver_id,
      name: r.name,
      availability: r.active_deliveries > 0 ? 'delivering' : 'available',
      position: {
        lat: Number(r.lat),
        lng: Number(r.lng),
        at: formatClock(r.recorded_at),
        source: r.source || 'gps'
      },
      route_id: r.route_id || null
    }));
  res.json(out);
}));

router.get('/:driver_id', wrap(async (req, res) => {
  const { rows: [u] } = await query(
    `SELECT u.id, u.name, u.branch_id, d.on_duty,
       (SELECT r.id FROM routes r WHERE r.driver_id=u.id AND r.active ORDER BY r.created_at DESC LIMIT 1) AS route_id
     FROM users u JOIN drivers d ON d.user_id=u.id
     WHERE u.id=$1 AND u.role='driver'`, [req.params.driver_id]);
  if (!u) throw notFound('Driver not found.');
  if (req.user.role === 'driver' && u.id !== req.user.id) throw forbidden();
  if (req.user.role === 'branch_admin' && u.branch_id !== req.user.branch_id) throw forbidden();

  const { rows: posRows } = await query(
    `SELECT lat,lng,source,recorded_at FROM positions WHERE driver_id=$1 AND recorded_at > now() - interval '12 hours'
     ORDER BY recorded_at DESC LIMIT 1`, [u.id]);
  const { rows: orders } = await query(
    `SELECT id, area, address, status, sequence, eta FROM orders
     WHERE driver_id=$1 AND status <> 'cancelled' ORDER BY sequence NULLS LAST, created_at`, [u.id]);

  const done = orders.filter(o => ['delivered', 'failed'].includes(o.status));
  const active = orders.filter(o => ['assigned', 'picked_up', 'in_transit'].includes(o.status));
  const next = active[0] || null;
  const latest = posRows[0] || null;

  res.json({
    driver_id: u.id,
    name: u.name,
    availability: !u.on_duty ? 'offline' : (active.length > 0 ? 'delivering' : 'available'),
    position: latest ? {
      lat: Number(latest.lat),
      lng: Number(latest.lng),
      at: formatClock(latest.recorded_at),
      source: latest.source || 'gps'
    } : null,
    route_id: u.route_id || null,
    completed_stops: done.length,
    remaining_stops: orders.length - done.length,
    next_stop: next ? {
      order_id: next.id,
      area: next.area || next.address,
      address: next.address,
      eta: next.eta || null
    } : null
  });
}));

module.exports = router;
