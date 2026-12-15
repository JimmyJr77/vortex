ALTER TABLE drop_in_registration
  ADD COLUMN IF NOT EXISTS attended_recorded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS attended_recorded_by BIGINT REFERENCES app_user(id) ON DELETE SET NULL;
