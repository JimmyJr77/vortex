ALTER TABLE registrations
  ADD COLUMN IF NOT EXISTS sms_inquiry_consent_at timestamptz,
  ADD COLUMN IF NOT EXISTS sms_inquiry_consent_phone text;

CREATE TABLE IF NOT EXISTS lead_sms_consent_event (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  facility_id bigint NOT NULL REFERENCES facility(id),
  phone text NOT NULL CHECK (phone ~ '^\+1[0-9]{10}$'),
  opted_in boolean NOT NULL,
  source text NOT NULL CHECK (source IN ('account', 'staff', 'twilio')),
  actor_user_id bigint REFERENCES app_user(id) ON DELETE SET NULL,
  twilio_message_sid text,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (facility_id, twilio_message_sid)
);

CREATE TABLE IF NOT EXISTS lead_sms_phone_preference (
  facility_id bigint NOT NULL REFERENCES facility(id),
  phone text NOT NULL CHECK (phone ~ '^\+1[0-9]{10}$'),
  opted_in boolean,
  carrier_blocked boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (facility_id, phone)
);
