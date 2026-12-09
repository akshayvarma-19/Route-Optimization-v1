/* ============================================================================
   session.js — who is signed in, which portal they may open, and which branch
   they are allowed to see.

   Three roles: super_admin, branch_admin, driver.

   These checks route the browser; they are not security. The API must apply the
   same rules server-side (Supabase RLS keyed on the authenticated user's role
   and branch_id), or a changed URL would still reach another branch's data.
   ========================================================================== */
window.Session = (function () {
  "use strict";
  const KEY = "routeflow.session";

  const HOME = {
    super_admin:  "super/dashboard.html",
    branch_admin: "admin/overview.html",
    driver:       "driver/dashboard.html"
  };

  function get() {
    try { return JSON.parse(localStorage.getItem(KEY) || "null"); }
    catch (e) { return null; }
  }
  function set(session) {
    try { localStorage.setItem(KEY, JSON.stringify(session)); } catch (e) {}
    return session;
  }
  function clear() { try { localStorage.removeItem(KEY); } catch (e) {} }
  function homeFor(role) { return HOME[role] || "index.html"; }

  /* roles: a role string or an array of roles allowed on this page.
     base:  path prefix back to the project root ("../" inside a portal folder). */
  function requireRole(roles, base) {
    const allowed = Array.isArray(roles) ? roles : [roles];
    const prefix = base || "../";
    const s = get();
    if (!s) {
      location.replace(prefix + "index.html?next=" + encodeURIComponent(location.pathname));
      return null;
    }
    if (s.must_change_password) {
      location.replace(prefix + "set-password.html");
      return null;
    }
    if (allowed.indexOf(s.role) < 0) {
      location.replace(prefix + homeFor(s.role));
      return null;
    }
    return s;
  }

  /* Which branch the current page is working in.
     A branch admin is pinned to their own branch whatever the URL says.
     A super admin may pass ?branch=BR-XXX to work inside one. */
  function branchId(session, fallback) {
    if (!session) return null;
    if (session.role === "branch_admin") return session.branch_id;
    if (session.role === "super_admin") {
      const q = new URLSearchParams(location.search).get("branch");
      return q || fallback || null;
    }
    return session.branch_id || null;
  }

  return { get, set, clear, requireRole, homeFor, branchId };
})();
