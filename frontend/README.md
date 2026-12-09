# RouteFlow — frontend

A vehicle routing and delivery system, with three roles:

- **Super Admin** — creates branches and branch admin accounts, sees the whole network
- **Branch Admin** — runs one branch: orders, drivers, live tracking
- **Driver** — their own run: follow the sequence, update each delivery

Accounts are issued, never self-registered. There is no sign-up page, no register
button and no public account creation route anywhere in the app.

Plain static files: no build step, no npm, no framework. Open the folder and serve it.

```bash
python -m http.server 8000     # then http://localhost:8000
```

Demo sign-in (mock auth, in the browser only):

| Role | Email | Password |
|---|---|---|
| Super Admin | `super@routeflow.app` | `demo` |
| Branch Admin · Chennai | `chennai.admin@routeflow.app` | `demo` |
| Branch Admin · Bengaluru | `bengaluru.admin@routeflow.app` | `demo` |
| Driver | `arun@routeflow.app` | `demo` |

`hyderabad.admin@routeflow.app` is deliberately left in the **invited** state, so you can
see what an account that has not been set up looks like at the sign-in screen.

## Who can create whom

```
Super Admin ──creates──▶ Branch Admin ──creates──▶ Driver
```

Nothing else creates an account. A branch admin cannot create another branch admin, cannot
see or touch another branch, and a driver cannot create anyone. The browser enforces this
for routing and the UI; **the backend has to enforce it again** — see the table below.

| Action | Super Admin | Branch Admin | Driver |
|---|---|---|---|
| Create branch admin | yes | no | no |
| Create driver | yes, in any branch | yes, own branch only | no |
| Manage branches | yes | no | no |
| Manage drivers | all branches | own branch only | no |
| View deliveries | all | own branch | own only |
| Super admin pages | yes | no | no |

A super admin opens a branch's operational pages with `?branch=BR-XXX` and a branch picker
in the top bar. A branch admin is pinned to their own branch whatever the URL says.

## First login, passwords and recovery

Creating an account offers two routes: **send a setup invitation** (no password is ever
created) or **issue a temporary password** (shown once, on screen, never stored in clear).
Either way the account is flagged `must_change_password`, and the guard sends the person to
`set-password.html` before any portal page will render. Setting a new password invalidates
the temporary one.

Passwords are never written anywhere in clear. The mock keeps a SHA-256 digest only so the
demo can check a sign-in; that is not a security design, and `core/password.js` stops being
used the moment `USE_MOCKS` is false — a real backend salts per user and uses bcrypt or
argon2.

"Forgot password" is wired to `authService.requestPasswordReset`. With no mail service
connected it says so plainly and tells the person who can issue a new credential, rather
than pretending an email went out.

## Licence verification

A driver account starts inactive with the licence **pending verification**, and the
eligibility rule — active account **and** verified licence — is checked before a driver can
go on duty, with the same rule stated for the backend's assignment step.

The four states are Pending verification, Verified, Rejected and Resubmission required. A
state only ever changes because a named person recorded a review (stored with reviewer and
timestamp) or because a verification provider answers through the backend. Uploading a
document verifies nothing, and the review screen says so.

The uploaded file is **not** written to localStorage and gets no public URL: only its
metadata is kept, and the bytes stay in the tab until reload. The real upload belongs in
private storage behind signed URLs.

---

## What the frontend does and does not do

The backend owns order processing, driver selection, assignment, route optimisation,
sequence generation, capacity and time-window handling, GPS processing and persistence.

This frontend only collects input, validates it, calls the API, renders the response and
handles loading, success, error and empty states. There is **no routing algorithm in this
codebase** — the sample route sequences in `assets/js/mocks/mock-data.js` were generated
once, offline, and are treated exactly like a backend response.

## Layout

```
routeflow-frontend/
├─ index.html                 sign in (no registration path)
├─ set-password.html          first login and resets
├─ super/
│   ├─ dashboard.html         network overview, one card per branch
│   ├─ branch-admins.html     create / edit / reset / deactivate branch admins
│   └─ branches.html          the configurable branch list
├─ admin/
│   ├─ overview.html          five counts + compact live map + driver detail
│   ├─ orders.html            manual entry, CSV import, order table
│   ├─ drivers.html           roster, profiles, add/edit
│   └─ tracking.html          live driver tracking map + per-driver detail
├─ driver/
│   ├─ dashboard.html         duty toggle, three counts, next delivery
│   ├─ deliveries.html        own deliveries, status updates
│   ├─ route.html             assigned route, read-only sequence
│   └─ profile.html           details + availability
├─ .env.example
└─ assets/
   ├─ css/tokens.css          the four colours and their tints
   ├─ css/components.css      buttons, cards, tables, forms, chips, modal, toast
   ├─ css/shell.css           sidebar, bottom nav, page frame, map
   ├─ data/sample_import.csv  10 rows, 3 deliberately invalid, for the import demo
   └─ js/
      ├─ config/app.js        USE_MOCKS, API_BASE, statuses, allowed transitions
      ├─ config/supabase.js   the only place Supabase is configured
      ├─ config/env.example.js
      ├─ core/api.js          fetch wrapper; every call carries a mock alternative
      ├─ core/session.js      session, role guard, branch scope
      ├─ core/password.js     rules, strength, temp passwords, mock digest
      ├─ core/shell.js        navigation chrome for both portals
      ├─ core/ui.js           icons, chips, modal, toast, states, field errors
      ├─ core/csv.js          CSV parse + validation
      ├─ components/map.js    one reusable SVG map, used by three views
      ├─ components/basemap.js
      ├─ components/status-update.js
      ├─ components/credentials.js   the one-time credential hand-over panel
      ├─ services/            authService, accountService, branchService,
      │                       orderService, driverService, routeService,
      │                       trackingService
      ├─ mocks/mock-data.js   MOCK fixture
      └─ mocks/mock-api.js    MOCK backend behaviour, separate from the services
```

## Design system

Four colours, used as themselves or thinned with white. No other hues anywhere.

| Token | Hex | Used for |
|---|---|---|
| `--navy` | `#131B2B` | sidebar, text, primary buttons, delivered state |
| `--blue` | `#2F4A63` | secondary text, borders, route lines |
| `--accent` | `#5B91A3` | interactive, selection, in-transit state |
| `--mint` | `#CFEAE0` | page ground, assigned state, highlights |

Status is never carried by colour alone — every chip has an icon and a word, so the seven
order states stay distinguishable in one hue family and in greyscale.

## Working with the backend

Flip one flag in `assets/js/config/app.js`:

```js
USE_MOCKS: false,
API_BASE: "/api"
```

Every service method already names its endpoint. The mock only runs while the flag is on:

```js
const list = (filters) => Api.get("/orders", {
  query: filters,
  mock: () => MockApi.orders().filter(o => match(o, filters))   // ignored when USE_MOCKS is false
});
```

Endpoints the frontend expects:

| Method | Path | Used by |
|---|---|---|
| POST | `/auth/login`, `/auth/logout` | sign in |
| POST | `/auth/set-password`, `/auth/forgot-password` | first login, resets |
| GET | `/users` · POST `/users` · PUT `/users/:id` | branch admin and driver accounts |
| POST | `/users/:id/status`, `/users/:id/reset-password` | activate, deactivate, reset |
| GET | `/branches`, `/branches/summary` · POST `/branches` · PUT `/branches/:id` · POST `/branches/:id/active` | branch list |
| POST | `/drivers/:id/licence-review` | record a verification decision |
| GET | `/orders`, `/orders/:id`, `/orders/stats` | order table, overview |
| POST | `/orders` · PUT `/orders/:id` · POST `/orders/:id/cancel` | manual entry, edit, cancel |
| POST | `/orders/:id/status` | driver status updates |
| POST | `/orders/batch` | CSV import → assignment + optimisation |
| POST | `/orders/dispatch` | send existing pending orders for optimisation |
| GET | `/drivers`, `/drivers/:id` · POST `/drivers` · PUT `/drivers/:id` | roster |
| POST | `/drivers/:id/availability` | duty toggle |
| GET | `/routes`, `/routes?driver_id=`, `/routes/:id` | maps and route list |
| GET | `/tracking/active`, `/tracking/:driver_id` | live tracking |

### Supabase

Configuration lives only in `assets/js/config/supabase.js`, reading `window.ENV` from
`assets/js/config/env.js` — copy `env.example.js` and keep it out of version control.
Only the anon/publishable key belongs in the browser; a service-role key there bypasses
Row Level Security for anyone who views source. No table names or schemas are assumed
anywhere in this codebase, and no second auth system is introduced: `authService` is the
single seam.

Role checks here are for routing only. The API must enforce the same rules — a driver must
never receive another driver's orders.

## What is mock, and what that means

Everything on screen is mock until `USE_MOCKS` is false. The UI says so: a **Mock data**
chip sits in both portal headers, the tracking page carries a note, and the import result
states that the stand-in appended orders rather than optimising them.

Mock positions are tagged `source: "mock"` and always shown with the time they were
recorded. Nothing animates a driver or presents a stale coordinate as live.

Changes made in the browser (status updates, new orders, availability) are kept in
localStorage so the two portals agree with each other during a demo. Clear them with
`MockApi.reset()` in the console.

## Maps — Leaflet + OpenStreetMap

One component, `components/map.js`, serves all three maps:

| Where | Shows |
|---|---|
| Branch Admin → Overview | the branch's delivery locations, its runs, and driver positions |
| Branch Admin → Live Tracking | driver positions, destinations and route lines, with selection |
| Driver → My Route | the driver's own stops, numbered in the backend's sequence |

```js
RouteMap(container, { onStop, onDriver, stopPopup, driverPopup })
  .render({ depot, routes, drivers, focus })
```

- **Tiles**: `https://tile.openstreetmap.org/{z}/{x}/{y}.png`, max zoom 19.
- **No Google anything, and no API key or token** of any kind.
- **Attribution** — "© OpenStreetMap contributors", linked to the copyright page — is rendered
  by the tile layer. The licence requires it: do not remove it.
- Zoom, pan, marker click and popups are Leaflet's own; markers and route lines are drawn in
  the four project colours (stop states: remaining, in transit, completed).
- Leaflet 1.9.4 loads from cdnjs, pinned. React Leaflet is not used — this project has no
  React and no build step, so vanilla Leaflet is the compatible choice. To drop the CDN,
  put `leaflet.js` and `leaflet.css` in `assets/vendor/leaflet/` and change the two tags on
  the three map pages; the component is untouched. If Leaflet fails to load, the map box
  says so and the rest of the page keeps working.

### Branches and depots

Each branch carries its own depot (name, address, coordinates) in the branch record, and
every map centres on the depot of the branch being viewed. Chennai is the only branch with
sample orders and drivers, so the other seven show their own city with the depot pin and a
note saying there is nothing else to plot yet — that is real emptiness, not a map that
failed.

### What the maps do not do

They plot what they are given. Stop order comes from the backend; coordinates come from the
order records; driver positions come from `trackingService`. Nothing is invented, nothing is
interpolated, and no driver is animated between points. A mock position is tagged
`source: "mock"` and its popup says *mock, not GPS* next to the time it was recorded.

Route lines join the stops in sequence — they are straight segments, not road geometry.
When the backend returns real driving geometry (OSRM, ORS, or a routing service of your
choice), pass it as `geometry: [[lat,lng], …]` on a route and the component draws that
instead. OpenStreetMap supplies map tiles only: it does not do GPS tracking or route
optimisation.

### Tile usage policy

The public OSM tile servers are a volunteer-funded service with a
[usage policy](https://operations.osmfoundation.org/policies/tiles/). This app stays inside
it: tiles are requested only as a user pans or zooms, there is no bulk downloading or
pre-fetching, no automatic refresh loop, and attribution is always visible. Before you put
this in front of real traffic, move to your own tile server or a commercial provider
(Thunderforest, MapTiler, Geoapify) — only the one `L.tileLayer` URL changes.
