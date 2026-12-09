/* ============================================================================
   authService — sign in, sign out, first-time password, recovery.

   One auth seam for the whole app. With a backend, swap the bodies for
   POST /auth/* or Supabase auth; the pages keep calling these four functions.

   MOCK notes: the demo accounts live in mock-data.js and hold a SHA-256 digest
   rather than a password. No account is really created and no email is ever
   sent — anything that would be emailed is shown on screen and labelled.
   ========================================================================== */
window.authService = (function () {
  "use strict";

  function sessionFrom(user) {
    return {
      user_id: user.id, name: user.name, email: user.email, role: user.role,
      branch_id: user.branch_id || null,
      driver_id: user.driver_id || null,
      must_change_password: Boolean(user.must_change_password),
      token: CONFIG.USE_MOCKS ? "mock-token" : user.token,
      mock: CONFIG.USE_MOCKS
    };
  }

  async function signIn(email, password) {
    if (CONFIG.USE_MOCKS) {
      const digest = await Password.digest(password);
      const user = await Api.post("/auth/login", {
        body: { email },
        mock: () => {
          const u = MockApi.findUserByEmail(email);
          /* One message for both cases, so the form cannot be used to discover
             which addresses exist. */
          const wrong = () => { throw new ApiError(401, "That email and password do not match an account."); };
          if (!u) wrong();
          if (u.status === "suspended") {
            throw new ApiError(403, "This account is deactivated. Ask your administrator to re-enable it.");
          }
          if (!u.password_hash) {
            throw new ApiError(403, "This account has not been set up yet. Use the setup link your administrator gave you.");
          }
          if (u.password_hash !== digest) wrong();
          return u;
        }
      });
      return Session.set(sessionFrom(user));
    }
    const res = await Api.post("/auth/login", { body: { email, password } });
    return Session.set(sessionFrom(res));
  }

  /* First login with a temporary password, or a reset / invitation token. */
  async function setPassword(newPassword, opts) {
    opts = opts || {};
    const s = Session.get();
    if (!s && !(opts.token && opts.email)) throw new ApiError(401, "You are not signed in.");
    const rules = Password.check(newPassword);
    if (!rules.ok) throw new ApiError(422, "Password needs " + rules.issues.join(", ") + ".");
    const digest = await Password.digest(newPassword);
    const res = await Api.post("/auth/set-password", {
      body: opts.token
        ? { email: opts.email, token: opts.token, password: newPassword, new_password: newPassword }
        : { password: newPassword, new_password: newPassword, current_password: opts.currentPassword },
      mock: () => MockApi.patchUser(s.user_id, { password_hash: digest, must_change_password: false, status: "active" })
    });
    if (!CONFIG.USE_MOCKS && res && res.token) {
      return Session.set(sessionFrom(Object.assign({}, res.user || res, { token: res.token, must_change_password: false })));
    }
    if (s && s.driver_id && CONFIG.USE_MOCKS) {
      /* a driver finishing setup becomes an active account */
      MockApi.patchDriver(s.driver_id, { account_status: "active" });
    }
    return Session.set(Object.assign({}, s, { must_change_password: false }));
  }

  /* Recovery exists only as far as the backend supports it. In mock mode this
     does not send anything — it says who to ask. */
  async function requestPasswordReset(email) {
    return Api.post("/auth/forgot-password", {
      body: { email },
      mock: () => ({
        sent: false,
        message: "No mail service is connected yet. Ask your branch admin — or the super admin, if you are one — to issue a new temporary password."
      })
    });
  }

  async function signOut() {
    try { if (!CONFIG.USE_MOCKS) await Api.post("/auth/logout", { mock: () => null }); }
    finally { Session.clear(); }
  }

  const current = () => Session.get();
  const driverId = () => { const s = Session.get(); return s && s.driver_id; };

  return { signIn, signOut, setPassword, requestPasswordReset, current, driverId };
})();
