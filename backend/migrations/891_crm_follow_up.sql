ALTER TABLE registrations ADD COLUMN IF NOT EXISTS newsletter_consent_at TIMESTAMPTZ;
ALTER TABLE registrations ADD COLUMN IF NOT EXISTS newsletter_consent_email TEXT;

CREATE TABLE IF NOT EXISTS crm_email_preference (
  id BIGSERIAL PRIMARY KEY,
  facility_id BIGINT NOT NULL REFERENCES facility(id),
  recipient_email TEXT NOT NULL CHECK (recipient_email = lower(btrim(recipient_email))),
  status TEXT NOT NULL CHECK (status IN ('opted_in', 'opted_out')),
  source TEXT NOT NULL CHECK (source IN ('staff', 'unsubscribe')),
  evidence TEXT NOT NULL,
  recorded_by_user_id BIGINT REFERENCES app_user(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS crm_email_preference_recipient_idx
  ON crm_email_preference (facility_id, recipient_email, id DESC);

CREATE TABLE IF NOT EXISTS crm_follow_up_review (
  id UUID PRIMARY KEY,
  facility_id BIGINT NOT NULL REFERENCES facility(id),
  actor_user_id BIGINT REFERENCES app_user(id) ON DELETE SET NULL,
  variant TEXT NOT NULL CHECK (variant IN ('inquiry', 'trial')),
  template_version TEXT NOT NULL,
  recipients JSONB NOT NULL CHECK (jsonb_typeof(recipients) = 'array'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + INTERVAL '30 minutes',
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS crm_follow_up_review_expired_idx ON crm_follow_up_review (facility_id, expires_at)
  WHERE started_at IS NULL;

CREATE TABLE IF NOT EXISTS crm_follow_up_send (
  id BIGSERIAL PRIMARY KEY,
  review_id UUID NOT NULL REFERENCES crm_follow_up_review(id),
  facility_id BIGINT NOT NULL REFERENCES facility(id),
  target_kind TEXT NOT NULL CHECK (target_kind IN ('lead', 'member', 'family')),
  target_id BIGINT NOT NULL,
  registration_id BIGINT REFERENCES registrations(id) ON DELETE SET NULL,
  member_id BIGINT REFERENCES member(id) ON DELETE SET NULL,
  family_id BIGINT REFERENCES family(id) ON DELETE SET NULL,
  recipient_email TEXT NOT NULL,
  recipient_key TEXT NOT NULL,
  variant TEXT NOT NULL CHECK (variant IN ('inquiry', 'trial')),
  template_version TEXT NOT NULL,
  subject TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sending', 'accepted', 'failed', 'skipped', 'uncertain')),
  actor_user_id BIGINT REFERENCES app_user(id) ON DELETE SET NULL,
  actor_name TEXT,
  token_hash TEXT UNIQUE,
  link_destinations JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(link_destinations) = 'object'),
  provider_message_id TEXT,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ
);
-- An ambiguous transport result keeps its reservation until staff can verify it.
CREATE UNIQUE INDEX IF NOT EXISTS crm_follow_up_send_recipient_once_idx
  ON crm_follow_up_send (facility_id, recipient_key, variant)
  WHERE status IN ('sending', 'accepted', 'uncertain');
CREATE UNIQUE INDEX IF NOT EXISTS crm_follow_up_send_review_target_idx
  ON crm_follow_up_send (review_id, target_kind, target_id);
CREATE INDEX IF NOT EXISTS crm_follow_up_send_contact_idx ON crm_follow_up_send (facility_id, recipient_key, id DESC);
CREATE INDEX IF NOT EXISTS crm_follow_up_send_family_idx ON crm_follow_up_send (facility_id, family_id, id DESC);
CREATE INDEX IF NOT EXISTS crm_follow_up_send_lead_idx ON crm_follow_up_send (facility_id, registration_id, id DESC);
CREATE INDEX IF NOT EXISTS crm_follow_up_send_member_idx ON crm_follow_up_send (facility_id, member_id, id DESC);

CREATE TABLE IF NOT EXISTS crm_follow_up_link_request (
  send_id BIGINT NOT NULL REFERENCES crm_follow_up_send(id) ON DELETE CASCADE,
  link_key TEXT NOT NULL,
  first_requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (send_id, link_key)
);
