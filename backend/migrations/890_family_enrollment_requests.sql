CREATE TABLE IF NOT EXISTS family_enrollment_request (
  id BIGSERIAL PRIMARY KEY,
  family_id BIGINT NOT NULL REFERENCES family(id) ON DELETE CASCADE,
  facility_id BIGINT NOT NULL REFERENCES facility(id),
  recipient_member_id BIGINT REFERENCES member(id) ON DELETE SET NULL,
  selections JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','reviewed')),
  revision INTEGER NOT NULL DEFAULT 1,
  created_by_user_id BIGINT REFERENCES app_user(id) ON DELETE SET NULL,
  reviewed_by_member_id BIGINT REFERENCES member(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS family_enrollment_request_family_idx ON family_enrollment_request(family_id, id DESC);
ALTER TABLE family_billing_account ADD COLUMN IF NOT EXISTS payer_revision INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS family_payer_card_setup (
  session_id TEXT PRIMARY KEY,
  account_id BIGINT NOT NULL REFERENCES family_billing_account(id) ON DELETE CASCADE,
  member_id BIGINT NOT NULL REFERENCES member(id) ON DELETE CASCADE,
  payer_revision INTEGER NOT NULL,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
