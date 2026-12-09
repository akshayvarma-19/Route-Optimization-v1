/* ============================================================================
   super-branches.js — the configurable branch list.
   ========================================================================== */
(function () {
  "use strict";
  const session = Shell.mount({ roles: "super_admin", active: "branches.html", section: "super" });
  if (!session) return;

  const $ = s => document.querySelector(s);
  const tbody = $("#tbl tbody");
  let rows = [];

  function render() {
    tbody.innerHTML = rows.length ? rows.map(b =>
      '<tr data-id="' + b.id + '">' +
        '<td><b>' + UI.esc(b.name) + '</b><br><span class="muted num" style="font-size:11.5px">' + b.id + '</span></td>' +
        '<td class="num">' + UI.esc(b.code) + '</td>' +
        '<td class="num">' + b.admins + '</td>' +
        '<td class="num">' + b.drivers + '</td>' +
        '<td class="num">' + b.orders + '</td>' +
        '<td>' + (b.active ? '<span class="chip chip-assigned">Active</span>'
                           : '<span class="chip chip-cancelled">Inactive</span>') + '</td>' +
        '<td><div class="actions">' +
          '<a class="btn btn-sm" href="../admin/overview.html?branch=' + b.id + '">Open</a>' +
          '<button class="btn btn-sm" data-act="rename">Rename</button>' +
          '<button class="btn btn-sm" data-act="toggle">' + (b.active ? "Deactivate" : "Activate") + '</button>' +
        '</div></td></tr>').join("")
      : '<tr><td colspan="7">' + UI.empty("No branches yet", "Add the first one with the button above.") + '</td></tr>';
    $("#count").textContent = rows.filter(b => b.active).length + " active of " + rows.length;
  }

  async function load() {
    tbody.innerHTML = '<tr><td colspan="7">' + UI.loading("Loading branches…") + '</td></tr>';
    try { rows = await branchService.summary(); render(); }
    catch (e) { tbody.innerHTML = '<tr><td colspan="7">' + UI.failure(e, "Try again") + '</td></tr>'; }
  }

  function openForm(existing) {
    const m = UI.modal({
      title: existing ? "Rename " + existing.name : "Add branch",
      body: '<form id="bform" novalidate>' +
        '<div class="field"><label for="b-name">Branch name <span class="req">*</span></label>' +
          '<input class="input" id="b-name" name="name" value="' + UI.esc(existing ? existing.name : "") + '" placeholder="Coimbatore">' +
          '<span class="err" data-err="name"></span></div>' +
        (existing ? '' :
          '<div class="field"><label for="b-code">Short code <span class="req">*</span></label>' +
            '<input class="input" id="b-code" name="code" maxlength="3" placeholder="CJB" style="text-transform:uppercase">' +
            '<span class="err" data-err="code"></span>' +
            '<span class="hint">Three letters, used in the branch ID.</span></div>') +
        '<span class="err" data-err="form"></span></form>',
      footer: '<button class="btn" data-close>Cancel</button>' +
              '<button class="btn btn-primary" data-save>' + (existing ? "Save" : "Add branch") + '</button>'
    });
    const form = m.el.querySelector("#bform");
    const save = m.el.querySelector("[data-save]");
    save.addEventListener("click", async () => {
      UI.clearErrors(form);
      const name = form.name.value.trim();
      const code = existing ? existing.code : form.code.value.trim().toUpperCase();
      let ok = true;
      if (!name) { UI.fieldError(form, "name", "Branch name is required"); ok = false; }
      if (!existing && !/^[A-Z]{3}$/.test(code)) { UI.fieldError(form, "code", "Three letters, A–Z"); ok = false; }
      if (!ok) return;
      save.disabled = true;
      save.innerHTML = '<span class="spin"></span>Saving…';
      try {
        if (existing) await branchService.update(existing.id, { name });
        else await branchService.create({ name, code });
        m.close();
        UI.toast(existing ? "Branch renamed" : "Branch added");
        load();
      } catch (e) {
        UI.fieldError(form, "form", e.message);
        save.disabled = false;
        save.textContent = existing ? "Save" : "Add branch";
      }
    });
  }

  async function toggle(b) {
    const off = b.active;
    const yes = await UI.confirmDialog({
      title: (off ? "Deactivate " : "Activate ") + b.name + "?",
      body: off ? "It stops appearing as a choice for new accounts. Existing data stays."
                : "It becomes selectable again when creating accounts.",
      confirm: off ? "Deactivate" : "Activate"
    });
    if (!yes) return;
    try { await branchService.setActive(b.id, !off); UI.toast("Branch updated"); load(); }
    catch (e) { UI.toast(e.message, { error: true, ms: 4200 }); }
  }

  $("#add").addEventListener("click", () => openForm(null));
  tbody.addEventListener("click", e => {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const b = rows.find(x => x.id === btn.closest("tr").dataset.id);
    if (!b) return;
    if (btn.dataset.act === "rename") openForm(b);
    if (btn.dataset.act === "toggle") toggle(b);
  });
  document.addEventListener("click", e => { if (e.target.closest("[data-retry]")) load(); });

  load();
})();
