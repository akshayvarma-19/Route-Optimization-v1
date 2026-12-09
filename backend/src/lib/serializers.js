const VEHICLE_LABELS = {
  bike: 'Two-wheeler',
  auto: 'Three-wheeler',
  van: 'Van (tempo)',
  truck: 'Mini truck'
};

function mapUserStatus(u) {
  if (u.status === 'inactive') return 'suspended';
  if (u.status === 'active' && u.must_change_password) return 'pending_setup';
  return u.status || 'invited';
}

function serializeUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    phone: u.phone || null,
    role: u.role,
    branch_id: u.branch_id || null,
    driver_id: u.role === 'driver' ? u.id : null,
    status: mapUserStatus(u),
    must_change_password: Boolean(u.must_change_password),
    last_login: u.last_login || null,
    created_at: u.created_at || null
  };
}

function serializeBranch(b) {
  if (!b) return null;
  const code = b.code || String(b.id || '').replace(/^BR-/, '') || String(b.name || '').slice(0, 3).toUpperCase();
  const hasDepot = b.depot_lat != null && b.depot_lng != null;
  return {
    id: b.id,
    name: b.name,
    code,
    city: b.city || null,
    active: Boolean(b.active),
    created_at: b.created_at || null,
    depot: (hasDepot || b.depot_name || b.depot_address)
      ? {
          name: b.depot_name || (b.name + ' Hub'),
          address: b.depot_address || b.city || '',
          lat: b.depot_lat != null ? Number(b.depot_lat) : null,
          lng: b.depot_lng != null ? Number(b.depot_lng) : null
        }
      : null
  };
}

function formatClock(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function serializeDriver(d) {
  if (!d) return null;
  const activeCount = Number(d.active_deliveries || 0);
  const completedCount = Number(d.completed_deliveries || 0);
  const completedAll = Number(d.completed_all_time || completedCount || 0);
  const availability = !d.on_duty ? 'offline' : (activeCount > 0 ? 'delivering' : 'available');
  const licStatus = d.licence_status === 'pending' ? 'pending_verification' : (d.licence_status || 'pending_verification');
  const vType = d.vehicle_type || 'van';
  const vLabel = d.vehicle_label || d.vehicle || VEHICLE_LABELS[vType] || 'Vehicle';

  return {
    id: d.id,
    name: d.name,
    phone: d.phone || null,
    email: d.email,
    branch_id: d.branch_id,
    availability,
    account_status: mapUserStatus(d),
    vehicle: {
      type: vType,
      label: vLabel,
      plate: d.plate || d.vehicle || '—',
      capacity_kg: Number(d.capacity || 100),
      speed_kmph: Number(d.speed_kmph || 20)
    },
    licence: {
      number: d.licence_number || null,
      status: licStatus,
      document: d.licence_document || null,
      reviewed_by: d.licence_reviewed_by || null,
      reviewed_at: d.licence_reviewed_at || null,
      note: d.licence_note || null
    },
    active_deliveries: activeCount,
    completed_deliveries: completedCount,
    completed_all_time: completedAll,
    route_id: d.route_id || null,
    last_location: d.last_lat != null && d.last_lng != null
      ? {
          lat: Number(d.last_lat),
          lng: Number(d.last_lng),
          at: formatClock(d.last_recorded_at),
          source: d.last_source || 'gps'
        }
      : null,
    created_at: d.created_at || null
  };
}

function serializeOrder(o) {
  if (!o) return null;
  return {
    id: o.id,
    branch_id: o.branch_id,
    customer_name: o.customer_name,
    customer_phone: o.phone || null,
    pickup_address: o.pickup_address || null,
    delivery_address: o.address,
    area: o.area || null,
    pincode: o.pincode ? (Number.isFinite(Number(o.pincode)) ? Number(o.pincode) : o.pincode) : null,
    lat: o.lat != null ? Number(o.lat) : null,
    lng: o.lng != null ? Number(o.lng) : null,
    weight_kg: Number(o.load || 1),
    priority: o.priority || 'standard',
    time_window: o.time_window || 'any',
    window_start: o.window_start || null,
    window_end: o.window_end || null,
    notes: o.notes || null,
    status: o.status,
    driver_id: o.driver_id || null,
    driver_name: o.driver_name || null,
    route_id: o.route_id || null,
    seq: o.sequence != null ? Number(o.sequence) : null,
    eta: o.eta || null,
    failure_reason: o.failure_reason || null,
    cancel_reason: o.cancel_reason || null,
    created_at: o.created_at || null,
    updated_at: o.updated_at || null
  };
}

function serializeRoute(r, stops = []) {
  if (!r) return null;
  return {
    route_id: r.id,
    branch_id: r.branch_id,
    driver_id: r.driver_id,
    driver_name: r.driver_name || null,
    date: r.route_date ? String(r.route_date).slice(0, 10) : new Date().toISOString().slice(0, 10),
    distance_km: Number(r.distance_km || 0),
    duration_hours: Number(r.duration_hours || 0),
    load_kg: Number(r.load_kg || 0),
    start_time: r.start_time || '09:00',
    eta_depot: r.eta_depot || '—',
    optimised_by: r.optimised_by || 'ortools',
    geometry: r.geometry || null,
    stops: stops.map(s => ({
      order_id: s.id,
      seq: s.sequence != null ? Number(s.sequence) : null,
      eta: s.eta || null,
      status: s.status,
      lat: s.lat != null ? Number(s.lat) : null,
      lng: s.lng != null ? Number(s.lng) : null,
      area: s.area || s.customer_name || s.id
    }))
  };
}

module.exports = {
  mapUserStatus,
  serializeUser,
  serializeBranch,
  serializeDriver,
  serializeOrder,
  serializeRoute,
  formatClock
};
