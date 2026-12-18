CREATE TABLE IF NOT EXISTS lead_sales_card (
  facility_id bigint NOT NULL REFERENCES facility(id) ON DELETE RESTRICT,
  subject_key text NOT NULL CHECK (subject_key ~ '^(family|member|lead|booking|signup):[1-9][0-9]*$'),
  details jsonb NOT NULL,
  updated_by bigint REFERENCES app_user(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (facility_id, subject_key)
);

CREATE TABLE IF NOT EXISTS lead_sales_board_preferences (
  facility_id bigint NOT NULL REFERENCES facility(id) ON DELETE CASCADE,
  user_id bigint NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  preferences jsonb NOT NULL,
  PRIMARY KEY (facility_id, user_id)
);

CREATE TABLE IF NOT EXISTS lead_sales_sms_request (
  facility_id bigint NOT NULL REFERENCES facility(id) ON DELETE RESTRICT,
  request_id uuid NOT NULL,
  user_id bigint REFERENCES app_user(id) ON DELETE SET NULL,
  subject_key text NOT NULL,
  request_hash text NOT NULL,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (facility_id, request_id)
);
