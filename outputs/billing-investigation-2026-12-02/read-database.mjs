import dotenv from '../../backend/node_modules/dotenv/lib/main.js'
import pg from '../../backend/node_modules/pg/lib/index.js'
import fs from 'node:fs'
dotenv.config({path:'backend/.env.local',quiet:true})
const pool=new pg.Pool({connectionString:process.env.EXTERNAL_DB_URL,ssl:{rejectUnauthorized:false},options:'-c default_transaction_read_only=on -c statement_timeout=45000',connectionTimeoutMillis:15000,max:1})
const out={capturedAt:new Date().toISOString(),readOnly:true}
const queries={
 database:`SELECT now() AS at,current_setting('transaction_read_only') AS read_only`,
 accounts:`SELECT a.*,f.family_name FROM family_billing_account a JOIN family f ON f.id=a.family_id ORDER BY a.id`,
 members:`SELECT id,first_name,last_name,email,family_id,status,is_active,created_at,updated_at FROM member WHERE lower(email) IN ('alyajohnson@gmail.com','tiap02@gmail.com') OR family_id IN (SELECT id FROM family WHERE family_name ILIKE '%seres%' OR family_name ILIKE '%onodje%') ORDER BY id`,
 runs:`SELECT * FROM billing_recurring_run WHERE started_at>='2026-11-29' ORDER BY started_at`,
 progress:`SELECT p.*,f.family_name FROM billing_recurring_account_progress p JOIN billing_recurring_run r ON r.id=p.run_id JOIN family_billing_account a ON a.id=p.family_billing_account_id JOIN family f ON f.id=a.family_id WHERE r.started_at>='2026-11-29' ORDER BY r.started_at,p.phase,p.family_billing_account_id`,
 reconciliationRuns:`SELECT * FROM stripe_reconciliation_run WHERE started_at>='2026-11-29' ORDER BY started_at`,
 invoices:`SELECT i.*,f.family_name FROM billing_monthly_invoice i JOIN family_billing_account a ON a.id=i.family_billing_account_id JOIN family f ON f.id=a.family_id ORDER BY i.id`,
 charges:`SELECT * FROM billing_charge ORDER BY id`,
 payments:`SELECT * FROM billing_payment ORDER BY id`,
 applications:`SELECT * FROM billing_payment_application ORDER BY id`,
 creditApplications:`SELECT * FROM billing_charge_credit_application ORDER BY id`,
 attempts:`SELECT * FROM billing_payment_attempt WHERE created_at>='2026-11-29' ORDER BY id`,
 alerts:`SELECT * FROM stripe_billing_alert WHERE resolved_at IS NULL OR updated_at>='2026-12-01' ORDER BY id`,
 activities:`SELECT * FROM billing_account_activity WHERE occurred_at>='2026-11-29' ORDER BY id`,
 subscriptions:`SELECT * FROM billing_subscription ORDER BY id`,
 refunds:`SELECT * FROM billing_refund ORDER BY id`,
 schema:`SELECT table_name,column_name,data_type FROM information_schema.columns WHERE table_schema='public' AND table_name IN ('scheduling_signup','stripe_pending_enrollment','scheduling_attendance','billing_account_activity','member_membership','annual_membership','member_annual_membership') ORDER BY table_name,ordinal_position`,
 tables:`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name ILIKE '%attendance%' OR table_name ILIKE '%enrollment%' OR table_name ILIKE '%membership%' OR table_name ILIKE '%archive%') ORDER BY table_name`,
}
try {
 for(const [name,sql] of Object.entries(queries)){
  try{out[name]=(await pool.query(sql)).rows;console.log(name+': '+out[name].length)}catch(e){out[name]={error:e.message};console.log(name+': '+e.message)}
 }
 fs.writeFileSync(new URL('./database.json',import.meta.url),JSON.stringify(out,null,2))
 console.log(JSON.stringify({members:out.members,runs:out.runs,reconciliationRuns:out.reconciliationRuns},null,2))
}finally{await pool.end()}
