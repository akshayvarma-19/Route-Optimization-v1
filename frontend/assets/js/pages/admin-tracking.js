/* ============================================================================
   admin-tracking.js — where the drivers are and what is left on each run.

   Positions come from trackingService. While the GPS feed does not exist, the
   page says so plainly and prints the time each position was recorded; no dot
   is animated and no coordinate is presented as current.
   ========================================================================== */
(function () {
  "use strict";
  const session = Shell.mount({ roles: ["branch_admin", "super_admin"], active: "tracking.html", section: "branch" });
  if (!session) return;
  let BRANCH = Session.branchId(session, (MockData.branches[0] || {}).id);

  const $ = s => document.querySelector(s);
  let map = null, selected = null, search = "";
  let cache = { tracking: [], drivers: [], routes: [], orders: [] };
  let unsubscribe = null;

  const params = new URLSearchParams(location.search);
  if (params.get("driver")) selected = params.get("driver");

  $("#feed").textContent = trackingService.isLive() ? "Live feed" : "Mock feed · no GPS connected";
  $("#gpsnote").innerHTML = CONFIG.USE_MOCKS
    ? '<div class="panel-note">' + UI.icon("alert", 15) +
      '<span><b>Tracking is not connected.</b> The positions below were recorded with the sample data and are ' +
      'labelled with the time they were taken. Live tracking needs GPS updates from the driver app through the ' +
      'backend; this page is wired to <code class="num">GET /tracking/active</code> and will show them as soon as they arrive.</span></div>'
    : "";

  function listView() {
    const q = search.trim().toLowerCase();
    const rows = cache.drivers
      .filter(d => d.availability !== "offline")
      .filter(d => !q || (d.name + " " + d.id).toLowerCase().includes(q));
    if (!rows.length) return UI.empty("No drivers match", "Try another name or ID.");
    return '<div class="tablewrap"><table class="tbl"><tbody>' + rows.map(d => {
      const t = cache.tracking.find(x => x.driver_id === d.id);
      return '<tr data-pick="' + d.id + '" style="cursor:pointer"' + (selected === d.id ? ' class="sel"' : '') + '>' +
        '<td><b>' + UI.esc(d.name) + '</b><br><span class="muted num" style="font-size:11.5px">' + d.id + '</span></td>' +
        '<td style="text-align:right">' + UI.chip(d.availability) +
          (t && t.position ? '<br><span class="muted num" style="font-size:11px">' + UI.esc(t.position.at) + '</span>' : '') +
        '</td></tr>';
    }).join("") + '</tbody></table></div>';
  }

  function detailView(t, driver, route) {
    const stops = route ? route.stops.slice().sort((a, b) => (a.seq || 0) - (b.seq || 0)) : [];
    const done = stops.filter(s => ["delivered", "failed"].includes(s.status));
    const left = stops.filter(s => !["delivered", "failed"].includes(s.status));
    const pos = t.position;
    return '<div class="row" style="justify-content:space-between;margin-bottom:12px">' +
        '<div><h3 style="font-size:16px">' + UI.esc(t.name) + '</h3>' +
          '<span class="muted num" style="font-size:12px">' + t.driver_id +
          (driver ? ' · ' + UI.esc(driver.vehicle.plate) : '') + '</span></div>' +
        UI.chip(t.availability) + '</div>' +
      '<dl class="dl">' +
        '<dt>Last reported</dt><dd>' + (pos
            ? '<span class="num">' + pos.lat.toFixed(4) + ', ' + pos.lng.toFixed(4) + '</span>' +
              '<br><span class="muted">at ' + UI.esc(pos.at) + (pos.source === "mock" ? " · mock position" : "") + '</span>'
            : 'No position reported') + '</dd>' +
        '<dt>Next destination</dt><dd>' + (t.next_stop
            ? UI.esc(t.next_stop.area) + ' <span class="muted num">' + UI.esc(t.next_stop.order_id) + '</span>' +
              '<br><span class="muted">' + UI.esc(t.next_stop.address || "") + '</span>'
            : 'Run finished') + '</dd>' +
        '<dt>Completed stops</dt><dd class="num">' + done.length + '</dd>' +
        '<dt>Remaining stops</dt><dd class="num">' + left.length + '</dd>' +
        '<dt>Route</dt><dd>' + (route ? UI.esc(route.route_id) + ' · ' + route.distance_km + ' km · back by ' +
            UI.esc(route.eta_depot) : 'None today') + '</dd>' +
      '</dl>' +
      (stops.length ? '<h4 style="margin:14px 0 6px">Sequence from the backend</h4>' +
        '<ul class="timeline">' + stops.slice(0, 40).map(s =>
          '<li class="' + (["delivered", "failed"].includes(s.status) ? "done" : (s.status === "in_transit" ? "now" : "")) + '">' +
          '<span class="dot"></span>' +
          '<span><b style="font-size:12.5px">' + s.seq + '. ' + UI.esc(s.area) + '</b>' +
            '<br><span class="muted num" style="font-size:11px">' + UI.esc(s.order_id) + '</span></span>' +
          '<span style="text-align:right"><span class="num" style="font-size:11.5px">' + UI.esc(s.eta || "—") + '</span>' +
            '<br>' + UI.chip(s.status) + '</span></li>').join("") + '</ul>' : "");
  }

  async function showDriver(id) {
    selected = id;
    $("#list").innerHTML = listView();
    const card = $("#detail");
    card.innerHTML = UI.loading("Loading driver…");
    try {
      const [t, d, r] = await Promise.all([
        trackingService.forDriver(id), driverService.get(id), routeService.forDriver(id)
      ]);
      card.innerHTML = detailView(t, d, r);
      draw();
      if (t.position) map.centreOn(t.position, 13);
      $("#maphint").textContent = t.name + "'s run is highlighted";
    } catch (e) { card.innerHTML = UI.failure(e); }
  }

  function draw() {
    if (!map) {
      map = RouteMap($("#map"), {
        onDriver: showDriver,
        stopPopup: (st) => {
          const o = cache.orders.find(x => x.id === st.order_id) || {};
          return '<b>' + UI.esc(st.area || st.order_id) + '</b>' +
            '<br><span class="pop-sub">' + UI.esc(st.order_id) + (st.seq ? " · stop " + st.seq : "") + '</span>' +
            '<br>' + UI.chip(st.status) +
            (o.delivery_address ? '<br><span class="pop-sub">' + UI.esc(o.delivery_address) + '</span>' : '');
        },
        driverPopup: (d) => {
          const row = cache.drivers.find(x => x.id === d.id) || {};
          return '<b>' + UI.esc(d.name) + '</b><span class="pop-sub"><br>' + UI.esc(d.id) +
            (row.vehicle ? ' · ' + UI.esc(row.vehicle.plate) : '') + '</span>' +
            '<br><span class="pop-sub">position recorded ' + UI.esc(d.at || "—") +
            (d.source === "mock" ? ' · mock, not GPS' : '') + '</span>';
        }
      });
    }
    map.render({
      depot: (cache.branch && cache.branch.depot) || null,
      emptyNote: "No driver is reporting a position in " +
        ((cache.branch && cache.branch.name) || "this branch") + " right now",
      routes: cache.routes.map(r => ({ id: r.driver_id, stops: r.stops })),
      drivers: cache.tracking.map(t => ({ id: t.driver_id, name: t.name,
        lat: t.position.lat, lng: t.position.lng, at: t.position.at, source: t.position.source })),
      focus: selected
    });
  }

  async function load() {
    BRANCH = (await Shell.branchBar(session, null)) || BRANCH;
    $("#list").innerHTML = UI.loading();
    try {
      const [branch, allTracking, drivers, allRoutes, orders] = await Promise.all([
        branchService.get(BRANCH),
        trackingService.active(), driverService.list({ branch_id: BRANCH }),
        routeService.list(), orderService.list({ branch_id: BRANCH })
      ]);
      const mine = drivers.map(d => d.id);
      cache = { tracking: allTracking.filter(t => mine.indexOf(t.driver_id) >= 0),
                drivers, routes: allRoutes.filter(r => mine.indexOf(r.driver_id) >= 0), orders, branch };
      $("#list").innerHTML = listView();
      if (!selected) $("#detail").innerHTML = UI.empty("No driver selected", "Pick one from the list or tap a marker.");
      draw();
      if (selected) showDriver(selected);
    } catch (e) {
      $("#list").innerHTML = UI.failure(e, "Try again");
    }
  }

  document.addEventListener("click", e => {
    const pick = e.target.closest("[data-pick]");
    if (pick) showDriver(pick.dataset.pick);
    if (e.target.closest("[data-retry]")) load();
  });
  $("#q").addEventListener("input", e => { search = e.target.value; $("#list").innerHTML = listView(); });
  $("#refresh").addEventListener("click", load);

  /* A live feed replaces this poll; the callback signature does not change. */
  if (!CONFIG.USE_MOCKS) {
    unsubscribe = trackingService.poll((data, err) => {
      if (err || !data) return;
      cache.tracking = data;
      draw();
    }, 15000);
    window.addEventListener("beforeunload", () => unsubscribe && unsubscribe());
  }

  load();
})();
