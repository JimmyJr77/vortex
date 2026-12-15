/** Call inside a transaction while holding the household collection lock and
 * charge row locks. Any collection or entitlement evidence preserves history. */
export async function canEraseUnexecutedBillingCharges(db, charges) {
  if (!charges.length || charges.some(charge =>
    !['none', 'unpaid'].includes(charge.collection_status)
    || charge.stripe_checkout_session_id || charge.stripe_payment_intent_id
    || charge.stripe_invoice_item_id || charge.historical_only || charge.ledger_retired
    || charge.metadata?.allocationRetired)) return false
  const ids = charges.map(charge => Number(charge.id))
  const result = await db.query(`/* unexecuted-charge:evidence */ SELECT
    EXISTS (SELECT 1 FROM billing_payment_application WHERE billing_charge_id=ANY($1::bigint[]))
    OR EXISTS (SELECT 1 FROM billing_monthly_invoice_line WHERE billing_charge_id=ANY($1::bigint[]))
    OR EXISTS (SELECT 1 FROM billing_statement_line WHERE charge_id=ANY($1::bigint[]))
    OR EXISTS (SELECT 1 FROM billing_payment_attempt a WHERE a.target_charge_id=ANY($1::bigint[]))
    OR EXISTS (SELECT 1 FROM billing_payment_attempt_charge WHERE billing_charge_id=ANY($1::bigint[]))
    OR EXISTS (SELECT 1 FROM billing_refund WHERE related_charge_id=ANY($1::bigint[]) OR offset_credit_charge_id=ANY($1::bigint[]))
    OR EXISTS (SELECT 1 FROM additional_fee_redemption WHERE billing_charge_id=ANY($1::bigint[]))
    OR EXISTS (SELECT 1 FROM billing_charge WHERE related_charge_id=ANY($1::bigint[]) AND NOT(id=ANY($1::bigint[])))
    OR EXISTS (SELECT 1 FROM billing_subscription WHERE id=ANY($2::bigint[])
      AND (stripe_subscription_id IS NOT NULL OR stripe_subscription_item_id IS NOT NULL OR stripe_subscription_schedule_id IS NOT NULL))
    OR EXISTS (SELECT 1 FROM billing_subscription s JOIN billing_charge c
      ON s.family_billing_account_id=c.family_billing_account_id
        AND s.source_type='annual_membership'
        AND s.source_id=split_part(c.source_id, ':', 1)||':'||c.member_id::text
      WHERE c.id=ANY($1::bigint[]) AND c.source_type IN ('additional_fee','membership_bill_recalled','membership_transfer_cancelled')
        AND (s.stripe_subscription_id IS NOT NULL OR s.stripe_subscription_item_id IS NOT NULL OR s.stripe_subscription_schedule_id IS NOT NULL))
    AS protected`, [ids, charges.map(charge => charge.subscription_id).filter(Boolean)])
  return result.rows[0]?.protected === false
}
