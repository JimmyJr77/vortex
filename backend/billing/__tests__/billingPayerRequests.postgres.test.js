import test from 'node:test'
import assert from 'node:assert/strict'
import { installPayerRequestFixture } from './fixtures/payer-request-fixture.js'
import pg from 'pg'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import {cardProviderSetupIsCurrent} from '../familyPayerCardSetup.js'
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
  const authenticate=async()=>{
    const request=await sendRequest()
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
