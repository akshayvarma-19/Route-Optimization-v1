/* ============================================================================
   admin-overview.js — five operational counts, a compact live map, and the
   detail of whichever driver the admin clicks. Nothing else on this page.
   ========================================================================== */
(function () {
  "use strict";
  const session = Shell.mount({ roles: ["branch_admin", "super_admin"], active: "overview.html", section: "branch" });
  if (!session) return;
  let BRANCH = Session.branchId(session, (MockData.branches[0] || {}).id);

  const $ = s => document.querySelector(s);
  let map = null, selected = null, cache = { drivers: [], routes: [], tracking: [], orders: [] };

  $("#asof").textContent = CONFIG.USE_MOCKS
    ? "Sample operation · " + UI.when(MockData.generated_at)
    : "Live";
  $("#mapnote").innerHTML = CONFIG.USE_MOCKS
    ? 'Positions are mock, not GPS'
    : 'Positions from driver devices';

  function statsView(s, drivers) {
    const available = drivers.filter(d => d.availability === "available").length;
    const delivering = drivers.filter(d => d.availability === "delivering").length;
    return [
      ["key", "Total orders", s.total],
      ["", "Delivered", s.delivered],
      ["", "Pending", s.pending],
      ["", "Available drivers", available],
      ["", "Currently delivering", delivering]
    ].map(([c, k, v]) => '<div class="stat ' + c + '"><dt>' + k + '</dt><dd>' + v + '</dd></div>').join("");
  }

  function emptyDetail() {
    return UI.empty("No driver selected", "Pick a marker on the map, or a driver from the list below.") +
      '<div class="tablewrap" style="margin-top:4px"><table class="tbl"><tbody>' +
      cache.drivers.filter(d => d.availability !== "offline").map(d =>
        '<tr data-pick="' + d.id + '" style="cursor:pointer"><td><b>' + UI.esc(d.name) + '</b><br>' +
        '<span class="muted num" style="font-size:11.5px">' + d.id + '</span></td>' +
        '<td style="text-align:right">' + UI.chip(d.availability) + '</td></tr>').join("") +
      '</tbody></table></div>';
  }

  function detailView(t, driver) {
    const pos = t.position;
    return '<div class="row" style="justify-content:space-between;margin-bottom:12px">' +
        '<div><h3 style="font-size:16px">' + UI.esc(t.name) + '</h3>' +
        '<span class="muted num" style="font-size:12px">' + t.driver_id + '</span></div>' +
        UI.chip(t.availability) + '</div>' +
      '<dl class="dl">' +
        '<dt>Vehicle</dt><dd>' + UI.esc(driver ? driver.vehicle.label + " · " + driver.vehicle.plate : "—") + '</dd>' +
        '<dt>Current assignment</dt><dd>' + (t.route_id
            ? UI.esc(t.route_id) + ' · ' + t.remaining_stops + ' stops left of ' + (t.completed_stops + t.remaining_stops)
            : 'No run assigned') + '</dd>' +
        '<dt>Next delivery</dt><dd>' + (t.next_stop
            ? UI.esc(t.next_stop.area) + ' <span class="muted num">' + UI.esc(t.next_stop.order_id) + '</span><br>' +
              '<span class="muted">by ' + UI.esc(t.next_stop.eta) + '</span>'
            : '—') + '</dd>' +
        '<dt>Completed today</dt><dd class="num">' + t.completed_stops + '</dd>' +
        '<dt>Last location</dt><dd>' + (pos
            ? '<span class="num">' + pos.lat.toFixed(4) + ', ' + pos.lng.toFixed(4) + '</span><br>' +
              '<span class="muted">recorded ' + UI.esc(pos.at) + (pos.source === "mock" ? ' · mock position' : '') + '</span>'
            : 'Not reported') + '</dd>' +
      '</dl>' +
      '<div class="btn-row" style="margin-top:14px">' +
        '<a class="btn btn-sm" href="tracking.html?driver=' + t.driver_id + '">Open in tracking</a>' +
        '<a class="btn btn-sm" href="orders.html?driver=' + t.driver_id + '">See their orders</a></div>' +
      (CONFIG.USE_MOCKS ? '<div class="panel-note" style="margin-top:12px">' + UI.icon("alert", 14) +
        '<span>Mock position. Real tracking needs GPS updates from the driver app through the backend.</span></div>' : '');
  }

  async function showDriver(id) {
    selected = id;
    const card = $("#detail");
    card.innerHTML = UI.loading("Loading driver…");
    try {
      const [t, d] = await Promise.all([trackingService.forDriver(id), driverService.get(id)]);
      card.innerHTML = detailView(t, d);
      draw();
      if (t.position && map) map.centreOn(t.position, 13);
    } catch (e) {
      card.innerHTML = UI.failure(e);
    }
  }

  function draw() {
    if (!map) {
      map = RouteMap($("#map"), {
        onDriver: showDriver,
        onStop: orderId => UI.toast("Order " + orderId),
        stopPopup: (st) => {
          const o = cache.orders.find(x => x.id === st.order_id) || {};
          return '<b>' + UI.esc(st.area || st.order_id) + '</b>' +
            '<br><span class="pop-sub">' + UI.esc(st.order_id) + (st.seq ? " · stop " + st.seq : "") + '</span>' +
            '<br>' + UI.chip(st.status) +
            (o.customer_name ? '<br><span class="pop-sub">' + UI.esc(o.customer_name) + '</span>' : '');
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
      emptyNote: "No orders or driver positions in " +
        ((cache.branch && cache.branch.name) || "this branch") + " yet",
      routes: cache.routes.map(r => ({ id: r.driver_id, stops: r.stops })),
      drivers: cache.tracking.map(t => ({ id: t.driver_id, name: t.name,
        lat: t.position.lat, lng: t.position.lng, at: t.position.at, source: t.position.source })),
      focus: selected
    });
  }

  async function load() {
    BRANCH = (await Shell.branchBar(session, null)) || BRANCH;
    $("#stats").innerHTML = '<div class="stat"><dt>Loading</dt><dd><span class="spin"></span></dd></div>';
    $("#detail").innerHTML = UI.loading();
    try {
      const [branch, stats, drivers, allRoutes, allTracking, orders] = await Promise.all([
        branchService.get(BRANCH),
        orderService.stats({ branch_id: BRANCH }), driverService.list({ branch_id: BRANCH }),
        routeService.list(), trackingService.active(), orderService.list({ branch_id: BRANCH })
      ]);
      const mine = drivers.map(d => d.id);
      const routes = allRoutes.filter(r => mine.indexOf(r.driver_id) >= 0);
      const tracking = allTracking.filter(t => mine.indexOf(t.driver_id) >= 0);
      cache = { drivers, routes, tracking, orders, branch };
      $("#stats").innerHTML = statsView(stats, drivers);
      $("#detail").innerHTML = selected ? $("#detail").innerHTML : emptyDetail();
      draw();
      if (selected) showDriver(selected);
    } catch (e) {
      $("#stats").innerHTML = "";
      $("#detail").innerHTML = UI.failure(e, "Try again");
    }
  }

  document.addEventListener("click", e => {
    const pick = e.target.closest("[data-pick]");
    if (pick) showDriver(pick.dataset.pick);
    if (e.target.closest("[data-retry]")) load();
  });
  document.getElementById("refresh").addEventListener("click", () => { selected = null; load(); });

  load();
})();
