/* login.js — the only way into the app. No registration path exists. */
(function () {
  "use strict";
  const form = document.getElementById("signin");
  const btn = document.getElementById("go");

  /* already signed in? go where this role belongs */
  const existing = Session.get();
  if (existing) {
    location.replace(existing.must_change_password ? "set-password.html" : Session.homeFor(existing.role));
    return;
  }

  Password.wire(document.getElementById("password"));
  if (CONFIG.USE_MOCKS) document.getElementById("demo").hidden = false;

  async function submit(email, password) {
    UI.clearErrors(form);
    let bad = false;
    if (!email) { UI.fieldError(form, "email", "Enter your email address"); bad = true; }
    else if (!/^\S+@\S+\.\S+$/.test(email)) { UI.fieldError(form, "email", "That does not look like an email address"); bad = true; }
    if (!password) { UI.fieldError(form, "password", "Enter your password"); bad = true; }
    if (bad) return;

    btn.disabled = true;
    btn.innerHTML = '<span class="spin"></span>Signing in…';
    try {
      const session = await authService.signIn(email, password);
      location.replace(session.must_change_password ? "set-password.html" : Session.homeFor(session.role));
    } catch (err) {
      UI.fieldError(form, "form", err.message || "Sign in failed");
      btn.disabled = false;
      btn.textContent = "Sign in";
    }
  }

  form.addEventListener("submit", e => {
    e.preventDefault();
    submit(form.email.value.trim(), form.password.value);
  });

  document.querySelectorAll("[data-demo]").forEach(b => b.addEventListener("click", () => {
    form.email.value = b.dataset.demo;
    form.password.value = "demo";
    submit(b.dataset.demo, "demo");
  }));

  document.getElementById("forgot").addEventListener("click", () => {
    const m = UI.modal({
      title: "Forgot password",
      body: '<div class="field"><label for="fp">Your email address</label>' +
        '<input class="input" id="fp" type="email" value="' + UI.esc(form.email.value.trim()) + '"></div>' +
        '<div id="fpresult"></div>',
      footer: '<button class="btn" data-close>Close</button>' +
              '<button class="btn btn-primary" data-send>Request reset</button>'
    });
    m.el.querySelector("[data-send]").addEventListener("click", async e => {
      const btn2 = e.currentTarget;
      btn2.disabled = true;
      btn2.innerHTML = '<span class="spin"></span>Sending…';
      try {
        const res = await authService.requestPasswordReset(m.el.querySelector("#fp").value.trim());
        m.el.querySelector("#fpresult").innerHTML =
          '<div class="panel-note" style="margin-top:12px">' + UI.icon("alert", 14) +
          '<span>' + UI.esc(res.message || "If that account exists, a reset link is on its way.") + '</span></div>';
      } catch (err) {
        m.el.querySelector("#fpresult").innerHTML =
          '<div class="panel-note" style="margin-top:12px;border-color:var(--navy)">' + UI.icon("alert", 14) +
          '<span>' + UI.esc(err.message) + '</span></div>';
      }
      btn2.disabled = false;
      btn2.textContent = "Request reset";
    });
  });
})();
