import test from 'node:test'
import assert from 'node:assert/strict'
import { installPayerRequestFixture } from './fixtures/payer-request-fixture.js'
import pg from 'pg'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import {cardProviderSetupIsCurrent} from '../familyPayerCardSetup.js'
import {applyExistingAccountCredit,loadExistingAccountCredits} from '../existingAccountCredit.js'
import {loadCanonicalFinancialSnapshot} from '../canonicalBillingAccount.js'
import {createLocalHouseholdInvoice} from '../householdMonthlyInvoice.js'
import { reserveBillingPaymentAttempt, attachBillingPaymentAttemptStripeObject, completeBillingPaymentAttempt } from '../paymentAttemptReservations.js'
import { sendBillingPayerRequestEmail } from '../../email/billingPayerRequestEmail.js'
import {
  previewBillingPayerRequest,sendBillingPayerRequest,authenticateBillingPayerRequest,loadBillingPayerRequest,
  completeBillingPayerProfile,billingPayerRequestCard,billingPayerRequestCheckout,confirmBillingPayerRequestPayment,
} from '../billingPayerRequests.js'

const url=process.env.BILLING_TURNOVER_TEST_DATABASE_URL
const secret='payer-request-test-secret-with-sufficient-length'
const snapshotLoader=async(db,{accountId})=>({collectibleBalanceCents:Number((await db.query('SELECT COALESCE(SUM(amount_cents),0)::int AS cents FROM billing_charge WHERE family_billing_account_id=$1',[accountId])).rows[0].cents)})

test('payer billing onboarding: isolated PostgreSQL and injected mail/Stripe', {skip:!url},async t=>{
  const parsed=new URL(url)
  assert.ok(['localhost','127.0.0.1','[::1]'].includes(parsed.hostname));assert.equal(parsed.pathname,'/vortex_billing_test')
  process.env.JWT_SECRET=secret
  const db=new pg.Client({connectionString:url});await db.connect();db.release=()=>{};db.connect=async()=>db
  let index=0,sent=[]
  const send=async message=>{sent.push(message);return {sent:true}}
  const sendRequest=async(overrides={},dependencies={})=>{
    const preview=await previewBillingPayerRequest(db,{familyId:1,facilityId:1},{snapshotLoader})
    return sendBillingPayerRequest(db,{familyId:1,facilityId:1,actorUserId:1,requestKey:'request-1234',...preview,...overrides},{snapshotLoader,send,...dependencies})
  }
  const authenticate=async(overrides={})=>{
    const request=await sendRequest(overrides)
    const {sessionToken}=await authenticateBillingPayerRequest(db,{requestId:request.id,linkToken:sent[0].token,login:sent[0].request.login_identifier,password:sent[0].password})
    return {requestId:request.id,sessionToken}
  }
  const profile=async auth=>{
    const data=await loadBillingPayerRequest(db,auth,{snapshotLoader})
    return {confirmed:true,username:'newparent',password:'Newparent!42',confirmPassword:'Newparent!42',members:data.members.map(m=>!m.can_edit?m:({...m,
      date_of_birth:m.id===1?'1985-04-10':'2016-06-15',phone:m.id===1?'202-555-0123':null,gender:m.id===1?'female':'male',
      medical_concerns:'None',no_injury_history:true,billing_street:'123 Main St',billing_city:'Bowie',billing_state:'MD',billing_zip:'20715'}))}
  }
  t.beforeEach(async()=>{
    sent=[]
    await db.query(`CREATE SCHEMA payer_request_${process.pid}_${++index}`)
    await db.query(`SET search_path TO payer_request_${process.pid}_${index}`)
    await installPayerRequestFixture(db)
  })
  t.afterEach(async()=>{await db.query('ROLLBACK');await db.query(`DROP SCHEMA payer_request_${process.pid}_${index} CASCADE`)})
  t.after(()=>db.end())

  const assignCredit=()=>db.query(`INSERT INTO billing_charge(id,family_billing_account_id,source_type,description,amount_cents,charge_type)
    VALUES(100,1,'manual_account_credit','Already assigned account credit',-18000,'credit')`)
  const creditInput={familyId:1,facilityId:1,actorUserId:1,creditId:100,selectedChargeIds:[1],amountCents:18000,requestKey:'existing-credit-test'}
  const applyCredit=(changes={})=>applyExistingAccountCredit(db,{...creditInput,...changes},{updateEntitlements:false})

  await t.test('existing credit applies to selected bills, preserving the grant and net balance without creating money or an invoice',async()=>{
    await assignCredit()
    const before=await previewBillingPayerRequest(db,{familyId:1,facilityId:1})
    assert.equal(before.availableCreditCents,18000);assert.equal(before.availableAmountCents,62000)
    await applyExistingAccountCredit(db,{...creditInput,actorUserId:'1'})
    const after=await previewBillingPayerRequest(db,{familyId:1,facilityId:1})
    assert.equal(after.availableCreditCents,0);assert.equal(after.availableAmountCents,62000)
    assert.equal(after.charges.find(row=>row.chargeId===1).availableCents,26000)
    assert.equal(after.charges.find(row=>row.chargeId===1).creditAppliedCents,18000)
    assert.equal(after.charges.find(row=>row.chargeId===2).availableCents,36000)
    assert.equal((await db.query('SELECT amount_cents FROM billing_charge WHERE id=100')).rows[0].amount_cents,-18000)
    assert.equal((await db.query('SELECT COUNT(*) FROM billing_payment')).rows[0].count,'0')
    assert.equal((await db.query('SELECT COUNT(*) FROM billing_monthly_invoice')).rows[0].count,'0')
    assert.equal((await loadCanonicalFinancialSnapshot(db,{accountId:1})).balanceCents,62000)
    const sentRequest=await sendRequest({...after,selectedChargeIds:[1],amountCents:26000})
    assert.equal(sentRequest.amountCents,26000)
    let email
    await sendBillingPayerRequestEmail({...sent[0],send:async value=>{email=value;return {sent:true}}})
    assert.match(email.text,/Existing credit applied: \$180\.00/)
    assert.equal((await db.query("SELECT actor_user_id FROM billing_account_activity WHERE event_type='account_credit_applied'")).rows[0].actor_user_id,'1')
  })
  await t.test('partial credit use is idempotent and cannot exceed this account credit or the chosen unpaid bills',async()=>{
    await assignCredit()
    const first=await applyCredit({amountCents:5000})
    assert.equal((await applyCredit({amountCents:5000})).replayed,true)
    assert.equal((await loadExistingAccountCredits(db,1))[0].availableCents,13000)
    assert.equal((await db.query('SELECT COUNT(*) FROM billing_credit_application_batch')).rows[0].count,'1')
    await assert.rejects(applyCredit({amountCents:6000}),/different credit details/)
    await assert.rejects(applyCredit({amountCents:13001,requestKey:'overdraw-credit-key'}),/unavailable/)
    await assert.rejects(applyCredit({selectedChargeIds:[999],amountCents:100,requestKey:'bad-target-credit-key'}),/bills changed/)
    await db.query(`INSERT INTO billing_charge(id,family_billing_account_id,source_type,description,amount_cents,charge_type)
      VALUES(101,2,'manual_account_credit','Other household credit',-30000,'credit')`)
    await assert.rejects(applyCredit({creditId:101,requestKey:'other-credit-key'}),/not assigned/)
    await assert.rejects(applyCredit({facilityId:2}),/not found/)
    await assert.rejects(applyCredit({amountCents:0}),/positive/)
    await assert.rejects(applyCredit({creditId:999,requestKey:'missing-credit-test'}),/not assigned/)
    await assert.rejects(db.query('UPDATE billing_credit_application_batch SET amount_cents=1 WHERE id=$1',[first.id]),/immutable/)
    await assert.rejects(db.query('DELETE FROM billing_charge_credit_application'),/append-only/)
  })
  await t.test('invoice-reserved credit cannot be reused, and fully reserved target bills cannot receive credit',async()=>{
    await assignCredit()
    await db.query(`INSERT INTO billing_monthly_invoice(id,family_billing_account_id,billing_month,status,total_cents) VALUES(1,1,'2026-12-01','open',26000);
      INSERT INTO billing_monthly_invoice_line(billing_monthly_invoice_id,billing_charge_id,line_type,description,amount_cents)
      VALUES(1,1,'charge','December',44000),(1,100,'credit','Credit reserved by invoice',-18000)`)
    assert.equal((await loadExistingAccountCredits(db,1)).length,0)
    await assert.rejects(applyCredit({selectedChargeIds:[2]}),/unavailable/)
    await db.query("UPDATE billing_monthly_invoice SET status='void'")
    await reserveBillingPaymentAttempt(db,{accountId:1,attemptType:'member_balance_checkout',requestKey:'fully-reserved-target',amountCents:36000,selectedChargeIds:[2]})
    await assert.rejects(applyCredit({selectedChargeIds:[2]}),/bills changed/)
    assert.equal((await db.query('SELECT COUNT(*) FROM billing_credit_application_batch')).rows[0].count,'0')
  })
  await t.test('a credit can cover the entire selected bill; no zero-dollar payment request is sent',async()=>{
    await assignCredit();await db.query('UPDATE billing_charge SET amount_cents=10000 WHERE id=1')
    await applyCredit({amountCents:10000})
    const preview=await previewBillingPayerRequest(db,{familyId:1,facilityId:1})
    assert.equal(preview.charges.some(row=>row.chargeId===1),false)
    assert.equal(preview.availableCreditCents,8000)
    await assert.rejects(sendRequest({...preview,selectedChargeIds:[1],amountCents:0}),/no longer available/)
    assert.equal(sent.length,0)
    await db.query('UPDATE billing_charge SET amount_cents=0 WHERE id=2')
    const covered=await previewBillingPayerRequest(db,{familyId:1,facilityId:1})
    assert.equal(covered.amountCents,0);assert.equal(covered.charges.length,0);assert.equal(covered.availableCreditCents,8000)
  })
  await t.test('existing credit and the remaining card payment settle exactly once and do not reduce a future invoice again',async()=>{
    await assignCredit();await db.query("UPDATE billing_charge SET service_period_start=CASE WHEN id=1 THEN '2026-12-01'::date ELSE '2027-01-01'::date END WHERE id IN(1,2)")
    await applyCredit()
    const reservation=await reserveBillingPaymentAttempt(db,{accountId:1,attemptType:'member_balance_checkout',requestKey:'net-credit-payment',amountCents:26000,selectedChargeIds:[1]})
    await attachBillingPaymentAttemptStripeObject(db,{attemptId:reservation.id,checkoutSessionId:'cs_net_credit',status:'pending'})
    const payment=(await db.query("INSERT INTO billing_payment(family_billing_account_id,amount_cents,external_status,stripe_payment_intent_id) VALUES(1,26000,'settled','pi_net_credit') RETURNING *")).rows[0]
    await completeBillingPaymentAttempt(db,{payment,stripeObject:{id:'cs_net_credit',payment_intent:'pi_net_credit',payment_status:'paid',amount_total:26000,currency:'usd',metadata:{familyBillingAccountId:'1',billingPaymentAttemptId:String(reservation.id)}}})
    assert.equal((await db.query('SELECT collection_status FROM billing_charge WHERE id=1')).rows[0].collection_status,'paid')
    assert.equal((await loadCanonicalFinancialSnapshot(db,{accountId:1})).balanceCents,36000)
    const invoice=await createLocalHouseholdInvoice(db,{accountId:1,billingMonth:'2027-01-01'})
    assert.equal(invoice.invoice.total_cents,36000);assert.equal(invoice.invoice.credit_cents,0)
  })
  await t.test('concurrent staff actions cannot spend the same account credit twice',async()=>{
    await assignCredit()
    const pool=new pg.Pool({connectionString:url,options:`-c search_path=payer_request_${process.pid}_${index}`,max:2})
    try {
      const results=await Promise.allSettled(['concurrent-credit-a','concurrent-credit-b'].map(requestKey=>applyExistingAccountCredit(pool,{...creditInput,amountCents:12000,requestKey},{updateEntitlements:false})))
      assert.equal(results.filter(row=>row.status==='fulfilled').length,1)
      assert.equal(results.filter(row=>row.status==='rejected').length,1)
      assert.equal((await loadExistingAccountCredits(db,1))[0].availableCents,6000)
    }finally{await pool.end()}
  })
  await t.test('credit application guards reject future credit, missing receipt mappings, and invalid ownership in the database',async()=>{
    await assignCredit()
    await db.query("UPDATE billing_charge SET service_period_start='2099-01-01' WHERE id=100")
    await assert.rejects(applyCredit(),/unavailable/)
    await db.query('UPDATE billing_charge SET service_period_start=NULL WHERE id=100')
    await db.query('BEGIN')
    await db.query("INSERT INTO billing_credit_application_batch(family_billing_account_id,credit_charge_id,amount_cents,selected_charge_ids,request_key,created_by_user_id) VALUES(1,100,100,ARRAY[1],'incomplete-credit',1)")
    await assert.rejects(db.query('COMMIT'),/total is incomplete/)
    await db.query('ROLLBACK')
    await db.query('BEGIN')
    const batch=(await db.query("INSERT INTO billing_credit_application_batch(family_billing_account_id,credit_charge_id,amount_cents,selected_charge_ids,request_key,created_by_user_id) VALUES(2,100,100,ARRAY[1],'foreign-credit',1) RETURNING id")).rows[0]
    await assert.rejects(db.query("INSERT INTO billing_monthly_invoice_line(credit_application_batch_id,billing_charge_id,line_type,description,amount_cents) VALUES($1,100,'credit','Other family credit',-100)",[batch.id]),/crosses billing accounts/)
    await db.query('ROLLBACK')
    await db.query("INSERT INTO billing_payment(family_billing_account_id,amount_cents,external_status) VALUES(1,100,'reconciliation_required')")
    await assert.rejects(applyCredit(),/reconciliation/)
    assert.equal((await db.query('SELECT COUNT(*) FROM billing_credit_application_batch')).rows[0].count,'0')
  })

  await t.test('send previews current payer, preserves credentials and ledger, and never starts collection',async()=>{
    await assert.rejects(previewBillingPayerRequest(db,{familyId:1,facilityId:2},{snapshotLoader}),/not found/)
    const request=await sendRequest()
    assert.equal(request.amountCents,80000);assert.equal(request.recipientEmail,'parent@example.test')
    assert.equal((await sendRequest()).replayed,true);assert.equal(sent.length,1)
    const stored=(await db.query('SELECT * FROM billing_payer_request')).rows[0]
    assert.notEqual(stored.token_hash,sent[0].token);assert.notEqual(stored.temporary_password_hash,sent[0].password)
    assert.equal((await db.query('SELECT app_user_id FROM member WHERE id=1')).rows[0].app_user_id,null)
    assert.equal((await db.query('SELECT count(*) FROM billing_payment_attempt')).rows[0].count,'0')
    assert.equal((await db.query('SELECT SUM(amount_cents) FROM billing_charge')).rows[0].sum,'80000')
    let email
    await sendBillingPayerRequestEmail({...sent[0],send:async value=>{email=value;return {sent:true}}})
    assert.match(email.text,/Temporary login: oldparent/);assert.match(email.text,/800\.00/)
    assert.match(email.html,/verify your family information/)
  })
  await t.test('delivery failure, stale preview and staff identities cannot alter a login',async()=>{
    await assert.rejects(sendRequest({amountCents:100}),/changed/)
    await assert.rejects(sendRequest({}, {send:async()=>({sent:false})}),/could not be delivered/)
    assert.equal((await db.query('SELECT count(*) FROM billing_payer_request')).rows[0].count,'0')
    await db.query('UPDATE member SET app_user_id=1 WHERE id=1')
    await assert.rejects(sendRequest(),/staff or disabled login/)
  })
  await t.test('custom requests preserve the selected month, partial amount, and escaped admin message without collecting',async()=>{
    await db.query("UPDATE billing_charge SET service_period_start=CASE WHEN id=1 THEN '2026-12-01'::date ELSE '2027-01-01'::date END")
    const preview=await previewBillingPayerRequest(db,{familyId:1,facilityId:1},{snapshotLoader})
    assert.deepEqual(preview.charges.map(row=>row.billingMonth),['2026-12','2027-01'])
    const input={...preview,selectedChargeIds:[1],amountCents:20000,adminMessage:'December only.\nPlease call us <script>alert(1)</script> & thank you.'}
    const request=await sendRequest(input)
    assert.equal(request.amountCents,20000)
    const stored=(await db.query('SELECT * FROM billing_payer_request')).rows[0]
    assert.deepEqual(stored.charge_selection.map(row=>row.chargeId),[1])
    assert.equal(stored.admin_message,input.adminMessage)
    assert.equal((await db.query('SELECT count(*) FROM billing_payment_attempt')).rows[0].count,'0')
    assert.equal((await sendRequest(input)).replayed,true);assert.equal(sent.length,1)
    await assert.rejects(sendRequest({...input,amountCents:21000}),/different request details/)
    let email
    await sendBillingPayerRequestEmail({...sent[0],send:async value=>{email=value;return {sent:true}}})
    assert.match(email.text,/200\.00/);assert.match(email.text,/December 2026/);assert.doesNotMatch(email.text,/January tuition/)
    assert.match(email.html,/&lt;script&gt;/);assert.doesNotMatch(email.html,/<script>/)
    const {sessionToken}=await authenticateBillingPayerRequest(db,{requestId:request.id,linkToken:sent[0].token,login:stored.login_identifier,password:sent[0].password})
    const auth={requestId:request.id,sessionToken}
    const loaded=await loadBillingPayerRequest(db,auth,{snapshotLoader})
    assert.equal(loaded.amountCents,20000);assert.equal(loaded.adminMessage,input.adminMessage)
    assert.deepEqual(loaded.chargeSelection.map(row=>row.chargeId),[1])
    await db.query('UPDATE billing_charge SET amount_cents=10000 WHERE id=1')
    assert.equal((await loadBillingPayerRequest(db,auth,{snapshotLoader})).amountCents,10000)
    await db.query('UPDATE billing_charge SET amount_cents=0 WHERE id=1')
    assert.equal((await loadBillingPayerRequest(db,auth,{snapshotLoader})).amountCents,0,'Other months cannot replace the selected bill')
  })
  await t.test('invalid selections, excessive amounts, stale bill previews, and oversized messages are rejected',async()=>{
    const preview=await previewBillingPayerRequest(db,{familyId:1,facilityId:1},{snapshotLoader})
    const input={...preview,selectedChargeIds:[1],amountCents:20000}
    await assert.rejects(sendRequest({...input,selectedChargeIds:[]}),/Select at least/)
    await assert.rejects(sendRequest({...input,selectedChargeIds:[1,1]}),/duplicates/)
    await assert.rejects(sendRequest({...input,selectedChargeIds:[999]}),/no longer available/)
    await assert.rejects(sendRequest({...input,amountCents:44001}),/no greater/)
    await assert.rejects(sendRequest({...input,amountCents:0}),/positive payment/)
    await assert.rejects(sendRequest({...input,amountCents:1.5}),/positive payment/)
    await assert.rejects(sendRequest({...input,adminMessage:'x'.repeat(4001)}),/4,000/)
    await db.query('UPDATE billing_charge SET amount_cents=amount_cents-1 WHERE id=1')
    await assert.rejects(sendRequest(input),/bills changed/)
    assert.equal((await db.query('SELECT count(*) FROM billing_payer_request')).rows[0].count,'0')
  })
  await t.test('selected-bill reservations settle exactly those charges and leave other classes unpaid',async()=>{
    const reservation=await reserveBillingPaymentAttempt(db,{accountId:1,attemptType:'member_balance_checkout',requestKey:'selected-bills-test',amountCents:12500,selectedChargeIds:[2]})
    assert.deepEqual(reservation.reservations.map(row=>[row.billing_charge_id,row.amount_cents]),[[2,12500]])
    await attachBillingPaymentAttemptStripeObject(db,{attemptId:reservation.id,checkoutSessionId:'cs_exact_selection',status:'pending'})
    const payment=(await db.query("INSERT INTO billing_payment(family_billing_account_id,amount_cents,external_status,stripe_payment_intent_id) VALUES(1,12500,'settled','pi_exact_selection') RETURNING *")).rows[0]
    const stripeObject={id:'cs_exact_selection',payment_intent:'pi_exact_selection',payment_status:'paid',amount_total:12500,currency:'usd',metadata:{familyBillingAccountId:'1',billingPaymentAttemptId:String(reservation.id)}}
    await completeBillingPaymentAttempt(db,{stripeObject,payment})
    assert.deepEqual((await db.query('SELECT billing_charge_id,amount_cents FROM billing_payment_application')).rows.map(row=>[Number(row.billing_charge_id),row.amount_cents]),[[2,12500]])
    const preview=await previewBillingPayerRequest(db,{familyId:1,facilityId:1})
    assert.equal(preview.charges.find(row=>row.chargeId===1).availableCents,44000)
    assert.equal(preview.charges.find(row=>row.chargeId===2).availableCents,23500)
  })
  await t.test('custom checkout pins the amount and selection, resumes its reservation, and never expands to new bills',async()=>{
    const preview=await previewBillingPayerRequest(db,{familyId:1,facilityId:1},{snapshotLoader})
    const auth=await authenticate({...preview,selectedChargeIds:[2],amountCents:12500,adminMessage:'January partial payment'})
    await db.query('UPDATE billing_payer_request SET profile_verified_at=now(),card_verified_at=now() WHERE id=$1',[auth.requestId])
    await db.query("INSERT INTO billing_charge(id,family_billing_account_id,member_id,description,amount_cents) VALUES(3,1,2,'New unrelated bill',50000)")
    let checkoutInput
    const dependencies={snapshotLoader,createCheckout:async(db,input)=>{checkoutInput=input;return {id:'cs_custom_partial',amountCents:12500,url:'https://checkout.stripe.com/custom-partial'}}}
    await assert.rejects(billingPayerRequestCheckout(db,auth,{confirmed:true,amountCents:80000},dependencies),/amount changed/)
    const checkout=await billingPayerRequestCheckout(db,auth,{confirmed:true,amountCents:12500},dependencies)
    assert.equal(checkout.amountCents,12500);assert.equal(checkoutInput.amountCents,12500);assert.deepEqual(checkoutInput.selectedChargeIds,[2])
    await db.query(`INSERT INTO billing_payment_attempt(family_billing_account_id,request_key,attempt_type,status,amount_cents,stripe_checkout_session_id,expires_at)
      VALUES(1,'custom-return','member_balance_checkout','pending',12500,'cs_custom_partial',now()+interval '1 day')`)
    assert.equal((await loadBillingPayerRequest(db,auth,{snapshotLoader:async()=>({collectibleBalanceCents:0})})).amountCents,12500)
    await db.query("UPDATE billing_payment_attempt SET request_key=$1 WHERE stripe_checkout_session_id='cs_custom_partial'",[`payer-request:${auth.requestId}:initial`])
    await db.query('UPDATE billing_payer_request SET checkout_id=NULL,checkout_amount_cents=NULL WHERE id=$1',[auth.requestId])
    assert.equal((await loadBillingPayerRequest(db,auth,{snapshotLoader:async()=>({collectibleBalanceCents:0})})).amountCents,12500,'Recover the pending collector even if request attachment was interrupted')
    assert.equal((await billingPayerRequestCheckout(db,auth,{confirmed:true,amountCents:12500},{...dependencies,snapshotLoader:async()=>({collectibleBalanceCents:0})})).url,'https://checkout.stripe.com/custom-partial')
  })
  await t.test('custom selections exclude invoice-owned bills and respect the net household credit balance',async()=>{
    await db.query(`INSERT INTO billing_monthly_invoice(id,family_billing_account_id,billing_month,status,total_cents) VALUES(1,1,'2026-12-01','open',44000);
      INSERT INTO billing_monthly_invoice_line(billing_monthly_invoice_id,billing_charge_id,line_type,description,amount_cents) VALUES(1,1,'charge','December invoice',44000)`)
    const preview=await previewBillingPayerRequest(db,{familyId:1,facilityId:1})
    assert.deepEqual(preview.charges.map(row=>row.chargeId),[2]);assert.equal(preview.availableAmountCents,36000)
    const input={familyId:1,facilityId:1,actorUserId:1,requestKey:'invoice-safe-selection',...preview,selectedChargeIds:[2],amountCents:10000}
    await sendBillingPayerRequest(db,input,{send})
    const reservation=await reserveBillingPaymentAttempt(db,{accountId:1,attemptType:'member_balance_checkout',requestKey:'invoice-safe-reservation',selectedChargeIds:[2],amountCents:10000})
    assert.deepEqual(reservation.reservations.map(row=>row.billing_charge_id),[2])
    await db.query("UPDATE billing_payment_attempt SET status='expired' WHERE id=$1",[reservation.id])
    await db.query("INSERT INTO billing_charge(id,family_billing_account_id,member_id,description,amount_cents,charge_type) VALUES(3,1,2,'Account credit',-30000,'credit')")
    const credited=await previewBillingPayerRequest(db,{familyId:1,facilityId:1})
    assert.equal(credited.availableAmountCents,6000)
    await assert.rejects(sendBillingPayerRequest(db,{...input,...credited,requestKey:'credit-capped-selection',amountCents:10000},{send}),/no greater/)
  })
  await t.test('temporary access is single-use, scoped, expiring, and invalidated on payer replacement',async()=>{
    await sendRequest()
    await assert.rejects(loadBillingPayerRequest(db,{requestId:1,sessionToken:sent[0].token},{snapshotLoader}),/invalid/)
    const login={requestId:1,linkToken:sent[0].token,login:'oldparent',password:'wrong'}
    await assert.rejects(authenticateBillingPayerRequest(db,login),/invalid/)
    const {sessionToken}=await authenticateBillingPayerRequest(db,{...login,password:sent[0].password})
    assert.throws(()=>jwt.verify(sessionToken,secret))
    await assert.rejects(authenticateBillingPayerRequest(db,{...login,password:sent[0].password}),/invalid/)
    const auth={requestId:1,sessionToken}
    assert.equal((await loadBillingPayerRequest(db,auth,{snapshotLoader})).members.length,2)
    await db.query('UPDATE family_billing_account SET payer_revision=payer_revision+1 WHERE id=1')
    await assert.rejects(loadBillingPayerRequest(db,auth,{snapshotLoader}),/invalid/)
  })
  await t.test('new password and complete family review are required before any card or checkout action',async()=>{
    const auth=await authenticate()
    await assert.rejects(billingPayerRequestCard(db,auth,{action:'start',consent:true}),/credentials.*first/)
    await assert.rejects(billingPayerRequestCheckout(db,auth,{confirmed:true,amountCents:80000},{snapshotLoader}),/information.*first/)
    const input=await profile(auth)
    await assert.rejects(completeBillingPayerProfile(db,auth,{...input,confirmed:false}),/Confirm/)
    await assert.rejects(completeBillingPayerProfile(db,auth,{...input,password:sent[0].password,confirmPassword:sent[0].password}),/different/)
    await assert.rejects(completeBillingPayerProfile(db,auth,{...input,members:[input.members[0],{...input.members[1],id:3}]}),/changed/)
    assert.equal((await db.query('SELECT app_user_id FROM member WHERE id=1')).rows[0].app_user_id,null)
    await completeBillingPayerProfile(db,auth,input)
    const parent=(await db.query('SELECT * FROM member WHERE id=1')).rows[0]
    const user=(await db.query('SELECT * FROM app_user WHERE id=$1',[parent.app_user_id])).rows[0]
    assert.equal(user.username,'newparent');assert.equal(await bcrypt.compare('Newparent!42',user.password_hash),true)
    assert.equal(parent.must_change_password,false);assert.equal(parent.profile_complete,true)
    assert.equal((await loadBillingPayerRequest(db,auth,{snapshotLoader})).profileVerified,true)
  })
  await t.test('a new delivered request revokes the prior session and its unfinished card setup',async()=>{
    const auth=await authenticate();await completeBillingPayerProfile(db,auth,await profile(auth))
    await db.query(`UPDATE billing_payer_request SET card_consent_at=now(),setup_session_id='cs_old' WHERE id=$1`,[auth.requestId])
    await db.query(`INSERT INTO family_payer_card_setup(session_id,account_id,member_id,payer_revision,billing_payer_request_id)
      VALUES('cs_old',1,1,0,$1)`,[auth.requestId])
    assert.equal(await cardProviderSetupIsCurrent(db,{sessionId:'cs_old',accountId:1,memberId:1}),true)
    const next=await sendRequest({requestKey:'new-request-1234'})
    assert.notEqual(next.id,auth.requestId)
    await assert.rejects(loadBillingPayerRequest(db,auth,{snapshotLoader}),/invalid/)
    assert.equal(await cardProviderSetupIsCurrent(db,{sessionId:'cs_old',accountId:1,memberId:1}),false)
  })
  await t.test('expired sessions and editing another adult are rejected',async()=>{
    const auth=await authenticate()
    await db.query(`INSERT INTO member(id,facility_id,family_id,first_name,last_name,date_of_birth)
      VALUES(4,1,1,'Other','Adult','1980-01-01')`)
    const input=await profile(auth)
    input.members.find(m=>m.id===4).first_name='Changed'
    await assert.rejects(completeBillingPayerProfile(db,auth,input),/Other adults/)
    assert.equal((await db.query('SELECT app_user_id FROM member WHERE id=1')).rows[0].app_user_id,null)
    await db.query(`UPDATE billing_payer_request SET session_expires_at=now()-interval '1 minute' WHERE id=$1`,[auth.requestId])
    await assert.rejects(loadBillingPayerRequest(db,auth,{snapshotLoader}),/invalid/)
  })
  await t.test('a reserved checkout remains payable on return instead of appearing as a zero balance',async()=>{
    const auth=await authenticate()
    await db.query(`INSERT INTO billing_payment_attempt(family_billing_account_id,request_key,attempt_type,status,amount_cents,stripe_checkout_session_id,expires_at)
      VALUES(1,'reserved-request','member_balance_checkout','pending',80000,'cs_reserved',now()+interval '1 day')`)
    await db.query(`UPDATE billing_payer_request SET checkout_id='cs_reserved',checkout_amount_cents=80000 WHERE id=$1`,[auth.requestId])
    assert.equal((await loadBillingPayerRequest(db,auth,{snapshotLoader:async()=>({collectibleBalanceCents:0})})).amountCents,80000)
  })
  await t.test('card verification and final amount consent precede reserved Stripe checkout; return URLs alone do not settle',async()=>{
    const auth=await authenticate();await completeBillingPayerProfile(db,auth,await profile(auth))
    const stripe={checkout:{sessions:{retrieve:async id=>({id,status:'complete',mode:'setup',metadata:{familyBillingAccountId:'1',cardProviderMemberId:'1'}})}}}
    let cardCalls=0,checkoutCalls=0,completeCalls=0
    const dependencies={stripe,snapshotLoader,createSetup:async(db,input)=>{assert.equal(input.cardProviderMemberId,1);assert.equal(input.billingPayerRequestId,auth.requestId);cardCalls++;await db.query("INSERT INTO family_payer_card_setup(session_id,account_id,member_id,payer_revision,billing_payer_request_id) VALUES('cs_setup',1,1,0,$1)",[auth.requestId]);return {id:'cs_setup',url:'https://checkout.stripe.com/test-setup'}},
      completeSetup:async()=>{completeCalls++;await db.query("UPDATE family_payer_card_setup SET completed_at=now() WHERE session_id='cs_setup'")},createCheckout:async()=>{checkoutCalls++;return {id:'cs_payment',amountCents:80000,url:'https://checkout.stripe.com/test-payment'}}}
    await assert.rejects(billingPayerRequestCard(db,auth,{action:'start',consent:false},dependencies),/Authorize/)
    await billingPayerRequestCard(db,auth,{action:'start',consent:true},dependencies)
    assert.equal(cardCalls,1)
    await assert.rejects(billingPayerRequestCheckout(db,auth,{confirmed:true,amountCents:80000},dependencies),/add your payment card/)
    await billingPayerRequestCard(db,auth,{action:'confirm'},dependencies);assert.equal(completeCalls,1)
    await assert.rejects(billingPayerRequestCheckout(db,auth,{confirmed:true,amountCents:85000},dependencies),/amount changed/)
    assert.equal(checkoutCalls,0)
    await billingPayerRequestCheckout(db,auth,{confirmed:true,amountCents:80000},dependencies);assert.equal(checkoutCalls,1)
    await db.query("UPDATE family_billing_account SET stripe_customer_id='cus_test' WHERE id=1")
    stripe.checkout.sessions.retrieve=async()=>({id:'cs_payment',customer:'cus_other',currency:'usd',amount_total:80000,payment_status:'paid'})
    await assert.rejects(confirmBillingPayerRequestPayment(db,auth,dependencies),/does not match/)
    stripe.checkout.sessions.retrieve=async()=>({id:'cs_payment',customer:'cus_test',currency:'usd',amount_total:80000,payment_status:'unpaid'})
    assert.equal((await confirmBillingPayerRequestPayment(db,auth,dependencies)).paid,false)
    stripe.checkout.sessions.retrieve=async()=>({id:'cs_payment',customer:'cus_test',currency:'usd',amount_total:80000,payment_status:'paid'})
    assert.equal((await confirmBillingPayerRequestPayment(db,auth,dependencies)).paid,true)
    assert.equal((await loadBillingPayerRequest(db,auth,{snapshotLoader})).completed,true)
    assert.equal((await db.query('SELECT count(*) FROM billing_payment')).rows[0].count,'0','Only canonical Stripe webhook settlement writes payment facts')
  })
})
