-- Reuse the immutable credit-to-charge allocation ledger for staff-directed
-- account credit. A batch owns these receipt lines instead of a monthly
-- invoice, so no invoice or payment is manufactured and balances stay intact.
CREATE TABLE billing_credit_application_batch (
  id BIGSERIAL PRIMARY KEY,
  family_billing_account_id BIGINT NOT NULL REFERENCES family_billing_account(id),
  credit_charge_id BIGINT NOT NULL REFERENCES billing_charge(id),
  amount_cents INTEGER NOT NULL CONSTRAINT billing_credit_batch_positive CHECK(amount_cents>0),
  selected_charge_ids BIGINT[] NOT NULL CHECK(cardinality(selected_charge_ids)>0),
  request_key TEXT NOT NULL,
  created_by_user_id BIGINT NOT NULL REFERENCES app_user(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT billing_credit_batch_idempotency UNIQUE(family_billing_account_id,request_key)
);
ALTER TABLE billing_monthly_invoice_line
  ALTER COLUMN billing_monthly_invoice_id DROP NOT NULL,
  ADD COLUMN credit_application_batch_id BIGINT REFERENCES billing_credit_application_batch(id),
  ADD CONSTRAINT billing_credit_line_owner CHECK ((billing_monthly_invoice_id IS NULL)<>(credit_application_batch_id IS NULL));
ALTER TABLE billing_charge_credit_application
  ALTER COLUMN billing_monthly_invoice_id DROP NOT NULL,
  ADD COLUMN credit_application_batch_id BIGINT REFERENCES billing_credit_application_batch(id),
  ADD CONSTRAINT billing_credit_application_owner CHECK ((billing_monthly_invoice_id IS NULL)<>(credit_application_batch_id IS NULL));

-- Keep every existing invoice ownership/capacity check on invoice-owned rows.
DROP TRIGGER trg_billing_monthly_invoice_line_ownership ON billing_monthly_invoice_line;
CREATE TRIGGER trg_billing_monthly_invoice_line_ownership BEFORE INSERT ON billing_monthly_invoice_line
FOR EACH ROW WHEN (NEW.billing_monthly_invoice_id IS NOT NULL)
EXECUTE FUNCTION validate_billing_monthly_invoice_line_ownership();
DROP TRIGGER trg_billing_charge_credit_application_capacity ON billing_charge_credit_application;
CREATE CONSTRAINT TRIGGER trg_billing_charge_credit_application_capacity AFTER INSERT ON billing_charge_credit_application
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.billing_monthly_invoice_id IS NOT NULL)
EXECUTE FUNCTION validate_billing_charge_credit_application_capacity();

CREATE FUNCTION reject_billing_credit_batch_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Applied account credit is immutable'; END; $$;
CREATE TRIGGER trg_billing_credit_batch_immutable BEFORE UPDATE OR DELETE ON billing_credit_application_batch
FOR EACH ROW EXECUTE FUNCTION reject_billing_credit_batch_mutation();
CREATE TRIGGER trg_billing_credit_line_immutable BEFORE UPDATE OR DELETE ON billing_monthly_invoice_line
FOR EACH ROW WHEN (OLD.credit_application_batch_id IS NOT NULL)
EXECUTE FUNCTION reject_billing_credit_batch_mutation();

CREATE FUNCTION validate_billing_credit_batch_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE batch billing_credit_application_batch%ROWTYPE; charge billing_charge%ROWTYPE;
BEGIN
  SELECT * INTO batch FROM billing_credit_application_batch WHERE id=NEW.credit_application_batch_id;
  SELECT * INTO charge FROM billing_charge WHERE id=NEW.billing_charge_id FOR UPDATE;
  IF batch.id IS NULL OR charge.id IS NULL OR charge.family_billing_account_id<>batch.family_billing_account_id
    OR NEW.billing_payment_id IS NOT NULL THEN RAISE EXCEPTION 'Credit application crosses billing accounts'; END IF;
  IF NEW.line_type='credit' THEN
    IF charge.id<>batch.credit_charge_id OR charge.amount_cents>=0 OR charge.related_charge_id IS NOT NULL OR charge.charge_type<>'credit'
      OR charge.source_type IN ('charge_adjustment','refund_offset') OR NEW.amount_cents>=0
      OR ABS(NEW.amount_cents)>ABS(charge.amount_cents)
      OR COALESCE(charge.metadata->>'allocationRetired','false')='true'
      OR (charge.service_period_start IS NOT NULL AND charge.service_period_start>(SELECT (now() AT TIME ZONE loc.timezone)::date
        FROM family_billing_account a JOIN family f ON f.id=a.family_id JOIN facility loc ON loc.id=f.facility_id WHERE a.id=batch.family_billing_account_id))
      THEN RAISE EXCEPTION 'Only existing available account credit can be applied'; END IF;
  ELSIF NEW.line_type='charge' THEN
    IF NOT(charge.id=ANY(batch.selected_charge_ids)) OR charge.amount_cents<=0 OR NEW.amount_cents<=0
      OR NEW.amount_cents>charge.amount_cents OR COALESCE(charge.metadata->>'allocationRetired','false')='true'
      THEN RAISE EXCEPTION 'Invalid target bill for account credit'; END IF;
  ELSE RAISE EXCEPTION 'Invalid account credit receipt line'; END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER trg_billing_credit_batch_line BEFORE INSERT ON billing_monthly_invoice_line
FOR EACH ROW WHEN (NEW.credit_application_batch_id IS NOT NULL)
EXECUTE FUNCTION validate_billing_credit_batch_line();

CREATE FUNCTION validate_billing_credit_batch_capacity() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE batch billing_credit_application_batch%ROWTYPE;
  credit_line billing_monthly_invoice_line%ROWTYPE; target_line billing_monthly_invoice_line%ROWTYPE;
  source billing_charge%ROWTYPE; target billing_charge%ROWTYPE;
  allocated BIGINT; reserved BIGINT; paid BIGINT; effective BIGINT;
BEGIN
  SELECT * INTO batch FROM billing_credit_application_batch WHERE id=NEW.credit_application_batch_id FOR UPDATE;
  SELECT * INTO credit_line FROM billing_monthly_invoice_line WHERE id=NEW.credit_invoice_line_id;
  SELECT * INTO target_line FROM billing_monthly_invoice_line WHERE id=NEW.target_invoice_line_id;
  IF batch.id IS NULL OR credit_line.credit_application_batch_id IS DISTINCT FROM batch.id
    OR target_line.credit_application_batch_id IS DISTINCT FROM batch.id
    OR credit_line.line_type<>'credit' OR target_line.line_type<>'charge' THEN
    RAISE EXCEPTION 'Credit allocation lines must belong to the same application batch'; END IF;
  PERFORM id FROM billing_charge WHERE id IN (credit_line.billing_charge_id,target_line.billing_charge_id) ORDER BY id FOR UPDATE;
  SELECT * INTO source FROM billing_charge WHERE id=credit_line.billing_charge_id;
  SELECT * INTO target FROM billing_charge WHERE id=target_line.billing_charge_id;
  IF source.family_billing_account_id<>batch.family_billing_account_id OR target.family_billing_account_id<>batch.family_billing_account_id
    OR source.id<>batch.credit_charge_id OR source.amount_cents>=0 OR target.amount_cents<=0
    OR source.related_charge_id IS NOT NULL OR NOT(target.id=ANY(batch.selected_charge_ids)) THEN
    RAISE EXCEPTION 'Invalid source or target for existing account credit'; END IF;
  SELECT COALESCE(SUM(a.amount_cents),0) INTO allocated FROM billing_charge_credit_application a
    JOIN billing_monthly_invoice_line l ON l.id=a.credit_invoice_line_id WHERE l.billing_charge_id=source.id;
  SELECT COALESCE(SUM(ABS(l.amount_cents)),0) INTO reserved FROM billing_monthly_invoice_line l
    JOIN billing_monthly_invoice i ON i.id=l.billing_monthly_invoice_id WHERE l.billing_charge_id=source.id
    AND l.line_type='credit' AND i.status IN ('draft','open','failed','payment_method_required');
  IF allocated+reserved>ABS(source.amount_cents) THEN RAISE EXCEPTION 'Account credit is already applied or reserved'; END IF;
  SELECT COALESCE(SUM(a.amount_cents),0) INTO allocated FROM billing_charge_credit_application a
    JOIN billing_monthly_invoice_line l ON l.id=a.target_invoice_line_id WHERE l.billing_charge_id=target.id;
  SELECT COALESCE(SUM(CASE WHEN a.application_kind='reversal' THEN -a.amount_cents ELSE a.amount_cents END),0)
    INTO paid FROM billing_payment_application a JOIN billing_payment p ON p.id=a.billing_payment_id
    WHERE a.billing_charge_id=target.id AND p.external_status IN ('settled','succeeded');
  SELECT target.amount_cents+COALESCE(SUM(c.amount_cents),0) INTO effective FROM billing_charge c
    WHERE c.related_charge_id=target.id AND c.source_type IN ('charge_adjustment','refund_offset');
  SELECT COALESCE(SUM(r.amount_cents),0) INTO reserved FROM billing_payment_attempt_charge r
    JOIN billing_payment_attempt a ON a.id=r.billing_payment_attempt_id WHERE r.billing_charge_id=target.id
    AND (a.status IN ('pending','processing','reconciliation_required') OR (a.status='reserved' AND a.expires_at>now()));
  IF paid+allocated+reserved>GREATEST(0,effective) OR EXISTS (
    SELECT 1 FROM billing_monthly_invoice_line l JOIN billing_monthly_invoice i ON i.id=l.billing_monthly_invoice_id
    WHERE l.billing_charge_id=target.id AND i.status IN ('draft','open','failed','payment_method_required')) THEN
    RAISE EXCEPTION 'Target bill is already paid, credited, or reserved'; END IF;
  IF (SELECT COALESCE(SUM(amount_cents),0) FROM billing_charge_credit_application WHERE credit_invoice_line_id=credit_line.id)>ABS(credit_line.amount_cents)
    OR (SELECT COALESCE(SUM(amount_cents),0) FROM billing_charge_credit_application WHERE target_invoice_line_id=target_line.id)>target_line.amount_cents
    THEN RAISE EXCEPTION 'Credit receipt line capacity exceeded'; END IF;
  RETURN NEW;
END; $$;
CREATE CONSTRAINT TRIGGER trg_billing_credit_batch_capacity AFTER INSERT ON billing_charge_credit_application
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.credit_application_batch_id IS NOT NULL)
EXECUTE FUNCTION validate_billing_credit_batch_capacity();
CREATE FUNCTION validate_billing_credit_batch_total() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT COALESCE(SUM(amount_cents),0) FROM billing_charge_credit_application WHERE credit_application_batch_id=NEW.id)<>NEW.amount_cents
    THEN RAISE EXCEPTION 'Account credit application total is incomplete'; END IF;
  RETURN NEW;
END; $$;
CREATE CONSTRAINT TRIGGER trg_billing_credit_batch_total AFTER INSERT ON billing_credit_application_batch
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION validate_billing_credit_batch_total();
