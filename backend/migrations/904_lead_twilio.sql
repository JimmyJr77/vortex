CREATE TABLE IF NOT EXISTS lead_sales_twilio_request (
  facility_id bigint NOT NULL REFERENCES facility(id),
  request_id uuid NOT NULL,
  user_id bigint REFERENCES app_user(id) ON DELETE SET NULL,
  subject_key text NOT NULL,
  request_hash text NOT NULL,
  phone text NOT NULL,
  body text NOT NULL,
  kin_location_id text,
  kin_contact_id text,
  kin_registration_id bigint REFERENCES registrations(id) ON DELETE SET NULL,
  provider_sid text,
  status text,
  note_attempted_at timestamptz,
  kin_note_id text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (facility_id, request_id)
);
