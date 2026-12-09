const router = require('express').Router();
const { query, tx } = require('../db');
const v = require('../lib/validate');
const { bad, forbidden, notFound, wrap } = require('../lib/errors');
const { authenticate, requireRole, branchScope } = require('../middleware/auth');
const A = require('../lib/accounts');
const { serializeDriver, serializeUser } = require('../lib/serializers');

router.use(authenticate());

const eligibility = d => {
  if (d.status !== 'active') return 'Account is not active yet.';
  if (d.licence_status !== 'verified') return `Licence is ${String(d.licence_status || 'missing').replace(/_/g, ' ')}.`;
  return null;
};

async function getDriver(id, actor) {
  const { rows: [d] } = await query(`SELECT ${A.USER_SELECT} WHERE u.id=$1 AND u.role='driver'`, [id]);
  if (!d) throw notFound('Driver not found.');
  if (actor.role === 'driver' && actor.id !== d.id) throw forbidden();
  if (actor.role === 'branch_admin' && actor.branch_id !== d.branch_id) throw forbidden();
  return d;
}

router.get('/', requireRole('super_admin', 'branch_admin'), wrap(async (req, res) => {
  const branch = branchScope(req, { optional: true });
  const { rows } = await query(
    `SELECT ${A.USER_SELECT} WHERE u.role='driver' AND ($1::text IS NULL OR u.branch_id=$1) ORDER BY u.name`, [branch]);
  let list = rows.map(d => ({ ...serializeDriver(d), eligible: !eligibility(d) }));
  if (req.query.availability && req.query.availability !== 'all') {
    list = list.filter(d => d.availability === req.query.availability);
  }
  if (req.query.licence && req.query.licence !== 'all') {
    list = list.filter(d => d.licence && d.licence.status === req.query.licence);
  }
  if (req.query.search) {
    const q = String(req.query.search).toLowerCase();
    list = list.filter(d => [d.name, d.id, d.phone, d.email, d.vehicle && d.vehicle.plate].join(' ').toLowerCase().includes(q));
  }
  res.json(list);
}));

router.get('/:id', wrap(async (req, res) => {
  const d = await getDriver(req.params.id, req.user);
  res.json({ ...serializeDriver(d), eligible: !eligibility(d), ineligible_reason: eligibility(d) });
}));

router.post('/', requireRole('super_admin', 'branch_admin'), wrap(async (req, res) => {
  const b = req.body;
  const out = await tx(c => A.createAccount(c, req.user, {
    name: v.str(b.name, 'Name', { max: 100 }),
    email: v.email(b.email),
    phone: v.str(b.phone, 'Phone', { max: 30, required: false }),
    role: 'driver',
    branch_id: b.branch_id,
    mode: b.mode || b.setup_mode,
    vehicle: v.str(b.vehicle || b.vehicle_label, 'Vehicle', { max: 60, required: false }),
    vehicle_type: v.str(b.vehicle_type, 'Vehicle type', { max: 30, required: false }),
    vehicle_label: v.str(b.vehicle_label, 'Vehicle label', { max: 60, required: false }),
    plate: v.str(b.plate, 'Registration', { max: 30, required: false }),
    capacity: v.num(b.capacity ?? b.capacity_kg, 'Capacity', { min: 1, max: 100000, int: true, required: false }),
    licence_number: v.str(b.licence_number, 'Licence number', { max: 40, required: false })
  }));
  res.status(201).json({
    driver: serializeDriver(out.user),
    user: serializeUser(out.user),
    credential: out.credential,
    temp_password: out.credential.type === 'temp_password' ? out.credential.value : null
  });
}));

router.put('/:id', wrap(async (req, res) => {
  const d = await getDriver(req.params.id, req.user);
  const b = req.body;
  const veh = b.vehicle && typeof b.vehicle === 'object' ? b.vehicle : {};
  const lic = b.licence && typeof b.licence === 'object' ? b.licence : {};
  if (req.user.role === 'driver') {
    await query('UPDATE users SET phone=COALESCE($2,phone) WHERE id=$1', [d.id, v.str(b.phone, 'Phone', { max: 30, required: false })]);
  } else {
    await query(
      `UPDATE users SET name=COALESCE($2,name), phone=COALESCE($3,phone) WHERE id=$1`,
      [d.id, b.name ? v.str(b.name, 'Name', { max: 100 }) : null, v.str(b.phone, 'Phone', { max: 30, required: false })]);
    await query(
      `UPDATE drivers SET
         vehicle=COALESCE($2,vehicle),
         vehicle_type=COALESCE($3,vehicle_type),
         vehicle_label=COALESCE($4,vehicle_label),
         plate=COALESCE($5,plate),
         capacity=COALESCE($6,capacity),
         speed_kmph=COALESCE($7,speed_kmph),
         licence_number=COALESCE($8,licence_number)
       WHERE user_id=$1`,
      [
        d.id,
        v.str(veh.label || (typeof b.vehicle === 'string' ? b.vehicle : null), 'Vehicle', { max: 60, required: false }),
        v.str(veh.type || b.vehicle_type, 'Vehicle type', { max: 30, required: false }),
        v.str(veh.label || b.vehicle_label, 'Vehicle label', { max: 60, required: false }),
        v.str(veh.plate || b.plate, 'Plate', { max: 30, required: false }),
        v.num(veh.capacity_kg ?? b.capacity ?? b.capacity_kg, 'Capacity', { min: 1, max: 100000, int: true, required: false }),
        v.num(veh.speed_kmph, 'Speed', { min: 1, max: 200, int: true, required: false }),
        v.str(lic.number || b.licence_number, 'Licence number', { max: 40, required: false })
      ]);
  }
  const updated = await getDriver(d.id, req.user);
  res.json(serializeDriver(updated));
}));

router.post('/:id/availability', wrap(async (req, res) => {
  const d = await getDriver(req.params.id, req.user);
  const onDuty = req.body.availability !== undefined
    ? req.body.availability !== 'offline'
    : !!req.body.on_duty;
  if (onDuty) {
    const why = eligibility(d);
    if (why) throw bad(`This driver cannot go on duty. ${why}`, 'not_eligible');
  } else if (Number(d.active_deliveries || 0) > 0) {
    throw bad(`You still have ${d.active_deliveries} active deliveries. Finish or hand them back before going offline.`, 'active_deliveries');
  }
  await query('UPDATE drivers SET on_duty=$2 WHERE user_id=$1', [d.id, onDuty]);
  res.json(serializeDriver(await getDriver(d.id, req.user)));
}));

router.post('/:id/licence-review', requireRole('super_admin', 'branch_admin'), wrap(async (req, res) => {
  const d = await getDriver(req.params.id, req.user);
  const decision = v.oneOf(req.body.decision, ['verified', 'rejected', 'resubmission_required'], 'Decision');
  const note = v.str(req.body.note, 'Note', { max: 500, required: false });
  await query(
    `UPDATE drivers SET licence_status=$2, licence_reviewed_by=$3, licence_reviewed_at=now(), licence_note=$4,
       on_duty = CASE WHEN $2='verified' THEN on_duty ELSE false END WHERE user_id=$1`,
    [d.id, decision, req.user.id, note]);
  res.json(serializeDriver(await getDriver(d.id, req.user)));
}));

module.exports = router;
