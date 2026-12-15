import {activeLedgerChargePredicate} from './billingLedgerSql.js'
import {loadCustomerBillingAccount} from './customerBillingQueries.js'
import {loadBillingPaymentCandidates,normalizeBillingChargeSelection} from './paymentAttemptReservations.js'
import {withBillingAccountCollectionLock} from './billingAccountCollectionLock.js'
import {recordBillingActivity} from './billingActivity.js'
import {refreshCreditedChargeEntitlements} from './paymentAllocation.js'
import {findActiveEnrollmentCheckoutBalanceCollector,findCompletedPaidCheckoutFulfillmentGap} from './paidCheckoutCollectionGuard.js'

const fail=message=>Object.assign(new Error(message),{statusCode:409})
export async function loadExistingAccountCredits(db,accountId) {
  const result=await db.query(`SELECT c.id,c.description,c.amount_cents,ABS(c.amount_cents)-COALESCE(used.cents,0)-COALESCE(reserved.cents,0) AS available_cents
    FROM billing_charge c LEFT JOIN LATERAL (
      SELECT SUM(a.amount_cents)::bigint AS cents FROM billing_charge_credit_application a
      JOIN billing_monthly_invoice_line l ON l.id=a.credit_invoice_line_id WHERE l.billing_charge_id=c.id
    ) used ON TRUE LEFT JOIN LATERAL (
      SELECT SUM(ABS(l.amount_cents))::bigint AS cents FROM billing_monthly_invoice_line l
      JOIN billing_monthly_invoice i ON i.id=l.billing_monthly_invoice_id WHERE l.billing_charge_id=c.id
      AND l.line_type='credit' AND i.status IN ('draft','open','failed','payment_method_required')
    ) reserved ON TRUE WHERE c.family_billing_account_id=$1 AND c.amount_cents<0
      AND c.related_charge_id IS NULL AND c.charge_type='credit' AND c.source_type NOT IN ('charge_adjustment','refund_offset')
      AND ${activeLedgerChargePredicate('c')} AND (c.service_period_start IS NULL OR c.service_period_start<=(
        SELECT (now() AT TIME ZONE loc.timezone)::date FROM family_billing_account account JOIN family f ON f.id=account.family_id JOIN facility loc ON loc.id=f.facility_id WHERE account.id=$1))
      AND ABS(c.amount_cents)>COALESCE(used.cents,0)+COALESCE(reserved.cents,0) ORDER BY c.created_at,c.id`,[accountId])
  return result.rows.map(row=>({creditId:Number(row.id),description:row.description,availableCents:Number(row.available_cents)}))
}

export async function applyExistingAccountCredit(pool,input,{updateEntitlements=true}={}) {
  if(!Number.isSafeInteger(input.amountCents)||input.amountCents<=0||!Number.isSafeInteger(input.creditId)||input.creditId<=0)throw fail('Choose existing account credit and a positive amount.')
  let ids
  try{ids=normalizeBillingChargeSelection(input.selectedChargeIds)}catch(e){throw fail(e.message)}
  if(!ids)throw fail('Select the bills to receive this credit.')
  const actorUserId=Number(input.actorUserId)
  if(!Number.isSafeInteger(actorUserId)||actorUserId<=0)throw fail('A logged-in staff account is required.')
  if(!/^[A-Za-z0-9_.:-]{8,120}$/.test(input.requestKey||''))throw fail('A valid credit application key is required.')
  const account=await loadCustomerBillingAccount(pool,input.familyId,input.facilityId)
  if(!account)throw Object.assign(new Error('Family billing account not found.'),{statusCode:404})
  return withBillingAccountCollectionLock(pool,account.id,async db=>{
    await db.query('BEGIN')
    try {
      await db.query('SELECT id FROM family_billing_account WHERE id=$1 FOR UPDATE',[account.id])
      const existing=(await db.query('SELECT * FROM billing_credit_application_batch WHERE family_billing_account_id=$1 AND request_key=$2',[account.id,input.requestKey])).rows[0]
      if(existing){
        if(Number(existing.credit_charge_id)!==input.creditId||existing.amount_cents!==input.amountCents
          ||Number(existing.created_by_user_id)!==actorUserId||JSON.stringify(existing.selected_charge_ids.map(Number))!==JSON.stringify(ids))throw fail('This action key was already used for different credit details.')
        await db.query('COMMIT');return {id:Number(existing.id),amountCents:existing.amount_cents,replayed:true}
      }
      await db.query('SELECT id FROM billing_charge WHERE family_billing_account_id=$1 AND id=ANY($2::bigint[]) ORDER BY id FOR UPDATE',[account.id,[...ids,input.creditId]])
      const credit=(await loadExistingAccountCredits(db,account.id)).find(row=>row.creditId===input.creditId)
      if(!credit||credit.availableCents<input.amountCents)throw fail('The selected credit is unavailable, already used, or not assigned to this account.')
      const candidates=(await loadBillingPaymentCandidates(db,{accountId:account.id,forUpdate:true})).filter(row=>ids.includes(row.id))
        .sort((a,b)=>new Date(a.service_period_start??a.created_at)-new Date(b.service_period_start??b.created_at)||a.id-b.id)
      if(candidates.length!==ids.length||candidates.reduce((sum,row)=>sum+row.available_cents,0)<input.amountCents)throw fail('The selected bills changed or are already paid, credited, or reserved. Refresh before applying credit.')
      if(await findActiveEnrollmentCheckoutBalanceCollector(db,account.id)||await findCompletedPaidCheckoutFulfillmentGap(db,account.id)) {
        throw fail('Resolve the enrollment payment or its reconciliation before applying credit.')
      }
      const unresolved=(await db.query(`SELECT EXISTS(SELECT 1 FROM billing_refund WHERE family_billing_account_id=$1 AND external_status='reconciliation_required')
        OR EXISTS(SELECT 1 FROM billing_payment WHERE family_billing_account_id=$1 AND external_status='reconciliation_required') AS active`,[account.id])).rows[0]
      if(unresolved?.active)throw fail('Resolve the pending payment or refund reconciliation before applying credit.')
      const batch=(await db.query(`INSERT INTO billing_credit_application_batch(family_billing_account_id,credit_charge_id,amount_cents,selected_charge_ids,request_key,created_by_user_id)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,[account.id,input.creditId,input.amountCents,ids,input.requestKey,actorUserId])).rows[0]
      const sourceLine=(await db.query(`INSERT INTO billing_monthly_invoice_line(credit_application_batch_id,billing_charge_id,line_type,description,amount_cents)
        VALUES($1,$2,'credit',$3,$4) RETURNING id`,[batch.id,input.creditId,credit.description,-input.amountCents])).rows[0]
      let remaining=input.amountCents
      const allocations=[]
      for(const bill of candidates){
        const cents=Math.min(remaining,bill.available_cents);if(cents<=0)break
        const target=(await db.query(`INSERT INTO billing_monthly_invoice_line(credit_application_batch_id,billing_charge_id,member_id,line_type,description,amount_cents)
          VALUES($1,$2,$3,'charge',$4,$5) RETURNING id`,[batch.id,bill.id,bill.member_id,bill.description,cents])).rows[0]
        await db.query(`INSERT INTO billing_charge_credit_application(credit_application_batch_id,credit_invoice_line_id,target_invoice_line_id,amount_cents,idempotency_key)
          VALUES($1,$2,$3,$4,$5)`,[batch.id,sourceLine.id,target.id,cents,`account-credit:${batch.id}:bill:${bill.id}`])
        allocations.push({chargeId:bill.id,amountCents:cents});remaining-=cents
      }
      await refreshCreditedChargeEntitlements(db,{accountId:account.id,updateEntitlements})
      await recordBillingActivity(db,{eventKey:`existing-credit-applied:${batch.id}`,accountId:account.id,chargeId:input.creditId,
        eventType:'account_credit_applied',summary:'Existing account credit applied to selected bills.',actorType:'admin',actorUserId,
        details:{creditId:input.creditId,amountCents:input.amountCents,allocations}})
      await db.query('COMMIT');return {id:Number(batch.id),amountCents:input.amountCents,allocations,replayed:false}
    }catch(e){await db.query('ROLLBACK');throw e}
  })
}
