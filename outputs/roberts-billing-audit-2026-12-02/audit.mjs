import dotenv from '../../backend/node_modules/dotenv/lib/main.js'
import pg from '../../backend/node_modules/pg/lib/index.js'
import fs from 'node:fs'
import { loadDailyReportUnpaid } from '../../backend/scheduling/dailyReportBilling.js'

dotenv.config({ path: 'backend/.env.local', quiet: true })
const pool = new pg.Pool({ connectionString: process.env.EXTERNAL_DB_URL, ssl: { rejectUnauthorized: false },
  options: '-c default_transaction_read_only=on -c statement_timeout=45000', connectionTimeoutMillis: 10000, max: 1 })
const accountId = 10903
const queries = {
  charges: 'SELECT * FROM billing_charge WHERE family_billing_account_id=$1 ORDER BY id',
  payments: 'SELECT * FROM billing_payment WHERE family_billing_account_id=$1 ORDER BY id',
  applications: `SELECT app.* FROM billing_payment_application app JOIN billing_charge c ON c.id=app.billing_charge_id WHERE c.family_billing_account_id=$1 ORDER BY app.id`,
  refunds: 'SELECT * FROM billing_refund WHERE family_billing_account_id=$1 ORDER BY id',
  invoices: 'SELECT * FROM billing_monthly_invoice WHERE family_billing_account_id=$1 ORDER BY id',
  invoiceLines: `SELECT l.* FROM billing_monthly_invoice_line l JOIN billing_monthly_invoice i ON i.id=l.billing_monthly_invoice_id WHERE i.family_billing_account_id=$1 ORDER BY l.id`,
  creditApplications: `SELECT app.* FROM billing_charge_credit_application app JOIN billing_monthly_invoice_line l ON l.id=app.target_invoice_line_id JOIN billing_monthly_invoice i ON i.id=l.billing_monthly_invoice_id WHERE i.family_billing_account_id=$1 ORDER BY app.id`,
  subscriptions: 'SELECT * FROM billing_subscription WHERE family_billing_account_id=$1 ORDER BY id',
  attempts: 'SELECT * FROM billing_payment_attempt WHERE family_billing_account_id=$1 ORDER BY id',
  activity: 'SELECT * FROM billing_account_activity WHERE family_billing_account_id=$1 ORDER BY occurred_at',
  alerts: 'SELECT * FROM stripe_billing_alert WHERE family_billing_account_id=$1 ORDER BY id',
}
const result = { accountId, capturedAt: new Date().toISOString() }
try {
  result.database = (await pool.query("SELECT current_database() AS name,now() AS at,current_setting('default_transaction_read_only') AS read_only")).rows
  for (const [name, sql] of Object.entries(queries)) {
    try { result[name] = (await pool.query(sql, [accountId])).rows }
    catch (error) { result[name] = { error: error.message } }
  }
  result.novemberDailyReport = (await loadDailyReportUnpaid(pool, { date: '2026-11-30' })).filter(row => row.accountId === accountId)
  fs.writeFileSync(new URL('./ledger.json', import.meta.url), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(Object.fromEntries(Object.entries(result).map(([k,v]) => [k,Array.isArray(v)? {count:v.length,...(k==='novemberDailyReport'?{rows:v}:{})}:v])),null,2))
} finally { await pool.end() }
