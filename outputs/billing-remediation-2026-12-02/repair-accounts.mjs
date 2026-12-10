import dotenv from '../../backend/node_modules/dotenv/lib/main.js'
import pg from '../../backend/node_modules/pg/lib/index.js'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { withBillingAccountCollectionLock } from '../../backend/billing/billingAccountCollectionLock.js'
import { allocateHouseholdPaymentsLocked } from '../../backend/billing/paymentAllocation.js'
import { recordBillingActivity } from '../../backend/billing/billingActivity.js'
import { loadCanonicalFinancialSnapshot } from '../../backend/billing/canonicalBillingAccount.js'
import { reviewBillingTurnover } from '../../backend/billing/billingTurnoverReview.js'
import { setFamilyArchived } from '../../backend/members/familyArchive.js'
dotenv.config({path:'backend/.env.local',quiet:true})
const apply=process.argv.includes('--apply')
const pool=new pg.Pool({connectionString:process.env.EXTERNAL_DB_URL,ssl:{rejectUnauthorized:false},options:`-c statement_timeout=45000${apply?'':' -c default_transaction_read_only=on'}`,connectionTimeoutMillis:15000,max:2})
const plans=[
 {accountId:10923,familyId:78,name:'Seres Family',expectedBalance:28500,finalBalance:0,payments:0,charges:[[322,10000],[326,8500],[432,10000]],reason:'Owner confirmed trial-only family never registered or returned. Remove mistaken enrollment and all tuition/annual fee obligations.'},
 {accountId:10925,familyId:80,name:'Onodje Family',expectedBalance:11250,finalBalance:-3750,payments:43500,charges:[[653,15000]],reason:'Owner approved correction: December tuition was pre-posted against a superseded enrollment; service ended November 30 and cancellation is effective December 1. Preserve November adjustments and all received payments.'},
]
const result={at:new Date().toISOString(),apply,chargesOrRefundsDispatched:false,accounts:[]}
try{
 for(const plan of plans){
  const outcome=await withBillingAccountCollectionLock(pool,plan.accountId,async db=>{
   const key=`owner-billing-correction:2026-12-02:${plan.accountId}`
   const account=(await db.query(`SELECT a.*,f.family_name,f.facility_id,f.archived FROM family_billing_account a JOIN family f ON f.id=a.family_id WHERE a.id=$1`,[plan.accountId])).rows[0]
   assert.equal(Number(account.family_id),plan.familyId);assert.equal(account.family_name,plan.name);assert.equal(Number(account.facility_id),1)
   const before=await loadCanonicalFinancialSnapshot(db,{accountId:plan.accountId,recurringBillingMonth:'2026-12'})
   const existing=(await db.query('SELECT id FROM billing_account_activity WHERE event_key=$1',[key])).rows[0]
   if(existing){assert.equal(before.balanceCents,plan.finalBalance);return {accountId:plan.accountId,replayed:true,balanceCents:before.balanceCents}}
   assert.equal(before.balanceCents,plan.expectedBalance,'Account balance changed since the reviewed plan')
   assert.equal(before.paymentsCents,plan.payments);assert.equal(before.refundsCents,0)
   const collectors=(await db.query(`SELECT id::text,'invoice' AS kind FROM billing_monthly_invoice WHERE family_billing_account_id=$1 AND status IN ('draft','open','failed','payment_method_required') UNION ALL SELECT id::text,'attempt' FROM billing_payment_attempt WHERE family_billing_account_id=$1 AND status IN ('reserved','pending','processing','reconciliation_required')`,[plan.accountId])).rows
   assert.equal(collectors.length,0,'An unresolved collector must be reconciled first')
   const originals=(await db.query('SELECT * FROM billing_charge WHERE id=ANY($1::bigint[]) ORDER BY id',[plan.charges.map(c=>c[0])])).rows
   assert.equal(originals.length,plan.charges.length)
   for(const [id,amount]of plan.charges){const c=originals.find(c=>Number(c.id)===id);assert.equal(Number(c.family_billing_account_id),plan.accountId);assert.equal(c.amount_cents,amount)}
   if(plan.accountId===10923){
    assert.equal(account.stripe_customer_id,null)
    const enrollments=(await db.query('SELECT id,status FROM scheduling_signup WHERE member_id=143 ORDER BY id')).rows
    assert.deepEqual(enrollments.map(e=>[Number(e.id),e.status]),[[136,'cancelled'],[157,'confirmed']])
   }else{
    const subscriptions=(await db.query("SELECT id,status FROM billing_subscription WHERE family_billing_account_id=$1 AND source_type='scheduling_signup'",[plan.accountId])).rows
    assert.ok(subscriptions.every(s=>s.status==='cancelled'))
   }
   if(!apply)return {accountId:plan.accountId,verifiedPlan:true,beforeBalanceCents:before.balanceCents,afterBalanceCents:plan.finalBalance,linkedCredits:plan.charges,reason:plan.reason}
   await db.query('BEGIN')
   try{
    await db.query('SELECT id FROM family_billing_account WHERE id=$1 FOR UPDATE',[plan.accountId])
    await db.query('SELECT id FROM billing_charge WHERE family_billing_account_id=$1 FOR UPDATE',[plan.accountId])
    if(plan.accountId===10923){
     await db.query("UPDATE scheduling_signup SET status='cancelled',cancel_effective_date='2026-10-01',cancel_requested_at=now() WHERE id=157 AND member_id=143 AND status='confirmed'")
     await db.query("UPDATE billing_subscription SET status='cancelled',end_date=start_date,next_bill_date=NULL,auto_renewal=FALSE,updated_at=now() WHERE id=444 AND family_billing_account_id=10923 AND source_id='157'")
    }
    const credits=[]
    for(const c of originals){
     const inserted=(await db.query(`INSERT INTO billing_charge(family_billing_account_id,member_id,source_type,source_id,related_charge_id,description,amount_cents,gross_amount_cents,discount_amount_cents,charge_type,billing_interval,service_period_start,service_period_end,collection_status,metadata)
      VALUES($1,$2,'charge_adjustment',$3,$4,$5,$6,$6,0,'credit','one_time',$7,$8,'none',$9::jsonb)
      ON CONFLICT(source_type,source_id) WHERE source_id IS NOT NULL DO NOTHING RETURNING id`,
      [plan.accountId,c.member_id,`${key}:charge:${c.id}`,c.id,`Credit for ${c.description} — ${plan.accountId===10923?'trial-only registration correction':'December cancellation correction'}`,-c.amount_cents,c.service_period_start,c.service_period_end,JSON.stringify({reason:plan.reason,originalChargeId:Number(c.id),originalAmountCents:c.amount_cents,finalAmountCents:0,ownerAuthorized:true,correctionDate:'2026-12-02'})])).rows[0]
     assert.ok(inserted);credits.push({chargeId:Number(c.id),creditId:Number(inserted.id),amountCents:-c.amount_cents})
    }
    const allocation=await allocateHouseholdPaymentsLocked(db,{accountId:plan.accountId,actorType:'admin',manageTransaction:false,restoreMembershipCredits:false,updateEntitlements:false})
    assert.equal(allocation.blocked,undefined,'A payment-ownership guard blocked correction')
    const after=await loadCanonicalFinancialSnapshot(db,{accountId:plan.accountId,recurringBillingMonth:'2026-12'})
    assert.equal(after.balanceCents,plan.finalBalance);assert.equal(after.paymentsCents,plan.payments);assert.equal(after.refundsCents,0)
    await recordBillingActivity(db,{eventKey:key,accountId:plan.accountId,eventType:'owner_authorized_billing_correction',summary:plan.reason,beforeValue:{balanceCents:before.balanceCents},afterValue:{balanceCents:after.balanceCents,credits},details:{ownerAuthorized:true,noChargeOrRefund:true,enrollmentStopped:plan.accountId===10923?157:null,allocation},actorType:'admin'})
    await db.query(`UPDATE stripe_billing_alert SET resolved_at=now(),updated_at=now(),action_status='resolved',resolution_note=$2 WHERE family_billing_account_id=$1 AND resolved_at IS NULL AND action_status<>'suspended' AND alert_type IN ('billing_turnover_incomplete','recurring_billing_account_blocked','enrollment_initial_bill_review','billing_readiness_attention')`,[plan.accountId,plan.reason])
    await db.query('COMMIT')
    return {accountId:plan.accountId,beforeBalanceCents:before.balanceCents,afterBalanceCents:after.balanceCents,credits,allocation}
   }catch(e){await db.query('ROLLBACK');throw e}
  })
  if(apply&&plan.accountId===10923){
   outcome.archive=await setFamilyArchived(pool,78,true,{facilityId:1})
   assert.equal(outcome.archive.canArchive,true,JSON.stringify(outcome.archive.blockers))
  }
  result.accounts.push(outcome)
  fs.writeFileSync(new URL(apply?'./account-corrections.json':'./account-plan.json',import.meta.url),JSON.stringify(result,null,2))
 }
 if(apply){
  result.finalReview=await reviewBillingTurnover(pool,{accountIds:[10923,10925]})
  assert.ok(result.finalReview.accounts.every(a=>a.expectedCents===0&&a.balanceCents===(a.accountId===10923?0:-3750)))
  assert.equal(result.finalReview.issueAccountCount,0,JSON.stringify(result.finalReview.accounts.map(a=>a.issues)))
  fs.writeFileSync(new URL('./account-corrections.json',import.meta.url),JSON.stringify(result,null,2))
 }
 console.log(JSON.stringify(result,null,2))
}finally{await pool.end()}
