/* ============================================================================
   branchService — the branch list. Super admin only for writes.
   The list is data, not a hardcoded enum, so new branches can be added.
   ========================================================================== */
window.branchService = (function () {
  "use strict";

  const list = (filters) => Api.get("/branches", {
    query: filters,
    mock: () => {
      const f = filters || {};
      return MockApi.branches().filter(b => (f.active === undefined ? true : b.active === f.active));
    }
  });

  const get = (id) => Api.get("/branches/" + id, {
    mock: () => {
      const b = MockApi.branches().find(x => x.id === id);
      if (!b) throw new ApiError(404, "Branch " + id + " was not found.");
      return b;
    }
  });

  const create = (payload) => Api.post("/branches", {
    body: payload,
    mock: () => {
      const code = String(payload.code || payload.name.slice(0, 3)).toUpperCase();
      if (MockApi.branches().some(b => b.code === code)) {
        throw new ApiError(409, "A branch with code " + code + " already exists.");
      }
      return MockApi.add("branches", {
        id: MockApi.newBranchId(code), name: payload.name, code, active: true,
        created_at: new Date().toISOString(), created_by: (Session.get() || {}).user_id
      });
    }
  });

  const update = (id, patch) => Api.put("/branches/" + id, {
    body: patch,
    mock: () => MockApi.patchBranch(id, patch)
  });

  const setActive = (id, active) => Api.post("/branches/" + id + "/active", {
    body: { active },
    mock: () => {
      if (!active) {
        const admins = MockApi.users().filter(u => u.branch_id === id && u.role === "branch_admin" && u.status === "active");
        if (admins.length) {
          throw new ApiError(409, "Deactivate or move the " + admins.length +
            " branch admin account(s) on this branch first.");
        }
      }
      return MockApi.patchBranch(id, { active });
    }
  });

  /* counts used on the super admin overview */
  const summary = () => Api.get("/branches/summary", {
    mock: () => MockApi.branches().map(b => {
      const drivers = MockApi.drivers().filter(d => d.branch_id === b.id);
      const orders = MockApi.orders().filter(o => o.branch_id === b.id);
      return {
        id: b.id, name: b.name, code: b.code, active: b.active,
        admins: MockApi.users().filter(u => u.role === "branch_admin" && u.branch_id === b.id).length,
        drivers: drivers.length,
        drivers_on_duty: drivers.filter(d => d.availability === "delivering").length,
        licences_pending: drivers.filter(d => d.licence && d.licence.status !== "verified").length,
        orders: orders.length,
        pending_orders: orders.filter(o => o.status === "pending").length,
        delivered: orders.filter(o => o.status === "delivered").length
      };
    })
  });

  return { list, get, create, update, setActive, summary };
})();
