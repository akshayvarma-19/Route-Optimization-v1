/* ============================================================================
   driver-deliveries.js — only this driver's own stops, with status updates.

   orderService filters by the signed-in driver. The backend must apply the
   same rule (Supabase RLS): a driver must never receive another driver's rows.
   ========================================================================== */
(function () {
  "use strict";
  const session = Shell.mount({ roles: "driver", active: "deliveries.html", section: "driver" });
  if (!session) return;

  const $ = s => document.querySelector(s);
  const $$ = s => Array.from(document.querySelectorAll(s));
  const id = session.driver_id;
  const ACTIVE = ["assigned", "picked_up", "in_transit"];
  let orders = [], filter = "active";

  function view() {
    let list = orders.slice().sort((a, b) => (a.seq || 99) - (b.seq || 99));
    if (filter === "active") list = list.filter(o => ACTIVE.includes(o.status));
    if (filter === "done") list = list.filter(o => ["delivered", "failed"].includes(o.status));
    $("#count").textContent = list.length + " of " + orders.length;
    if (!list.length) {
      return '<li><div style="grid-column:1/-1">' +
        UI.empty(filter === "active" ? "Nothing left to deliver" : "Nothing here yet",
                 filter === "active" ? "Every stop on your run is closed." : "Completed stops will appear here.") +
        '</div></li>';
    }
    return list.map(o =>
      '<li data-open="' + o.id + '" class="' + (["delivered", "failed"].includes(o.status) ? "done" : "") + '">' +
        '<span class="seq">' + (o.seq || "–") + '</span>' +
        '<span class="who"><b>' + UI.esc(o.area || o.customer_name) + '</b>' +
          '<span>' + UI.esc(o.customer_name) + ' · ' + UI.esc(o.delivery_address || "") + '</span></span>' +
        '<span class="right">' + UI.chip(o.status) +
          '<span class="eta">' + UI.esc(o.eta || "—") + '</span></span></li>').join("");
  }

  function detail(o) {
    const canUpdate = (CONFIG.DRIVER_TRANSITIONS[o.status] || []).length > 0;
    const maps = o.lat ? "https://www.google.com/maps/dir/?api=1&destination=" + o.lat + "," + o.lng : null;
    const footer = '<button class="btn" data-close>Close</button>' +
      (canUpdate ? '<button class="btn btn-primary" data-update="' + o.id + '">Update status</button>' : '');
    UI.modal({
      title: "Delivery " + o.id,
      body:
        '<div class="row" style="justify-content:space-between;margin-bottom:14px">' +
          '<h2>' + UI.esc(o.area || o.customer_name) + '</h2>' + UI.chip(o.status) + '</div>' +
        '<dl class="dl">' +
          '<dt>Customer</dt><dd>' + UI.esc(o.customer_name) + '</dd>' +
          '<dt>Phone</dt><dd>' + (o.customer_phone
              ? '<a class="num" href="tel:' + UI.esc(o.customer_phone.replace(/\s/g, "")) + '">' + UI.esc(o.customer_phone) + '</a>'
              : '—') + '</dd>' +
          '<dt>Address</dt><dd>' + UI.esc(o.delivery_address) + '</dd>' +
          '<dt>Parcel</dt><dd class="num">' + UI.esc(o.weight_kg) + ' kg</dd>' +
          '<dt>Priority</dt><dd>' + UI.priorityChip(o.priority) + '</dd>' +
          '<dt>Stop number</dt><dd class="num">' + (o.seq || "—") + '</dd>' +
          '<dt>Scheduled</dt><dd class="num">' + UI.esc(o.eta || "—") + '</dd>' +
          (o.failure_reason ? '<dt>Reported</dt><dd>' + UI.esc(o.failure_reason) + '</dd>' : '') +
        '</dl>' +
        (maps ? '<a class="btn btn-accent btn-block" style="margin-top:14px" href="' + maps +
          '" target="_blank" rel="noopener">' + UI.icon("pin", 15) + 'Navigate to this stop</a>' : ''),
      footer: footer
    });
  }

  async function load() {
    $("#list").innerHTML = '<li><div style="grid-column:1/-1">' + UI.loading("Loading your deliveries…") + '</div></li>';
    try {
      orders = await orderService.list({ driver_id: id });
      $("#list").innerHTML = view();
    } catch (e) {
      $("#list").innerHTML = '<li><div style="grid-column:1/-1">' + UI.failure(e, "Try again") + '</div></li>';
    }
  }

  $$(".seg [data-f]").forEach(b => b.addEventListener("click", () => {
    filter = b.dataset.f;
    $$(".seg [data-f]").forEach(x => x.setAttribute("aria-pressed", String(x === b)));
    $("#list").innerHTML = view();
  }));

  document.addEventListener("click", e => {
    const up = e.target.closest("[data-update]");
    if (up) {
      const o = orders.find(x => x.id === up.dataset.update);
      if (o) StatusUpdate.open(o, load);
      return;
    }
    const open = e.target.closest("[data-open]");
    if (open) {
      const o = orders.find(x => x.id === open.dataset.open);
      if (o) detail(o);
      return;
    }
    if (e.target.closest("[data-retry]")) load();
  });

  load();
})();
