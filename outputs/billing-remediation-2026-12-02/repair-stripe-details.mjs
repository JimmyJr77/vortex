import dotenv from '../../backend/node_modules/dotenv/lib/main.js'
import pg from '../../backend/node_modules/pg/lib/index.js'
import Stripe from '../../backend/node_modules/stripe/esm/stripe.esm.node.js'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { ensureStripeCustomer } from '../../backend/billing/stripeBilling.js'
import { canonicalActiveHouseholdMemberPredicate } from '../../backend/billing/householdMembership.js'
import { stripeCustomerDisplayName, stripeBillingPaymentDescription } from '../../backend/billing/stripeDisplayDetails.js'
dotenv.config({path:'backend/.env.local',quiet:true})
const apply=process.argv.includes('--apply')
const pool=new pg.Pool({connectionString:process.env.EXTERNAL_DB_URL,ssl:{rejectUnauthorized:false},options:`-c statement_timeout=45000${apply?'':' -c default_transaction_read_only=on'}`,connectionTimeoutMillis:15000,max:1})
const stripe=new Stripe(process.env.STRIPE_SECRET_KEY_PROD,{maxNetworkRetries:1,timeout:20000})
// No create, confirm, pay, capture, refund, or other financial method is
// exposed to the customer naming routine.
const customerClient={customers:{retrieve:(...args)=>stripe.customers.retrieve(...args),update:(...args)=>stripe.customers.update(...args)}}
const out={at:new Date().toISOString(),apply,financialActions:false,customers:[],johnson:null}
const save=()=>fs.writeFileSync(new URL(apply?'./stripe-corrections.json':'./stripe-plan.json',import.meta.url),JSON.stringify(out,null,2))
try{
 const accounts=(await pool.query(`SELECT a.*,
   (SELECT concat_ws(' ',NULLIF(btrim(payer.first_name),''),NULLIF(btrim(payer.last_name),'')) FROM member payer
    WHERE payer.id=a.payer_member_id AND ${canonicalActiveHouseholdMemberPredicate({memberAlias:'payer',familyIdReference:'a.family_id'})}) AS payer_name,
   (SELECT family_name FROM family WHERE id=a.family_id) AS family_name,
   (SELECT count(*)::int FROM family_billing_account owner WHERE owner.stripe_customer_id=a.stripe_customer_id) AS owners
   FROM family_billing_account a WHERE a.is_active=TRUE AND a.stripe_customer_id IS NOT NULL ORDER BY a.id`)).rows
 for(const a of accounts){
  assert.equal(a.owners,1)
  const remote=await stripe.customers.retrieve(a.stripe_customer_id)
  assert.equal(remote.id,a.stripe_customer_id);assert.ok(!remote.deleted)
  const owner=String(remote.metadata?.familyBillingAccountId??'').trim()
  assert.ok(!owner||owner===String(a.id),'Stripe customer ownership mismatch')
  const before=remote.name??null
  const expected=String(before??'').trim()?before:stripeCustomerDisplayName(a)
  const entry={accountId:Number(a.id),customerId:remote.id,beforeName:before,expectedName:expected,changed:!String(before??'').trim()}
  if(apply){
   await ensureStripeCustomer(pool,customerClient,a)
   const verified=await stripe.customers.retrieve(remote.id)
   assert.equal(verified.name,expected)
   entry.verifiedName=verified.name
  }
  out.customers.push(entry);save()
 }
 const id='pi_3UhsyvAyZ5lb90vf1qf1JKhy'
 const target=await stripe.paymentIntents.retrieve(id,{expand:['latest_charge']})
 assert.equal(target.customer,'cus_V0pXjsTSfsdguO');assert.equal(target.amount_received,15000);assert.equal(target.status,'succeeded')
 assert.equal(target.metadata.familyBillingAccountId,'10894');assert.equal(target.metadata.checkoutType,'outstanding_balance')
 assert.equal(target.latest_charge.id,'ch_3UhsyvAyZ5lb90vf1XeN5hUv')
 const local=(await pool.query('SELECT * FROM billing_payment WHERE stripe_payment_intent_id=$1',[id])).rows
 assert.equal(local.length,1);assert.equal(Number(local[0].family_billing_account_id),10894);assert.equal(local[0].amount_cents,15000)
 const description=stripeBillingPaymentDescription('Account balance',10894)
 out.johnson={paymentIntentId:id,chargeId:target.latest_charge.id,beforeIntentDescription:target.description,beforeChargeDescription:target.latest_charge.description,description,amountReceived:target.amount_received}
 if(apply){
  if(!String(target.description??'').trim())await stripe.paymentIntents.update(id,{description})
  if(!String(target.latest_charge.description??'').trim())await stripe.charges.update(target.latest_charge.id,{description})
  const verified=await stripe.paymentIntents.retrieve(id,{expand:['latest_charge']})
  assert.equal(verified.description,description);assert.equal(verified.latest_charge.description,description)
  assert.equal(verified.status,'succeeded');assert.equal(verified.amount_received,15000);assert.equal(verified.latest_charge.amount_refunded,0)
  out.johnson.verified=true
 }
 save()
 console.log(JSON.stringify({apply,customers:out.customers.length,namesFilled:out.customers.filter(c=>c.changed).length,preservedNames:out.customers.filter(c=>!c.changed).length,johnson:out.johnson},null,2))
}finally{await pool.end()}
