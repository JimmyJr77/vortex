import dotenv from '../../backend/node_modules/dotenv/lib/main.js'
import pg from '../../backend/node_modules/pg/lib/index.js'
import Stripe from '../../backend/node_modules/stripe/esm/stripe.esm.node.js'
import fs from 'node:fs'
import { loadCanonicalFinancialSnapshot } from '../../backend/billing/canonicalBillingAccount.js'
dotenv.config({ path: 'backend/.env.local', quiet: true })
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY_PROD, { maxNetworkRetries: 1, timeout: 20000 })
const pool = new pg.Pool({ connectionString: process.env.EXTERNAL_DB_URL, ssl: { rejectUnauthorized: false }, options: '-c default_transaction_read_only=on -c statement_timeout=30000', connectionTimeoutMillis: 10000, max: 1 })
const ledger = JSON.parse(fs.readFileSync(new URL('./ledger.json', import.meta.url)))
const result = { capturedAt: new Date().toISOString(), accountId: 10903, customerId: 'cus_VAHxEOOLCxTcht' }
try {
  const invoices = await stripe.invoices.list({ customer: result.customerId, limit: 100 })
  result.invoices = invoices.data.map(i => ({ id: i.id, livemode: i.livemode, status: i.status, total: i.total, paid: i.amount_paid, remaining: i.amount_remaining, created: i.created, paidAt: i.status_transitions?.paid_at, description: i.description, metadata: i.metadata }))
  result.invoicesHasMore = invoices.has_more
  const intents = await stripe.paymentIntents.list({ customer: result.customerId, limit: 100 })
  result.paymentIntents = intents.data.map(p => ({ id: p.id, livemode: p.livemode, status: p.status, amount: p.amount, amountReceived: p.amount_received, created: p.created, description: p.description }))
  result.intentsHasMore = intents.has_more
  result.refunds = []
  for (const row of ledger.refunds) {
    const r = await stripe.refunds.retrieve(row.stripe_refund_id)
    result.refunds.push({ id: r.id, status: r.status, amount: r.amount, paymentIntent: r.payment_intent, created: r.created })
  }
  result.canonicalSnapshot = await loadCanonicalFinancialSnapshot(pool, { accountId: 10903, subscriptions: ledger.subscriptions })
  result.subscriptions = (await pool.query('SELECT id,source_id,status,net_monthly_cents,next_bill_date,start_date,end_date FROM billing_subscription WHERE family_billing_account_id=$1 ORDER BY id', [10903])).rows
  result.enrollments = (await pool.query('SELECT id,status,cancel_effective_date,enrollment_start_date FROM scheduling_signup WHERE id=ANY($1::bigint[])', [[66,67,197]])).rows
  fs.writeFileSync(new URL('./verification.json', import.meta.url), JSON.stringify(result, null, 2))
  console.log(JSON.stringify({ capturedAt: result.capturedAt, invoices: result.invoices, paymentIntents: result.paymentIntents,
    refunds: result.refunds, balanceCents: result.canonicalSnapshot.balanceCents, subscriptions: result.subscriptions }, null, 2))
} finally { await pool.end() }
