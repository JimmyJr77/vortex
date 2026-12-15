-- Temporary billing access is isolated from normal portal credentials. Sending
-- a request never replaces a payer's password or creates a payment attempt.
CREATE TABLE IF NOT EXISTS billing_payer_request (
  id BIGSERIAL PRIMARY KEY,
  family_billing_account_id BIGINT NOT NULL REFERENCES family_billing_account(id),
  payer_member_id BIGINT NOT NULL REFERENCES member(id),
  payer_revision BIGINT NOT NULL,
  recipient_email TEXT NOT NULL,
  login_identifier TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
  request_key TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  token_ciphertext TEXT NOT NULL,
  temporary_password_hash TEXT NOT NULL,
  password_ciphertext TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  delivery_status TEXT NOT NULL DEFAULT 'pending' CHECK(delivery_status IN ('pending','sent','failed')),
  sent_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  session_hash TEXT,
  session_expires_at TIMESTAMPTZ,
  authenticated_at TIMESTAMPTZ,
  profile_verified_at TIMESTAMPTZ,
  setup_session_id TEXT,
  card_verified_at TIMESTAMPTZ,
  checkout_id TEXT,
  checkout_amount_cents INTEGER,
  completed_at TIMESTAMPTZ,
  created_by_user_id BIGINT REFERENCES app_user(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(family_billing_account_id,request_key)
);
CREATE INDEX IF NOT EXISTS billing_payer_request_account ON billing_payer_request(family_billing_account_id,id DESC);
COMMENT ON TABLE billing_payer_request IS 'Expiring, scoped payer setup requests; card and payment facts remain in canonical Stripe billing records.';
ALTER TABLE billing_payer_request
  ADD COLUMN IF NOT EXISTS card_consent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS card_consent_version TEXT;
ALTER TABLE family_payer_card_setup
  ADD COLUMN IF NOT EXISTS billing_payer_request_id BIGINT REFERENCES billing_payer_request(id);
