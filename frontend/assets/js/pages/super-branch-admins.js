/* ============================================================================
   super-branch-admins.js — create, edit, reset and deactivate branch admins.
   Only a super admin reaches this page.
   ========================================================================== */
(function () {
  "use strict";
  const session = Shell.mount({ roles: "super_admin", active: "branch-admins.html", section: "super" });
  if (!session) return;

  const $ = s => document.querySelector(s);
  const $$ = s => Array.from(document.querySelectorAll(s));
  const tbody = $("#tbl tbody");
  let admins = [], branches = [], filters = { search: "", status: "all", branch_id: "" };

  const preselect = new URLSearchParams(location.search).get("branch");
  if (preselect) filters.branch_id = preselect;

  const branchName = id => (branches.find(b => b.id === id) || {}).name || "—";

  function row(u) {
    const canToggle = u.id !== session.user_id;
    return '<tr data-id="' + u.id + '">' +
      '<td><b>' + UI.esc(u.name) + '</b><br><span class="muted num" style="font-size:11.5px">' + u.id + '</span></td>' +
      '<td>' + UI.esc(u.email) + '</td>' +
      '<td class="num">' + UI.esc(u.phone || "—") + '</td>' +
      '<td>' + UI.esc(branchName(u.branch_id)) + '</td>' +
      '<td>' + statusChip(u.status) + '</td>' +
      '<td class="num">' + (u.last_login ? UI.when(u.last_login) : "never") + '</td>' +
      '<td><div class="actions">' +
        '<button class="btn btn-sm" data-act="edit">Edit</button>' +
        '<button class="btn btn-sm" data-act="reset" title="Issue a new temporary password">Reset</button>' +
        (canToggle
          ? '<button class="btn btn-sm" data-act="toggle">' + (u.status === "suspended" ? "Activate" : "Deactivate") + '</button>'
          : '<button class="btn btn-sm" disabled title="You cannot deactivate your own account">Deactivate</button>') +
      '</div></td></tr>';
  }

  function statusChip(s) {
    const map = { active: "assigned", invited: "picked_up", pending_setup: "pending", suspended: "cancelled" };
    const label = { active: "Active", invited: "Invited", pending_setup: "Setup pending", suspended: "Deactivated" };
    return '<span class="chip chip-' + (map[s] || "pending") + '">' + UI.esc(label[s] || s) + '</span>';
  }

  function render() {
    const list = admins.filter(u => {
      if (filters.status !== "all" && u.status !== filters.status) return false;
      if (filters.branch_id && u.branch_id !== filters.branch_id) return false;
      if (filters.search) {
        const q = filters.search.toLowerCase();
        if (![u.name, u.email, u.phone, branchName(u.branch_id)].join(" ").toLowerCase().includes(q)) return false;
      }
      return true;
    });
    tbody.innerHTML = list.length
      ? list.map(row).join("")
      : '<tr><td colspan="7">' + UI.empty("No branch admins match",
          admins.length ? "Clear the filters to see all accounts." : "Create the first one with the button above.") + '</td></tr>';
    $("#shown").textContent = list.length + " of " + admins.length;
    $("#count").textContent = admins.length + " accounts";
  }

  async function load() {
    tbody.innerHTML = '<tr><td colspan="7">' + UI.loading("Loading accounts…") + '</td></tr>';
    try {
      [admins, branches] = await Promise.all([
        accountService.listUsers({ role: "branch_admin" }),
        branchService.list()
      ]);
      $("#branch").innerHTML = '<option value="">All branches</option>' +
        branches.map(b => '<option value="' + b.id + '"' + (filters.branch_id === b.id ? " selected" : "") + '>' +
          UI.esc(b.name) + '</option>').join("");
      render();
    } catch (e) {
      tbody.innerHTML = '<tr><td colspan="7">' + UI.failure(e, "Try again") + '</td></tr>';
    }
  }

  /* ------------------------------------------------------------- forms -- */
  function formHtml(u) {
    u = u || {};
    return '<form id="adminform" novalidate>' +
      '<div class="grid2">' +
        '<div class="field"><label for="a-name">Full name <span class="req">*</span></label>' +
          '<input class="input" id="a-name" name="name" value="' + UI.esc(u.name || "") + '">' +
          '<span class="err" data-err="name"></span></div>' +
        '<div class="field"><label for="a-phone">Phone number <span class="req">*</span></label>' +
          '<input class="input" id="a-phone" name="phone" inputmode="tel" value="' + UI.esc(u.phone || "") + '">' +
          '<span class="err" data-err="phone"></span></div>' +
      '</div>' +
      '<div class="field"><label for="a-email">Email address <span class="req">*</span></label>' +
        '<input class="input" id="a-email" name="email" type="email" value="' + UI.esc(u.email || "") + '"' +
          (u.id ? " disabled" : "") + '>' +
        '<span class="err" data-err="email"></span>' +
        (u.id ? '<span class="hint">The sign-in address cannot be changed here.</span>' : '') + '</div>' +
      '<div class="field"><label for="a-branch">Assigned branch <span class="req">*</span></label>' +
        '<select class="input" id="a-branch" name="branch_id">' +
          '<option value="">Choose a branch…</option>' +
          branches.filter(b => b.active || b.id === u.branch_id).map(b =>
            '<option value="' + b.id + '"' + (u.branch_id === b.id ? " selected" : "") + '>' + UI.esc(b.name) + '</option>').join("") +
        '</select><span class="err" data-err="branch_id"></span>' +
        '<span class="hint">This admin will only ever see this branch.</span></div>' +
      (u.id ? '' :
        '<div class="field"><label>How should they get in? <span class="req">*</span></label>' +
          '<div class="radios">' +
            '<label><input type="radio" name="mode" value="invite" checked><span>Send a setup invitation' +
              '<small>No password is created. They set their own from the link.</small></span></label>' +
            '<label><input type="radio" name="mode" value="temp"><span>Issue a temporary password' +
              '<small>Shown once, on screen. They must change it at first sign-in.</small></span></label>' +
          '</div></div>') +
      '<span class="err" data-err="form"></span></form>';
  }

  function openForm(existing) {
    const m = UI.modal({
      title: existing ? "Edit " + existing.name : "Create branch admin",
      body: formHtml(existing),
      footer: '<button class="btn" data-close>Cancel</button>' +
              '<button class="btn btn-primary" data-save>' + (existing ? "Save changes" : "Create account") + '</button>'
    });
    const form = m.el.querySelector("#adminform");
    const save = m.el.querySelector("[data-save]");

    async function submit() {
      UI.clearErrors(form);
      const p = {
        name: form.name.value.trim(), phone: form.phone.value.trim(),
        email: existing ? existing.email : form.email.value.trim().toLowerCase(),
        branch_id: form.branch_id.value
      };
      let ok = true;
      const bad = (f, msg) => { UI.fieldError(form, f, msg); ok = false; };
      if (!p.name) bad("name", "Full name is required");
      if (!p.phone) bad("phone", "Phone number is required");
      else if (p.phone.replace(/\D/g, "").length < 10) bad("phone", "Enter at least 10 digits");
      if (!p.email) bad("email", "Email address is required");
      else if (!/^\S+@\S+\.\S+$/.test(p.email)) bad("email", "That does not look like an email address");
      if (!p.branch_id) bad("branch_id", "Choose the branch this admin will run");
      if (!ok) return;

      save.disabled = true;
      save.innerHTML = '<span class="spin"></span>Saving…';
      try {
        if (existing) {
          await accountService.updateUser(existing.id, { name: p.name, phone: p.phone, branch_id: p.branch_id });
          m.close();
          UI.toast("Account updated");
        } else {
          const mode = (form.querySelector('input[name="mode"]:checked') || {}).value || "invite";
          const result = await accountService.createBranchAdmin(p, mode);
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

  async function resetFor(u) {
    const m = UI.modal({
      title: "Reset password for " + u.name,
      body: '<p class="muted" style="margin-bottom:14px">Their current password stops working immediately. ' +
        'They will have to set a new one at next sign-in.</p>' +
        '<div class="radios">' +
          '<label><input type="radio" name="rmode" value="invite" checked><span>Send a new setup invitation</span></label>' +
          '<label><input type="radio" name="rmode" value="temp"><span>Issue a temporary password</span></label>' +
        '</div>',
      footer: '<button class="btn" data-close>Cancel</button>' +
              '<button class="btn btn-primary" data-go>Reset password</button>'
    });
    m.el.querySelector("[data-go]").addEventListener("click", async e => {
      const mode = (m.el.querySelector('input[name="rmode"]:checked') || {}).value;
      e.currentTarget.disabled = true;
      e.currentTarget.innerHTML = '<span class="spin"></span>Working…';
      try {
        const result = await accountService.resetPassword(u.id, mode);
        m.close();
        Credentials.showReset(result, u.name);
        load();
      } catch (err) { UI.toast(err.message, { error: true }); m.close(); }
    });
  }

  async function toggle(u) {
    const turningOff = u.status !== "suspended";
    const yes = await UI.confirmDialog({
      title: (turningOff ? "Deactivate " : "Activate ") + u.name + "?",
      body: turningOff
        ? "They will not be able to sign in. Their branch's orders and drivers are untouched."
        : "They will be able to sign in again with their existing password.",
      confirm: turningOff ? "Deactivate" : "Activate"
    });
    if (!yes) return;
    try {
      await accountService.setStatus(u.id, turningOff ? "suspended" : "active");
      UI.toast(turningOff ? "Account deactivated" : "Account activated");
      load();
    } catch (e) { UI.toast(e.message, { error: true }); }
  }

  /* ------------------------------------------------------------ events -- */
  $("#add").addEventListener("click", () => openForm(null));
  $("#q").addEventListener("input", e => { filters.search = e.target.value; render(); });
  $("#branch").addEventListener("change", e => { filters.branch_id = e.target.value; render(); });
  $$(".seg [data-f]").forEach(b => b.addEventListener("click", () => {
    filters.status = b.dataset.f;
    $$(".seg [data-f]").forEach(x => x.setAttribute("aria-pressed", String(x === b)));
    render();
  }));
  tbody.addEventListener("click", e => {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const u = admins.find(x => x.id === btn.closest("tr").dataset.id);
    if (!u) return;
    if (btn.dataset.act === "edit") openForm(u);
    if (btn.dataset.act === "reset") resetFor(u);
    if (btn.dataset.act === "toggle") toggle(u);
  });
  document.addEventListener("click", e => { if (e.target.closest("[data-retry]")) load(); });

  load();
})();
