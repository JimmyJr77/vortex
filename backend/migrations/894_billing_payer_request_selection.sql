-- NULL selections retain the original balance/invoice request behavior.
ALTER TABLE billing_payer_request
  ADD COLUMN IF NOT EXISTS charge_selection JSONB,
  ADD COLUMN IF NOT EXISTS admin_message TEXT NOT NULL DEFAULT '';
ALTER TABLE billing_payer_request
  ADD CONSTRAINT billing_payer_request_selection_array CHECK (
    charge_selection IS NULL OR CASE WHEN jsonb_typeof(charge_selection) = 'array'
      THEN jsonb_array_length(charge_selection) > 0 ELSE FALSE END
  ),
  ADD CONSTRAINT billing_payer_request_message_length CHECK (length(admin_message) <= 4000);
