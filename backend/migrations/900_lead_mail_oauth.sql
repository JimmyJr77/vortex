-- Only a hash of a short-lived, single-use authorization request is retained.
-- Starting a second request invalidates an earlier window for this facility.
CREATE TABLE IF NOT EXISTS lead_mail_oauth_state (
  facility_id bigint PRIMARY KEY REFERENCES facility(id),
  state_hash text NOT NULL UNIQUE,
  client_hash text NOT NULL,
  actor_id bigint NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT (clock_timestamp()+interval '10 minutes'),
  claimed_at timestamptz
);

-- The encrypted refresh credential is separated from readable mail and history.
-- A new grant id prevents in-flight sends from using a disconnected account.
CREATE TABLE IF NOT EXISTS lead_mail_oauth_grant (
  facility_id bigint PRIMARY KEY REFERENCES facility(id),
  grant_id uuid NOT NULL UNIQUE,
  client_hash text NOT NULL,
  address text NOT NULL UNIQUE,
  label_id text NOT NULL,
  token_ciphertext bytea NOT NULL,
  actor_id bigint REFERENCES app_user(id) ON DELETE SET NULL,
  connected_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS lead_mail_oauth_activity (
  id bigserial PRIMARY KEY,
  facility_id bigint NOT NULL REFERENCES facility(id),
  actor_id bigint REFERENCES app_user(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (action IN ('authorize','connected','disconnected')),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
