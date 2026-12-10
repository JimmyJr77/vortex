import dotenv from '../../backend/node_modules/dotenv/lib/main.js'
import Stripe from '../../backend/node_modules/stripe/esm/stripe.esm.node.js'
import fs from 'node:fs'
dotenv.config({path:'backend/.env.local',quiet:true})
const stripe=new Stripe(process.env.STRIPE_SECRET_KEY_PROD,{maxNetworkRetries:1,timeout:20000})
const d=JSON.parse(fs.readFileSync(new URL('./database.json',import.meta.url)))
const out={capturedAt:new Date().toISOString(),readOnly:true,customers:[],targetPayment:null,targetSessions:[],decemberPayments:[],recentNameAudit:[],familyPayments:[]}
const piDto=p=>({id:p.id,created:new Date(p.created*1000).toISOString(),customer:typeof p.customer==='string'?p.customer:p.customer?.id,customerName:p.customer?.name??null,customerEmail:p.customer?.email??p.receipt_email,status:p.status,amount:p.amount,received:p.amount_received,description:p.description,metadata:p.metadata,paymentMethod:p.payment_method,lastError:p.last_payment_error?{code:p.last_payment_error.code,declineCode:p.last_payment_error.decline_code,message:p.last_payment_error.message}:null,charge:typeof p.latest_charge==='object'?{id:p.latest_charge.id,description:p.latest_charge.description,billingName:p.latest_charge.billing_details?.name,billingEmail:p.latest_charge.billing_details?.email,paymentMethodType:p.latest_charge.payment_method_details?.type,paid:p.latest_charge.paid,refunded:p.latest_charge.amount_refunded,receiptUrl:p.latest_charge.receipt_url}:p.latest_charge})
try{
 for(const a of d.accounts.filter(a=>[47,73,80].includes(Number(a.family_id)))){
  const c=await stripe.customers.retrieve(a.stripe_customer_id)
  const methods=[];for await(const m of stripe.customers.listPaymentMethods(c.id,{limit:100}))methods.push({id:m.id,type:m.type,created:new Date(m.created*1000).toISOString(),billingName:m.billing_details?.name,card:m.card?{brand:m.card.brand,last4:m.card.last4,expMonth:m.card.exp_month,expYear:m.card.exp_year}:null})
  out.customers.push({accountId:a.id,family:a.family_name,id:c.id,name:c.name,email:c.email,created:new Date(c.created*1000).toISOString(),defaultPaymentMethod:c.invoice_settings?.default_payment_method,defaultSource:c.default_source,methods})
  for await(const p of stripe.paymentIntents.list({customer:c.id,limit:100,expand:['data.latest_charge']}))out.familyPayments.push(piDto(p))
 }
 const target=await stripe.paymentIntents.retrieve('pi_3UhsyvAyZ5lb90vf1qf1JKhy',{expand:['customer','latest_charge']});out.targetPayment=piDto(target)
 for await(const s of stripe.checkout.sessions.list({payment_intent:target.id,limit:100})){
  const lines=[];for await(const l of stripe.checkout.sessions.listLineItems(s.id,{limit:100}))lines.push({id:l.id,description:l.description,amountTotal:l.amount_total,quantity:l.quantity})
  out.targetSessions.push({id:s.id,created:new Date(s.created*1000).toISOString(),mode:s.mode,status:s.status,paymentStatus:s.payment_status,metadata:s.metadata,customerDetails:{name:s.customer_details?.name,email:s.customer_details?.email},lines})
 }
 for await(const p of stripe.paymentIntents.list({created:{gte:Math.floor(Date.parse('2026-12-01T05:00:00Z')/1000)},limit:100,expand:['data.customer','data.latest_charge']}))out.decemberPayments.push(piDto(p))
 const recent=await stripe.paymentIntents.list({limit:100,expand:['data.customer','data.latest_charge']});out.recentNameAudit=recent.data.map(p=>({id:p.id,customer:p.customer?.id,name:p.customer?.name??null,email:p.customer?.email??p.receipt_email??null,billingName:p.latest_charge?.billing_details?.name??null}))
 fs.writeFileSync(new URL('./stripe.json',import.meta.url),JSON.stringify(out,null,2))
 console.log(JSON.stringify({customers:out.customers,targetPayment:out.targetPayment,targetSessions:out.targetSessions,decemberPayments:out.decemberPayments,recentNames:{count:out.recentNameAudit.length,missing:out.recentNameAudit.filter(p=>!p.name).length,missingWithChargeName:out.recentNameAudit.filter(p=>!p.name&&p.billingName).length}},null,2))
}finally{}
