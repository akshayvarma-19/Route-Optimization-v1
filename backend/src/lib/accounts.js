const { bad, forbidden, notFound } = require('./errors');
const pw = require('./password');

const USER_SELECT = `
  u.id, u.email, u.name, u.phone, u.role, u.branch_id, u.status, u.must_change_password,
  u.last_login, u.created_at,
  d.vehicle, d.vehicle_type, d.vehicle_label, d.plate, d.capacity, d.speed_kmph, d.on_duty,
  d.licence_number, d.licence_status, d.licence_document, d.licence_reviewed_by, d.licence_reviewed_at, d.licence_note,
  (SELECT COUNT(*) FROM orders o WHERE o.driver_id = u.id AND o.status IN ('assigned','picked_up','in_transit'))::int AS active_deliveries,
  (SELECT COUNT(*) FROM orders o WHERE o.driver_id = u.id AND o.status = 'delivered')::int AS completed_deliveries,
  (SELECT r.id FROM routes r WHERE r.driver_id = u.id AND r.active ORDER BY r.created_at DESC LIMIT 1) AS route_id,
  p.lat AS last_lat, p.lng AS last_lng, p.source AS last_source, p.recorded_at AS last_recorded_at
  FROM users u
  LEFT JOIN drivers d ON d.user_id = u.id
  LEFT JOIN LATERAL (SELECT lat, lng, source, recorded_at FROM positions WHERE driver_id = u.id ORDER BY recorded_at DESC LIMIT 1) p ON true`;

/** Who may administer whom. Mirrors the README permission table. */
function canManage(actor, target) {
  if (target.role === 'super_admin') return false;
  if (actor.role === 'super_admin') return true;
  if (actor.role === 'branch_admin') return target.role === 'driver' && target.branch_id === actor.branch_id;
  return false;
}

async function loadManaged(client, actor, id) {
  const { rows: [t] } = await client.query(`SELECT ${USER_SELECT} WHERE u.id=$1`, [id]);
  if (!t) throw notFound('Account not found.');
  if (!canManage(actor, t)) throw forbidden();
  return t;
}

/** Issue either a temp password (shown once) or a setup invitation token. */
async function issueCredential(client, userId, mode) {
  if (mode === 'temp') {
    const value = pw.tempPassword();
    await client.query(
      `UPDATE users SET password_hash=$2, must_change_password=true, invite_token_hash=NULL, invite_expires_at=NULL,
         status = CASE WHEN status='inactive' THEN 'inactive' ELSE 'active' END WHERE id=$1`, [userId, await pw.hash(value)]);
    return { type: 'temp_password', value, note: 'Shown once. It is not stored and cannot be retrieved.' };
  }
  const token = pw.newToken();
  const expires = new Date(Date.now() + 72 * 3600e3);
  await client.query(
    `UPDATE users SET password_hash=NULL, must_change_password=true, invite_token_hash=$2, invite_expires_at=$3,
       status = CASE WHEN status='inactive' THEN 'inactive' ELSE 'invited' END WHERE id=$1`, [userId, pw.sha256(token), expires]);
  return { type: 'invitation', token, expires_at: expires.toISOString(), note: 'Single use. Deliver it to the person directly.' };
}

async function createAccount(client, actor, input) {
  const role = input.role || 'driver';
  if (actor.role === 'super_admin') {
    if (!['branch_admin', 'driver'].includes(role)) throw bad('Role must be branch_admin or driver.');
  } else if (actor.role === 'branch_admin') {
    if (role !== 'driver') throw forbidden('Branch admins can only create drivers.');
  } else throw forbidden();

  const branchId = actor.role === 'branch_admin' ? actor.branch_id : input.branch_id;
  if (!branchId) throw bad('Branch is required.');
  const { rows: [br] } = await client.query('SELECT id, active FROM branches WHERE id=$1', [branchId]);
  if (!br) throw bad('Unknown branch.');
  if (!br.active) throw bad('That branch is inactive.');

  const mode = (input.mode || input.setup_mode) === 'temp' ? 'temp' : 'invite';
  const { rows: [u] } = await client.query(
    `INSERT INTO users(email,name,phone,role,branch_id,status,created_by) VALUES ($1,$2,$3,$4,$5,'invited',$6) RETURNING id`,
    [input.email, input.name, input.phone, role, branchId, actor.id]);
  if (role === 'driver') {
    const cap = input.capacity || input.capacity_kg || 100;
    const label = input.vehicle_label || input.vehicle || null;
    await client.query(
      `INSERT INTO drivers(user_id,vehicle,vehicle_type,vehicle_label,plate,capacity,licence_number)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [u.id, label, input.vehicle_type || null, label, input.plate || null, cap, input.licence_number || null]);
  }
  const credential = await issueCredential(client, u.id, mode);
  const { rows: [user] } = await client.query(`SELECT ${USER_SELECT} WHERE u.id=$1`, [u.id]);
  return { user, credential };
}

module.exports = { USER_SELECT, canManage, loadManaged, issueCredential, createAccount };
