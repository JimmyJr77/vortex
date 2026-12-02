import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import crypto from 'node:crypto'
import pg from 'pg'
import { installSharedAccountRecords } from '../../newAdmin/__tests__/sharedAccountFixture.js'
import { loadDailyReportUnpaid } from '../dailyReportBilling.js'
import { listAccountingLines } from '../../billing/accountingReport.js'

const connectionString = process.env.BILLING_TURNOVER_TEST_DATABASE_URL || process.env.NEW_ADMIN_TEST_DATABASE_URL
if (connectionString) {
  const url = new URL(connectionString)
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && !url.search && !url.hash)
  assert.match(url.pathname, /^\/vortex_(billing_test|new_admin_dev)$/)
}

test('daily report monthly household accounting (PostgreSQL)', { skip: !connectionString }, async t => {
  const db = new pg.Client({ connectionString })
  await db.connect()
  const schema = `daily_billing_${crypto.randomBytes(6).toString('hex')}`
  let chargeId
  t.beforeEach(async () => {
    await db.query(`CREATE SCHEMA ${schema}`)
    await db.query(`SET search_path TO ${schema}`)
    await db.query((await fs.readFile(new URL('../../billing/__tests__/fixtures/turnover-schema.sql', import.meta.url), 'utf8')).replaceAll('public.', `${schema}.`))
    await installSharedAccountRecords(db)
    await db.query(await fs.readFile(new URL('../../migrations/864_household_collection_day.sql', import.meta.url), 'utf8'))
    await db.query(`INSERT INTO facility(id,name,timezone) VALUES(1,'Report fixture','America/New_York'),(2,'Other facility','America/Los_Angeles');
      INSERT INTO family(id,facility_id,family_name) VALUES(1,1,'Fixture household'),(2,2,'Other household');
      INSERT INTO member(id,facility_id,family_id,first_name,last_name) VALUES(1,1,1,'Fixture','Athlete'),(2,2,2,'Other','Athlete');
      INSERT INTO family_billing_account(id,family_id,payer_member_id) VALUES(1,1,1),(2,2,2)`)
    chargeId = 0
  })
  t.afterEach(async () => {
    await db.query('ROLLBACK')
    await db.query(`DROP SCHEMA ${schema} CASCADE`)
  })
  t.after(async () => db.end())
  const charge = async (amount, period = '2026-11-01', extra = {}) => {
    const values = { id: ++chargeId, family_billing_account_id: 1, member_id: 1,
      description: `Tuition ${chargeId}`, amount_cents: amount, source_type: 'scheduling_signup',
      source_id: `fixture:${chargeId}`, charge_type: amount < 0 ? 'credit' : 'recurring',
      billing_interval: amount < 0 ? 'one_time' : 'month', service_period_start: period, ...extra }
    const keys = Object.keys(values)
    return (await db.query(`INSERT INTO billing_charge(${keys.join(',')}) VALUES(${keys.map((_, i) => `$${i + 1}`).join(',')}) RETURNING id`, Object.values(values))).rows[0].id
  }
  const payment = async (amount, status = 'settled', accountId = 1) => (await db.query(
    'INSERT INTO billing_payment(family_billing_account_id,amount_cents,external_status) VALUES($1,$2,$3) RETURNING id',
    [accountId, amount, status],
  )).rows[0].id
  const apply = async (paymentId, target, amount, kind = 'application', reverses = null) => (await db.query(
    'INSERT INTO billing_payment_application(billing_payment_id,billing_charge_id,amount_cents,application_kind,reverses_application_id) VALUES($1,$2,$3,$4,$5) RETURNING id',
    [paymentId, target, amount, kind, reverses],
  )).rows[0].id
  const fingerprint = async () => (await db.query(`SELECT md5(string_agg(value::text,'|' ORDER BY value::text)) AS hash FROM (
    SELECT to_jsonb(t) AS value FROM billing_charge t UNION ALL SELECT to_jsonb(t) FROM billing_payment t
    UNION ALL SELECT to_jsonb(t) FROM billing_refund t UNION ALL SELECT to_jsonb(t) FROM billing_payment_application t
    UNION ALL SELECT to_jsonb(t) FROM billing_charge_credit_application t UNION ALL SELECT to_jsonb(t) FROM billing_monthly_invoice t
    UNION ALL SELECT to_jsonb(t) FROM account_charge t UNION ALL SELECT to_jsonb(t) FROM account_payment t) facts`)).rows[0].hash
  const readOnly = async run => {
    const before = await fingerprint()
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    try { await run() } finally { await db.query('ROLLBACK') }
    assert.equal(await fingerprint(), before, 'reporting cannot alter the ledger or its allocations')
  }
  const balances = rows => rows.flatMap(account => account.charges.map(c => [account.accountId, c.billingMonth, c.remainingCents]))

  await t.test('injury, cancellation and household credits cover November despite December provisional charges', async () => {
    for (const month of ['2026-09-01', '2026-10-01']) {
      const bill = await charge(25500, month)
      await apply(await payment(25500), bill, 25500)
    }
    await charge(15000)
    await charge(12750)
    const temporary = await charge(9563, '2026-11-12')
    await charge(-9563, '2026-11-12', { source_type: 'enrollment_cancellation_credit', related_charge_id: temporary })
    await charge(-25500, null, { source_type: 'manual_account_credit' })
    await charge(-12750, null, { source_type: 'manual_account_credit' })
    await charge(12750, '2026-12-01')
    await charge(12750, '2026-12-01')
    await readOnly(async () => {
      assert.deepEqual(await loadDailyReportUnpaid(db, { date: '2026-11-30' }), [])
      assert.deepEqual(balances(await loadDailyReportUnpaid(db, { date: '2026-12-01' })), [[1, '2026-12-01', 2250], [1, '2026-12-01', 12750]])
      const accounting = await listAccountingLines(db, { facilityId: 1, query: { pageSize: 100 } })
      assert.equal(accounting.summary.remainingCents, 15000, 'daily balances agree with accounting')
    })
  })

  await t.test('unallocated settled money covers oldest debt once, before tuition and month filters', async () => {
    await charge(5000, '2026-10-01', { source_type: 'additional_fee', charge_type: 'one_time' })
    await charge(10000, '2026-10-01')
    await charge(15000)
    await charge(20000, '2026-12-01')
    await payment(12000)
    await charge(-3000, null, { source_type: 'manual_account_credit' })
    await payment(999999, 'failed')
    await payment(999999, 'pending')
    await payment(999999, 'canceled')
    await payment(999999, 'settled', 2)
    await readOnly(async () => {
      assert.deepEqual(balances(await loadDailyReportUnpaid(db, { date: '2026-11-30' })), [[1, '2026-11-01', 15000]])
      assert.deepEqual(balances(await loadDailyReportUnpaid(db, { date: '2026-12-01' })), [[1, '2026-11-01', 15000], [1, '2026-12-01', 20000]])
    })
  })

  await t.test('a payment assigned to December cannot also settle November', async () => {
    await charge(10000)
    const future = await charge(10000, '2026-12-01')
    await apply(await payment(10000), future, 10000)
    await readOnly(async () => assert.deepEqual(balances(await loadDailyReportUnpaid(db, { date: '2026-12-01' })), [[1, '2026-11-01', 10000]]))
  })

  await t.test('a future class cancellation offsets its own bill before household allocation', async () => {
    await charge(10000)
    const future = await charge(10000, '2026-12-01')
    await charge(-10000, '2026-12-01', { source_type: 'enrollment_cancellation_credit', related_charge_id: future })
    await readOnly(async () => assert.deepEqual(balances(await loadDailyReportUnpaid(db, { date: '2026-12-01' })), [[1, '2026-11-01', 10000]]))
  })

  await t.test('invoice credit applications retain their target and never spend the same credit twice', async () => {
    await charge(10000)
    const future = await charge(10000, '2026-12-01')
    const credit = await charge(-10000, null, { source_type: 'manual_account_credit' })
    await db.query("INSERT INTO billing_monthly_invoice(id,family_billing_account_id,billing_month,status) VALUES(1,1,'2026-12-01','paid')")
    await db.query(`INSERT INTO billing_monthly_invoice_line(id,billing_monthly_invoice_id,billing_charge_id,line_type,description,amount_cents)
      VALUES(1,1,$1,'charge','Future',10000),(2,1,$2,'credit','Credit',-10000)`, [future, credit])
    await db.query('INSERT INTO billing_charge_credit_application(billing_monthly_invoice_id,credit_invoice_line_id,target_invoice_line_id,amount_cents,idempotency_key) VALUES(1,2,1,10000,\'fixture\')')
    await readOnly(async () => assert.deepEqual(balances(await loadDailyReportUnpaid(db, { date: '2026-12-01' })), [[1, '2026-11-01', 10000]]))
  })

  await t.test('settled refunds and application reversals reopen the correct amount; failed refunds do not', async () => {
    const bill = await charge(20000)
    const receipt = await payment(10000, 'succeeded')
    const allocation = await apply(receipt, bill, 10000)
    await apply(receipt, bill, 4000, 'reversal', allocation)
    await db.query(`INSERT INTO billing_refund(family_billing_account_id,payment_id,amount_cents,external_status)
      VALUES(1,$1,4000,'succeeded'),(1,$1,99999,'failed'),(1,$1,1000,'pending')`, [receipt])
    await readOnly(async () => assert.deepEqual(balances(await loadDailyReportUnpaid(db, { date: '2026-11-30' })), [[1, '2026-11-01', 14000]]))
  })

  await t.test('every calendar month, including year rollover, retains separate arrears and excludes later bills', async () => {
    for (let i = 0; i < 14; i++) {
      const month = new Date(Date.UTC(2025, 11 + i, 1)).toISOString().slice(0, 10)
      await charge(100, month)
    }
    await payment(150)
    await readOnly(async () => {
      for (let i = 0; i < 14; i++) {
        const month = new Date(Date.UTC(2025, 11 + i, 1)).toISOString().slice(0, 10)
        const rows = balances(await loadDailyReportUnpaid(db, { date: month }))
        assert.ok(rows.every(([, serviceMonth]) => serviceMonth <= month))
        assert.equal(rows.reduce((total, [, , amount]) => total + amount, 0), Math.max(0, (i + 1) * 100 - 150))
      }
    })
  })

  await t.test('household collection day clamps to month end, including leap years', async () => {
    await db.query('UPDATE family_billing_account SET collection_day=31 WHERE id=1')
    await charge(10000, '2028-02-01')
    await readOnly(async () => {
      assert.deepEqual(await loadDailyReportUnpaid(db, { date: '2028-02-28' }), [])
      assert.deepEqual(balances(await loadDailyReportUnpaid(db, { date: '2028-02-29' })), [[1, '2028-02-01', 10000]])
      assert.deepEqual(balances(await loadDailyReportUnpaid(db, { date: '2028-03-01' })), [[1, '2028-02-01', 10000]])
    })
  })

  await t.test('unresolved turnover alerts flag only their service month for review', async () => {
    await charge(10000)
    await charge(15000, '2026-12-01')
    await db.query(`INSERT INTO stripe_billing_alert(family_billing_account_id,alert_type,severity,message,details)
      VALUES(1,'billing_turnover_incomplete','warning','Check December','{"billingMonth":"2026-12-01"}'),
            (1,'billing_turnover_incomplete','warning','Check future January','{"billingMonth":"2027-01-01"}')`)
    await readOnly(async () => {
      const account = (await loadDailyReportUnpaid(db, { date: '2026-12-02' }))[0]
      assert.equal(account.charges[0].needsReview, false)
      assert.equal(account.charges[1].needsReview, true)
      assert.equal(account.charges[1].reason, 'Billing ledger needs reconciliation')
    })
    await db.query('UPDATE stripe_billing_alert SET resolved_at=now()')
    await readOnly(async () => assert.ok((await loadDailyReportUnpaid(db, { date: '2026-12-02' }))[0].charges.every(c => !c.needsReview)))
  })

  await t.test('suppressed valid credits still count and billing dates fall back to the facility timezone', async () => {
    await charge(10000, null, { created_at: '2026-11-01T03:30:00Z' })
    await charge(-2500, null, { source_type: 'manual_account_credit', metadata: { customerAuditVisibility: 'suppressed' } })
    await charge(0, '2026-11-01', { metadata: { provisionalBillingVoided: true } })
    await readOnly(async () => assert.deepEqual(balances(await loadDailyReportUnpaid(db, { date: '2026-11-30' })), [[1, '2026-10-01', 7500]]))
  })
})
