const router = require('express').Router();
const cfg = require('../config');
const { query, tx } = require('../db');
const v = require('../lib/validate');
const { bad, forbidden, notFound, wrap } = require('../lib/errors');
const { authenticate, requireRole, branchScope } = require('../middleware/auth');
const { dispatchBranch } = require('../lib/dispatch');
const { serializeOrder } = require('../lib/serializers');

router.use(authenticate());
const admin = requireRole('super_admin', 'branch_admin');

function parseOrder(b) {
  let lat = null, lng = null;
  if (b.lat != null && b.lat !== '' || b.lng != null && b.lng !== '') {
    ({ lat, lng } = v.coords(b.lat, b.lng));
  }
  const ws = v.date(b.window_start, 'Window start'), we = v.date(b.window_end, 'Window end');
  if (ws && we && new Date(we) <= new Date(ws)) throw bad('Delivery window must end after it starts.');
  const pri = b.priority ? v.oneOf(String(b.priority).toLowerCase(), ['standard', 'express'], 'Priority') : 'standard';
  const win = b.time_window ? v.oneOf(String(b.time_window).toLowerCase(), ['am', 'pm', 'any'], 'Delivery window') : 'any';
  return {
    customer_name: v.str(b.customer_name, 'Customer name', { max: 120 }),
    phone: v.str(b.customer_phone ?? b.phone, 'Phone', { max: 30, required: false }),
    pickup_address: v.str(b.pickup_address, 'Pickup address', { max: 300, required: false }),
    address: v.str(b.delivery_address ?? b.address, 'Address', { max: 300 }),
    area: v.str(b.area, 'Area', { max: 120, required: false }),
    pincode: b.pincode != null && b.pincode !== '' ? v.str(String(b.pincode), 'Pincode', { max: 20, required: false }) : null,
    lat,
    lng,
    load: v.num(b.weight_kg ?? b.load ?? 1, 'Weight', { min: 1, max: 100000, int: false }),
    priority: pri,
    time_window: win,
    window_start: ws,
    window_end: we,
    notes: v.str(b.notes, 'Notes', { max: 500, required: false })
  };
}

const insertOrder = async (c, branchId, o, actorId) => {
  const { rows: [{ n }] } = await c.query(`SELECT nextval('order_seq') n`);
  const { rows: [row] } = await c.query(
    `INSERT INTO orders(id,branch_id,customer_name,phone,pickup_address,address,area,pincode,lat,lng,load,priority,time_window,window_start,window_end,notes,created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *`,
    ['ORD-' + n, branchId, o.customer_name, o.phone, o.pickup_address, o.address, o.area, o.pincode, o.lat, o.lng, Math.round(o.load), o.priority, o.time_window, o.window_start, o.window_end, o.notes, actorId]);
  await c.query(`INSERT INTO order_events(order_id,to_status,actor_id) VALUES ($1,'pending',$2)`, [row.id, actorId]);
  return row;
};

async function loadOrder(id, actor) {
  const { rows: [o] } = await query('SELECT * FROM orders WHERE id=$1', [id]);
  if (!o) throw notFound('Order not found.');
  if (actor.role === 'branch_admin' && o.branch_id !== actor.branch_id) throw forbidden();
  if (actor.role === 'driver' && o.driver_id !== actor.id) throw forbidden();
  return o;
}

router.get('/', wrap(async (req, res) => {
  const p = [], w = [];
  if (req.user.role === 'driver') {
    p.push(req.user.id);
    w.push(`o.driver_id=$${p.length}`);
  } else {
    const br = branchScope(req, { optional: true });
    if (br) { p.push(br); w.push(`o.branch_id=$${p.length}`); }
    if (req.query.driver_id) { p.push(req.query.driver_id); w.push(`o.driver_id=$${p.length}`); }
  }
  if (req.query.status && req.query.status !== 'all') {
    p.push(String(req.query.status).split(','));
    w.push(`o.status = ANY($${p.length})`);
  }
  const search = req.query.q || req.query.search;
  if (search) {
    p.push(`%${search}%`);
    w.push(`(o.id ILIKE $${p.length} OR o.customer_name ILIKE $${p.length} OR o.address ILIKE $${p.length} OR COALESCE(o.area,'') ILIKE $${p.length})`);
  }
  const { rows } = await query(
    `SELECT o.*, u.name AS driver_name FROM orders o LEFT JOIN users u ON u.id=o.driver_id
     ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY o.created_at DESC, o.sequence LIMIT 1000`, p);
  res.json(rows.map(serializeOrder));
}));

router.get('/stats', admin, wrap(async (req, res) => {
  const br = branchScope(req, { optional: true });
  const { rows } = await query(`SELECT status, COUNT(*)::int n FROM orders WHERE $1::text IS NULL OR branch_id=$1 GROUP BY status`, [br]);
  const by_status = Object.fromEntries(cfg.ORDER_STATUSES.map(s => [s, 0]));
  rows.forEach(r => (by_status[r.status] = r.n));
  const { rows: [d] } = await query(
    `SELECT COUNT(*) FILTER (WHERE dr.on_duty)::int on_duty, COUNT(*)::int total FROM users u JOIN drivers dr ON dr.user_id=u.id
     WHERE u.role='driver' AND u.status='active' AND ($1::text IS NULL OR u.branch_id=$1)`, [br]);
  res.json({
    total: Object.values(by_status).reduce((a, b) => a + b, 0),
    delivered: by_status.delivered,
    pending: by_status.pending,
    active: by_status.assigned + by_status.picked_up + by_status.in_transit,
    failed: by_status.failed,
    cancelled: by_status.cancelled,
    by_status,
    drivers_on_duty: d.on_duty,
    drivers_active: d.total
  });
}));

router.post('/batch', admin, wrap(async (req, res) => {
  const rows = Array.isArray(req.body.orders) ? req.body.orders : [];
  if (!rows.length) throw bad('No orders supplied.');
  if (rows.length > 500) throw bad('Import at most 500 rows at a time.');
  const branch = req.user.role !== 'super_admin'
    ? req.user.branch_id
    : (req.query.branch || req.query.branch_id || req.body.branch_id || (rows[0] && rows[0].branch_id));
  if (!branch) throw bad('Choose a branch (branch=BR-XXX).');

  const out = await tx(async c => {
    const created = [], rejected = [];
    for (let i = 0; i < rows.length; i++) {
      try { created.push(await insertOrder(c, branch, parseOrder(rows[i]), req.user.id)); }
      catch (e) { if (e.status !== 400) throw e; rejected.push({ row: i + 1, error: e.message }); }
    }
    const dispatch = req.body.dispatch === false ? null : await dispatchBranch(c, branch, req.user.id);
    return {
      accepted: dispatch ? dispatch.assigned : created.length,
      created: created.length,
      rejected,
      assignments: dispatch ? dispatch.assignments : [],
      note: dispatch && dispatch.note ? dispatch.note : null,
      dispatch
    };
  });
  res.status(201).json(out);
}));

router.post('/dispatch', admin, wrap(async (req, res) => {
  let branch = branchScope(req, { optional: true });
  const ids = Array.isArray(req.body.order_ids) ? req.body.order_ids : null;
  if (!branch && ids && ids.length) {
    const { rows: [o] } = await query('SELECT branch_id FROM orders WHERE id=$1', [ids[0]]);
    if (o) branch = o.branch_id;
  }
  if (!branch) throw bad('Choose a branch (branch=BR-XXX).');
  const result = await tx(c => dispatchBranch(c, branch, req.user.id, ids));
  res.json({
    accepted: result.assigned,
    assignments: result.assignments || [],
    unassigned: result.unassigned || [],
    note: result.note || result.reason || null
  });
}));

router.post('/', admin, wrap(async (req, res) => {
  const branch = branchScope(req);
  const row = await tx(c => insertOrder(c, branch, parseOrder(req.body), req.user.id));
  res.status(201).json(serializeOrder(row));
}));

router.get('/:id', wrap(async (req, res) => {
  const o = await loadOrder(req.params.id, req.user);
  res.json(serializeOrder(o));
}));

router.put('/:id', admin, wrap(async (req, res) => {
  const o = await loadOrder(req.params.id, req.user);
  if (!['pending', 'assigned'].includes(o.status)) throw bad('Only pending or assigned orders can be edited.');
  const n = parseOrder({ ...serializeOrder(o), ...req.body });
  const { rows: [row] } = await query(
    `UPDATE orders SET customer_name=$2,phone=$3,pickup_address=$4,address=$5,area=$6,pincode=$7,lat=$8,lng=$9,load=$10,priority=$11,time_window=$12,window_start=$13,window_end=$14,notes=$15,updated_at=now()
     WHERE id=$1 RETURNING *`,
    [o.id, n.customer_name, n.phone, n.pickup_address, n.address, n.area, n.pincode, n.lat, n.lng, Math.round(n.load), n.priority, n.time_window, n.window_start, n.window_end, n.notes]);
  res.json(serializeOrder(row));
}));

async function move(actor, id, to, note) {
  return tx(async c => {
    const { rows: [o] } = await c.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [id]);
    if (!o) throw notFound('Order not found.');
    if (actor.role === 'branch_admin' && o.branch_id !== actor.branch_id) throw forbidden();
    if (actor.role === 'driver' && o.driver_id !== actor.id) throw forbidden();
    if (actor.role === 'driver' && !cfg.DRIVER_ALLOWED.includes(to)) throw forbidden('Drivers cannot set that status.');
    if (!cfg.TRANSITIONS[o.status].includes(to)) throw bad(`An order that is ${o.status} cannot move to ${to}.`, 'bad_transition');
    const release = to === 'pending';
    const { rows: [row] } = await c.query(
      `UPDATE orders SET status=$2, updated_at=now(),
         failure_reason = CASE WHEN $2='failed' THEN $4 ELSE failure_reason END,
         cancel_reason  = CASE WHEN $2='cancelled' THEN $4 ELSE cancel_reason END,
         driver_id = CASE WHEN $3 THEN NULL ELSE driver_id END,
         route_id  = CASE WHEN $3 THEN NULL ELSE route_id END,
         sequence  = CASE WHEN $3 THEN NULL ELSE sequence END
       WHERE id=$1 RETURNING *`,
      [id, to, release, note || null]);
    await c.query(`INSERT INTO order_events(order_id,from_status,to_status,actor_id,note) VALUES ($1,$2,$3,$4,$5)`, [id, o.status, to, actor.id, note]);
    return row;
  });
}

router.post('/:id/status', wrap(async (req, res) => {
  const to = v.oneOf(req.body.status, cfg.ORDER_STATUSES, 'Status');
  const note = v.str(req.body.failure_reason ?? req.body.note, 'Reason', { max: 500, required: false });
  if (to === 'failed' && !note) throw bad('Say why the delivery failed.');
  res.json(serializeOrder(await move(req.user, req.params.id, to, note)));
}));

router.post('/:id/cancel', admin, wrap(async (req, res) => {
  const reason = v.str(req.body.reason ?? req.body.note, 'Reason', { max: 500, required: false });
  res.json(serializeOrder(await move(req.user, req.params.id, 'cancelled', reason)));
}));

module.exports = router;
