/* ============================================================================
   trackingService — where the drivers are.

   Real positions must come from the driver device through the backend. Until
   that exists, every position returned here is flagged source:"mock" and the
   UI prints that next to it, with the time the position was recorded. Nothing
   invents a moving dot or calls a stale coordinate "live".

   When the API is ready, replace poll() with a WebSocket or Supabase realtime
   subscription; the callback signature stays the same.
   ========================================================================== */
window.trackingService = (function () {
  "use strict";

  const active = () => Api.get("/tracking/active", {
    mock: () => MockApi.drivers()
      .filter(d => d.availability === "delivering" && d.last_location)
      .map(d => ({
        driver_id: d.id, name: d.name, availability: d.availability,
        position: d.last_location,                       /* carries source:"mock" */
        route_id: d.route_id
      }))
  });

  const forDriver = (driverId) => Api.get("/tracking/" + driverId, {
    mock: () => {
      const d = MockApi.drivers().find(x => x.id === driverId);
      if (!d) throw new ApiError(404, "Driver " + driverId + " was not found.");
      const orders = MockApi.orders().filter(o => o.driver_id === driverId);
      const done = orders.filter(o => ["delivered", "failed"].includes(o.status));
      const next = orders.filter(o => ["assigned", "picked_up", "in_transit"].includes(o.status))
                         .sort((a, b) => (a.seq || 0) - (b.seq || 0))[0] || null;
      return {
        driver_id: d.id, name: d.name, availability: d.availability,
        position: d.last_location, route_id: d.route_id,
        completed_stops: done.length, remaining_stops: orders.length - done.length,
        next_stop: next ? { order_id: next.id, area: next.area, address: next.delivery_address, eta: next.eta } : null
      };
    }
  });

  /* Polling stands in for a live feed. Returns an unsubscribe function. */
  function poll(callback, everyMs) {
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      try { callback(await active(), null); } catch (e) { callback(null, e); }
      if (!stopped) timer = setTimeout(tick, everyMs || 20000);
    };
    let timer = setTimeout(tick, everyMs || 20000);
    return () => { stopped = true; clearTimeout(timer); };
  }

  return { active, forDriver, poll, isLive: () => !CONFIG.USE_MOCKS };
})();
