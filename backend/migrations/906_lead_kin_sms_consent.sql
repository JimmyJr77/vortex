CREATE TABLE IF NOT EXISTS lead_kin_sms_consent (
  facility_id bigint NOT NULL REFERENCES facility(id),
  location_id text NOT NULL,
  submission_id text NOT NULL,
  contact_id text NOT NULL,
  registration_id bigint NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
  form_id text NOT NULL,
  facebook_lead_id text NOT NULL,
  phone text NOT NULL CHECK (phone ~ '^\+1[0-9]{10}$'),
  opted_in boolean NOT NULL,
  question text NOT NULL,
  answer text NOT NULL,
  occurred_at timestamptz NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (facility_id, location_id, submission_id)
);
