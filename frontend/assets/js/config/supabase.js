/* ============================================================================
   supabase.js — the single place Supabase is configured.

   Values come from assets/js/config/env.js, which is NOT in version control.
   Copy env.example.js to env.js and fill it from your .env, or have your build
   emit it. Only the anon/publishable key ever belongs in the browser: a
   service-role key in frontend code bypasses Row Level Security for anyone who
   views source.

   Nothing here creates a client yet — the app runs on mocks until the team's
   tables and policies are confirmed. Do not add table names or column
   assumptions to this file; keep them in the service that uses them.
   ========================================================================== */
window.SupabaseConfig = (function () {
  "use strict";
  const env = window.ENV || {};
  const url = env.SUPABASE_URL || "";
  const anonKey = env.SUPABASE_ANON_KEY || "";

  function configured() { return Boolean(url && anonKey); }

  /* Call only after loading the supabase-js UMD build on the page that needs it.
     Left unused while CONFIG.USE_MOCKS is true. */
  function client() {
    if (!configured()) throw new Error("Supabase is not configured — copy env.example.js to env.js");
    if (!window.supabase || !window.supabase.createClient) {
      throw new Error("supabase-js is not loaded on this page");
    }
    if (!client._c) client._c = window.supabase.createClient(url, anonKey);
    return client._c;
  }

  return { url, anonKey, configured, client };
})();
