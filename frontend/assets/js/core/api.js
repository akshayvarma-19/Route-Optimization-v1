/* ============================================================================
   api.js — the only place the frontend talks to a server.

   Every service method passes the real endpoint AND a mock implementation.
   With CONFIG.USE_MOCKS on, the mock runs behind a short delay so loading and
   error states are real. With it off, the same call goes out over fetch and
   the mock is ignored — no other file changes.
   ========================================================================== */
window.ApiError = class ApiError extends Error {
  constructor(status, message, detail) { super(message); this.status = status; this.detail = detail; }
};

window.Api = (function () {
  "use strict";

  function wait() {
    const [a, b] = CONFIG.MOCK_LATENCY_MS;
    return new Promise(r => setTimeout(r, a + Math.random() * (b - a)));
  }
  function qs(query) {
    if (!query) return "";
    const p = new URLSearchParams();
    Object.keys(query).forEach(k => { if (query[k] !== undefined && query[k] !== "") p.append(k, query[k]); });
    const s = p.toString();
    return s ? "?" + s : "";
  }
  function authHeader() {
    const s = window.Session && Session.get();
    return s && s.token ? { Authorization: "Bearer " + s.token } : {};
  }

  async function request(path, opts) {
    opts = opts || {};
    if (CONFIG.USE_MOCKS) {
      if (typeof opts.mock !== "function") throw new ApiError(501, "No mock for " + path);
      await wait();
      return opts.mock();                               /* throws ApiError on purpose for error states */
    }
    const base = (window.ENV && window.ENV.API_BASE) || CONFIG.API_BASE;
    let res;
    try {
      res = await fetch(base + path + qs(opts.query), {
        method: opts.method || "GET",
        headers: Object.assign({ "Content-Type": "application/json" }, authHeader(), opts.headers),
        body: opts.body ? JSON.stringify(opts.body) : undefined
      });
    } catch (e) {
      throw new ApiError(0, "Cannot reach the server. Check your connection and try again.");
    }
    if (!res.ok) {
      let detail = null;
      try { detail = await res.json(); } catch (e) {}
      const msg = (detail && (detail.message || (detail.error && detail.error.message))) || ("Request failed (" + res.status + ")");
      throw new ApiError(res.status, msg, detail);
    }
    return res.status === 204 ? null : res.json();
  }

  return {
    request,
    get:  (p, o) => request(p, Object.assign({ method: "GET" }, o)),
    post: (p, o) => request(p, Object.assign({ method: "POST" }, o)),
    put:  (p, o) => request(p, Object.assign({ method: "PUT" }, o)),
    patch:(p, o) => request(p, Object.assign({ method: "PATCH" }, o)),
    del:  (p, o) => request(p, Object.assign({ method: "DELETE" }, o)),
    usingMocks: () => CONFIG.USE_MOCKS
  };
})();
