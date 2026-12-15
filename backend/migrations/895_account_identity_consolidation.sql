-- Durable provenance for reviewed identity consolidations. Retain source rows
-- and restrict deletion of either identity while their history is linked.
CREATE TABLE IF NOT EXISTS identity_consolidation_run (
  id UUID PRIMARY KEY,
  purpose TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE TABLE IF NOT EXISTS identity_consolidation_change (
  id BIGSERIAL PRIMARY KEY,
  run_id UUID NOT NULL REFERENCES identity_consolidation_run(id) ON DELETE RESTRICT,
  table_name TEXT NOT NULL,
  record_key JSONB NOT NULL,
  before_value JSONB,
  after_value JSONB,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS member_identity_merge (
  retired_member_id BIGINT PRIMARY KEY REFERENCES member(id) ON DELETE RESTRICT,
  canonical_member_id BIGINT NOT NULL REFERENCES member(id) ON DELETE RESTRICT,
  run_id UUID NOT NULL REFERENCES identity_consolidation_run(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (retired_member_id <> canonical_member_id)
);
CREATE INDEX IF NOT EXISTS idx_member_identity_merge_canonical ON member_identity_merge(canonical_member_id);
CREATE OR REPLACE FUNCTION prevent_retired_identity_reactivation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE canonical_id BIGINT;
BEGIN
  SELECT canonical_member_id INTO canonical_id FROM member_identity_merge WHERE retired_member_id=NEW.id;
  IF canonical_id IS NOT NULL AND (NEW.is_active OR NEW.family_id IS NOT NULL OR NEW.app_user_id IS NOT NULL) THEN
    RAISE EXCEPTION 'This profile was merged into member %. Open the surviving account instead.', canonical_id USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS prevent_retired_identity_reactivation ON member;
CREATE TRIGGER prevent_retired_identity_reactivation BEFORE UPDATE OF is_active,family_id,app_user_id ON member
  FOR EACH ROW EXECUTE FUNCTION prevent_retired_identity_reactivation();
ALTER TABLE registrations ADD COLUMN IF NOT EXISTS merged_into_registration_id BIGINT REFERENCES registrations(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_registrations_merged_into ON registrations(merged_into_registration_id) WHERE merged_into_registration_id IS NOT NULL;
DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='registrations'::regclass AND conname='registrations_merge_non_self') THEN
    ALTER TABLE registrations ADD CONSTRAINT registrations_merge_non_self CHECK(merged_into_registration_id IS DISTINCT FROM id);
  END IF;
END $$;
