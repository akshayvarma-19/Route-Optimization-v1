const app = require('./app');
const { HOST, PORT, STATIC_DIR } = require('./config');
app.listen(PORT, HOST, () => {
  console.log(`RouteFlow API on http://${HOST}:${PORT}/api`);
  if (STATIC_DIR) console.log(`RouteFlow Website on http://${HOST}:${PORT}`);
});
