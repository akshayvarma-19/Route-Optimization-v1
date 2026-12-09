/* ============================================================================
   credentials.js — what an administrator sees once an account is created.

   Shown once, never stored. In mock mode nothing is emailed, so the screen
   says so and gives the administrator the details to hand over themselves.
   With a backend, prefer the invitation route: the server mails a single-use
   setup link and the temporary password never exists.
   ========================================================================== */
window.Credentials = (function () {
  "use strict";

  function show(result, who) {
    const temp = result.temp_password;
    const body =
      '<p style="margin-bottom:14px"><b>' + UI.esc(who) + '</b> can now finish setting up their account.</p>' +
      '<dl class="credbox">' +
        '<dt>Email</dt><dd>' + UI.esc(result.user.email) + '</dd>' +
        (temp ? '<dt>Temporary password</dt><dd id="temppw">' + UI.esc(temp) + '</dd>' : '') +
        '<dt>Setup link</dt><dd id="setuplink">' + UI.esc(result.setup_link) + '</dd>' +
        '<div><button class="btn btn-sm" data-copy="' + (temp ? "temppw" : "setuplink") + '">' +
          UI.icon("box", 13) + 'Copy ' + (temp ? "password" : "link") + '</button>' +
          (temp ? '<button class="btn btn-sm" data-copy="setuplink">Copy link</button>' : '') + '</div>' +
      '</dl>' +
      '<div class="panel-note" style="margin-top:14px">' + UI.icon("alert", 14) + '<span>' +
        (CONFIG.USE_MOCKS
          ? '<b>Nothing was emailed.</b> No mail service is connected, so pass this on yourself through a channel you trust. ' +
            'The account is stored in the browser mock only.'
          : 'Hand this over through a channel you trust. It is shown once and is not stored.') +
        ' They must choose their own password on first sign-in.</span></div>';

    const m = UI.modal({
      title: "Account created",
      body: body,
      footer: '<button class="btn btn-primary" data-close>Done</button>'
    });
    m.el.addEventListener("click", e => {
      const b = e.target.closest("[data-copy]");
      if (!b) return;
      const text = m.el.querySelector("#" + b.dataset.copy).textContent;
      navigator.clipboard.writeText(text)
        .then(() => UI.toast("Copied"))
        .catch(() => UI.toast("Copy blocked — select the text instead", { error: true }));
    });
    return m;
  }

  /* The same panel after a password reset. */
  function showReset(result, who) {
    return show(result, who);
  }

  return { show, showReset };
})();
