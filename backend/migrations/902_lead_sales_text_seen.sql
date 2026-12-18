CREATE TABLE IF NOT EXISTS lead_sales_text_seen (
  facility_id bigint NOT NULL REFERENCES facility(id) ON DELETE CASCADE,
  subject_key text NOT NULL CHECK (subject_key ~ '^(family|member|lead|booking|signup):[1-9][0-9]*$'),
  conversation_id text NOT NULL,
  message_at_ms bigint NOT NULL CHECK (message_at_ms > 0),
  PRIMARY KEY (facility_id, subject_key, conversation_id)
);
