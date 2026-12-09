const router = require('express').Router();
const { query, tx } = require('../db');
const v = require('../lib/validate');
const { bad, forbidden, wrap } = require('../lib/errors');
const { authenticate, requireRole } = require('../middleware/auth');
const A = require('../lib/accounts');
const { serializeUser } = require('../lib/serializers');

router.use(authenticate(), requireRole('super_admin', 'branch_admin'));

router.get('/', wrap(async (req, res) => {
  const where = [], p = [];
  if (req.user.role === 'branch_admin') {
    p.push(req.user.branch_id);
    where.push(`u.branch_id=$${p.length}`);
    where.push(`u.role='driver'`);
  } else {
    where.push(`u.role <> 'super_admin'`);
    if (req.query.branch_id) { p.push(req.query.branch_id); where.push(`u.branch_id=$${p.length}`); }
  }
  if (req.query.role) { p.push(req.query.role); where.push(`u.role=$${p.length}`); }
  const { rows } = await query(`SELECT ${A.USER_SELECT} WHERE ${where.join(' AND ')} ORDER BY u.created_at DESC`, p);
  let users = rows.map(serializeUser);
  if (req.query.status && req.query.status !== 'all') {
    users = users.filter(u => u.status === req.query.status);
  }
  if (req.query.search) {
    const q = String(req.query.search).toLowerCase();
    users = users.filter(u => [u.name, u.email, u.phone, u.id].join(' ').toLowerCase().includes(q));
  }
  res.json(users);
}));

router.get('/:id', wrap(async (req, res) => {
  const u = await tx(c => A.loadManaged(c, req.user, req.params.id));
  res.json(serializeUser(u));
}));

router.post('/', wrap(async (req, res) => {
  const b = req.body;
  const input = {
    name: v.str(b.name, 'Name', { max: 100 }),
    email: v.email(b.email),
    phone: v.str(b.phone, 'Phone', { max: 30, required: false }),
    role: b.role,
    branch_id: b.branch_id,
    mode: b.mode || b.setup_mode,
    vehicle: v.str(b.vehicle, 'Vehicle', { max: 60, required: false }),
    vehicle_type: v.str(b.vehicle_type, 'Vehicle type', { max: 30, required: false }),
    vehicle_label: v.str(b.vehicle_label, 'Vehicle label', { max: 60, required: false }),
    plate: v.str(b.plate, 'Plate', { max: 30, required: false }),
    capacity: v.num(b.capacity ?? b.capacity_kg, 'Capacity', { min: 1, max: 100000, int: true, required: false }),
    licence_number: v.str(b.licence_number, 'Licence number', { max: 40, required: false })
  };
  const out = await tx(c => A.createAccount(c, req.user, input));
  const user = serializeUser(out.user);
  res.status(201).json({
    user,
    credential: out.credential,
    temp_password: out.credential.type === 'temp_password' ? out.credential.value : null
  });
}));

router.put('/:id', wrap(async (req, res) => {
  const out = await tx(async c => {
    const t = await A.loadManaged(c, req.user, req.params.id);
    const b = req.body;
    await c.query(
      `UPDATE users SET name=COALESCE($2,name), phone=COALESCE($3,phone) WHERE id=$1`,
      [t.id, b.name ? v.str(b.name, 'Name', { max: 100 }) : null, b.phone ? v.str(b.phone, 'Phone', { max: 30 }) : null]);
    if (b.branch_id && b.branch_id !== t.branch_id) {
      if (req.user.role !== 'super_admin') throw forbidden('Only a super admin can move an account between branches.');
      await c.query('UPDATE users SET branch_id=$2 WHERE id=$1', [t.id, b.branch_id]);
    }
    if (t.role === 'driver') {
      await c.query(
        `UPDATE drivers SET vehicle=COALESCE($2,vehicle), capacity=COALESCE($3,capacity), licence_number=COALESCE($4,licence_number) WHERE user_id=$1`,
        [
          t.id,
          v.str(b.vehicle || b.vehicle_label, 'Vehicle', { max: 60, required: false }),
          v.num(b.capacity ?? b.capacity_kg, 'Capacity', { min: 1, max: 100000, int: true, required: false }),
          v.str(b.licence_number, 'Licence number', { max: 40, required: false })
        ]);
    }
    return (await c.query(`SELECT ${A.USER_SELECT} WHERE u.id=$1`, [t.id])).rows[0];
  });
  res.json(serializeUser(out));
}));

router.post('/:id/status', wrap(async (req, res) => {
  const rawStatus = req.body.status === 'suspended' ? 'inactive' : req.body.status;
  const status = v.oneOf(rawStatus, ['active', 'inactive'], 'Status');
  if (req.params.id === req.user.id) throw bad('You cannot deactivate your own account.');
  const out = await tx(async c => {
    const t = await A.loadManaged(c, req.user, req.params.id);
    const { rows: [raw] } = await c.query('SELECT password_hash FROM users WHERE id=$1', [t.id]);
    const next = status === 'active' && !raw.password_hash ? 'invited' : status;
    await c.query('UPDATE users SET status=$2 WHERE id=$1', [t.id, next]);
    if (next === 'inactive' && t.role === 'driver') await c.query('UPDATE drivers SET on_duty=false WHERE user_id=$1', [t.id]);
    return (await c.query(`SELECT ${A.USER_SELECT} WHERE u.id=$1`, [t.id])).rows[0];
  });
  res.json(serializeUser(out));
}));

router.post('/:id/reset-password', wrap(async (req, res) => {
  const mode = req.body.mode === 'temp' ? 'temp' : 'invite';
  const out = await tx(async c => {
    const t = await A.loadManaged(c, req.user, req.params.id);
    const credential = await A.issueCredential(c, t.id, mode);
    const user = (await c.query(`SELECT ${A.USER_SELECT} WHERE u.id=$1`, [t.id])).rows[0];
    return { user: serializeUser(user), credential };
  });
  res.json({
    ...out,
    temp_password: out.credential.type === 'temp_password' ? out.credential.value : null
  });
}));

module.exports = router;
