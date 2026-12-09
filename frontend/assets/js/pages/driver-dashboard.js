/* ============================================================================
   driver-dashboard.js — what to do next, in one screen.
   ========================================================================== */
(function () {
  "use strict";
  const session = Shell.mount({ roles: "driver", active: "dashboard.html", section: "driver" });
  if (!session) return;

  const $ = s => document.querySelector(s);
  const id = session.driver_id;
  let driver = null, orders = [];

  const ACTIVE = ["assigned", "picked_up", "in_transit"];

  function clearanceView() {
    const check = accountService.eligible(driver);
    if (check.ok) return "";
    const lic = (driver.licence || {}).status;
    const detail = {
      pending_verification: "Your licence is with your branch admin for verification.",
      resubmission_required: "Your branch admin needs a clearer or valid licence document — contact them to resubmit.",
      rejected: "Your licence was not accepted. Speak to your branch admin."
    }[lic] || "Your account is not active yet.";
    return '<div class="panel-note" style="border-color:var(--navy);margin-bottom:4px">' + UI.icon("alert", 15) +
      '<span><b>You are not cleared for deliveries yet.</b> ' + UI.esc(detail) +
      ' Until then you cannot go on duty and no orders will be assigned to you.' +
      ((driver.licence || {}).note ? '<br><span class="muted">Note: ' + UI.esc(driver.licence.note) + '</span>' : '') +
      '</span></div>';
  }

  function dutyView() {
    const on = driver.availability !== "offline";
    const check = accountService.eligible(driver);
    if (!check.ok) {
      return '<div class="dutybar">' +
        '<div class="who"><b>' + UI.esc(driver.name) + '</b>' +
          '<span>' + UI.esc(driver.vehicle.label) + ' · ' + UI.esc(driver.vehicle.plate) + '</span></div>' +
        '<div class="right"><span class="chip chip-offline">Cannot go on duty</span></div></div>';
    }
    return '<div class="dutybar">' +
      '<div class="who"><b>' + UI.esc(driver.name) + '</b>' +
        '<span>' + UI.esc(driver.vehicle.label) + ' · ' + UI.esc(driver.vehicle.plate) + '</span></div>' +
      '<div class="right"><label class="toggle">' +
        '<button class="track" id="duty-toggle" aria-pressed="' + on + '" aria-label="Duty status"></button>' +
        '<span><b>' + (on ? "On duty" : "Offline") + '</b></span></label></div></div>';
  }

  function statsView() {
    const assigned = orders.filter(o => ACTIVE.includes(o.status)).length;
    const done = orders.filter(o => o.status === "delivered").length;
    const failed = orders.filter(o => o.status === "failed").length;
    return [
      [orders.length - failed, "Assigned"],
      [done, "Completed"],
      [assigned, "Remaining"]
    ].map(([v, k]) => '<div class="dstat"><b>' + v + '</b><span>' + k + '</span></div>').join("");
  }

  function nextView() {
    const next = orders.filter(o => ACTIVE.includes(o.status)).sort((a, b) => (a.seq || 0) - (b.seq || 0))[0];
    if (!next) {
      return '<div class="next"><div class="hd">' + UI.icon("check", 13) + 'Run complete</div>' +
        '<div class="bd"><h2>Nothing left to deliver</h2>' +
        '<p class="addr">Every stop on today\'s run is closed. Head back to the depot.</p></div></div>';
    }
    const maps = "https://www.google.com/maps/dir/?api=1&destination=" + next.lat + "," + next.lng;
    return '<div class="next"><div class="hd">' + UI.icon("pin", 13) + 'Next delivery · stop ' + (next.seq || "—") + '</div>' +
      '<div class="bd">' +
        '<div class="row" style="justify-content:space-between;align-items:flex-start">' +
          '<h2>' + UI.esc(next.area || next.customer_name) + '</h2>' + UI.chip(next.status) + '</div>' +
        '<p class="addr">' + UI.esc(next.delivery_address) + '</p>' +
        '<dl class="dl" style="margin-top:14px;grid-template-columns:110px 1fr">' +
          '<dt>Order</dt><dd class="num">' + UI.esc(next.id) + '</dd>' +
          '<dt>Customer</dt><dd>' + UI.esc(next.customer_name) + '</dd>' +
          '<dt>Contact</dt><dd>' + (next.customer_phone
              ? '<a class="num" href="tel:' + UI.esc(next.customer_phone.replace(/\s/g, "")) + '">' + UI.esc(next.customer_phone) + '</a>'
              : '—') + '</dd>' +
          '<dt>Parcel</dt><dd class="num">' + UI.esc(next.weight_kg) + ' kg' +
            (next.priority === "express" ? ' · ' + UI.priorityChip("express") : '') + '</dd>' +
          '<dt>Arrive by</dt><dd class="num">' + UI.esc(next.eta || "—") + '</dd>' +
        '</dl></div>' +
      '<div class="acts">' +
        '<a class="btn btn-accent wide" href="' + maps + '" target="_blank" rel="noopener">' +
          UI.icon("pin", 15) + 'Navigate</a>' +
        '<a class="btn" href="route.html?stop=' + encodeURIComponent(next.id) + '">View route</a>' +
        '<button class="btn btn-primary" data-update="' + next.id + '">Update status</button>' +
      '</div></div>';
  }

  function todayView() {
    const list = orders.slice().sort((a, b) => (a.seq || 99) - (b.seq || 99));
    $("#todaycount").textContent = list.length + " stops";
    if (!list.length) return UI.empty("No deliveries assigned", "Dispatch has not given you a run yet.");
    return list.map(o =>
      '<li data-open="' + o.id + '" class="' + (["delivered", "failed"].includes(o.status) ? "done" : "") + '">' +
        '<span class="seq">' + (o.seq || "–") + '</span>' +
        '<span class="who"><b>' + UI.esc(o.area || o.customer_name) + '</b>' +
          '<span>' + UI.esc(o.id) + ' · ' + UI.esc(o.delivery_address || "") + '</span></span>' +
        '<span class="right">' + UI.chip(o.status) +
          '<span class="eta">' + UI.esc(o.eta || "—") + '</span></span></li>').join("");
  }

  function openDetail(order) {
    UI.modal({
      title: order.id,
      body: '<div class="row" style="justify-content:space-between;margin-bottom:14px">' +
          '<h2>' + UI.esc(order.area || order.customer_name) + '</h2>' + UI.chip(order.status) + '</div>' +
        '<dl class="dl">' +
          '<dt>Customer</dt><dd>' + UI.esc(order.customer_name) + '</dd>' +
          '<dt>Phone</dt><dd class="num">' + UI.esc(order.customer_phone || "—") + '</dd>' +
          '<dt>Address</dt><dd>' + UI.esc(order.delivery_address) + '</dd>' +
          '<dt>Parcel</dt><dd class="num">' + UI.esc(order.weight_kg) + ' kg</dd>' +
          '<dt>Stop</dt><dd class="num">' + (order.seq || "—") + '</dd>' +
          '<dt>Arrive by</dt><dd class="num">' + UI.esc(order.eta || "—") + '</dd>' +
          (order.failure_reason ? '<dt>Reported</dt><dd>' + UI.esc(order.failure_reason) + '</dd>' : '') +
        '</dl>',
      footer: '<button class="btn" data-close>Close</button>' +
        ((CONFIG.DRIVER_TRANSITIONS[order.status] || []).length
          ? '<button class="btn btn-primary" data-update="' + order.id + '">Update status</button>'
          : '')
    });
  }

  async function load() {
    $("#duty").innerHTML = '<div class="dutybar">' + UI.loading("Loading your run…") + '</div>';
    try {
      [driver, orders] = await Promise.all([
        driverService.get(id),
        orderService.list({ driver_id: id })
      ]);
      $("#duty").innerHTML = clearanceView() + dutyView();
      $("#stats").innerHTML = statsView();
      $("#next").innerHTML = nextView();
      $("#today").innerHTML = todayView();
    } catch (e) {
      $("#duty").innerHTML = UI.failure(e, "Try again");
    }
  }

  document.addEventListener("click", async e => {
    const up = e.target.closest("[data-update]");
    if (up) {
      const o = orders.find(x => x.id === up.dataset.update);
      if (o) StatusUpdate.open(o, load);
      return;
    }
    const open = e.target.closest("[data-open]");
    if (open) {
      const o = orders.find(x => x.id === open.dataset.open);
      if (o) openDetail(o);
      return;
    }
    if (e.target.closest("[data-retry]")) load();
    const t = e.target.closest("#duty-toggle");
    if (t) {
      const goingOffline = t.getAttribute("aria-pressed") === "true";
      try {
        await driverService.setAvailability(id, goingOffline ? "offline" : "available");
        UI.toast(goingOffline ? "You are now offline" : "You are on duty");
        load();
      } catch (err) { UI.toast(err.message, { error: true, ms: 4000 }); }
    }
  });

  load();
})();
