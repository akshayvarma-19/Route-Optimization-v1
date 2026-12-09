#!/usr/bin/env node
/**
 * Syncs public browser-safe variables from the root `.env` into
 * `frontend/assets/js/config/env.js` so the static frontend can also run
 * standalone (e.g. `python -m http.server 8000`) using the same combined `.env`.
 */
const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..');
const ENV_PATH = path.join(REPO_ROOT, '.env');
const EXAMPLE_PATH = path.join(REPO_ROOT, '.env.example');
const OUT_PATH = path.join(REPO_ROOT, 'frontend', 'assets', 'js', 'config', 'env.js');

function parseEnv(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const out = {};
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function buildFrontendEnvObject(env) {
  const useMocksRaw = String(env.USE_MOCKS ?? 'true').toLowerCase();
  return {
    USE_MOCKS: useMocksRaw === 'true' || useMocksRaw === '1',
    API_BASE: env.API_BASE || '/api',
    SUPABASE_URL: env.SUPABASE_URL || '',
    SUPABASE_ANON_KEY: env.SUPABASE_ANON_KEY || ''
  };
}

function renderEnvJs(env) {
  const pub = buildFrontendEnvObject(env);
  return (
    '/* Auto-generated from root .env — do not commit real keys.\n' +
    '   Only publishable/browser-safe values belong here. */\n' +
    'window.ENV = ' + JSON.stringify(pub, null, 2) + ';\n'
  );
}

if (require.main === module) {
  const merged = Object.assign({}, parseEnv(EXAMPLE_PATH), parseEnv(ENV_PATH), process.env);
  fs.writeFileSync(OUT_PATH, renderEnvJs(merged), 'utf8');
  console.log('Synced browser config -> ' + path.relative(REPO_ROOT, OUT_PATH));
}

module.exports = { parseEnv, buildFrontendEnvObject, renderEnvJs };
