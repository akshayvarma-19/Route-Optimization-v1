/* ============================================================================
   app.js — one place to point the frontend at the backend.

   USE_MOCKS true  → every service answers from assets/js/mocks/ (labelled in the UI)
   USE_MOCKS false → every service calls API_BASE over fetch, unchanged otherwise
   ========================================================================== */
const __env = window.ENV || {};
window.CONFIG = {
  APP_NAME: "RouteFlow",
  VERSION: "0.3.0",

  /* Controlled via root `.env` (synced to `env.js` / served at `/assets/js/config/env.js`). */
  USE_MOCKS: typeof __env.USE_MOCKS === "boolean" ? __env.USE_MOCKS : true,

  API_BASE: __env.API_BASE || "/api",
  MOCK_LATENCY_MS: [160, 380],

  /* Status vocabulary shared with the backend */
  ORDER_STATUSES: ["pending", "assigned", "picked_up", "in_transit", "delivered", "failed", "cancelled"],
  DRIVER_STATUSES: ["available", "delivering", "offline"],

  /* Transitions a driver is allowed to make from their own app */
  DRIVER_TRANSITIONS: {
    assigned:   ["picked_up", "failed"],
    picked_up:  ["in_transit", "failed"],
    in_transit: ["delivered", "failed"],
    delivered:  [],
    failed:     [],
    pending:    [],
    cancelled:  []
  },

  FAILURE_REASONS: [
    "Customer not available",
    "Address could not be found",
    "Customer refused delivery",
    "Package damaged",
    "Access blocked / gate closed",
    "Other"
  ]
};
