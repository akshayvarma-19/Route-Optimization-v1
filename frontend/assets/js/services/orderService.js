/* ============================================================================
   orderService — orders: read, create, edit, cancel, status, batch import.

   Driver assignment and route optimisation are NOT done here. submitBatch()
   hands a validated batch to the backend and renders whatever assignment comes
   back.
   ========================================================================== */
window.orderService = (function () {
  "use strict";

  function match(o, f) {
    if (f.branch_id && o.branch_id !== f.branch_id) return false;
    if (f.status && f.status !== "all" && o.status !== f.status) return false;
    if (f.driver_id && o.driver_id !== f.driver_id) return false;
    if (f.search) {
      const q = f.search.toLowerCase();
      const hay = [o.id, o.customer_name, o.delivery_address, o.area, o.pincode, o.driver_id].join(" ").toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }

  const list = (filters) => Api.get("/orders", {
    query: filters,
    mock: () => MockApi.orders().filter(o => match(o, filters || []))
  });

  const get = (id) => Api.get("/orders/" + id, {
    mock: () => {
      const o = MockApi.orders().find(x => x.id === id);
      if (!o) throw new ApiError(404, "Order " + id + " was not found.");
      return o;
    }
  });

  /* Created orders start as pending. The backend assigns them when a batch is
     submitted for optimisation. */
  const create = (payload) => Api.post("/orders", {
    body: payload,
    mock: () => {
      const order = Object.assign({
        id: MockApi.nextOrderId(), status: "pending", driver_id: null, seq: null, eta: null,
        created_at: new Date().toISOString()
      }, payload);
      MockApi.add("orders", order);
      return order;
    }
  });

  const update = (id, patch) => Api.put("/orders/" + id, {
    body: patch,
    mock: () => MockApi.patchOrder(id, patch)
  });

  const cancel = (id, reason) => Api.post("/orders/" + id + "/cancel", {
    body: { reason },
    mock: () => {
      const o = MockApi.orders().find(x => x.id === id);
      if (!o) throw new ApiError(404, "Order " + id + " was not found.");
      if (["delivered", "cancelled"].includes(o.status)) {
        throw new ApiError(409, "A " + UI.STATUS_LABEL[o.status].toLowerCase() + " order cannot be cancelled.");
      }
      return MockApi.patchOrder(id, { status: "cancelled", driver_id: null, seq: null, eta: null, cancel_reason: reason || null });
    }
  });

  /* Used by the driver portal. The allowed transitions live in CONFIG. */
  const updateStatus = (id, status, reason) => Api.post("/orders/" + id + "/status", {
    body: { status, failure_reason: reason },
    mock: () => {
      const o = MockApi.orders().find(x => x.id === id);
      if (!o) throw new ApiError(404, "Order " + id + " was not found.");
      const allowed = CONFIG.DRIVER_TRANSITIONS[o.status] || [];
      if (!allowed.includes(status)) {
        throw new ApiError(409, "An order that is " + UI.STATUS_LABEL[o.status].toLowerCase() +
          " cannot be moved to " + UI.STATUS_LABEL[status].toLowerCase() + ".");
      }
      return MockApi.patchOrder(id, {
        status,
        failure_reason: status === "failed" ? (reason || "Not given") : null,
        completed_at: new Date().toISOString()
      });
    }
  });

  /* Hands a validated batch to the backend for assignment + optimisation. */
  const submitBatch = (rows) => Api.post("/orders/batch", {
    body: { orders: rows },
    mock: () => {
      let next = parseInt(MockApi.nextOrderId().replace(/\D/g, ""), 10);
      const prepared = rows.map(r => Object.assign({
        id: "CHN-" + next++, status: "pending", driver_id: null, seq: null, eta: null,
        created_at: new Date().toISOString()
      }, r));
      return MockApi.dispatchBatch(prepared);
    }
  });

  /* Sends orders that already exist and are still pending to be assigned. */
  const dispatchPending = (ids) => Api.post("/orders/dispatch", {
    body: { order_ids: ids },
    mock: () => MockApi.dispatchExisting(ids)
  });

  const stats = (filters) => Api.get("/orders/stats", {
    query: filters,
    mock: () => {
      const f = filters || {};
      const all = MockApi.orders().filter(o => !f.branch_id || o.branch_id === f.branch_id);
      const by = s => all.filter(o => o.status === s).length;
      return {
        total: all.length,
        delivered: by("delivered"),
        pending: by("pending"),
        active: all.filter(o => ["assigned", "picked_up", "in_transit"].includes(o.status)).length,
        failed: by("failed"),
        cancelled: by("cancelled")
      };
    }
  });

  return { list, get, create, update, cancel, updateStatus, submitBatch, dispatchPending, stats };
})();
