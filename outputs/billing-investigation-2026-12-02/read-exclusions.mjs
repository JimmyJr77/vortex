import dotenv from '../../backend/node_modules/dotenv/lib/main.js'
import pg from '../../backend/node_modules/pg/lib/index.js'
import fs from 'node:fs'
import { classifyEnrollmentBillingPeriod } from '../../backend/billing/familyEnrollmentPricing.js'
dotenv.config({path:'backend/.env.local',quiet:true})
const pool=new pg.Pool({connectionString:process.env.EXTERNAL_DB_URL,ssl:{rejectUnauthorized:false},options:'-c default_transaction_read_only=on -c statement_timeout=45000',connectionTimeoutMillis:15000,max:1})
const out={at:new Date().toISOString(),readOnly:true}
const queries={
 accounts:`SELECT a.*,f.family_name,f.archived FROM family_billing_account a JOIN family f ON f.id=a.family_id ORDER BY a.id`,
 enrollments:`SELECT s.id AS signup_id,s.member_id,s.status AS signup_status,s.created_at AS signup_created_at,s.enrollment_start_date,s.cancel_effective_date,s.pause_effective_date,s.pause_mode,s.orphaned_at AS signup_orphaned_at,s.archived_at,s.pricing_breakdown,s.manual_discount_cents,s.manual_discount_pct,s.manual_discount_reason,m.first_name,m.last_name,m.family_id,m.is_active AS member_active,m.status AS member_status,f.title,f.start_date AS form_start_date,f.end_date AS form_end_date,g.active_start AS group_active_start,g.active_end AS group_active_end,o.start_date AS offering_start_date,o.end_date AS offering_end_date,b.id AS subscription_id,b.family_billing_account_id,b.status AS subscription_status,b.end_date,b.next_bill_date,b.net_monthly_cents,b.auto_renewal FROM scheduling_signup s LEFT JOIN member m ON m.id=s.member_id LEFT JOIN scheduling_form f ON f.id=s.form_id LEFT JOIN scheduling_slot_group g ON g.id=s.slot_group_id LEFT JOIN scheduling_offering o ON o.id=g.offering_id LEFT JOIN billing_subscription b ON b.source_type='scheduling_signup' AND b.source_id=s.id::text ORDER BY s.id,b.id`,
 subscriptions:`SELECT * FROM billing_subscription ORDER BY id`,
 charges:`SELECT * FROM billing_charge ORDER BY id`,
 notes:`SELECT id,subject_type,subject_id,note_type,body,created_at FROM note WHERE NOT is_deleted ORDER BY created_at`,
 actions:`SELECT * FROM enrollment_action ORDER BY id`,
 tables:`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND (table_name ILIKE '%waiv%' OR table_name ILIKE '%membership%') ORDER BY table_name`,
}
try{
 for(const [name,sql] of Object.entries(queries)){out[name]=(await pool.query(sql)).rows;console.log(name,out[name].length)}
 out.classifications=out.enrollments.map(e=>({...e,december:classifyEnrollmentBillingPeriod(e,'2026-12'),january:classifyEnrollmentBillingPeriod(e,'2027-01')}))
 fs.writeFileSync(new URL('./exclusions-live.json',import.meta.url),JSON.stringify(out,null,2))
 console.log('activeSubscriptionsExcluded',JSON.stringify(out.classifications.filter(e=>e.subscription_status==='active'&&(!e.december.billable||!e.january.billable))))
 console.log('notes',JSON.stringify(out.notes))
 console.log('otherCollectionDays',JSON.stringify(out.accounts.filter(a=>a.collection_day!==1)))
}finally{await pool.end()}
