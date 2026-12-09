const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');

const REPO_ROOT = path.resolve(__dirname, '../..');
const ROOT_ENV = path.join(REPO_ROOT, '.env');
const LOCAL_ENV = path.join(__dirname, '..', '.env');

if (fs.existsSync(ROOT_ENV)) dotenv.config({ path: ROOT_ENV });
if (fs.existsSync(LOCAL_ENV)) dotenv.config({ path: LOCAL_ENV, override: false });

const env = process.env;
if (!env.JWT_SECRET || env.JWT_SECRET === 'change-me') {
  if (env.NODE_ENV === 'production') throw new Error('JWT_SECRET must be set');
  console.warn('[warn] JWT_SECRET is not set; using an insecure dev secret');
}

function resolveFromRoot(p) {
  if (!p) return '';
  return path.isAbsolute(p) ? p : path.resolve(REPO_ROOT, p);
}

const useMocksRaw = String(env.USE_MOCKS ?? 'false').toLowerCase();

module.exports = {
  REPO_ROOT,
  NODE_ENV: env.NODE_ENV || 'development',
  HOST: env.HOST || '127.0.0.1',
  PORT: +env.PORT || 3000,
  DATABASE_URL: env.DATABASE_URL,
  DATABASE_SSL: env.DATABASE_SSL === 'true',
  JWT_SECRET: env.JWT_SECRET || 'dev-only-insecure-secret',
  JWT_EXPIRES_IN: env.JWT_EXPIRES_IN || '8h',
  CORS_ORIGIN: (env.CORS_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean),
  STATIC_DIR: resolveFromRoot(env.STATIC_DIR || ''),
  // Public browser config served from combined root .env
  PUBLIC_ENV: {
    USE_MOCKS: useMocksRaw === 'true' || useMocksRaw === '1',
    API_BASE: env.API_BASE || '/api',
    SUPABASE_URL: env.SUPABASE_URL || '',
    SUPABASE_ANON_KEY: env.SUPABASE_ANON_KEY || ''
  },
  // Optimization Engine & ML integration
  OPT_ENABLED: String(env.OPT_ENABLED ?? 'true').toLowerCase() !== 'false',
  OPT_PYTHON_BIN: env.OPT_PYTHON_BIN || 'python',
  OPT_ALGORITHM: env.OPT_ALGORITHM || 'astar',
  OPT_TIME_LIMIT_SEC: Number(env.OPT_TIME_LIMIT_SEC) || 5,
  OPT_AVERAGE_SPEED_KMPH: Number(env.OPT_AVERAGE_SPEED_KMPH) || 28.0,
  OPT_COST_PER_KM: Number(env.OPT_COST_PER_KM) || 12.0,
  OPT_USE_ROAD_NETWORK: String(env.OPT_USE_ROAD_NETWORK ?? 'false').toLowerCase() === 'true',
  ML_ENABLED: String(env.ML_ENABLED ?? 'true').toLowerCase() !== 'false',
  ML_MODEL_PATH: resolveFromRoot(env.ML_MODEL_PATH || 'ML/models/random_forest_model.joblib'),
  ORDER_STATUSES: ['pending', 'assigned', 'picked_up', 'in_transit', 'delivered', 'failed', 'cancelled'],
  // Single source of truth for allowed status moves
  TRANSITIONS: {
    pending:    ['assigned', 'cancelled'],
    assigned:   ['picked_up', 'pending', 'cancelled'],
    picked_up:  ['in_transit', 'failed'],
    in_transit: ['delivered', 'failed'],
    failed:     ['pending'],
    delivered:  [],
    cancelled:  []
  },
  DRIVER_ALLOWED: ['picked_up', 'in_transit', 'delivered', 'failed']
};
