/* ============================================================================
   driver-profile.js — the driver's own details and the availability switch.
   Nothing else: no settings, no analytics.
   ========================================================================== */
(function () {
  "use strict";
  const session = Shell.mount({ roles: "driver", active: "profile.html", section: "driver" });
  if (!session) return;

  const $ = s => document.querySelector(s);
  const id = session.driver_id;
  let driver = null;

  const LIC_LABEL = { pending_verification: "Pending verification", verified: "Verified",
    rejected: "Rejected", resubmission_required: "Resubmission required" };
  const LIC_CHIP = { pending_verification: "pending", verified: "delivered",
    rejected: "failed", resubmission_required: "picked_up" };

  function view() {
    const on = driver.availability !== "offline";
    const check = accountService.eligible(driver);
    const lic = driver.licence || {};
    return '<div class="card"><div class="card-b">' +
        '<div class="row" style="gap:14px">' +
          '<span class="av" style="width:46px;height:46px;border-radius:50%;background:var(--accent);' +
            'color:var(--navy);display:grid;place-items:center;font-weight:700">' + UI.initials(driver.name) + '</span>' +
          '<div><h2>' + UI.esc(driver.name) + '</h2>' +
            '<span class="muted num" style="font-size:12.5px">' + UI.esc(driver.id) + '</span></div>' +
          '<div style="margin-left:auto">' + UI.chip(driver.availability) + '</div>' +
        '</div>' +
        '<dl class="dl" style="margin-top:18px">' +
          '<dt>Phone</dt><dd class="num">' + UI.esc(driver.phone || "—") + '</dd>' +
          '<dt>Email</dt><dd>' + UI.esc(driver.email || "—") + '</dd>' +
          '<dt>Vehicle</dt><dd>' + UI.esc(driver.vehicle.label) + '</dd>' +
          '<dt>Registration</dt><dd class="num">' + UI.esc(driver.vehicle.plate) + '</dd>' +
          '<dt>Capacity</dt><dd class="num">' + driver.vehicle.capacity_kg + ' kg</dd>' +
          '<dt>Licence</dt><dd><span class="chip chip-' + (LIC_CHIP[lic.status] || "pending") + '">' +
            UI.esc(LIC_LABEL[lic.status] || "Not on file") + '</span>' +
            (lic.number ? '<br><span class="num" style="font-size:12px">' + UI.esc(lic.number) + '</span>' : '') +
            (lic.note ? '<br><span class="muted" style="font-size:11.5px">' + UI.esc(lic.note) + '</span>' : '') + '</dd>' +
          '<dt>Active today</dt><dd class="num">' + driver.active_deliveries + '</dd>' +
          '<dt>Completed today</dt><dd class="num">' + driver.completed_deliveries + '</dd>' +
        '</dl>' +
        '<p class="hint" style="margin-top:14px">Dispatch keeps your contact and vehicle details. Ask them to change anything that is wrong.</p>' +
      '</div></div>' +

      '<div class="card" style="margin-top:14px"><div class="card-b">' +
        '<div class="row" style="justify-content:space-between">' +
          '<div><h3>Availability</h3>' +
            '<p class="muted" style="font-size:12.5px;max-width:42ch">On duty means dispatch can put new orders on your run. ' +
            'Going offline is blocked while deliveries are still open.</p>' +
            (check.ok ? '' : '<p class="err on" style="margin-top:8px">' + UI.esc(check.reason) +
              ' Your branch admin clears this.</p>') + '</div>' +
          (check.ok
            ? '<label class="toggle"><button class="track" id="toggle" aria-pressed="' + on + '" aria-label="Availability"></button>' +
              '<span><b id="dutylabel">' + (on ? "On duty" : "Offline") + '</b></span></label>'
            : '<span class="chip chip-offline">Locked</span>') +
        '</div>' +
        '<span class="err" data-err="duty" style="margin-top:10px"></span>' +
      '</div></div>' +

      '<button class="btn btn-block" style="margin-top:14px" data-signout>' + UI.icon("out", 15) + 'Sign out</button>';
  }

  async function load() {
    $("#profile").innerHTML = UI.loading("Loading your profile…");
    try {
      driver = await driverService.get(id);
      $("#profile").innerHTML = view();
    } catch (e) {
      $("#profile").innerHTML = UI.failure(e, "Try again");
    }
  }

  document.addEventListener("click", async e => {
    if (e.target.closest("[data-retry]")) { load(); return; }
    const t = e.target.closest("#toggle");
    if (!t) return;
    const goingOffline = t.getAttribute("aria-pressed") === "true";
    const box = document.querySelector('[data-err="duty"]');
    box.classList.remove("on");
    t.disabled = true;
    try {
      await driverService.setAvailability(id, goingOffline ? "offline" : "available");
      UI.toast(goingOffline ? "You are now offline" : "You are on duty");
      load();
    } catch (err) {
      box.textContent = err.message;
      box.classList.add("on");
      t.disabled = false;
    }
  });

  /* the sign-out button inside the page body, not just the rail */
  document.addEventListener("click", async e => {
    if (e.target.closest("[data-signout]") && !e.target.closest("#drail") && !e.target.closest("#dtop")) {
      await authService.signOut();
      location.replace("../index.html");
    }
  });

  load();
})();
