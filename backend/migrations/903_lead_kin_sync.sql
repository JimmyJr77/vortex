CREATE TABLE IF NOT EXISTS lead_kin_contact (
  facility_id bigint NOT NULL REFERENCES facility(id),
  location_id text NOT NULL,
  contact_id text NOT NULL,
  registration_id bigint NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
  imported boolean NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (facility_id, location_id, contact_id),
  UNIQUE (facility_id, location_id, registration_id)
);

CREATE INDEX IF NOT EXISTS lead_kin_contact_registration_idx
  ON lead_kin_contact(facility_id, registration_id);

CREATE TABLE IF NOT EXISTS lead_kin_mail_note (
  facility_id bigint NOT NULL,
  message_id bigint NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  provider_note_id text,
  blocked boolean NOT NULL DEFAULT false,
  PRIMARY KEY (facility_id, message_id),
  FOREIGN KEY (facility_id, message_id) REFERENCES lead_mail_message(facility_id, id) ON DELETE CASCADE
);
