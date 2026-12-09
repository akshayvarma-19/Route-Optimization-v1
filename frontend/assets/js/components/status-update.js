/* ============================================================================
   status-update.js — the sheet a driver uses to move a delivery forward.

   Only the transitions in CONFIG.DRIVER_TRANSITIONS are offered, so a driver
   cannot skip a step. Failures ask for a reason before they are sent.
   ========================================================================== */
window.StatusUpdate = (function () {
  "use strict";

  function open(order, onDone) {
    const next = CONFIG.DRIVER_TRANSITIONS[order.status] || [];
    if (!next.length) {
      UI.toast("This delivery is " + UI.STATUS_LABEL[order.status].toLowerCase() + " — nothing left to update.");
      return;
    }
    const m = UI.modal({
      title: "Update " + order.id,
      body:
        '<p class="muted" style="margin-bottom:14px">' + UI.esc(order.customer_name) + ' · ' +
          UI.esc(order.area || order.delivery_address) + '</p>' +
        '<div class="row" style="margin-bottom:16px">Current: ' + UI.chip(order.status) + '</div>' +
        '<div class="statusgrid">' + next.map(s =>
          '<button class="btn' + (s === "delivered" ? " btn-primary" : (s === "failed" ? "" : " btn-accent")) +
          '" data-to="' + s + '">' + UI.icon(s === "failed" ? "x" : (s === "delivered" ? "check" : "truck"), 15) +
          UI.STATUS_LABEL[s] + '</button>').join("") + '</div>' +
        '<div id="reasonbox" hidden style="margin-top:16px">' +
          '<div class="field"><label for="reason">Why could it not be delivered? <span class="req">*</span></label>' +
            '<select class="input" id="reason" name="reason">' +
              '<option value="">Choose a reason…</option>' +
              CONFIG.FAILURE_REASONS.map(r => '<option>' + UI.esc(r) + '</option>').join("") +
            '</select><span class="err" data-err="reason"></span></div>' +
          '<div class="field"><label for="note">Note for dispatch</label>' +
            '<textarea class="input" id="note" placeholder="Optional"></textarea></div>' +
          '<button class="btn btn-primary btn-block" data-confirm-fail>Report failed delivery</button>' +
        '</div>' +
        '<span class="err" data-err="form" style="margin-top:12px"></span>',
      footer: '<button class="btn" data-close>Close</button>'
    });

    const form = m.el;
    async function send(status, reason) {
      form.querySelectorAll("[data-to],[data-confirm-fail]").forEach(b => b.disabled = true);
      try {
        await orderService.updateStatus(order.id, status, reason);
        m.close();
        UI.toast(order.id + " marked " + UI.STATUS_LABEL[status].toLowerCase());
        if (onDone) onDone();
      } catch (e) {
        UI.fieldError(form, "form", e.message);
        form.querySelectorAll("[data-to],[data-confirm-fail]").forEach(b => b.disabled = false);
      }
    }

    m.el.addEventListener("click", e => {
      const to = e.target.closest("[data-to]");
      if (to) {
        if (to.dataset.to === "failed") {
          m.el.querySelector("#reasonbox").hidden = false;
          m.el.querySelector("#reason").focus();
          return;
        }
        send(to.dataset.to);
        return;
      }
      if (e.target.closest("[data-confirm-fail]")) {
        const reason = m.el.querySelector("#reason").value;
        const note = m.el.querySelector("#note").value.trim();
        if (!reason) { UI.fieldError(m.el, "reason", "Pick a reason so dispatch can act on it"); return; }
        send("failed", note ? reason + " — " + note : reason);
      }
    });
  }

  return { open };
})();
