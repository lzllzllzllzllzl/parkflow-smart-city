CREATE TYPE data_source_kind AS ENUM (
  'historical_observed',
  'simulated',
  'live_sensor',
  'live_api'
);

CREATE TYPE decision_action AS ENUM (
  'maintain',
  'divert_north',
  'recommend_overflow',
  'reserve_near_entrance'
);

CREATE TYPE risk_level AS ENUM ('normal', 'watch', 'alert');

CREATE TABLE parking_lot (
  id text PRIMARY KEY,
  name text NOT NULL,
  capacity integer NOT NULL CHECK (capacity > 0),
  source_kind data_source_kind NOT NULL,
  time_granularity_minutes integer NOT NULL DEFAULT 15 CHECK (time_granularity_minutes > 0),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE parking_spot (
  id text PRIMARY KEY,
  lot_id text NOT NULL REFERENCES parking_lot(id),
  code text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('standard', 'accessible', 'ev')),
  row_no integer NOT NULL CHECK (row_no >= 0),
  col_no integer NOT NULL CHECK (col_no >= 0),
  source_kind data_source_kind NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (lot_id, code)
);

CREATE TABLE vehicle (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lot_id text NOT NULL REFERENCES parking_lot(id),
  spot_id text REFERENCES parking_spot(id),
  state text NOT NULL CHECK (state IN ('approaching', 'queued', 'parked', 'leaving', 'diverted')),
  entered_at timestamp NOT NULL,
  exited_at timestamp,
  source_kind data_source_kind NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE occupancy_observation (
  id bigserial PRIMARY KEY,
  lot_id text NOT NULL REFERENCES parking_lot(id),
  observed_at timestamp NOT NULL,
  capacity integer NOT NULL CHECK (capacity > 0),
  occupied integer NOT NULL CHECK (occupied >= 0),
  available integer NOT NULL CHECK (available >= 0),
  occupancy_ratio double precision NOT NULL CHECK (occupancy_ratio BETWEEN 0 AND 1),
  source_kind data_source_kind NOT NULL,
  quality_flags text[] NOT NULL DEFAULT '{}',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (occupied + available = capacity),
  UNIQUE (lot_id, observed_at, source_kind)
);

CREATE INDEX occupancy_observation_lot_time_idx
  ON occupancy_observation (lot_id, observed_at DESC);

CREATE TABLE weather_observation (
  id bigserial PRIMARY KEY,
  city_id text NOT NULL,
  observed_at timestamp NOT NULL,
  condition text,
  temperature_c double precision,
  precipitation_mm double precision CHECK (precipitation_mm >= 0),
  source_kind data_source_kind NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (city_id, observed_at, source_kind)
);

CREATE TABLE event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  city_id text NOT NULL,
  name text NOT NULL,
  starts_at timestamp NOT NULL,
  ends_at timestamp NOT NULL,
  expected_attendance integer CHECK (expected_attendance >= 0),
  source_kind data_source_kind NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  CHECK (ends_at >= starts_at)
);

CREATE TABLE model_artifact (
  id text PRIMARY KEY,
  document jsonb NOT NULL,
  source_sha256 text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX one_active_model_artifact_idx
  ON model_artifact (active) WHERE active = true;

CREATE TABLE evaluation_report (
  id text PRIMARY KEY,
  document jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE data_quality_report (
  id bigserial PRIMARY KEY,
  dataset_id text NOT NULL,
  source_kind data_source_kind NOT NULL,
  report jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE etl_run (
  id bigserial PRIMARY KEY,
  source_name text NOT NULL,
  source_sha256 text NOT NULL,
  status text NOT NULL CHECK (status IN ('running', 'succeeded', 'failed')),
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  rows_processed integer NOT NULL DEFAULT 0,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE forecast_run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lot_id text NOT NULL REFERENCES parking_lot(id),
  origin_time timestamp NOT NULL,
  target_time timestamp NOT NULL,
  horizon_minutes integer NOT NULL CHECK (horizon_minutes > 0),
  model text NOT NULL,
  occupancy_ratio double precision NOT NULL CHECK (occupancy_ratio BETWEEN 0 AND 1),
  available_spaces integer NOT NULL CHECK (available_spaces >= 0),
  intervals jsonb NOT NULL,
  risk_level risk_level NOT NULL,
  source_kind data_source_kind NOT NULL,
  model_artifact_id text REFERENCES model_artifact(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX forecast_run_lot_origin_idx
  ON forecast_run (lot_id, origin_time DESC);

CREATE TABLE decision_command (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  policy_id text NOT NULL,
  action decision_action NOT NULL,
  target_lot_ids text[] NOT NULL,
  reason text NOT NULL,
  based_on_forecast_id uuid REFERENCES forecast_run(id),
  parameters jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL CHECK (status IN ('proposed', 'executed', 'failed')),
  issued_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE execution_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  command_id uuid NOT NULL REFERENCES decision_command(id),
  status text NOT NULL CHECK (status IN ('executed', 'noop', 'rejected')),
  executed_at timestamptz NOT NULL DEFAULT now(),
  source_kind data_source_kind NOT NULL,
  before_state jsonb NOT NULL,
  after_state jsonb NOT NULL,
  metrics jsonb NOT NULL,
  message text NOT NULL
);

CREATE INDEX execution_feedback_command_idx
  ON execution_feedback (command_id, executed_at DESC);
