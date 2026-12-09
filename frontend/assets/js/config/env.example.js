/* Copy to env.js (git-ignored) or run `node scripts/sync-env.js` from repo root.
   Never commit real keys. Only publishable values belong here — this file is downloaded by the browser. */
window.ENV = {
  USE_MOCKS: true,
  API_BASE: "/api",
  SUPABASE_URL: "https://YOUR-PROJECT-REF.supabase.co",
  SUPABASE_ANON_KEY: "YOUR-ANON-PUBLISHABLE-KEY"
};
