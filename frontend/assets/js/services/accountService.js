/* ============================================================================
   accountService — account creation and lifecycle.

   Hierarchy: super admin creates branch admins; a branch admin creates drivers
   in their own branch. There is no self-registration anywhere in this app.

   The checks below mirror what the backend must enforce. They are here so the
   UI fails honestly and early — a determined caller can bypass anything in a
   browser, so the API and Supabase RLS have to repeat every one of them
   against the authenticated user's role and branch_id.
   ========================================================================== */
window.accountService = (function () {
  "use strict";

  const actor = () => Session.get() || {};
  function assertSuper() {
    if (actor().role !== "super_admin") throw new ApiError(403, "Only a super admin can do this.");
  }
  function assertBranchScope(branchId) {
    const a = actor();
    if (a.role === "super_admin") return;
    if (a.role !== "branch_admin" || a.branch_id !== branchId) {
      throw new ApiError(403, "You can only manage accounts in your own branch.");
    }
  }

  /* ------------------------------------------------------------- users -- */
  const listUsers = (filters) => Api.get("/users", {
    query: filters,
    mock: () => {
      const f = filters || {};
      return MockApi.users().filter(u => {
        if (f.role && u.role !== f.role) return false;
        if (f.branch_id && u.branch_id !== f.branch_id) return false;
        if (f.status && f.status !== "all" && u.status !== f.status) return false;
        if (f.search) {
          const q = f.search.toLowerCase();
          if (![u.name, u.email, u.phone, u.id].join(" ").toLowerCase().includes(q)) return false;
        }
        return true;
      }).map(u => { const c = Object.assign({}, u); delete c.password_hash; return c; });
    }
  });

  const getUser = (id) => Api.get("/users/" + id, {
    mock: () => {
      const u = MockApi.users().find(x => x.id === id);
      if (!u) throw new ApiError(404, "Account " + id + " was not found.");
      const c = Object.assign({}, u); delete c.password_hash; return c;
    }
  });

  /* mode: "invite" (no password set; a setup link is issued) or "temp" */
  async function createBranchAdmin(payload, mode) {
    assertSuper();
    const temp = CONFIG.USE_MOCKS && mode === "temp" ? Password.temporary() : null;
    const hash = temp ? await Password.digest(temp) : null;
    const res = await Api.post("/users", {
      body: Object.assign({ role: "branch_admin", mode: mode, setup_mode: mode }, payload),
      mock: () => {
        if (MockApi.findUserByEmail(payload.email)) {
          throw new ApiError(409, "An account already uses " + payload.email + ".");
        }
        if (!MockApi.branches().some(b => b.id === payload.branch_id)) {
          throw new ApiError(422, "Choose a branch for this admin.");
        }
        const id = MockApi.newUserId();
        return MockApi.add("users", {
          id, name: payload.name, email: payload.email, phone: payload.phone,
          role: "branch_admin", branch_id: payload.branch_id,
          status: mode === "temp" ? "pending_setup" : "invited",
          password_hash: hash, must_change_password: true,
          invited_at: new Date().toISOString(), last_login: null,
          created_at: new Date().toISOString(), created_by: actor().user_id
        });
      }
    });
    const created = res.user || res;
    const cred = res.credential || {};
    const outTemp = CONFIG.USE_MOCKS ? temp : (res.temp_password || (cred.type === "temp_password" ? cred.value : null));
    const link = CONFIG.USE_MOCKS ? setupLink(created) : (res.setup_link || setupLink(created, cred.token));
    return { user: created, temp_password: outTemp, setup_link: link };
  }

  /* A driver account and a driver record are created together. */
  async function createDriver(payload, mode, licenceFile) {
    const branchId = actor().role === "branch_admin" ? actor().branch_id : payload.branch_id;
    assertBranchScope(branchId);
    const temp = CONFIG.USE_MOCKS && mode === "temp" ? Password.temporary() : null;
    const hash = temp ? await Password.digest(temp) : null;

    const result = await Api.post("/drivers", {
      body: Object.assign({}, payload, { branch_id: branchId, mode: mode, setup_mode: mode }),
      mock: () => {
        if (MockApi.findUserByEmail(payload.email)) {
          throw new ApiError(409, "An account already uses " + payload.email + ".");
        }
        const driverId = MockApi.newDriverId();
        const doc = MockApi.holdDocument(driverId, licenceFile);
        const driver = MockApi.add("drivers", {
          id: driverId, name: payload.name, phone: payload.phone, email: payload.email,
          branch_id: branchId, availability: "offline", account_status: "pending_setup",
          vehicle: { type: payload.vehicle_type, label: payload.vehicle_label,
                     plate: payload.plate, capacity_kg: Number(payload.capacity_kg) || 0, speed_kmph: 20 },
          licence: { number: payload.licence_number, status: "pending_verification",
                     document: doc, reviewed_by: null, reviewed_at: null, note: null },
          active_deliveries: 0, completed_deliveries: 0, completed_all_time: 0,
          route_id: null, last_location: null,
          created_at: new Date().toISOString(), created_by: actor().user_id
        });
        const user = MockApi.add("users", {
          id: MockApi.newUserId(), name: payload.name, email: payload.email, phone: payload.phone,
          role: "driver", branch_id: branchId, driver_id: driverId,
          status: mode === "temp" ? "pending_setup" : "invited",
          password_hash: hash, must_change_password: true,
          invited_at: new Date().toISOString(), last_login: null,
          created_at: new Date().toISOString(), created_by: actor().user_id
        });
        return { driver, user };
      }
    });
    const cred = result.credential || {};
    const outTemp = CONFIG.USE_MOCKS ? temp : (result.temp_password || (cred.type === "temp_password" ? cred.value : null));
    const link = CONFIG.USE_MOCKS ? setupLink(result.user) : (result.setup_link || setupLink(result.user, cred.token));
    return { driver: result.driver, user: result.user, temp_password: outTemp, setup_link: link };
  }

  const updateUser = (id, patch) => Api.put("/users/" + id, {
    body: patch,
    mock: () => {
      const u = MockApi.users().find(x => x.id === id);
      if (!u) throw new ApiError(404, "Account not found.");
      if (u.role === "branch_admin") assertSuper(); else assertBranchScope(u.branch_id);
      return MockApi.patchUser(id, patch);
    }
  });

  const setStatus = (id, status) => Api.post("/users/" + id + "/status", {
    body: { status },
    mock: () => {
      const u = MockApi.users().find(x => x.id === id);
      if (!u) throw new ApiError(404, "Account not found.");
      if (u.role === "branch_admin") assertSuper(); else assertBranchScope(u.branch_id);
      if (u.id === actor().user_id) throw new ApiError(409, "You cannot deactivate your own account.");
      const patched = MockApi.patchUser(id, { status });
      if (u.driver_id) {
        MockApi.patchDriver(u.driver_id, {
          account_status: status === "active" ? "active" : "suspended",
          availability: status === "active" ? "offline" : "offline"
        });
      }
      return patched;
    }
  });

  /* Issues a new temporary password, or re-issues the invitation. */
  async function resetPassword(id, mode) {
    const temp = CONFIG.USE_MOCKS && mode === "temp" ? Password.temporary() : null;
    const hash = temp ? await Password.digest(temp) : null;
    const res = await Api.post("/users/" + id + "/reset-password", {
      body: { mode },
      mock: () => {
        const u = MockApi.users().find(x => x.id === id);
        if (!u) throw new ApiError(404, "Account not found.");
        if (u.role === "branch_admin") assertSuper(); else assertBranchScope(u.branch_id);
        return MockApi.patchUser(id, {
          password_hash: hash, must_change_password: true,
          status: u.status === "suspended" ? "suspended" : (mode === "temp" ? "pending_setup" : "invited"),
          invited_at: new Date().toISOString()
        });
      }
    });
    const user = res.user || res;
    const cred = res.credential || {};
    const outTemp = CONFIG.USE_MOCKS ? temp : (res.temp_password || (cred.type === "temp_password" ? cred.value : null));
    const link = CONFIG.USE_MOCKS ? setupLink(user) : (res.setup_link || setupLink(user, cred.token));
    return { user, temp_password: outTemp, setup_link: link };
  }

  /* ---------------------------------------------------------- licences -- */
  /* Uploading a document proves nothing. A status only ever changes because a
     named person reviewed it, or because a verification provider returned a
     result through the backend. */
  const recordLicenceReview = (driverId, decision, note) => Api.post("/drivers/" + driverId + "/licence-review", {
    body: { decision, note },
    mock: () => {
      const d = MockApi.drivers().find(x => x.id === driverId);
      if (!d) throw new ApiError(404, "Driver not found.");
      assertBranchScope(d.branch_id);
      if (!["verified", "rejected", "resubmission_required"].includes(decision)) {
        throw new ApiError(422, "Unknown verification decision.");
      }
      if (decision !== "pending_verification" && !d.licence.document && decision === "verified") {
        throw new ApiError(409, "There is no licence document on file to verify.");
      }
      return MockApi.patchDriver(driverId, {
        licence: Object.assign({}, d.licence, {
          status: decision, note: note || null,
          reviewed_by: actor().user_id, reviewed_at: new Date().toISOString()
        })
      });
    }
  });

  /* A driver may only receive work when both the account and the licence are
     cleared. The backend applies the same rule when it assigns. */
  function eligible(driver) {
    if (!driver) return { ok: false, reason: "No driver record." };
    if (driver.account_status !== "active") return { ok: false, reason: "Account is not active yet." };
    if (!driver.licence || driver.licence.status !== "verified") {
      return { ok: false, reason: "Licence is " + (driver.licence ? driver.licence.status.replace(/_/g, " ") : "missing") + "." };
    }
    return { ok: true, reason: "" };
  }

  /* Where a newly created user finishes setup. Shown on screen because no mail
     service is connected; the backend should email a single-use token instead. */
  function setupLink(user, token) {
    const base = location.origin + location.pathname.replace(/\/[^/]*$/, "/").replace(/\/(super|admin|driver)\/$/, "/");
    return base + "set-password.html?account=" + encodeURIComponent(user.email) +
      (token ? "&token=" + encodeURIComponent(token) : "");
  }

  return { listUsers, getUser, createBranchAdmin, createDriver, updateUser, setStatus,
           resetPassword, recordLicenceReview, eligible, setupLink };
})();
