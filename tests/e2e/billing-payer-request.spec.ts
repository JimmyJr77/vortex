import { test, expect } from '@playwright/test'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { registerBillingPayerRequestRoutes } from '../../backend/billing/billingPayerRequestRoutes.js'
import { installPayerRequestFixture } from '../../backend/billing/__tests__/fixtures/payer-request-fixture.js'
import { cardProviderSetupIsCurrent, promoteCardProvider } from '../../backend/billing/familyPayerCardSetup.js'

const requireBackend = createRequire(new URL('../../backend/package.json', import.meta.url))
const express = requireBackend('express')
const cors = requireBackend('cors')
const pg = requireBackend('pg')
const connectionString = process.env.BILLING_TURNOVER_TEST_DATABASE_URL

test('payer follows emailed temporary access through real API/SQL setup, card consent, and confirmed payment', async ({ page, request, baseURL }) => {
  test.skip(!connectionString, 'Requires the isolated local vortex_billing_test database.')
  test.setTimeout(90000)
  const url = new URL(connectionString!)
  expect(['localhost','127.0.0.1','[::1]']).toContain(url.hostname)
  expect(url.pathname).toBe('/vortex_billing_test')
  process.env.JWT_SECRET = 'billing-payer-browser-rehearsal-secret-long-enough'
  const schema = `payer_browser_${Date.now()}`
  const admin = new pg.Pool({ connectionString })
  await admin.query(`CREATE SCHEMA ${schema}`)
  const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}` })
  let server: ReturnType<ReturnType<typeof express>['listen']> | undefined
  try {
    await installPayerRequestFixture(pool)
    await pool.query("INSERT INTO billing_charge(id,family_billing_account_id,source_type,description,amount_cents,charge_type) VALUES(100,1,'manual_account_credit','Assigned credit',-2000,'credit')")
    await pool.query("UPDATE billing_charge SET service_period_start=CASE WHEN id=1 THEN '2026-12-01'::date ELSE '2027-01-01'::date END WHERE id IN(1,2)")
    const app = express()
    app.use(cors({ origin: true })); app.use(express.json())
    let email: { token: string; password: string; request: { id: number; login_identifier: string } } | undefined
    let setupComplete = false, paymentComplete = false, checkoutCalls = 0
    const stripe = { checkout: { sessions: { retrieve: async (id: string) => id === 'cs_setup_browser'
      ? { id, mode: 'setup', status: setupComplete ? 'complete' : 'open', metadata: { familyBillingAccountId: '1', cardProviderMemberId: '1' } }
      : { id, customer: 'cus_payer_browser', currency: 'usd', amount_total: 20000, payment_status: paymentComplete ? 'paid' : 'unpaid', status: paymentComplete ? 'complete' : 'open' } } } }
    const dependencies = {
      stripe,
      updateEntitlements: false,
      send: async (value: typeof email) => { email = value; return { sent: true } },
      createSetup: async (db: typeof pool, input: { billingPayerRequestId: number }) => {
        await db.query("UPDATE family_billing_account SET stripe_customer_id='cus_payer_browser' WHERE id=1")
        await db.query(`INSERT INTO family_payer_card_setup(session_id,account_id,member_id,payer_revision,billing_payer_request_id)
          VALUES('cs_setup_browser',1,1,0,$1)`, [input.billingPayerRequestId])
        return { id: 'cs_setup_browser', url: `${baseURL}/billing/request?request=${email!.request.id}&cardSetup=returned` }
      },
      completeSetup: async (db: typeof pool) => {
        if (await cardProviderSetupIsCurrent(db, { sessionId: 'cs_setup_browser', accountId: 1, memberId: 1 })) {
          await promoteCardProvider(db, { sessionId: 'cs_setup_browser', accountId: 1, memberId: 1 })
        }
      },
      createCheckout: async (_db: typeof pool, input: { amountCents: number; selectedChargeIds: number[] }) => {
        expect(input.amountCents).toBe(20000); expect(input.selectedChargeIds).toEqual([1])
        checkoutCalls++
        return { id: 'cs_payment_browser', amountCents: 20000, url: `${baseURL}/billing/request?request=${email!.request.id}&payment=returned` }
      },
    }
    registerBillingPayerRequestRoutes(app,pool,{ jwtSecret: process.env.JWT_SECRET,
      requirePermission: () => [(req: { platformAuth: unknown; get: (key: string) => string },res: { status: (code: number) => { json: (data: unknown) => void } },next: () => void) => {
        if (req.get('Authorization') !== 'Bearer fictional-admin') return res.status(403).json({ success: false })
        req.platformAuth = { user: { id: 1, facility_id: 1 } }; next()
      }], dependencies })
    server = app.listen(0, '127.0.0.1')
    await new Promise<void>(resolve => server!.once('listening',resolve))
    const apiURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const credited = await request.post(`${apiURL}/api/admin/customer-billing/families/1/apply-existing-credit`, { headers: { Authorization: 'Bearer fictional-admin', 'Idempotency-Key': 'browser-apply-existing-credit' }, data: { creditId: 100, amountCents: 2000, selectedChargeIds: [1], actorUserId: 999, familyId: 999, facilityId: 999 } })
    expect(credited.status()).toBe(200)
    expect((await pool.query('SELECT created_by_user_id,family_billing_account_id FROM billing_credit_application_batch')).rows[0]).toEqual({ created_by_user_id: '1', family_billing_account_id: '1' })
    const preview = await request.get(`${apiURL}/api/admin/customer-billing/families/1/payer-request-preview`, { headers: { Authorization: 'Bearer fictional-admin' } })
    expect(preview.status()).toBe(200)
    const sent = await request.post(`${apiURL}/api/admin/customer-billing/families/1/payer-requests`, { headers: { Authorization: 'Bearer fictional-admin', 'Idempotency-Key': 'browser-payer-request' }, data: { ...(await preview.json()).data, selectedChargeIds: [1], amountCents: 20000, adminMessage: 'December only. Please pay this partial amount.' } })
    expect(sent.status()).toBe(200)
    expect(email).toBeDefined()
    await page.route('**/api/billing/payer-requests/**', route => route.continue({ url: `${apiURL}${new URL(route.request().url()).pathname}` }))
    await page.goto(`/billing/request?request=${email!.request.id}&token=${email!.token}`)
    await page.getByRole('textbox', { name: 'Temporary login', exact: true }).fill(email!.request.login_identifier)
    await page.getByLabel('Temporary password', { exact: true }).fill(email!.password)
    await page.getByRole('button', { name: 'Open billing request', exact: true }).click()
    await expect(page.getByRole('heading', { name: '1. Set your permanent login' })).toBeVisible()
    expect(new URL(page.url()).searchParams.has('token')).toBe(false)
    await expect(page.getByText('December only. Please pay this partial amount.', { exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Bills covered by this request' })).toBeVisible()
    await expect(page.getByText('Test Child · December 2026', { exact: true })).toBeVisible()
    await expect(page.getByText('Existing account credit applied: $20.00', { exact: true })).toBeVisible()
    await expect(page.getByText('January tuition', { exact: true })).toHaveCount(0)
    await page.getByLabel('Permanent username').fill('browserparent')
    await page.getByLabel('New password', { exact: true }).fill('Browserparent!42')
    await page.getByLabel('Confirm new password').fill('Browserparent!42')
    const payer = page.getByRole('group', { name: 'Family payer', exact: true })
    await payer.getByLabel('Date of birth').fill('1985-04-10')
    await payer.getByLabel('Gender', { exact: true }).fill('female')
    await payer.getByLabel('Phone', { exact: true }).fill('2025550123')
    await payer.getByLabel('Billing street').fill('123 Main Street')
    await payer.getByLabel('Billing city').fill('Bowie')
    await payer.getByLabel('Billing state').fill('MD')
    await payer.getByLabel('Billing ZIP').fill('20715')
    await payer.getByLabel('Medical concerns').fill('None')
    await payer.getByLabel('No injury history').check()
    const child = page.getByRole('group', { name: 'Test Child', exact: true })
    await child.getByLabel('Gender', { exact: true }).fill('male')
    await child.getByLabel('Medical concerns').fill('None')
    await child.getByLabel('No injury history').check()
    await page.getByLabel('I reviewed all family information').check()
    await page.getByRole('button', { name: 'Save verified information and continue' }).click()
    await expect(page.getByRole('heading', { name: '3. Add your payment card' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Add card securely' })).toBeDisabled()
    expect(checkoutCalls).toBe(0)
    await page.getByLabel('I authorize saving my card').check()
    setupComplete = true
    await page.getByRole('button', { name: 'Add card securely' }).click()
    await expect(page.getByRole('heading', { name: '4. Review and pay' })).toBeVisible()
    expect((await pool.query('SELECT payer_revision FROM billing_payer_request')).rows[0].payer_revision).toBe('1')
    await expect(page.getByRole('button', { name: 'Continue to pay $200.00' })).toBeDisabled()
    await page.getByLabel('I authorize payment of $200.00').check()
    paymentComplete = true
    await page.getByRole('button', { name: 'Continue to pay $200.00' }).click()
    await expect(page.getByRole('heading', { name: 'Payment received' })).toBeVisible()
    expect(checkoutCalls).toBe(1)
    expect((await pool.query('SELECT profile_verified_at,card_verified_at,completed_at FROM billing_payer_request')).rows[0].completed_at).toBeTruthy()
    const parent = (await pool.query('SELECT username,must_change_password,profile_complete,app_user_id FROM member WHERE id=1')).rows[0]
    expect(parent.username).toBe('browserparent');expect(parent.must_change_password).toBe(false);expect(parent.profile_complete).toBe(true);expect(parent.app_user_id).toBeTruthy()
    expect((await pool.query('SELECT SUM(amount_cents) FROM billing_charge')).rows[0].sum).toBe('78000')
  } finally {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()))
    await pool.end(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end()
  }
})
