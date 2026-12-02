ALTER TABLE stripe_billing_alert
  ADD COLUMN IF NOT EXISTS email_status text,
  ADD COLUMN IF NOT EXISTS email_next_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS email_attempt_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS email_error text;
CREATE INDEX IF NOT EXISTS idx_billing_alert_email_pending ON stripe_billing_alert(email_next_attempt_at,id)
  WHERE email_status IN ('pending','retry','sending') AND resolved_at IS NULL;
