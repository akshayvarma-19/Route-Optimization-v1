/* ============================================================================
   driverService — the driver roster and a driver's own profile.
   ========================================================================== */
window.driverService = (function () {
  "use strict";

  const list = (filters) => Api.get("/drivers", {
    query: filters,
    mock: () => {
      const f = filters || {};
      return MockApi.drivers().filter(d => {
        if (f.branch_id && d.branch_id !== f.branch_id) return false;
        if (f.availability && f.availability !== "all" && d.availability !== f.availability) return false;
        if (f.licence && f.licence !== "all" && (!d.licence || d.licence.status !== f.licence)) return false;
        if (f.search) {
          const q = f.search.toLowerCase();
          if (![d.name, d.id, d.phone, d.vehicle.plate].join(" ").toLowerCase().includes(q)) return false;
        }
        return true;
      });
    }
  });

  const get = (id) => Api.get("/drivers/" + id, {
    mock: () => {
      const d = MockApi.drivers().find(x => x.id === id);
      if (!d) throw new ApiError(404, "Driver " + id + " was not found.");
      return d;
    }
  });

  /* Driver accounts are created through accountService.createDriver, which
     makes the login account and the driver record together. There is no other
     way to create a driver. */

  const update = (id, patch) => Api.put("/drivers/" + id, {
    body: patch,
    mock: () => MockApi.patchDriver(id, patch)
  });

  /* A driver may set this from their own profile; an admin may set it for anyone. */
  const setAvailability = (id, availability) => Api.post("/drivers/" + id + "/availability", {
    body: { availability },
    mock: () => {
      const d = MockApi.drivers().find(x => x.id === id);
      if (!d) throw new ApiError(404, "Driver " + id + " was not found.");
      if (availability !== "offline") {
        const check = accountService.eligible(d);
        if (!check.ok) throw new ApiError(409, "This driver cannot go on duty. " + check.reason);
      }
      if (availability === "offline" && d.active_deliveries > 0) {
        throw new ApiError(409, "You still have " + d.active_deliveries +
          " active deliveries. Finish or hand them back before going offline.");
      }
      return MockApi.patchDriver(id, { availability });
    }
  });

  return { list, get, update, setAvailability };
})();
