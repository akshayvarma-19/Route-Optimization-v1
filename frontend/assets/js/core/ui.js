/* ============================================================================
   ui.js — icons, chips, formatting, toasts, modals, loading and empty states.
   ========================================================================== */
window.UI = (function () {
  "use strict";

  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c =>
    ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));

  /* ----------------------------------------------------------- icons --- */
  const P = {
    grid:    '<path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"/>',
    box:     '<path d="M21 8.5 12 3 3 8.5v7L12 21l9-5.5z"/><path d="M3 8.5 12 14l9-5.5M12 14v7"/>',
    users:   '<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.2 2.7-5 6-5s6 1.8 6 5"/><path d="M16 5.5a3 3 0 0 1 0 5.6M18 20c0-2.4-.9-4-2.5-4.6"/>',
    map:     '<path d="M9 4 3 6.5v13L9 17l6 2.5 6-2.5v-13L15 6.5z"/><path d="M9 4v13M15 6.5v13"/>',
    home:    '<path d="M4 10.5 12 4l8 6.5V20H4z"/><path d="M9.5 20v-6h5v6"/>',
    list:    '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
    route:   '<circle cx="5" cy="18" r="2.4"/><circle cx="19" cy="6" r="2.4"/><path d="M7.4 17c4.6-.6 4-9 9.2-9.6"/>',
    user:    '<circle cx="12" cy="8" r="3.6"/><path d="M4.5 20c0-3.8 3.3-6 7.5-6s7.5 2.2 7.5 6"/>',
    check:   '<path d="M4 12.5 9.5 18 20 6.5"/>',
    x:       '<path d="M6 6l12 12M18 6 6 18"/>',
    plus:    '<path d="M12 5v14M5 12h14"/>',
    upload:  '<path d="M12 16V4M7.5 8.5 12 4l4.5 4.5"/><path d="M4 16v3.5h16V16"/>',
    search:  '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/>',
    truck:   '<path d="M3 7h11v9H3zM14 10h4l3 3v3h-7z"/><circle cx="7" cy="18" r="1.8"/><circle cx="17.5" cy="18" r="1.8"/>',
    clock:   '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    phone:   '<path d="M6 3h3l2 5-2.5 1.5a11 11 0 0 0 5 5L15 12l5 2v3a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 4 6.2 2 2 0 0 1 6 4z"/>',
    pin:     '<path d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11z"/><circle cx="12" cy="10" r="2.6"/>',
    alert:   '<path d="M12 4 2.5 20h19z"/><path d="M12 10v4.5M12 17.5h.01"/>',
    out:     '<path d="M14 4h5v16h-5"/><path d="M10 8l-4 4 4 4M6 12h9"/>',
    eye:     '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
    edit:    '<path d="M4 20h4l10-10-4-4L4 16z"/><path d="M13.5 6.5 17.5 10.5"/>',
    chevron: '<path d="M9 5l7 7-7 7"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 6.1"/><path d="M20 5v6h-6"/>'
  };
  function icon(name, size) {
    const d = P[name] || P.box, s = size || 16;
    return '<svg viewBox="0 0 24 24" width="' + s + '" height="' + s + '" fill="none" stroke="currentColor" ' +
           'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
  }

  /* ----------------------------------------------------------- labels -- */
  const STATUS_LABEL = {
    pending:"Pending", assigned:"Assigned", picked_up:"Picked up", in_transit:"In transit",
    delivered:"Delivered", failed:"Failed", cancelled:"Cancelled",
    available:"Available", delivering:"Delivering", offline:"Offline"
  };
  const STATUS_ICON = {
    delivered:"check", failed:"x", cancelled:"x", in_transit:"truck", picked_up:"box",
    assigned:"pin", pending:"clock", available:"check", delivering:"truck", offline:"clock"
  };
  function chip(status) {
    const k = status || "pending";
    return '<span class="chip chip-' + k + '">' + icon(STATUS_ICON[k] || "clock", 11) + esc(STATUS_LABEL[k] || k) + '</span>';
  }
  function priorityChip(p) {
    return '<span class="chip chip-' + (p === "express" ? "express" : "standard") + '">' +
           (p === "express" ? "Express" : "Standard") + '</span>';
  }
  const initials = n => String(n || "?").split(" ").map(w => w[0]).slice(0, 2).join("").toUpperCase();

  /* -------------------------------------------------------- formatting -- */
  const time = t => t || "—";
  function when(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    return isNaN(d) ? String(iso) : d.toLocaleString("en-IN", { day:"2-digit", month:"short", hour:"2-digit", minute:"2-digit" });
  }
  function ago(hhmm) {
    if (!hhmm) return "—";
    return hhmm + " today";
  }

  /* ------------------------------------------------------------ toast -- */
  function toast(msg, opts) {
    opts = opts || {};
    let t = document.getElementById("toast");
    if (!t) { t = document.createElement("div"); t.id = "toast"; t.setAttribute("role", "status"); document.body.appendChild(t); }
    t.className = "toast on" + (opts.error ? " err" : "");
    t.innerHTML = icon(opts.error ? "alert" : "check", 15) + "<span>" + esc(msg) + "</span>";
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove("on"), opts.ms || 2600);
  }

  /* ------------------------------------------------------------ modal -- */
  function modal(opts) {
    const host = document.createElement("div");
    host.className = "modal on";
    host.setAttribute("role", "dialog");
    host.setAttribute("aria-modal", "true");
    host.innerHTML =
      '<div class="box' + (opts.wide ? " wide" : "") + '">' +
        '<div class="box-h"><h2>' + esc(opts.title) + '</h2>' +
          '<button class="x" data-close aria-label="Close">' + icon("x", 18) + '</button></div>' +
        '<div class="box-b">' + (opts.body || "") + '</div>' +
        (opts.footer ? '<div class="box-f">' + opts.footer + '</div>' : '') +
      '</div>';
    document.body.appendChild(host);
    const close = () => { host.remove(); document.removeEventListener("keydown", onKey); };
    const onKey = e => { if (e.key === "Escape") close(); };
    host.addEventListener("click", e => {
      if (e.target === host || e.target.closest("[data-close]")) close();
    });
    document.addEventListener("keydown", onKey);
    const focusable = host.querySelector("input,select,textarea,button:not([data-close])");
    if (focusable) setTimeout(() => focusable.focus(), 30);
    return { el: host, close, body: host.querySelector(".box-b"), footer: host.querySelector(".box-f") };
  }
  function confirmDialog(opts) {
    return new Promise(resolve => {
      const m = modal({
        title: opts.title,
        body: '<p>' + esc(opts.body) + '</p>',
        footer: '<button class="btn" data-no>' + esc(opts.cancel || "Cancel") + '</button>' +
                '<button class="btn btn-primary" data-yes>' + esc(opts.confirm || "Confirm") + '</button>'
      });
      m.el.addEventListener("click", e => {
        if (e.target.closest("[data-yes]")) { m.close(); resolve(true); }
        else if (e.target.closest("[data-no]") || e.target.closest("[data-close]") || e.target === m.el) resolve(false);
      });
    });
  }

  /* ------------------------------------------------- states and errors -- */
  const loading = (text) => '<div class="loading"><span class="spin"></span>' + esc(text || "Loading…") + '</div>';
  const empty = (title, body) =>
    '<div class="empty"><b>' + esc(title) + '</b>' + (body ? esc(body) : "") + '</div>';
  function failure(err, retryLabel) {
    return '<div class="empty"><b>' + esc(err && err.message ? err.message : "Something went wrong") + '</b>' +
      (retryLabel ? '<button class="btn btn-sm" data-retry style="margin-top:10px">' + esc(retryLabel) + '</button>' : '') + '</div>';
  }

  /* ------------------------------------------------------- form errors -- */
  function fieldError(form, name, msg) {
    const input = form.querySelector('[name="' + name + '"]');
    const box = form.querySelector('[data-err="' + name + '"]');
    if (input) input.setAttribute("aria-invalid", msg ? "true" : "false");
    if (box) { box.textContent = msg || ""; box.classList.toggle("on", Boolean(msg)); }
  }
  function clearErrors(form) {
    form.querySelectorAll("[aria-invalid]").forEach(i => i.setAttribute("aria-invalid", "false"));
    form.querySelectorAll(".err").forEach(e => { e.textContent = ""; e.classList.remove("on"); });
  }

  return { esc, icon, chip, priorityChip, initials, time, when, ago, toast, modal,
           confirmDialog, loading, empty, failure, fieldError, clearErrors,
           STATUS_LABEL };
})();
