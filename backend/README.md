# RouteFlow backend

Node.js + Express + PostgreSQL API for the RouteFlow frontend. Works with any Postgres, including Supabase's
(use its connection string as `DATABASE_URL`; this server uses its own JWT auth and talks to Postgres directly,
so the browser never needs a service-role key).

## Run it

```bash
npm install
cp .env.example .env        # set DATABASE_URL and JWT_SECRET
npm run migrate             # creates the tables
npm run seed                # creates the first super admin
npm start                   # http://localhost:3000/api/health
```

Connect the frontend: in `assets/js/config/app.js` set `USE_MOCKS: false` and `API_BASE: "/api"`.
Either serve both from one origin (`STATIC_DIR=../routeflow-frontend`) or set `CORS_ORIGIN` and use the full URL as `API_BASE`.

## Rules enforced here (not just in the UI)

- Nobody self-registers. Super Admin → Branch Admin → Driver, nothing else creates accounts.
- Branch admins and drivers are pinned to their own branch whatever the URL/body says.
- A driver can only read or update their own orders, routes and position.
- New accounts get a one-time temp password or a single-use invitation; both force `must_change_password`,
  and every other endpoint returns `403 password_change_required` until it is done.
- Deactivation takes effect immediately (the user is re-read from the DB on every request).
- On duty requires an active account **and** a verified licence; only a named reviewer can change licence status.
- Order status moves follow one transition table in `src/config.js`.

## Endpoints

All under `/api`, JSON, `Authorization: Bearer <token>` except login/set-password/forgot-password.

| Method | Path | Notes |
|---|---|---|
| POST | `/auth/login` `/auth/logout` `/auth/set-password` `/auth/forgot-password` · GET `/auth/me` | set-password: Bearer + `current_password`, **or** `email` + `token` |
| GET POST | `/users` · PUT `/users/:id` · POST `/users/:id/status` `/users/:id/reset-password` | `mode: "invite" \| "temp"` on create/reset |
| GET POST PUT | `/branches` `/branches/summary` `/branches/:id` · POST `/branches/:id/active` | super admin writes |
| GET POST PUT | `/drivers` `/drivers/:id` · POST `/drivers/:id/availability` `/drivers/:id/licence-review` | |
| GET POST PUT | `/orders` `/orders/:id` `/orders/stats` · POST `/orders/:id/status` `/orders/:id/cancel` `/orders/batch` `/orders/dispatch` | |
| GET | `/routes` `/routes/:id` | stops come back in sequence |
| GET | `/tracking/active` `/tracking/:driver_id` · POST `/tracking/position` | the last one is new: the driver app reports GPS |

Super admins pass `?branch=BR-001` (or `branch_id` in the body) for branch-level calls.

## Things to know

- **Response shapes are my best guess.** I only had `index.html`, `set-password.html` and the README, not your
  `services/*.js`, so lists return `{ data: [...] }` and single items `{ order }`, `{ user }`, etc.
  Errors are `{ error: { message, code } }`. If your services expect something different, change it in one place per route.
- **Dispatch is a simple heuristic** (`src/lib/dispatch.js`): drivers take turns picking the nearest order that fits
  their remaining capacity. Time windows are stored but **not** enforced. Swap `plan()` for VROOM / OR-Tools / OSRM when you need that.
- **No email is sent.** `forgot-password` says so honestly; invitations and temp passwords are returned once to the admin.
- Licence document upload is not implemented; put files in private storage behind signed URLs and keep only metadata.
- Not covered: tests, audit-log endpoints, and refresh tokens (tokens last `JWT_EXPIRES_IN`, default 8h).
