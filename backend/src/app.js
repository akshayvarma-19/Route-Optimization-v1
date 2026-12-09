const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const path = require('path');
const cfg = require('./config');
const error = require('./middleware/error');

const app = express();
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false })); // the static frontend loads Leaflet/fonts from CDNs
if (cfg.CORS_ORIGIN.length) app.use(cors({ origin: cfg.CORS_ORIGIN }));
app.use(express.json({ limit: '1mb' }));

// Dynamic browser config from the combined root `.env` (public/safe values only).
app.get('/assets/js/config/env.js', (req, res) => {
  res.type('application/javascript');
  res.setHeader('Cache-Control', 'no-store');
  res.send(
    '/* Served dynamically from combined root .env */\n' +
    'window.ENV = ' + JSON.stringify(cfg.PUBLIC_ENV, null, 2) + ';\n'
  );
});

app.get('/api/health', (req, res) => res.json({
  ok: true,
  use_mocks: cfg.PUBLIC_ENV.USE_MOCKS,
  optimizer_enabled: cfg.OPT_ENABLED,
  ml_enabled: cfg.ML_ENABLED
}));

app.use('/api/auth', require('./routes/auth'));
app.use('/api/users', require('./routes/users'));
app.use('/api/branches', require('./routes/branches'));
app.use('/api/drivers', require('./routes/drivers'));
app.use('/api/orders', require('./routes/orders'));
app.use('/api/routes', require('./routes/routes'));
app.use('/api/tracking', require('./routes/tracking'));
app.use('/api', (req, res) => res.status(404).json({ message: 'Unknown endpoint.', error: { message: 'Unknown endpoint.', code: 'not_found' } }));

if (cfg.STATIC_DIR) app.use(express.static(path.resolve(cfg.STATIC_DIR)));
app.use(error);
module.exports = app;
