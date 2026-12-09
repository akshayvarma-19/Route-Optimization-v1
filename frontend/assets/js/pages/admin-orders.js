/* ============================================================================
   admin-orders.js — manual entry, CSV import with preview, and the order table.

   The admin never picks a driver here. New orders sit as Pending until a batch
   is submitted; the backend assigns and optimises, and this page shows what
   came back.
   ========================================================================== */
(function () {
  "use strict";
  const session = Shell.mount({ roles: ["branch_admin", "super_admin"], active: "orders.html", section: "branch" });
  if (!session) return;
  let BRANCH = Session.branchId(session, (MockData.branches[0] || {}).id);

  const $ = s => document.querySelector(s);
  const tbody = $("#tbl tbody");
  let orders = [], drivers = [], branch = null, filters = { search: "", status: "all", driver_id: "" };

  const params = new URLSearchParams(location.search);
  if (params.get("driver")) filters.driver_id = params.get("driver");

  /* ------------------------------------------------------------- table -- */
  function row(o) {
    const driver = drivers.find(d => d.id === o.driver_id);
    return '<tr data-id="' + o.id + '">' +
      '<td><span class="num">' + UI.esc(o.id) + '</span>' +
        (o.priority === "express" ? ' ' + UI.priorityChip("express") : '') + '</td>' +
      '<td><b>' + UI.esc(o.customer_name) + '</b><br><span class="muted num" style="font-size:11.5px">' +
        UI.esc(o.customer_phone || "no phone") + '</span></td>' +
      '<td>' + UI.esc(o.area || "—") + '<br><span class="muted" style="font-size:11.5px">' +
        UI.esc(o.delivery_address || "") + '</span></td>' +
      '<td>' + (driver ? UI.esc(driver.name) + '<br><span class="muted num" style="font-size:11.5px">' +
        driver.id + (o.seq ? " · stop " + o.seq : "") + '</span>' : '<span class="muted">Unassigned</span>') + '</td>' +
      '<td>' + UI.chip(o.status) + (o.eta ? '<br><span class="muted num" style="font-size:11.5px">ETA ' + o.eta + '</span>' : '') + '</td>' +
      '<td><div class="actions">' +
        '<button class="btn btn-sm" data-act="view" title="View details">' + UI.icon("eye", 13) + '</button>' +
        '<button class="btn btn-sm" data-act="edit" title="Edit order">' + UI.icon("edit", 13) + '</button>' +
        '<button class="btn btn-sm" data-act="cancel" title="Cancel order"' +
          (["delivered", "cancelled"].includes(o.status) ? " disabled" : "") + '>' + UI.icon("x", 13) + '</button>' +
      '</div></td></tr>';
  }

  function render() {
    const list = orders.filter(o => {
      if (filters.status !== "all" && o.status !== filters.status) return false;
      if (filters.driver_id && o.driver_id !== filters.driver_id) return false;
      if (filters.search) {
        const q = filters.search.toLowerCase();
        if (![o.id, o.customer_name, o.area, o.delivery_address, o.driver_id].join(" ").toLowerCase().includes(q)) return false;
      }
      return true;
    });
    tbody.innerHTML = list.length
      ? list.map(row).join("")
      : '<tr><td colspan="6">' + UI.empty("No orders match", "Clear the search or pick another status.") + '</td></tr>';
    $("#shown").textContent = list.length + " of " + orders.length + " orders";
    $("#count").textContent = orders.length + " orders today";

    const pending = orders.filter(o => o.status === "pending");
    $("#batchcard").hidden = pending.length === 0;
    $("#batchtitle").textContent = pending.length + " order" + (pending.length === 1 ? "" : "s") + " waiting to be dispatched";
    $("#dispatch").textContent = "Send " + pending.length + " for optimisation";
  }

  async function load() {
    BRANCH = (await Shell.branchBar(session, null)) || BRANCH;
    tbody.innerHTML = '<tr><td colspan="6">' + UI.loading("Loading orders…") + '</td></tr>';
    try {
      [orders, drivers, branch] = await Promise.all([
        orderService.list({ branch_id: BRANCH }), driverService.list({ branch_id: BRANCH }),
        branchService.get(BRANCH)]);
      $("#driver").innerHTML = '<option value="">All drivers</option>' +
        drivers.map(d => '<option value="' + d.id + '"' + (filters.driver_id === d.id ? " selected" : "") + '>' +
          UI.esc(d.name) + '</option>').join("");
      render();
    } catch (e) {
      tbody.innerHTML = '<tr><td colspan="6">' + UI.failure(e, "Try again") + '</td></tr>';
    }
  }

  /* ------------------------------------------------------------- forms -- */
  function formHtml(o) {
    o = o || {};
    const win = o.time_window || "any", pri = o.priority || "standard";
    return '<form id="orderform" novalidate>' +
      '<div class="field"><label>Order ID</label>' +
        '<input class="input" value="' + UI.esc(o.id || "Generated when saved") + '" disabled></div>' +
      '<div class="grid2">' +
        '<div class="field"><label for="f-name">Customer name <span class="req">*</span></label>' +
          '<input class="input" id="f-name" name="customer_name" value="' + UI.esc(o.customer_name || "") + '">' +
          '<span class="err" data-err="customer_name"></span></div>' +
        '<div class="field"><label for="f-phone">Customer phone <span class="req">*</span></label>' +
          '<input class="input" id="f-phone" name="customer_phone" inputmode="tel" value="' + UI.esc(o.customer_phone || "") + '">' +
          '<span class="err" data-err="customer_phone"></span></div>' +
      '</div>' +
      '<div class="field"><label for="f-pickup">Pickup address</label>' +
        '<input class="input" id="f-pickup" name="pickup_address" value="' +
          UI.esc(o.pickup_address || (branch && branch.depot ? branch.depot.name + ", " + branch.depot.address : "")) + '"></div>' +
      '<div class="field"><label for="f-addr">Delivery address <span class="req">*</span></label>' +
        '<textarea class="input" id="f-addr" name="delivery_address">' + UI.esc(o.delivery_address || "") + '</textarea>' +
        '<span class="err" data-err="delivery_address"></span></div>' +
      '<div class="grid2">' +
        '<div class="field"><label for="f-area">Area</label>' +
          '<input class="input" id="f-area" name="area" value="' + UI.esc(o.area || "") + '"></div>' +
        '<div class="field"><label for="f-pin">Pincode</label>' +
          '<input class="input" id="f-pin" name="pincode" inputmode="numeric" value="' + UI.esc(o.pincode || "") + '">' +
          '<span class="err" data-err="pincode"></span></div>' +
      '</div>' +
      '<div class="grid2">' +
        '<div class="field"><label for="f-lat">Latitude</label>' +
          '<input class="input" id="f-lat" name="lat" inputmode="decimal" value="' + UI.esc(o.lat || "") + '">' +
          '<span class="err" data-err="lat"></span></div>' +
        '<div class="field"><label for="f-lng">Longitude</label>' +
          '<input class="input" id="f-lng" name="lng" inputmode="decimal" value="' + UI.esc(o.lng || "") + '">' +
          '<span class="err" data-err="lng"></span></div>' +
      '</div>' +
      '<p class="hint" style="margin:-6px 0 14px">Coordinates are optional — the backend geocodes the address. Without them the stop cannot be drawn on the map.</p>' +
      '<div class="grid2">' +
        '<div class="field"><label for="f-weight">Package weight (kg) <span class="req">*</span></label>' +
          '<input class="input" id="f-weight" name="weight_kg" inputmode="decimal" value="' + UI.esc(o.weight_kg || "") + '">' +
          '<span class="err" data-err="weight_kg"></span></div>' +
        '<div class="field"><label for="f-pri">Priority</label>' +
          '<select class="input" id="f-pri" name="priority">' +
            '<option value="standard"' + (pri === "standard" ? " selected" : "") + '>Standard</option>' +
            '<option value="express"' + (pri === "express" ? " selected" : "") + '>Express</option></select></div>' +
      '</div>' +
      '<div class="field"><label for="f-win">Delivery window</label>' +
        '<select class="input" id="f-win" name="time_window">' +
          '<option value="any"' + (win === "any" ? " selected" : "") + '>Any time</option>' +
          '<option value="am"' + (win === "am" ? " selected" : "") + '>Morning — by 12:00</option>' +
          '<option value="pm"' + (win === "pm" ? " selected" : "") + '>Afternoon — by 18:00</option>' +
        '</select></div>' +
      '<span class="err" data-err="form"></span></form>';
  }

  function readForm(form) {
    const v = n => (form[n] ? String(form[n].value).trim() : "");
    return {
      customer_name: v("customer_name"), customer_phone: v("customer_phone"),
      pickup_address: v("pickup_address"), delivery_address: v("delivery_address"),
      area: v("area"), pincode: v("pincode") ? Number(v("pincode")) : null,
      lat: v("lat") ? Number(v("lat")) : null, lng: v("lng") ? Number(v("lng")) : null,
      weight_kg: v("weight_kg") ? Number(v("weight_kg")) : null,
      priority: v("priority"), time_window: v("time_window")
    };
  }

  function validate(form, p) {
    UI.clearErrors(form);
    let ok = true;
    const bad = (f, m) => { UI.fieldError(form, f, m); ok = false; };
    if (!p.customer_name) bad("customer_name", "Customer name is required");
    if (!p.customer_phone) bad("customer_phone", "Customer phone is required");
    else if (p.customer_phone.replace(/\D/g, "").length < 10) bad("customer_phone", "Enter at least 10 digits");
    if (!p.delivery_address) bad("delivery_address", "Delivery address is required");
    if (p.pincode !== null && !/^\d{6}$/.test(String(p.pincode))) bad("pincode", "Pincode should be six digits");
    if (!p.weight_kg || !(p.weight_kg > 0)) bad("weight_kg", "Enter a weight above zero");
    if (p.lat !== null && (!isFinite(p.lat) || p.lat < -90 || p.lat > 90)) bad("lat", "Latitude must be between -90 and 90");
    if (p.lng !== null && (!isFinite(p.lng) || p.lng < -180 || p.lng > 180)) bad("lng", "Longitude must be between -180 and 180");
    if ((p.lat === null) !== (p.lng === null)) bad("lat", "Give both coordinates or neither");
    return ok;
  }

  function openForm(existing) {
    const m = UI.modal({
      title: existing ? "Edit order " + existing.id : "Add new order",
      body: formHtml(existing),
      footer: '<button class="btn" data-close>Cancel</button>' +
              '<button class="btn btn-primary" data-save>' + (existing ? "Save changes" : "Create order") + '</button>'
    });
    const form = m.el.querySelector("#orderform");
    const save = m.el.querySelector("[data-save]");
    async function submit() {
      const payload = readForm(form);
      if (!validate(form, payload)) return;
      save.disabled = true;
      save.innerHTML = '<span class="spin"></span>Saving…';
      try {
        if (existing) await orderService.update(existing.id, payload);
        else await orderService.create(Object.assign({ branch_id: BRANCH }, payload));
        m.close();
        UI.toast(existing ? "Order updated" : "Order created and left as Pending");
        load();
      } catch (e) {
        UI.fieldError(form, "form", e.message);
        save.disabled = false;
        save.textContent = existing ? "Save changes" : "Create order";
      }
    }
    save.addEventListener("click", submit);
    form.addEventListener("submit", e => { e.preventDefault(); submit(); });
  }

  function openView(o) {
    const d = drivers.find(x => x.id === o.driver_id);
    UI.modal({
      title: "Order " + o.id,
      body: '<div class="row" style="justify-content:space-between;margin-bottom:14px">' +
          UI.chip(o.status) + UI.priorityChip(o.priority) + '</div>' +
        '<dl class="dl">' +
          '<dt>Customer</dt><dd>' + UI.esc(o.customer_name) + '</dd>' +
          '<dt>Phone</dt><dd class="num">' + UI.esc(o.customer_phone || "—") + '</dd>' +
          '<dt>Pickup</dt><dd>' + UI.esc(o.pickup_address || "—") + '</dd>' +
          '<dt>Delivery</dt><dd>' + UI.esc(o.delivery_address || "—") + '</dd>' +
          '<dt>Coordinates</dt><dd class="num">' + (o.lat ? o.lat + ", " + o.lng : "not geocoded") + '</dd>' +
          '<dt>Weight</dt><dd class="num">' + UI.esc(o.weight_kg) + ' kg</dd>' +
          '<dt>Window</dt><dd>' + ({ am:"Morning — by 12:00", pm:"Afternoon — by 18:00", any:"Any time" }[o.time_window] || "—") + '</dd>' +
          '<dt>Assigned driver</dt><dd>' + (d ? UI.esc(d.name) + ' <span class="muted num">' + d.id + '</span>' : "Unassigned") + '</dd>' +
          '<dt>Stop number</dt><dd class="num">' + (o.seq || "—") + '</dd>' +
          '<dt>ETA</dt><dd class="num">' + (o.eta || "—") + '</dd>' +
          (o.failure_reason ? '<dt>Failure reason</dt><dd>' + UI.esc(o.failure_reason) + '</dd>' : '') +
          (o.cancel_reason ? '<dt>Cancelled because</dt><dd>' + UI.esc(o.cancel_reason) + '</dd>' : '') +
        '</dl>',
      footer: '<button class="btn" data-close>Close</button>'
    });
  }

  async function cancelOrder(o) {
    const yes = await UI.confirmDialog({
      title: "Cancel order " + o.id + "?",
      body: "The order is removed from the run. The backend re-optimises the affected route on the next batch.",
      confirm: "Cancel order", cancel: "Keep it"
    });
    if (!yes) return;
    try { await orderService.cancel(o.id, "Cancelled by admin"); UI.toast("Order " + o.id + " cancelled"); load(); }
    catch (e) { UI.toast(e.message, { error: true }); }
  }

  /* -------------------------------------------------------- CSV import -- */
  function previewHtml(rows) {
    const valid = rows.filter(r => r.valid).length;
    const bad = rows.length - valid;
    const cols = ["customer_name", "customer_phone", "delivery_address", "lat", "lng", "weight_kg", "priority", "time_window"];
    return '<div class="row" style="margin-bottom:12px">' +
        '<span class="chip chip-assigned">' + valid + ' ready</span>' +
        (bad ? '<span class="chip chip-failed">' + bad + ' with errors</span>' : '') +
        '<span class="muted" style="font-size:12.5px">Rows with errors are left out of the submission.</span></div>' +
      '<div class="tablewrap" style="max-height:46vh"><table class="tbl"><thead><tr><th>Row</th>' +
        cols.map(c => '<th>' + c.replace(/_/g, " ") + '</th>').join("") + '</tr></thead><tbody>' +
      rows.map(r => '<tr' + (r.valid ? "" : ' style="background:var(--navy-06)"') + '>' +
        '<td class="num">' + r.line + (r.valid ? "" : " " + UI.icon("alert", 12)) + '</td>' +
        cols.map(c => '<td' + (r.errors[c] ? ' style="color:var(--navy);font-weight:600"' : '') + '>' +
          UI.esc(r.data[c] || "—") +
          (r.errors[c] ? '<br><span style="font-size:11px;font-weight:500">' + UI.esc(r.errors[c]) + '</span>' : '') +
          '</td>').join("") + '</tr>').join("") +
      '</tbody></table></div>';
  }

  function openImport(rows) {
    const valid = rows.filter(r => r.valid);
    const m = UI.modal({
      title: "Import preview", wide: true,
      body: previewHtml(rows),
      footer: '<button class="btn" data-close>Cancel</button>' +
        '<button class="btn btn-accent" data-send' + (valid.length ? "" : " disabled") + '>Import ' +
        valid.length + ' order' + (valid.length === 1 ? "" : "s") + '</button>'
    });
    const send = m.el.querySelector("[data-send]");
    if (!send) return;
    send.addEventListener("click", async () => {
      send.disabled = true;
      send.innerHTML = '<span class="spin"></span>Sending to the backend…';
      try {
        const result = await orderService.submitBatch(
          valid.map(r => Object.assign(CSV.toPayload(r), { branch_id: BRANCH })));
        m.body.innerHTML =
          '<p style="margin-bottom:12px"><b>' + result.accepted + ' orders accepted.</b> ' +
          'The backend assigned them and returned the sequence below.</p>' +
          (result.note ? '<div class="panel-note" style="margin-bottom:12px">' + UI.icon("alert", 14) +
            '<span>' + UI.esc(result.note) + '</span></div>' : '') +
          '<div class="tablewrap"><table class="tbl"><thead><tr><th>Order</th><th>Driver</th>' +
          '<th class="num">Stop</th><th class="num">ETA</th></tr></thead><tbody>' +
          result.assignments.map(a => {
            const d = drivers.find(x => x.id === a.driver_id);
            return '<tr><td class="num">' + UI.esc(a.order_id) + '</td><td>' + UI.esc(d ? d.name : a.driver_id) +
              '</td><td class="num">' + a.seq + '</td><td class="num">' + UI.esc(a.eta) + '</td></tr>';
          }).join("") + '</tbody></table></div>';
        m.footer.innerHTML = '<button class="btn btn-primary" data-close>Done</button>';
        UI.toast(result.accepted + " orders imported");
        load();
      } catch (e) {
        m.footer.innerHTML = '<button class="btn" data-close>Close</button>';
        m.body.insertAdjacentHTML("afterbegin",
          '<div class="panel-note" style="border-color:var(--navy);margin-bottom:12px">' + UI.icon("alert", 14) +
          '<span><b>Import failed.</b> ' + UI.esc(e.message) + '</span></div>');
      }
    });
  }

  $("#import").addEventListener("click", () => $("#file").click());
  $("#file").addEventListener("change", e => {
    const f = e.target.files[0];
    if (!f) return;
    if (!/\.csv$/i.test(f.name) && f.type !== "text/csv") {
      UI.toast("That is not a .csv file", { error: true });
      e.target.value = ""; return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const parsed = CSV.parse(String(reader.result));
      if (parsed.error) { UI.toast(parsed.error, { error: true, ms: 5000 }); e.target.value = ""; return; }
      openImport(CSV.validate(parsed.rows));
      e.target.value = "";
    };
    reader.onerror = () => UI.toast("The file could not be read", { error: true });
    reader.readAsText(f);
  });

  /* ------------------------------------------------------------ events -- */
  $("#add").addEventListener("click", () => openForm(null));
  $("#q").addEventListener("input", e => { filters.search = e.target.value; render(); });
  $("#status").addEventListener("change", e => { filters.status = e.target.value; render(); });
  $("#driver").addEventListener("change", e => { filters.driver_id = e.target.value; render(); });
  $("#dispatch").addEventListener("click", async () => {
    const pending = orders.filter(o => o.status === "pending");
    if (!pending.length) return;
    const btn = $("#dispatch");
    btn.disabled = true;
    btn.innerHTML = '<span class="spin"></span>Sending…';
    try {
      const res = await orderService.dispatchPending(pending.map(o => o.id));
      UI.toast(res.accepted + " orders assigned by the backend");
      load();
    } catch (e) {
      UI.toast(e.message, { error: true, ms: 4200 });
    } finally {
      btn.disabled = false;
    }
  });

  tbody.addEventListener("click", e => {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const id = btn.closest("tr").dataset.id;
    const o = orders.find(x => x.id === id);
    if (!o) return;
    if (btn.dataset.act === "view") openView(o);
    if (btn.dataset.act === "edit") openForm(o);
    if (btn.dataset.act === "cancel") cancelOrder(o);
  });
  document.addEventListener("click", e => { if (e.target.closest("[data-retry]")) load(); });

  load();
})();
