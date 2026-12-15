import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import pg from 'pg'
import { adjustCustomerBillingCharge } from '../customerBillingPayments.js'
import { recallCustomerBillingMembershipBill } from '../customerBillingMembershipRecall.js'
import { canEraseUnexecutedBillingCharges } from '../unexecutedBillingCharge.js'


const url = process.env.BILLING_TURNOVER_TEST_DATABASE_URL

test('unexecuted bill editing and removal preserve real collection history', { skip: !url }, async t => {
  const parsed = new URL(url)
  assert.ok(['localhost','127.0.0.1','[::1]'].includes(parsed.hostname))
  assert.equal(parsed.pathname, '/vortex_billing_test')
  const db = new pg.Client({ connectionString: url })
  await db.connect()
  db.release = () => {}
  db.connect = async () => db
  let index = 0
  t.beforeEach(async () => {
    await db.query(`CREATE SCHEMA unexecuted_${process.pid}_${++index}`)
    await db.query(`SET search_path TO unexecuted_${process.pid}_${index}`)
    await db.query((await fs.readFile(new URL('./fixtures/turnover-schema.sql',import.meta.url),'utf8')).replaceAll('public.',''))
    await db.query(`ALTER TABLE billing_account_activity ADD CONSTRAINT activity_charge_fk
      FOREIGN KEY (related_charge_id) REFERENCES billing_charge(id) ON DELETE SET NULL;
      ALTER TABLE billing_payment_attempt ADD CONSTRAINT attempt_charge_fk FOREIGN KEY(target_charge_id) REFERENCES billing_charge(id);
      ALTER TABLE billing_monthly_invoice_line ADD CONSTRAINT invoice_charge_fk FOREIGN KEY(billing_charge_id) REFERENCES billing_charge(id);
      INSERT INTO facility(id,name) VALUES(1,'Gym');
      INSERT INTO family(id,facility_id,family_name) VALUES(1,1,'Test family');
      INSERT INTO member(id,facility_id,family_id,first_name,last_name) VALUES(1,1,1,'Test','Member');
      INSERT INTO family_billing_account(id,family_id) VALUES(1,1);
      INSERT INTO additional_fee(id,name,trigger_type,apply_basis) VALUES(1,'Annual Fee','once_per_year','per_year');
      INSERT INTO billing_charge(id,family_billing_account_id,member_id,source_type,source_id,amount_cents,gross_amount_cents,discount_amount_cents,description,charge_type,collection_status)
        VALUES(1,1,1,'manual','custom-1',10000,10000,0,'Custom bill','one_time','none'),
              (2,1,1,'additional_fee','1:1:2027-12-15',8500,8500,0,'Annual Fee','one_time','unpaid');`)
    await db.query("SELECT setval(pg_get_serial_sequence('billing_charge','id'),100)")
    await db.query(await fs.readFile(new URL('../../migrations/837_unpaid_enrollment_deletion.sql',import.meta.url),'utf8'))
    await db.query(`CREATE TRIGGER audit_immutable BEFORE UPDATE OR DELETE ON billing_account_activity
      FOR EACH ROW EXECUTE FUNCTION reject_billing_account_activity_mutation()`)
  })
  t.afterEach(async () => {
    await db.query('ROLLBACK')
    await db.query(`DROP SCHEMA unexecuted_${process.pid}_${index} CASCADE`)
  })
  t.after(() => db.end())
  const edit = (extra={}) => adjustCustomerBillingCharge(db,{familyId:1,facilityId:1,actorUserId:7,
    chargeId:1,finalAmountCents:7000,reason:'Correct a mistaken bill',idempotencyKey:'edit-1',...extra})

  await t.test('an unpaid custom bill changes directly and a repeated request is idempotent',async()=>{
    const result=await edit()
    assert.equal(result.updatedInPlace,true)
    assert.equal(result.adjustment,null)
    assert.equal((await db.query('SELECT amount_cents FROM billing_charge WHERE id=1')).rows[0].amount_cents,7000)
    assert.equal((await db.query("SELECT id FROM billing_charge WHERE source_type='charge_adjustment'")).rows.length,0)
    assert.equal((await edit()).replayed,true)
    await assert.rejects(edit({finalAmountCents:6000}),/different bill modification/)
    assert.equal((await db.query('SELECT SUM(amount_cents)::int AS cents FROM billing_charge')).rows[0].cents,15500)
  })
  await t.test('deleting an unpaid custom amount erases the row, detaches old activity, and replays',async()=>{
    await db.query(`INSERT INTO billing_account_activity(family_billing_account_id,related_charge_id,event_type,summary)
      VALUES(1,1,'created','Bill created')`)
    assert.equal((await edit({finalAmountCents:0})).deleted,true)
    assert.equal((await db.query('SELECT id FROM billing_charge WHERE id=1')).rows.length,0)
    assert.equal((await db.query("SELECT related_charge_id FROM billing_account_activity WHERE event_type='created'")).rows[0].related_charge_id,null)
    assert.equal((await edit({finalAmountCents:0})).replayed,true)
    assert.equal((await db.query('SELECT SUM(amount_cents)::int AS cents FROM billing_charge')).rows[0].cents,8500)
  })
  await t.test('recalling an unexecuted annual fee leaves no canceled bill or credit',async()=>{
    await db.query(`INSERT INTO billing_subscription(id,family_billing_account_id,member_id,source_type,source_id,description,status,next_bill_date)
      VALUES(1,1,1,'annual_membership','1:1','Annual renewal','active','2027-12-15')`)
    const options={familyId:1,facilityId:1,chargeId:2,actorUserId:7,requestKey:'recall-1'}
    const result=await recallCustomerBillingMembershipBill(db,options)
    assert.equal(result.deleted,true)
    assert.equal(result.creditedAmountCents,8500)
    assert.deepEqual(result.stoppedRenewalSubscriptionIds,[1])
    assert.equal((await db.query('SELECT auto_renewal FROM billing_subscription WHERE id=1')).rows[0].auto_renewal,false)
    assert.equal((await db.query('SELECT id FROM billing_charge WHERE id=2 OR related_charge_id=2')).rows.length,0)
    assert.equal((await recallCustomerBillingMembershipBill(db,options)).replayed,true)
  })
  await t.test('a zero annual price remains a deliberate waiver and can replay',async()=>{
    const result=await edit({chargeId:2,finalAmountCents:0})
    assert.equal(result.deleted,false)
    assert.equal(result.updatedInPlace,true)
    const charge=(await db.query('SELECT * FROM billing_charge WHERE id=2')).rows[0]
    assert.equal(charge.amount_cents,0)
    assert.equal(charge.gross_amount_cents,8500)
    assert.equal(charge.discount_amount_cents,8500)
    assert.equal((await edit({chargeId:2,finalAmountCents:0})).replayed,true)
  })
  await t.test('a reversed payment still prevents erasure',async()=>{
    await db.query(`INSERT INTO billing_payment(id,family_billing_account_id,amount_cents,external_status) VALUES(1,1,10000,'settled');
      INSERT INTO billing_payment_application(billing_payment_id,billing_charge_id,amount_cents,application_kind)
      VALUES(1,1,10000,'application');
      INSERT INTO billing_payment_application(billing_payment_id,billing_charge_id,amount_cents,application_kind,reverses_application_id)
      SELECT 1,1,10000,'reversal',id FROM billing_payment_application LIMIT 1`)
    const charge=(await db.query('SELECT * FROM billing_charge WHERE id=1')).rows[0]
    assert.equal(await canEraseUnexecutedBillingCharges(db,[charge]),false)
    const result=await edit()
    assert.ok(result.adjustment)
    assert.equal((await db.query('SELECT amount_cents FROM billing_charge WHERE id=1')).rows[0].amount_cents,10000)
    assert.equal(result.adjustment.amount_cents,-3000)
  })
  await t.test('old collection attempts and linked credits prevent erasure',async()=>{
    const charge=(await db.query('SELECT * FROM billing_charge WHERE id=1')).rows[0]
    await db.query(`INSERT INTO billing_payment_attempt(id,family_billing_account_id,target_charge_id,request_key,attempt_type,status,amount_cents,expires_at)
      VALUES(1,1,1,'old-checkout','charge_checkout','canceled',10000,now()-interval '1 day')`)
    assert.equal(await canEraseUnexecutedBillingCharges(db,[charge]),false)
    await db.query('DELETE FROM billing_payment_attempt')
    await db.query(`INSERT INTO billing_charge(family_billing_account_id,related_charge_id,source_type,description,amount_cents)
      VALUES(1,1,'charge_adjustment','Prior correction',-1000)`)
    assert.equal(await canEraseUnexecutedBillingCharges(db,[charge]),false)
    assert.equal(await canEraseUnexecutedBillingCharges(db,[{...charge,stripe_checkout_session_id:'cs_live'}]),false)
  })
})
