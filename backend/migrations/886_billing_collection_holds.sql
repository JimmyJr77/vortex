CREATE TABLE IF NOT EXISTS billing_collection_hold (
  family_billing_account_id bigint NOT NULL REFERENCES family_billing_account(id),
  billing_month date NOT NULL CHECK (EXTRACT(DAY FROM billing_month) = 1),
  reason text NOT NULL CHECK (btrim(reason) <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  PRIMARY KEY (family_billing_account_id, billing_month)
);

-- Block the reservation before the external payment call. Settlement and webhook
-- reconciliation for funds already received must still be able to finish.
CREATE OR REPLACE FUNCTION enforce_billing_collection_hold() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'billing_monthly_invoice' THEN
    IF NOT EXISTS (
      SELECT 1 FROM billing_collection_hold h
      WHERE h.family_billing_account_id = NEW.family_billing_account_id
        AND h.released_at IS NULL AND (h.billing_month = NEW.billing_month OR EXISTS (
          SELECT 1 FROM billing_monthly_invoice_line l JOIN billing_charge c ON c.id=l.billing_charge_id
          WHERE l.billing_monthly_invoice_id=NEW.id
            AND date_trunc('month',c.service_period_start)::date=h.billing_month
        ))
    ) THEN RETURN NEW; END IF;
  ELSE
    IF NOT EXISTS (
      SELECT 1 FROM billing_collection_hold h
      WHERE h.family_billing_account_id=NEW.family_billing_account_id AND h.released_at IS NULL
        AND (NEW.target_charge_id IS NULL OR EXISTS (
          SELECT 1 FROM billing_charge c WHERE c.id=NEW.target_charge_id
            AND date_trunc('month',COALESCE(c.service_period_start,c.created_at::date))::date=h.billing_month
        ))
    ) THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Collection is on hold pending staff release' USING ERRCODE='P0001';
END;
$$;
DROP TRIGGER IF EXISTS billing_invoice_hold_guard ON billing_monthly_invoice;
CREATE TRIGGER billing_invoice_hold_guard BEFORE UPDATE OF payment_attempted_at ON billing_monthly_invoice
FOR EACH ROW WHEN (NEW.payment_attempted_at IS DISTINCT FROM OLD.payment_attempted_at AND NEW.payment_attempted_at IS NOT NULL)
EXECUTE FUNCTION enforce_billing_collection_hold();
DROP TRIGGER IF EXISTS billing_attempt_hold_guard ON billing_payment_attempt;
CREATE TRIGGER billing_attempt_hold_guard BEFORE INSERT ON billing_payment_attempt
FOR EACH ROW EXECUTE FUNCTION enforce_billing_collection_hold();
