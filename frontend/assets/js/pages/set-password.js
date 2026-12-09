/* ============================================================================
   set-password.js — first login, or after a reset.

   Two ways in: already signed in with a temporary password (the guard sent you
   here), or arriving on a setup link, which asks you to sign in with the
   temporary credential first. A real invitation carries a single-use token the
   backend validates; this page is ready for that — read the token from the URL
   and post it with the new password instead of requiring the sign-in step.
   ========================================================================== */
(function () {
  "use strict";
  const box = document.getElementById("box");
  const qs = new URLSearchParams(location.search);
  const invited = qs.get("account") || qs.get("email");
  const inviteToken = qs.get("token");
  const session = Session.get();

  function signInFirst() {
    box.innerHTML =
      '<h2 style="font-size:17px">Finish setting up your account</h2>' +
      '<p class="muted" style="margin:6px 0 16px;font-size:13px">' +
        (invited ? 'Sign in as <b>' + UI.esc(invited) + '</b> with the temporary password your administrator gave you. ' +
                   'You will choose your own password on the next screen.'
                 : 'Sign in first, then you can set a new password.') + '</p>' +
      '<a class="btn btn-primary btn-block" href="index.html' +
        (invited ? "?email=" + encodeURIComponent(invited) : "") + '">Go to sign in</a>';
  }

  function form() {
    const whoEmail = inviteToken && invited ? invited : session.email;
    box.innerHTML =
      '<h2 style="font-size:17px">Choose your password</h2>' +
      '<p class="muted" style="margin:6px 0 16px;font-size:13px">' +
        (inviteToken ? 'Setting up account for <b>' : 'Signed in as <b>') + UI.esc(whoEmail) +
        '</b>. Your temporary credential stops working once you save this.</p>' +
      '<form id="pwform" novalidate>' +
        '<div class="field"><label for="pw1">New password <span class="req">*</span></label>' +
          '<div class="pwfield"><input class="input" type="password" id="pw1" name="pw1" autocomplete="new-password"></div>' +
          '<span class="err" data-err="pw1"></span></div>' +
        '<div class="field"><label for="pw2">Repeat it <span class="req">*</span></label>' +
          '<div class="pwfield"><input class="input" type="password" id="pw2" name="pw2" autocomplete="new-password"></div>' +
          '<span class="err" data-err="pw2"></span></div>' +
        '<span class="err" data-err="form" style="margin-bottom:10px"></span>' +
        '<button class="btn btn-primary btn-block btn-lg" type="submit">Save and continue</button>' +
      '</form>' +
      '<button class="btn btn-ghost btn-block btn-sm" style="margin-top:10px" id="out">Sign out instead</button>';

    const f = document.getElementById("pwform");
    Password.wire(document.getElementById("pw1"), { meter: true });
    Password.wire(document.getElementById("pw2"));

    f.addEventListener("submit", async e => {
      e.preventDefault();
      UI.clearErrors(f);
      const a = f.pw1.value, b = f.pw2.value;
      const rules = Password.check(a);
      if (!rules.ok) { UI.fieldError(f, "pw1", "Needs " + rules.issues.join(", ")); return; }
      if (a !== b) { UI.fieldError(f, "pw2", "The two passwords are different"); return; }
      const btn = f.querySelector('button[type="submit"]');
      btn.disabled = true;
      btn.innerHTML = '<span class="spin"></span>Saving…';
      try {
        const updated = await authService.setPassword(a, inviteToken ? { email: invited, token: inviteToken } : {});
        UI.toast("Password set");
        location.replace(Session.homeFor(updated.role));
      } catch (err) {
        UI.fieldError(f, "form", err.message);
        btn.disabled = false;
        btn.textContent = "Save and continue";
      }
    });
    document.getElementById("out").addEventListener("click", async () => {
      await authService.signOut();
      location.replace("index.html");
    });
  }

  if (!session && !(inviteToken && invited)) signInFirst();
  else form();
})();
