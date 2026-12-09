/* ============================================================================
   super-dashboard.js — the network at a glance, then one card per branch.
   ========================================================================== */
(function () {
  "use strict";
  const session = Shell.mount({ roles: "super_admin", active: "dashboard.html", section: "super" });
  if (!session) return;

  const $ = s => document.querySelector(s);

  $("#asof").textContent = CONFIG.USE_MOCKS
    ? "Sample network · " + UI.when(MockData.generated_at) : "Live";

  function statsView(rows, admins) {
    const sum = k => rows.reduce((t, b) => t + b[k], 0);
    return [
      ["key", "Branches", rows.filter(b => b.active).length + '<small> of ' + rows.length + '</small>'],
      ["", "Branch admins", admins.length],
      ["", "Drivers", sum("drivers")],
      ["", "Licences to review", sum("licences_pending")],
      ["", "Orders today", sum("orders")]
    ].map(([c, k, v]) => '<div class="stat ' + c + '"><dt>' + k + '</dt><dd>' + v + '</dd></div>').join("");
  }

  function card(b, admins) {
    const mine = admins.filter(a => a.branch_id === b.id);
    return '<div class="bcard' + (b.active ? "" : " off") + '">' +
      '<div class="row" style="justify-content:space-between;align-items:flex-start">' +
        '<div><h3>' + UI.esc(b.name) + '</h3>' +
          '<span class="muted num" style="font-size:11.5px">' + b.id + '</span></div>' +
        (b.active ? '' : '<span class="chip chip-offline">Inactive</span>') + '</div>' +
      '<div class="figs">' +
        '<div><b>' + b.orders + '</b><span>orders</span></div>' +
        '<div><b>' + b.drivers + '</b><span>drivers</span></div>' +
        '<div><b>' + b.drivers_on_duty + '</b><span>on road</span></div>' +
      '</div>' +
      '<div style="font-size:12.5px;color:var(--ink-2)">' +
        (mine.length
          ? mine.map(a => UI.esc(a.name) + (a.status === "active" ? "" : ' <span class="chip chip-pending">' +
              UI.esc(a.status.replace("_", " ")) + '</span>')).join("<br>")
          : '<span class="muted">No branch admin yet</span>') +
        (b.licences_pending ? '<br><span class="chip chip-picked_up" style="margin-top:6px">' +
          b.licences_pending + ' licence' + (b.licences_pending === 1 ? "" : "s") + ' to review</span>' : '') +
      '</div>' +
      '<div class="foot">' +
        '<a class="btn btn-sm" href="../admin/overview.html?branch=' + b.id + '">Open branch</a>' +
        (mine.length ? '' : '<a class="btn btn-sm btn-accent" href="branch-admins.html?branch=' + b.id + '">Add admin</a>') +
      '</div></div>';
  }

  async function load() {
    $("#stats").innerHTML = '<div class="stat"><dt>Loading</dt><dd><span class="spin"></span></dd></div>';
    $("#branches").innerHTML = UI.loading("Loading branches…");
    try {
      const [rows, admins] = await Promise.all([
        branchService.summary(),
        accountService.listUsers({ role: "branch_admin" })
      ]);
      $("#stats").innerHTML = statsView(rows, admins);
      $("#branches").innerHTML = rows.map(b => card(b, admins)).join("");
    } catch (e) {
      $("#stats").innerHTML = "";
      $("#branches").innerHTML = UI.failure(e, "Try again");
    }
  }

  document.addEventListener("click", e => { if (e.target.closest("[data-retry]")) load(); });
  load();
})();
