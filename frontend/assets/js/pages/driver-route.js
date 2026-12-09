/* ============================================================================
   driver-route.js — the assigned route, in the order the backend returned.

   Read-only by design: there is no reorder, no "optimise" button and no
   distance maths here. The driver sees the sequence and the stop details.
   ========================================================================== */
(function () {
  "use strict";
  const session = Shell.mount({ roles: "driver", active: "route.html", section: "driver" });
  if (!session) return;

  const $ = s => document.querySelector(s);
  const id = session.driver_id;
  const DONE = ["delivered", "failed"];
  let route = null, orders = [], map = null, branch = null;

  const wanted = new URLSearchParams(location.search).get("stop");

  function order(oid) { return orders.find(o => o.id === oid) || {}; }

  function stopsView() {
    if (!route || !route.stops.length) {
      return '<li><div style="grid-column:1/-1">' +
        UI.empty("No route assigned", "Dispatch has not sent you a run yet. It will appear here once the batch is optimised.") +
        '</div></li>';
    }
    return route.stops.slice().sort((a, b) => (a.seq || 0) - (b.seq || 0)).map(s => {
      const o = order(s.order_id);
      return '<li data-stop="' + s.order_id + '" class="' + (DONE.includes(s.status) ? "done" : "") + '">' +
        '<span class="seq">' + (s.seq || "–") + '</span>' +
        '<span class="who"><b>' + UI.esc(s.area || o.area || s.order_id) + '</b>' +
          '<span>' + UI.esc(o.delivery_address || s.order_id) + '</span></span>' +
        '<span class="right">' + UI.chip(s.status) +
          '<span class="eta">' + UI.esc(s.eta || "—") + '</span></span></li>';
    }).join("");
  }

  function draw(focusStop) {
    if (!route) return;
    if (!map) {
      map = RouteMap($("#map"), {
        onStop: oid => openStop(oid),
        stopPopup: (st) => {
          const o = order(st.order_id);
          return '<b>Stop ' + (st.seq || "") + ' · ' + UI.esc(st.area || o.area || "") + '</b>' +
            '<br><span class="pop-sub">' + UI.esc(st.order_id) + '</span>' +
            '<br>' + UI.chip(st.status) +
            (st.eta ? '<br><span class="pop-sub">arrive by ' + UI.esc(st.eta) + '</span>' : '') +
            (o.delivery_address ? '<br><span class="pop-sub">' + UI.esc(o.delivery_address) + '</span>' : '');
        }
      });
    }
    map.render({
      depot: (branch && branch.depot) || null,
      emptyNote: "No stops on your run yet",
      routes: [{ id: route.route_id, stops: route.stops }],
      drivers: [],
      focus: route.route_id
    });
    if (focusStop) {
      const s = route.stops.find(x => x.order_id === focusStop);
      if (s) { map.centreOn(s, 15); map.openStop(focusStop); }
    }
  }

  function openStop(oid) {
    const o = order(oid);
    const s = route.stops.find(x => x.order_id === oid) || {};
    const canUpdate = (CONFIG.DRIVER_TRANSITIONS[o.status] || []).length > 0;
    const maps = o.lat ? "https://www.google.com/maps/dir/?api=1&destination=" + o.lat + "," + o.lng : null;
    UI.modal({
      title: "Stop " + (s.seq || "") + " · " + oid,
      body: '<div class="row" style="justify-content:space-between;margin-bottom:14px">' +
          '<h2>' + UI.esc(o.area || oid) + '</h2>' + UI.chip(o.status || s.status) + '</div>' +
        '<dl class="dl">' +
          '<dt>Customer</dt><dd>' + UI.esc(o.customer_name || "—") + '</dd>' +
          '<dt>Phone</dt><dd>' + (o.customer_phone
              ? '<a class="num" href="tel:' + UI.esc(o.customer_phone.replace(/\s/g, "")) + '">' + UI.esc(o.customer_phone) + '</a>'
              : '—') + '</dd>' +
          '<dt>Address</dt><dd>' + UI.esc(o.delivery_address || "—") + '</dd>' +
          '<dt>Parcel</dt><dd class="num">' + UI.esc(o.weight_kg || "—") + ' kg</dd>' +
          '<dt>Arrive by</dt><dd class="num">' + UI.esc(s.eta || o.eta || "—") + '</dd>' +
        '</dl>' +
        (maps ? '<a class="btn btn-accent btn-block" style="margin-top:14px" href="' + maps +
          '" target="_blank" rel="noopener">' + UI.icon("pin", 15) + 'Navigate</a>' : ''),
      footer: '<button class="btn" data-close>Close</button>' +
        (canUpdate ? '<button class="btn btn-primary" data-update="' + oid + '">Update status</button>' : '')
    });
  }

  async function load() {
    $("#stops").innerHTML = '<li><div style="grid-column:1/-1">' + UI.loading("Loading your route…") + '</div></li>';
    try {
      [route, orders, branch] = await Promise.all([
        routeService.forDriver(id),
        orderService.list({ driver_id: id }),
        session.branch_id ? branchService.get(session.branch_id) : Promise.resolve(null)
      ]);
      if (route) {
        const left = route.stops.filter(s => !DONE.includes(s.status)).length;
        $("#summary").textContent = route.stops.length + " stops · " + left + " left · " + route.distance_km + " km";
        $("#seqnote").textContent = "Sequence set by the optimiser (" + route.route_id +
          "). Stops cannot be reordered from here — contact dispatch if something has to change.";
      } else {
        $("#summary").textContent = "";
        $("#seqnote").textContent = "";
      }
      $("#stops").innerHTML = stopsView();
      draw(wanted);
    } catch (e) {
      $("#stops").innerHTML = '<li><div style="grid-column:1/-1">' + UI.failure(e, "Try again") + '</div></li>';
    }
  }

  document.addEventListener("click", e => {
    const up = e.target.closest("[data-update]");
    if (up) {
      const o = order(up.dataset.update);
      if (o.id) StatusUpdate.open(o, load);
      return;
    }
    const li = e.target.closest("[data-stop]");
    if (li) { openStop(li.dataset.stop); return; }
    if (e.target.closest("[data-retry]")) load();
  });

  load();
})();
