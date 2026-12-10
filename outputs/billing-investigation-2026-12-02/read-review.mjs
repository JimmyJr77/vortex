import dotenv from '../../backend/node_modules/dotenv/lib/main.js'
import pg from '../../backend/node_modules/pg/lib/index.js'
import fs from 'node:fs'
import { reviewBillingTurnover } from '../../backend/billing/billingTurnoverReview.js'
import { loadCanonicalFinancialSnapshot } from '../../backend/billing/canonicalBillingAccount.js'
dotenv.config({path:'backend/.env.local',quiet:true})
const pool=new pg.Pool({connectionString:process.env.EXTERNAL_DB_URL,ssl:{rejectUnauthorized:false},options:'-c default_transaction_read_only=on -c statement_timeout=45000',connectionTimeoutMillis:15000,max:3})
const out={capturedAt:new Date().toISOString(),readOnly:true}
try{
 out.turnover=await reviewBillingTurnover(pool,{accountIds:[10923,10925,10919,10893]})
 out.snapshots=[]
 for(const accountId of [10923,10925,10919,10893])out.snapshots.push({accountId,...await loadCanonicalFinancialSnapshot(pool,{accountId,recurringBillingMonth:'2026-12',asOf:new Date()})})
 out.onodjeTransfer=(await pool.query(`SELECT * FROM enrollment_price_adjustment WHERE family_billing_account_id=10925 ORDER BY id`)).rows
 out.enrollmentActions=(await pool.query(`SELECT a.* FROM enrollment_action a JOIN scheduling_signup s ON s.id=a.signup_id JOIN member m ON m.id=s.member_id WHERE m.family_id IN (73,78,80) ORDER BY a.id`)).rows
 out.classEnds=(await pool.query(`SELECT s.id,s.form_id,f.end_date AS form_end,sg.active_end,sg.offering_id,o.end_date AS offering_end,f.updated_at AS form_updated FROM scheduling_signup s JOIN scheduling_form f ON f.id=s.form_id LEFT JOIN scheduling_slot_group sg ON sg.id=s.slot_group_id LEFT JOIN scheduling_offering o ON o.id=sg.offering_id WHERE s.id IN (53,55,139,157,195)`)).rows
 fs.writeFileSync(new URL('./review.json',import.meta.url),JSON.stringify(out,null,2))
 console.log(JSON.stringify(out,null,2))
}finally{await pool.end()}
