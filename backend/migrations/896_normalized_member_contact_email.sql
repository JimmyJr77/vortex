-- Email is a global login identifier. Children using a guardian's contact
-- information have NULL email; blank contact slots do not identify an account.
-- Preserve and investigate any pre-existing conflict rather than choosing a row.
CREATE UNIQUE INDEX IF NOT EXISTS uq_member_contact_email_normalized
  ON member (lower(btrim(email))) WHERE nullif(btrim(email),'') IS NOT NULL;
