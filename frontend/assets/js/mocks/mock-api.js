/* ============================================================================
   mock-api.js — MOCK. A stand-in for the backend, kept entirely separate from
   the service layer so it can be deleted in one go.

   It reads the baked fixture in mock-data.js and layers anything changed in
   this browser on top (localStorage), so an order marked delivered in the
   driver portal shows up in the branch admin portal.

   What it deliberately does NOT do:
     · optimise anything — importing a batch appends stops and says so
     · verify a licence — a decision is only ever recorded as a manual review
     · store a password — only the digest from core/password.js is kept
     · store an uploaded document — only its metadata is kept (see note below)
   ========================================================================== */
window.MockApi = (function () {
  "use strict";
  const KEY = "routeflow.mock.overlay";
  const EMPTY = { orders: {}, drivers: {}, users: {}, branches: {},
                  added_orders: [], added_drivers: [], added_users: [], added_branches: [] };

  function overlay() {
    try { return Object.assign({}, EMPTY, JSON.parse(localStorage.getItem(KEY) || "{}")); }
    catch (e) { return Object.assign({}, EMPTY); }
  }
  function save(o) { try { localStorage.setItem(KEY, JSON.stringify(o)); } catch (e) {} }
  function reset() { try { localStorage.removeItem(KEY); } catch (e) {} }

  const merge = (base, patches, added) =>
    base.concat(added || []).map(x => Object.assign({}, x, (patches || {})[x.id] || {}));

  /* ------------------------------------------------------------ records -- */
  function branches() {
    const ov = overlay();
    return merge(MockData.branches, ov.branches, ov.added_branches);
  }
  function users() {
    const ov = overlay();
    return merge(MockData.users, ov.users, ov.added_users);
  }
  function orders() {
    const ov = overlay();
    return merge(MockData.orders, ov.orders, ov.added_orders);
  }
  function drivers() {
    const ov = overlay();
    const list = merge(MockData.drivers, ov.drivers, ov.added_drivers);
    const all = orders();
    return list.map(d => Object.assign({}, d, {
      active_deliveries: all.filter(o => o.driver_id === d.id && ["assigned", "picked_up", "in_transit"].includes(o.status)).length,
      completed_deliveries: all.filter(o => o.driver_id === d.id && o.status === "delivered").length
    }));
  }
  function routes() {
    const all = orders();
    return MockData.routes.map(r => Object.assign({}, r, {
      stops: r.stops.map(s => {
        const o = all.find(x => x.id === s.order_id) || {};
        return Object.assign({}, s, { status: o.status || s.status, eta: o.eta || s.eta });
      }).concat(all.filter(o => o.driver_id === r.driver_id && !r.stops.some(s => s.order_id === o.id))
        .map(o => ({ order_id: o.id, seq: o.seq, eta: o.eta, status: o.status,
                     lat: o.lat, lng: o.lng, area: o.area, appended: true })))
    }));
  }

  /* ------------------------------------------------------------- writes -- */
  function patch(kind, id, data) {
    const ov = overlay();
    ov[kind][id] = Object.assign({}, ov[kind][id], data);
    save(ov);
    return ({ orders, drivers, users, branches })[kind]().find(x => x.id === id);
  }
  function add(kind, record) {
    const ov = overlay();
    ov["added_" + kind] = (ov["added_" + kind] || []).concat([record]);
    save(ov);
    return record;
  }
  const patchOrder  = (id, d) => patch("orders", id, d);
  const patchDriver = (id, d) => patch("drivers", id, d);
  const patchUser   = (id, d) => patch("users", id, d);
  const patchBranch = (id, d) => patch("branches", id, d);

  function nextId(prefix, list, pad) {
    const nums = list.map(x => parseInt(String(x.id).replace(/\D/g, ""), 10) || 0);
    return prefix + String(Math.max.apply(null, nums.concat([0])) + 1).padStart(pad || 2, "0");
  }
  const nextOrderId = () => {
    const nums = orders().map(o => parseInt(String(o.id).replace(/\D/g, ""), 10) || 0);
    return "CHN-" + (Math.max.apply(null, nums.concat([100])) + 1);
  };
  const newUserId   = () => nextId("USR-", users(), 3);
  const newDriverId = () => nextId("DRV-", drivers(), 2);
  const newBranchId = (code) => "BR-" + String(code || "NEW").toUpperCase().slice(0, 3);

  function findUserByEmail(email) {
    const e = String(email || "").trim().toLowerCase();
    return users().find(u => String(u.email).toLowerCase() === e) || null;
  }

  /* ------------------------------------------------------------ batches -- */
  /* Stand-in for the backend's assignment step: round-robin onto drivers who
     are on duty in that branch, appended to the end of the run. Not an
     optimiser — the real one returns a resequenced route. */
  function assign(branchId, records, isNew) {
    const onDuty = drivers().filter(d =>
      d.branch_id === branchId && d.availability !== "offline" &&
      d.account_status === "active" && d.licence && d.licence.status === "verified");
    if (!onDuty.length) {
      throw new ApiError(409, "No cleared driver is on duty in this branch, so the batch cannot be assigned.");
    }
    const assignments = records.map((rec, i) => {
      const d = onDuty[i % onDuty.length];
      const mine = orders().filter(x => x.driver_id === d.id);
      const lastEta = mine.map(x => x.eta).filter(Boolean).sort().pop() || "09:00";
      const [h, m] = lastEta.split(":").map(Number);
      const t = h * 60 + m + 22 + i * 4;
      const eta = String(Math.floor(t / 60) % 24).padStart(2, "0") + ":" + String(t % 60).padStart(2, "0");
      const fields = { driver_id: d.id, seq: mine.length + 1, eta, status: "assigned" };
      if (isNew) add("orders", Object.assign({}, rec, fields));
      else patchOrder(rec, fields);
      return { order_id: isNew ? rec.id : rec, driver_id: d.id, seq: fields.seq, eta };
    });
    return { accepted: assignments.length, assignments,
      note: "MOCK dispatch — appended to the end of each on-duty driver's run. The backend optimiser will resequence them." };
  }
  const dispatchBatch    = (newOrders) => assign(newOrders[0] && newOrders[0].branch_id, newOrders, true);
  const dispatchExisting = (ids) => {
    const all = orders();
    const first = all.find(o => o.id === ids[0]);
    return assign(first && first.branch_id, ids, false);
  };

  /* ------------------------------------------------------------ account -- */
  /* An uploaded licence document is NOT written to localStorage. Only its
     metadata is kept; the bytes stay in memory for this tab and are dropped on
     reload. The real upload goes to private storage behind signed URLs. */
  const docCache = new Map();
  function holdDocument(driverId, file) {
    if (file) docCache.set(driverId, file);
    return file ? { name: file.name, type: file.type, size_kb: Math.round(file.size / 1024),
                    uploaded_at: new Date().toISOString(), stored: false } : null;
  }
  const heldDocument = (driverId) => docCache.get(driverId) || null;

  return {
    branches, users, orders, drivers, routes,
    patchOrder, patchDriver, patchUser, patchBranch, add,
    nextOrderId, newUserId, newDriverId, newBranchId, findUserByEmail,
    dispatchBatch, dispatchExisting, holdDocument, heldDocument,
    reset, overlay
  };
})();
