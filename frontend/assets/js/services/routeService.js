/* ============================================================================
   routeService — reads the optimised routes the backend produced.

   Read-only on purpose. The sequence is the backend's output; neither portal
   may reorder it, and nothing here recalculates it.
   ========================================================================== */
window.routeService = (function () {
  "use strict";

  const list = () => Api.get("/routes", { mock: () => MockApi.routes() });

  const forDriver = (driverId) => Api.get("/routes", {
    query: { driver_id: driverId },
    mock: () => {
      const r = MockApi.routes().find(x => x.driver_id === driverId);
      if (!r) return null;                 /* a driver with no run today is a normal state */
      return r;
    }
  });

  const get = (routeId) => Api.get("/routes/" + routeId, {
    mock: () => {
      const r = MockApi.routes().find(x => x.route_id === routeId);
      if (!r) throw new ApiError(404, "Route " + routeId + " was not found.");
      return r;
    }
  });

  return { list, forDriver, get };
})();
