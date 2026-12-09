/* ============================================================================
   admin-drivers.js — the branch roster: create driver accounts, review licence
   verification, activate or deactivate, and open a driver's profile.

   A branch admin only ever sees their own branch. Creating a driver makes the
   login account and the driver record together — there is no other way for a
   driver account to come into existence, and a driver cannot create one.
   ========================================================================== */
(function () {
  "use strict";
  const session = Shell.mount({ roles: ["branch_admin", "super_admin"], active: "drivers.html", section: "branch" });
  if (!session) return;
  let BRANCH = Session.branchId(session, (MockData.branches[0] || {}).id);

  const $ = s => document.querySelector(s);
  const $$ = s => Array.from(document.querySelectorAll(s));
  const tbody = $("#tbl tbody");
  let drivers = [], users = [], branches = [], filters = { search: "", availability: "all", licence: "all" };

  const VEHICLES = {
    bike:  { label: "Two-wheeler",   cap: 40 },
    auto:  { label: "Three-wheeler", cap: 300 },
    van:   { label: "Van (tempo)",   cap: 600 },
    truck: { label: "Mini truck",    cap: 1200 }
  };
  const LIC_LABEL = {
    pending_verification: "Pending verification",
    verified: "Verified",
    rejected: "Rejected",
    resubmission_required: "Resubmission required"
  };
  const LIC_CHIP = {
    pending_verification: "pending", verified: "delivered",
    rejected: "failed", resubmission_required: "picked_up"
  };
  const licenceChip = l => '<span class="chip chip-' + (LIC_CHIP[l && l.status] || "pending") + '">' +
    UI.icon(l && l.status === "verified" ? "check" : (l && l.status === "rejected" ? "x" : "clock"), 11) +
    UI.esc(LIC_LABEL[l && l.status] || "No licence") + '</span>';
  const accountChip = s => '<span class="chip chip-' +
    ({ active: "assigned", pending_setup: "pending", suspended: "cancelled" }[s] || "pending") + '">' +
    UI.esc({ active: "Active", pending_setup: "Setup pending", suspended: "Deactivated" }[s] || s) + '</span>';

  const userFor = d => users.find(u => u.driver_id === d.id) || null;

  /* --------------------------------------------------------------- table */
  function row(d) {
    const check = accountService.eligible(d);
    return '<tr data-id="' + d.id + '">' +
      '<td><b>' + UI.esc(d.name) + '</b><br><span class="muted" style="font-size:11.5px">' + UI.esc(d.email || "") + '</span></td>' +
      '<td class="num">' + UI.esc(d.id) + '</td>' +
      '<td class="num">' + UI.esc(d.phone || "—") + '</td>' +
      '<td>' + UI.chip(d.availability) + '<br>' + accountChip(d.account_status) + '</td>' +
      '<td>' + licenceChip(d.licence) +
        (check.ok ? '' : '<br><span class="muted" style="font-size:11px">not eligible for assignment</span>') + '</td>' +
      '<td>' + UI.esc(d.vehicle.label) + '<br><span class="muted num" style="font-size:11.5px">' +
        UI.esc(d.vehicle.plate) + '</span></td>' +
      '<td class="num">' + d.active_deliveries + '</td>' +
      '<td class="num">' + d.completed_deliveries + '</td>' +
      '<td><div class="actions">' +
        '<button class="btn btn-sm" data-act="view">Profile</button>' +
        '<button class="btn btn-sm" data-act="licence">Licence</button>' +
        '<button class="btn btn-sm" data-act="edit" title="Edit details">' + UI.icon("edit", 13) + '</button>' +
        '<button class="btn btn-sm" data-act="toggle">' +
          (d.account_status === "suspended" ? "Activate" : "Deactivate") + '</button>' +
      '</div></td></tr>';
  }

  function render() {
    const list = drivers.filter(d => {
      if (filters.availability !== "all" && d.availability !== filters.availability) return false;
      if (filters.licence !== "all" && (!d.licence || d.licence.status !== filters.licence)) return false;
      if (filters.search) {
        const q = filters.search.toLowerCase();
        if (![d.name, d.id, d.phone, d.email, d.vehicle.plate].join(" ").toLowerCase().includes(q)) return false;
      }
      return true;
    });
    tbody.innerHTML = list.length
      ? list.map(row).join("")
      : '<tr><td colspan="9">' + UI.empty("No drivers match",
          drivers.length ? "Clear the filters to see the whole roster."
                         : "This branch has no drivers yet — create the first one.") + '</td></tr>';
    $("#shown").textContent = list.length + " of " + drivers.length + " drivers";
    const pending = drivers.filter(d => d.licence && d.licence.status !== "verified").length;
    $("#count").textContent = drivers.filter(d => d.availability !== "offline").length + " on duty" +
      (pending ? " · " + pending + " licence" + (pending === 1 ? "" : "s") + " to review" : "");
  }

  async function load() {
    BRANCH = (await Shell.branchBar(session, null)) || BRANCH;
    tbody.innerHTML = '<tr><td colspan="9">' + UI.loading("Loading drivers…") + '</td></tr>';
    try {
      [drivers, users, branches] = await Promise.all([
        driverService.list({ branch_id: BRANCH }),
        accountService.listUsers({ role: "driver", branch_id: BRANCH }),
        branchService.list()
      ]);
      render();
    } catch (e) {
      tbody.innerHTML = '<tr><td colspan="9">' + UI.failure(e, "Try again") + '</td></tr>';
    }
  }

  /* ------------------------------------------------------------- profile */
  async function openProfile(id) {
    const m = UI.modal({ title: "Driver profile", body: UI.loading(), wide: true,
      footer: '<button class="btn" data-close>Close</button>' });
    try {
      const [d, orders, route] = await Promise.all([
        driverService.get(id), orderService.list({ driver_id: id }), routeService.forDriver(id)
      ]);
      const u = userFor(d);
      const active = orders.filter(o => ["assigned", "picked_up", "in_transit"].includes(o.status));
      const check = accountService.eligible(d);
      m.body.innerHTML =
        '<div class="row" style="justify-content:space-between;margin-bottom:14px">' +
          '<div><h2>' + UI.esc(d.name) + '</h2><span class="muted num">' + d.id + '</span></div>' +
          '<div class="row">' + UI.chip(d.availability) + accountChip(d.account_status) + licenceChip(d.licence) + '</div>' +
        '</div>' +
        (check.ok ? '' : '<div class="panel-note" style="margin-bottom:14px">' + UI.icon("alert", 14) +
          '<span><b>Not eligible for assignment.</b> ' + UI.esc(check.reason) +
          ' The backend will not place orders on this driver until it is cleared.</span></div>') +
        '<div class="split-wide" style="gap:18px"><div>' +
          '<h3 style="margin-bottom:8px">Active deliveries · ' + active.length + '</h3>' +
          (active.length
            ? '<div class="tablewrap"><table class="tbl"><thead><tr><th class="num">Stop</th><th>Order</th>' +
              '<th>Area</th><th class="num">ETA</th><th>Status</th></tr></thead><tbody>' +
              active.sort((a, b) => (a.seq || 0) - (b.seq || 0)).map(o =>
                '<tr><td class="num">' + (o.seq || "—") + '</td><td class="num">' + UI.esc(o.id) + '</td>' +
                '<td>' + UI.esc(o.area) + '</td><td class="num">' + UI.esc(o.eta || "—") + '</td>' +
                '<td>' + UI.chip(o.status) + '</td></tr>').join("") + '</tbody></table></div>'
            : UI.empty("Nothing active", "No deliveries in progress.")) +
        '</div><div><dl class="dl">' +
          '<dt>Phone</dt><dd class="num">' + UI.esc(d.phone || "—") + '</dd>' +
          '<dt>Email</dt><dd>' + UI.esc(d.email || "—") + '</dd>' +
          '<dt>Account</dt><dd>' + accountChip(d.account_status) +
            (u && u.last_login ? '<br><span class="muted" style="font-size:11.5px">last sign-in ' + UI.when(u.last_login) + '</span>'
                               : '<br><span class="muted" style="font-size:11.5px">has not signed in yet</span>') + '</dd>' +
          '<dt>Licence</dt><dd>' + licenceChip(d.licence) +
            '<br><span class="num" style="font-size:12px">' + UI.esc((d.licence && d.licence.number) || "—") + '</span></dd>' +
          '<dt>Vehicle</dt><dd>' + UI.esc(d.vehicle.label) + '<br><span class="num" style="font-size:12px">' +
            UI.esc(d.vehicle.plate) + ' · ' + d.vehicle.capacity_kg + ' kg</span></dd>' +
          '<dt>Completed today</dt><dd class="num">' + d.completed_deliveries + '</dd>' +
          '<dt>All time</dt><dd class="num">' + (d.completed_all_time || 0) + '</dd>' +
          '<dt>Assigned route</dt><dd>' + (route ? UI.esc(route.route_id) + ' · ' + route.stops.length + ' stops' : 'None today') + '</dd>' +
          '<dt>Last location</dt><dd>' + (d.last_location
              ? '<span class="num">' + d.last_location.lat.toFixed(4) + ', ' + d.last_location.lng.toFixed(4) + '</span>' +
                '<br><span class="muted">recorded ' + UI.esc(d.last_location.at) +
                (d.last_location.source === "mock" ? ' · mock position' : '') + '</span>'
              : 'Not reported') + '</dd>' +
        '</dl><div class="btn-row" style="margin-top:14px">' +
          '<button class="btn btn-sm" data-act="licence" data-id="' + d.id + '">Review licence</button>' +
          '<a class="btn btn-sm" href="orders.html?driver=' + d.id + '">Their orders</a>' +
        '</div></div></div>';
    } catch (e) { m.body.innerHTML = UI.failure(e); }
  }

  /* ------------------------------------------------------ create / edit */
  function driverForm(existing) {
    const d = existing || {}, v = d.vehicle || {}, l = d.licence || {};
    const branchName = (branches.find(b => b.id === BRANCH) || {}).name || BRANCH;
    return '<form id="drvform" novalidate>' +
      '<div class="field"><label>Branch</label>' +
        '<input class="input" value="' + UI.esc(branchName) + '" disabled>' +
        '<span class="hint">Taken from your account. A driver always belongs to the branch that created them.</span></div>' +
      '<div class="grid2">' +
        '<div class="field"><label for="d-name">Full name <span class="req">*</span></label>' +
          '<input class="input" id="d-name" name="name" value="' + UI.esc(d.name || "") + '">' +
          '<span class="err" data-err="name"></span></div>' +
        '<div class="field"><label for="d-phone">Phone number <span class="req">*</span></label>' +
          '<input class="input" id="d-phone" name="phone" inputmode="tel" value="' + UI.esc(d.phone || "") + '">' +
          '<span class="err" data-err="phone"></span></div>' +
      '</div>' +
      '<div class="field"><label for="d-email">Email address <span class="req">*</span></label>' +
        '<input class="input" id="d-email" name="email" type="email" value="' + UI.esc(d.email || "") + '"' +
          (existing ? " disabled" : "") + '><span class="err" data-err="email"></span></div>' +
      '<div class="grid2">' +
        '<div class="field"><label for="d-lic">Driving licence number <span class="req">*</span></label>' +
          '<input class="input" id="d-lic" name="licence_number" value="' + UI.esc(l.number || "") + '" placeholder="TN38 20190004511">' +
          '<span class="err" data-err="licence_number"></span></div>' +
        '<div class="field"><label for="d-vt">Vehicle type <span class="req">*</span></label>' +
          '<select class="input" id="d-vt" name="vehicle_type">' +
            Object.keys(VEHICLES).map(k => '<option value="' + k + '"' + (v.type === k ? " selected" : "") + '>' +
              VEHICLES[k].label + '</option>').join("") + '</select></div>' +
      '</div>' +
      '<div class="grid2">' +
        '<div class="field"><label for="d-plate">Registration <span class="req">*</span></label>' +
          '<input class="input" id="d-plate" name="plate" placeholder="TN 09 BK 4411" value="' + UI.esc(v.plate || "") + '">' +
          '<span class="err" data-err="plate"></span></div>' +
        '<div class="field"><label for="d-cap">Capacity (kg) <span class="req">*</span></label>' +
          '<input class="input" id="d-cap" name="capacity_kg" inputmode="numeric" value="' + UI.esc(v.capacity_kg || "") + '">' +
          '<span class="err" data-err="capacity_kg"></span></div>' +
      '</div>' +
      (existing ? '' :
        '<div class="field"><label>Licence document <span class="req">*</span></label>' +
          '<div class="dropzone" id="licdrop" tabindex="0" role="button">' +
            '<b>Attach the licence</b><span>PDF, JPG or PNG · up to 5 MB</span>' +
            '<input type="file" id="licfile" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/*" hidden></div>' +
          '<div id="licpill"></div><span class="err" data-err="document"></span>' +
          '<span class="hint">Held in this tab only and never written to browser storage. ' +
          'The real upload goes to private storage behind signed URLs.</span></div>' +
        '<div class="field"><label>How should they get in? <span class="req">*</span></label>' +
          '<div class="radios">' +
            '<label><input type="radio" name="mode" value="invite" checked><span>Send a setup invitation' +
              '<small>No password is created. They set their own from the link.</small></span></label>' +
            '<label><input type="radio" name="mode" value="temp"><span>Issue a temporary password' +
              '<small>Shown once, on screen. They must change it at first sign-in.</small></span></label>' +
          '</div></div>' +
        '<div class="panel-note">' + UI.icon("alert", 14) + '<span>The account starts inactive and the licence starts ' +
          '<b>pending verification</b>. No deliveries are assigned until both are cleared.</span></div>') +
      '<span class="err" data-err="form"></span></form>';
  }

  function openDriverForm(existing) {
    const m = UI.modal({
      title: existing ? "Edit " + existing.name : "Create driver account",
      body: driverForm(existing),
      footer: '<button class="btn" data-close>Cancel</button>' +
              '<button class="btn btn-primary" data-save>' + (existing ? "Save changes" : "Create account") + '</button>'
    });
    const form = m.el.querySelector("#drvform");
    const save = m.el.querySelector("[data-save]");
    let file = null;

    form.querySelector("#d-vt").addEventListener("change", e => {
      const cap = form.querySelector("#d-cap");
      if (!cap.value || Object.values(VEHICLES).some(x => String(x.cap) === cap.value)) {
        cap.value = VEHICLES[e.target.value].cap;
      }
    });

    const drop = form.querySelector("#licdrop");
    if (drop) {
      const input = form.querySelector("#licfile");
      const pill = form.querySelector("#licpill");
      const take = f => {
        if (!f) return;
        const okType = /pdf|image\//.test(f.type) || /\.(pdf|jpe?g|png)$/i.test(f.name);
        if (!okType) { UI.fieldError(form, "document", "Use a PDF, JPG or PNG"); return; }
        if (f.size > 5 * 1024 * 1024) { UI.fieldError(form, "document", "That file is over 5 MB"); return; }
        file = f;
        UI.fieldError(form, "document", "");
        pill.innerHTML = '<div class="filepill">' + UI.icon("box", 14) + UI.esc(f.name) +
          '<span class="num">' + Math.round(f.size / 1024) + ' KB</span></div>';
      };
      drop.addEventListener("click", () => input.click());
      drop.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } });
      input.addEventListener("change", e => take(e.target.files[0]));
      ["dragenter", "dragover"].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add("over"); }));
      ["dragleave", "drop"].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove("over"); }));
      drop.addEventListener("drop", e => take(e.dataTransfer.files[0]));
    }

    async function submit() {
      UI.clearErrors(form);
      const p = {
        name: form.name.value.trim(), phone: form.phone.value.trim(),
        email: existing ? existing.email : form.email.value.trim().toLowerCase(),
        licence_number: form.licence_number.value.trim(),
        vehicle_type: form.vehicle_type.value, vehicle_label: VEHICLES[form.vehicle_type.value].label,
        plate: form.plate.value.trim().toUpperCase(), capacity_kg: Number(form.capacity_kg.value)
      };
      let ok = true;
      const bad = (f, msg) => { UI.fieldError(form, f, msg); ok = false; };
      if (!p.name) bad("name", "Full name is required");
      if (!p.phone) bad("phone", "Phone number is required");
      else if (p.phone.replace(/\D/g, "").length < 10) bad("phone", "Enter at least 10 digits");
      if (!p.email) bad("email", "Email address is required");
      else if (!/^\S+@\S+\.\S+$/.test(p.email)) bad("email", "That does not look like an email address");
      if (!p.licence_number) bad("licence_number", "Licence number is required");
      if (!p.plate) bad("plate", "Registration is required");
      if (!p.capacity_kg || p.capacity_kg <= 0) bad("capacity_kg", "Capacity must be above zero");
      if (!existing && !file) bad("document", "Attach the licence document");
      if (!ok) return;

      save.disabled = true;
      save.innerHTML = '<span class="spin"></span>Saving…';
      try {
        if (existing) {
          await driverService.update(existing.id, {
            name: p.name, phone: p.phone,
            licence: Object.assign({}, existing.licence, { number: p.licence_number }),
            vehicle: { type: p.vehicle_type, label: p.vehicle_label, plate: p.plate,
                       capacity_kg: p.capacity_kg, speed_kmph: existing.vehicle.speed_kmph || 20 }
          });
          m.close();
          UI.toast("Driver updated");
        } else {
          const mode = (form.querySelector('input[name="mode"]:checked') || {}).value || "invite";
          const result = await accountService.createDriver(p, mode, file);
          m.close();
          Credentials.show(result, p.name);
        }
        load();
      } catch (e) {
        UI.fieldError(form, "form", e.message);
        save.disabled = false;
        save.textContent = existing ? "Save changes" : "Create account";
      }
    }
    save.addEventListener("click", submit);
    form.addEventListener("submit", e => { e.preventDefault(); submit(); });
  }

  /* --------------------------------------------------- licence review -- */
  function openLicence(d) {
    const l = d.licence || {};
    const doc = l.document;
    const held = MockApi.heldDocument(d.id);
    const m = UI.modal({
      title: "Licence verification · " + d.name,
      body:
        '<div class="row" style="justify-content:space-between;margin-bottom:14px">' +
          licenceChip(l) + '<span class="muted num" style="font-size:12px">' + UI.esc(l.number || "no number on file") + '</span></div>' +
        '<dl class="dl">' +
          '<dt>Document</dt><dd>' + (doc
              ? UI.esc(doc.name) + ' <span class="muted num" style="font-size:11.5px">' +
                (doc.size_kb ? doc.size_kb + " KB · " : "") + 'uploaded ' + UI.when(doc.uploaded_at) + '</span>' +
                (held ? '<br><button class="btn btn-sm" style="margin-top:6px" data-open-doc>Open the file</button>'
                      : '<br><span class="muted" style="font-size:11.5px">Not downloadable here — the backend serves it through a signed URL.</span>')
              : '<span class="muted">Nothing uploaded</span>') + '</dd>' +
          '<dt>Last review</dt><dd>' + (l.reviewed_at
              ? UI.when(l.reviewed_at) + ' by <span class="num">' + UI.esc(l.reviewed_by || "—") + '</span>'
              : 'Not reviewed yet') + '</dd>' +
          (l.note ? '<dt>Note</dt><dd>' + UI.esc(l.note) + '</dd>' : '') +
        '</dl>' +
        '<div class="panel-note" style="margin:14px 0">' + UI.icon("alert", 14) +
          '<span>Uploading a document verifies nothing. Record a decision only after checking it against the issuing ' +
          'authority, or connect a verification provider through the backend.</span></div>' +
        '<form id="revform">' +
          '<div class="field"><label>Decision <span class="req">*</span></label><div class="radios">' +
            '<label><input type="radio" name="dec" value="verified"><span>Verified<small>Cleared for assignment.</small></span></label>' +
            '<label><input type="radio" name="dec" value="resubmission_required"><span>Resubmission required<small>Ask for a clearer or valid document.</small></span></label>' +
            '<label><input type="radio" name="dec" value="rejected"><span>Rejected<small>Licence is not acceptable.</small></span></label>' +
          '</div><span class="err" data-err="dec"></span></div>' +
          '<div class="field"><label for="rnote">Note for the record</label>' +
            '<textarea class="input" id="rnote" placeholder="What you checked, or what is missing"></textarea></div>' +
          '<span class="err" data-err="form"></span>' +
        '</form>',
      footer: '<button class="btn" data-close>Cancel</button>' +
              '<button class="btn btn-primary" data-save>Record decision</button>'
    });

    const openDoc = m.el.querySelector("[data-open-doc]");
    if (openDoc) openDoc.addEventListener("click", () => {
      const url = URL.createObjectURL(held);
      window.open(url, "_blank", "noopener");
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    });

    m.el.querySelector("[data-save]").addEventListener("click", async e => {
      const form = m.el.querySelector("#revform");
      UI.clearErrors(form);
      const dec = (form.querySelector('input[name="dec"]:checked') || {}).value;
      if (!dec) { UI.fieldError(form, "dec", "Choose a decision"); return; }
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.innerHTML = '<span class="spin"></span>Recording…';
      try {
        await accountService.recordLicenceReview(d.id, dec, form.querySelector("#rnote").value.trim());
        m.close();
        UI.toast("Verification recorded: " + LIC_LABEL[dec].toLowerCase());
        load();
      } catch (err) {
        UI.fieldError(form, "form", err.message);
        btn.disabled = false;
        btn.textContent = "Record decision";
      }
    });
  }

  async function toggleAccount(d) {
    const u = userFor(d);
    if (!u) { UI.toast("No login account is linked to this driver.", { error: true }); return; }
    const off = d.account_status !== "suspended";
    const yes = await UI.confirmDialog({
      title: (off ? "Deactivate " : "Activate ") + d.name + "?",
      body: off ? "They cannot sign in and will not be given new deliveries. Open deliveries stay on their run until dispatch moves them."
                : "They can sign in again. They still need a verified licence before work is assigned.",
      confirm: off ? "Deactivate" : "Activate"
    });
    if (!yes) return;
    try {
      await accountService.setStatus(u.id, off ? "suspended" : "active");
      UI.toast(off ? "Driver deactivated" : "Driver activated");
      load();
    } catch (e) { UI.toast(e.message, { error: true }); }
  }

  /* ------------------------------------------------------------ events -- */
  $("#add").addEventListener("click", () => openDriverForm(null));
  $("#q").addEventListener("input", e => { filters.search = e.target.value; render(); });
  $$(".seg [data-f]").forEach(b => b.addEventListener("click", () => {
    filters.availability = b.dataset.f;
    $$(".seg [data-f]").forEach(x => x.setAttribute("aria-pressed", String(x === b)));
    render();
  }));
  const licSel = $("#licfilter");
  if (licSel) licSel.addEventListener("change", e => { filters.licence = e.target.value; render(); });

  document.addEventListener("click", e => {
    const btn = e.target.closest("[data-act]");
    if (btn) {
      const id = btn.dataset.id || (btn.closest("tr") && btn.closest("tr").dataset.id);
      const d = drivers.find(x => x.id === id);
      if (!d) return;
      if (btn.dataset.act === "view") openProfile(d.id);
      if (btn.dataset.act === "edit") openDriverForm(d);
      if (btn.dataset.act === "licence") openLicence(d);
      if (btn.dataset.act === "toggle") toggleAccount(d);
      return;
    }
    if (e.target.closest("[data-retry]")) load();
  });

  load();
})();
