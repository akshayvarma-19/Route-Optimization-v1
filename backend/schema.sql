-- RouteFlow schema (PostgreSQL 13+). Run with: npm run migrate
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE SEQUENCE IF NOT EXISTS branch_seq START 1;
CREATE SEQUENCE IF NOT EXISTS order_seq  START 1001;
CREATE SEQUENCE IF NOT EXISTS route_seq  START 1;

CREATE TABLE IF NOT EXISTS branches (
  id            text PRIMARY KEY,
  name          text NOT NULL UNIQUE,
  code          text UNIQUE,
  city          text,
  active        boolean NOT NULL DEFAULT true,
  depot_name    text,
  depot_address text,
  depot_lat     double precision,
  depot_lng     double precision,
  created_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE branches ADD COLUMN IF NOT EXISTS code text UNIQUE;

CREATE TABLE IF NOT EXISTS users (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email                text NOT NULL UNIQUE,
  name                 text NOT NULL,
  phone                text,
  role                 text NOT NULL CHECK (role IN ('super_admin','branch_admin','driver')),
  branch_id            text REFERENCES branches(id),
  status               text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited','active','inactive')),
  password_hash        text,
  must_change_password boolean NOT NULL DEFAULT true,
  invite_token_hash    text,
  invite_expires_at    timestamptz,
  last_login           timestamptz,
  created_by           uuid REFERENCES users(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (role = 'super_admin' OR branch_id IS NOT NULL)
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login timestamptz;
CREATE INDEX IF NOT EXISTS users_branch_idx ON users(branch_id, role);

CREATE TABLE IF NOT EXISTS drivers (
  user_id              uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  vehicle              text,
  vehicle_type         text,
  vehicle_label        text,
  plate                text,
  capacity             integer NOT NULL DEFAULT 100 CHECK (capacity > 0),
  speed_kmph           integer NOT NULL DEFAULT 20 CHECK (speed_kmph > 0),
  on_duty              boolean NOT NULL DEFAULT false,
  licence_number       text,
  licence_status       text NOT NULL DEFAULT 'pending'
                       CHECK (licence_status IN ('pending','verified','rejected','resubmission_required')),
  licence_document     jsonb,
  licence_reviewed_by  uuid REFERENCES users(id),
  licence_reviewed_at  timestamptz,
  licence_note         text
);
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS vehicle_type text;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS vehicle_label text;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS plate text;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS speed_kmph integer NOT NULL DEFAULT 20;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS licence_document jsonb;

CREATE TABLE IF NOT EXISTS routes (
  id             text PRIMARY KEY,
  branch_id      text NOT NULL REFERENCES branches(id),
  driver_id      uuid NOT NULL REFERENCES users(id),
  route_date     date DEFAULT CURRENT_DATE,
  distance_km    double precision DEFAULT 0,
  duration_hours double precision DEFAULT 0,
  load_kg        double precision DEFAULT 0,
  start_time     text DEFAULT '09:00',
  eta_depot      text,
  optimised_by   text DEFAULT 'ortools',
  geometry       jsonb,
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE routes ADD COLUMN IF NOT EXISTS route_date date DEFAULT CURRENT_DATE;
ALTER TABLE routes ADD COLUMN IF NOT EXISTS distance_km double precision DEFAULT 0;
ALTER TABLE routes ADD COLUMN IF NOT EXISTS duration_hours double precision DEFAULT 0;
ALTER TABLE routes ADD COLUMN IF NOT EXISTS load_kg double precision DEFAULT 0;
ALTER TABLE routes ADD COLUMN IF NOT EXISTS start_time text DEFAULT '09:00';
ALTER TABLE routes ADD COLUMN IF NOT EXISTS eta_depot text;
ALTER TABLE routes ADD COLUMN IF NOT EXISTS optimised_by text DEFAULT 'ortools';
CREATE INDEX IF NOT EXISTS routes_driver_idx ON routes(driver_id, active);

CREATE TABLE IF NOT EXISTS orders (
  id               text PRIMARY KEY,
  branch_id        text NOT NULL REFERENCES branches(id),
  customer_name    text NOT NULL,
  phone            text,
  pickup_address   text,
  address          text NOT NULL,
  area             text,
  pincode          text,
  lat              double precision,
  lng              double precision,
  load             integer NOT NULL DEFAULT 1 CHECK (load > 0),
  priority         text NOT NULL DEFAULT 'standard',
  time_window      text NOT NULL DEFAULT 'any',
  window_start     timestamptz,
  window_end       timestamptz,
  notes            text,
  status           text NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending','assigned','picked_up','in_transit','delivered','failed','cancelled')),
  driver_id        uuid REFERENCES users(id),
  route_id         text REFERENCES routes(id),
  sequence         integer,
  eta              text,
  failure_reason   text,
  cancel_reason    text,
  created_by       uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pickup_address text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS area text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pincode text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'standard';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS time_window text NOT NULL DEFAULT 'any';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS eta text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS failure_reason text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cancel_reason text;
ALTER TABLE orders ALTER COLUMN lat DROP NOT NULL;
ALTER TABLE orders ALTER COLUMN lng DROP NOT NULL;
CREATE INDEX IF NOT EXISTS orders_branch_status_idx ON orders(branch_id, status);
CREATE INDEX IF NOT EXISTS orders_driver_idx ON orders(driver_id, status);

CREATE TABLE IF NOT EXISTS order_events (
  id          bigserial PRIMARY KEY,
  order_id    text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  from_status text,
  to_status   text NOT NULL,
  actor_id    uuid REFERENCES users(id),
  note        text,
  at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS positions (
  id          bigserial PRIMARY KEY,
  driver_id   uuid NOT NULL REFERENCES users(id),
  lat         double precision NOT NULL,
  lng         double precision NOT NULL,
  source      text NOT NULL DEFAULT 'gps',
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS positions_driver_idx ON positions(driver_id, recorded_at DESC);
