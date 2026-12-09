/**
 * Assignment + sequencing.
 *
 * Uses the Python OR-Tools CVRP + ML travel-time bridge (`optimization_engine/api_bridge.py`)
 * when OPT_ENABLED=true and orders have coordinates, falling back cleanly to the built-in
 * nearest-neighbour heuristic otherwise.
 */
const path = require('path');
const { spawnSync } = require('child_process');
const cfg = require('../config');
const { haversineKm } = require('./geo');

function planHeuristic({ depot, orders, drivers }) {
  const routable = orders.filter(o => o.lat != null && o.lng != null);
  const noCoords = orders.filter(o => o.lat == null || o.lng == null);
  const left = new Map(routable.map(o => [o.id, o]));
  const state = drivers.map(d => ({ id: d.id, room: d.room, speed: d.speed_kmph || 24, at: depot, picks: [], distKm: 0, mins: 0 }));
  let progressed = true;
  while (left.size && progressed) {
    progressed = false;
    for (const s of state) {
      let best = null, bestD = Infinity;
      for (const o of left.values()) {
        if (o.load > s.room) continue;
        const dist = haversineKm(s.at, o);
        if (dist < bestD) { best = o; bestD = dist; }
      }
      if (best) {
        s.distKm += bestD;
        const legMins = (bestD / Math.max(s.speed, 1)) * 60 + 6;
        s.mins += legMins;
        const t = 9 * 60 + Math.round(s.mins);
        const eta = String(Math.floor(t / 60) % 24).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');
        s.picks.push({ order_id: best.id, seq: s.picks.length + 1, eta, load: best.load });
        s.room -= best.load;
        s.at = best;
        left.delete(best.id);
        progressed = true;
      }
    }
  }
  const assignments = {};
  const routes = {};
  for (const s of state) {
    if (!s.picks.length) continue;
    assignments[s.id] = s.picks.map(p => p.order_id);
    const t = 9 * 60 + Math.round(s.mins + 15);
    routes[s.id] = {
      distance_km: Number(s.distKm.toFixed(2)),
      duration_hours: Number((s.mins / 60).toFixed(2)),
      load_kg: s.picks.reduce((acc, p) => acc + p.load, 0),
      eta_depot: String(Math.floor(t / 60) % 24).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'),
      stops: s.picks
    };
  }
  return {
    assignments,
    unassigned: [...left.values(), ...noCoords].map(o => o.id),
    routes,
    engine: 'heuristic'
  };
}

function planWithOptimizer({ depot, orders, drivers }) {
  if (!cfg.OPT_ENABLED) return null;
  const bridgePath = path.join(cfg.REPO_ROOT, 'optimization_engine', 'api_bridge.py');
  try {
    const proc = spawnSync(cfg.OPT_PYTHON_BIN, [bridgePath], {
      input: JSON.stringify({
        depot,
        orders,
        drivers,
        time_limit_seconds: cfg.OPT_TIME_LIMIT_SEC,
        average_speed_kmph: cfg.OPT_AVERAGE_SPEED_KMPH
      }),
      encoding: 'utf8',
      timeout: Math.max(10000, (cfg.OPT_TIME_LIMIT_SEC + 10) * 1000)
    });
    if (proc.status === 0 && proc.stdout) {
      const parsed = JSON.parse(proc.stdout);
      if (parsed && parsed.assignments && Object.keys(parsed.assignments).length) {
        return parsed;
      }
    }
  } catch (e) {
    console.warn('[dispatch] optimizer bridge fallback:', e.message);
  }
  return null;
}

function plan(input) {
  return planWithOptimizer(input) || planHeuristic(input);
}

async function dispatchBranch(client, branchId, actorId, orderIds = null) {
  const { rows: [branch] } = await client.query('SELECT * FROM branches WHERE id=$1', [branchId]);
  if (!branch) return { assigned: 0, assignments: [], unassigned: [], reason: 'Branch not found.' };
  if (branch.depot_lat == null || branch.depot_lng == null) {
    return { assigned: 0, assignments: [], unassigned: [], reason: 'Branch has no depot coordinates.' };
  }

  const ordersQuery = orderIds && orderIds.length
    ? [`SELECT id, lat, lng, load FROM orders WHERE branch_id=$1 AND status='pending' AND id = ANY($2) ORDER BY created_at FOR UPDATE`, [branchId, orderIds]]
    : [`SELECT id, lat, lng, load FROM orders WHERE branch_id=$1 AND status='pending' ORDER BY created_at FOR UPDATE`, [branchId]];
  const { rows: orders } = await client.query(...ordersQuery);
  if (!orders.length) return { assigned: 0, assignments: [], unassigned: [], reason: 'No pending orders.' };

  const { rows: drivers } = await client.query(
    `SELECT u.id, d.speed_kmph, d.capacity - COALESCE((
        SELECT SUM(o.load) FROM orders o
        WHERE o.driver_id = u.id AND o.status IN ('assigned','picked_up','in_transit')),0) AS room
     FROM users u JOIN drivers d ON d.user_id=u.id
     WHERE u.branch_id=$1 AND u.status='active' AND d.licence_status='verified' AND d.on_duty`, [branchId]);
  const usable = drivers.map(d => ({ id: d.id, room: Number(d.room), speed_kmph: Number(d.speed_kmph || 24) })).filter(d => d.room > 0);
  if (!usable.length) {
    return { assigned: 0, assignments: [], unassigned: orders.map(o => o.id), reason: 'No eligible drivers on duty with spare capacity.' };
  }

  const planned = plan({ depot: { lat: branch.depot_lat, lng: branch.depot_lng }, orders, drivers: usable });
  let assigned = 0;
  const assignmentRows = [];

  for (const [driverId, ids] of Object.entries(planned.assignments)) {
    const rMeta = (planned.routes && planned.routes[driverId]) || {};
    let { rows: [route] } = await client.query(
      `SELECT id FROM routes WHERE driver_id=$1 AND active ORDER BY created_at DESC LIMIT 1`, [driverId]);
    if (!route) {
      const { rows: [{ n }] } = await client.query(`SELECT nextval('route_seq') n`);
      ({ rows: [route] } = await client.query(
        `INSERT INTO routes(id,branch_id,driver_id,distance_km,duration_hours,load_kg,eta_depot,optimised_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        ['RT-' + String(n).padStart(4, '0'), branchId, driverId, rMeta.distance_km || 0, rMeta.duration_hours || 0, rMeta.load_kg || 0, rMeta.eta_depot || null, planned.engine || 'ortools']));
    } else {
      await client.query(
        `UPDATE routes SET distance_km=$2, duration_hours=$3, load_kg=$4, eta_depot=$5, optimised_by=$6 WHERE id=$1`,
        [route.id, rMeta.distance_km || 0, rMeta.duration_hours || 0, rMeta.load_kg || 0, rMeta.eta_depot || null, planned.engine || 'ortools']);
    }

    const { rows: [{ m }] } = await client.query(`SELECT COALESCE(MAX(sequence),0) m FROM orders WHERE route_id=$1`, [route.id]);
    let seq = m;
    const stopByOrder = Object.fromEntries((rMeta.stops || []).map(s => [s.order_id, s]));

    for (const id of ids) {
      const sInfo = stopByOrder[id] || {};
      const nextSeq = ++seq;
      const eta = sInfo.eta || null;
      await client.query(
        `UPDATE orders SET status='assigned', driver_id=$2, route_id=$3, sequence=$4, eta=$5, updated_at=now() WHERE id=$1`,
        [id, driverId, route.id, nextSeq, eta]);
      await client.query(
        `INSERT INTO order_events(order_id,from_status,to_status,actor_id,note) VALUES ($1,'pending','assigned',$2,$3)`,
        [id, actorId, planned.engine || 'auto-dispatch']);
      assignmentRows.push({ order_id: id, driver_id: driverId, seq: nextSeq, eta: eta || '—' });
      assigned++;
    }
  }
  return {
    assigned,
    assignments: assignmentRows,
    unassigned: planned.unassigned || [],
    note: `Assigned by ${planned.engine || 'optimizer'}.`
  };
}

module.exports = { dispatchBranch, plan };
