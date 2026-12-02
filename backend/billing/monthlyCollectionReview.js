import { createHash } from 'node:crypto'
import { facilityDate } from './canonicalBillingMigrationState.js'
import { householdCollectionDate } from './householdCollectionSchedule.js'
import { monthlyAccounting } from './monthlyAccounting.js'
import { withBillingAccountCollectionLock } from './billingAccountCollectionLock.js'
import { createLocalHouseholdInvoice, createHouseholdMonthlyInvoice } from './householdMonthlyInvoice.js'
import { reviewBillingTurnover } from './billingTurnoverReview.js'
import { recordBillingActivity } from './billingActivity.js'
import { selectStripeCustomerPaymentMethod } from './stripePaymentMethodReadiness.js'
import { getStripeClient } from './stripeBilling.js'

function invalid(message) {
  return Object.assign(new Error(message), { statusCode: 400 })
}

export async function reviewMonthlyCollection(
  pool,
  { facilityId, actorUserId, action, month, selections, reason },
) {
  if (
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(month) ||
    !Array.isArray(selections) ||
    !selections.length ||
    selections.length > 100
  )
    throw invalid('Select a billing month and 1–100 households.')
  if (!['preview', 'collect', 'hold', 'release'].includes(action)) throw invalid('Invalid billing action.')
  if (['hold', 'release'].includes(action) && (typeof reason !== 'string' || !reason.trim() || reason.length > 500))
    throw invalid('Enter a reason (up to 500 characters).')
  const ids = selections.map((s) => s?.accountId)
  if (ids.some((id) => !Number.isSafeInteger(id) || id < 1) || new Set(ids).size !== ids.length)
    throw invalid('Invalid household selection.')
  const accounts = await pool.query(
    `SELECT a.*,f.family_name,facility.timezone AS facility_timezone
    FROM family_billing_account a JOIN family f ON f.id=a.family_id JOIN facility ON facility.id=f.facility_id
    WHERE f.facility_id=$1 AND a.id=ANY($2::bigint[])`,
    [facilityId, ids],
  )
  if (accounts.rowCount !== ids.length) throw invalid('One or more households are unavailable.')
  const results = []
  for (const selection of selections) {
    const account = accounts.rows.find((a) => Number(a.id) === selection.accountId)
    const accountId = selection.accountId,
      billingMonth = month + '-01'
    try {
      const result = await withBillingAccountCollectionLock(pool, accountId, async (db) => {
        const fresh = await db.query(
          `SELECT a.*,facility.timezone AS facility_timezone FROM family_billing_account a
           JOIN family f ON f.id=a.family_id JOIN facility ON facility.id=f.facility_id
           WHERE a.id=$1 AND facility.id=$2`, [accountId,facilityId])
        if (!fresh.rowCount) return {status:'Household unavailable'}
        const account=fresh.rows[0]
        if (action === 'hold' || action === 'release') {
          await db.query('BEGIN')
          try {
            if (action === 'hold')
              await db.query(
                `INSERT INTO billing_collection_hold(family_billing_account_id,billing_month,reason)
              VALUES($1,$2,$3) ON CONFLICT(family_billing_account_id,billing_month)
              DO UPDATE SET released_at=NULL,reason=excluded.reason,created_at=now()`,
                [accountId, billingMonth, reason],
              )
            else {
              const released=await db.query(
                'UPDATE billing_collection_hold SET released_at=now() WHERE family_billing_account_id=$1 AND billing_month=$2 AND released_at IS NULL',
                [accountId, billingMonth],
              )
              if(!released.rowCount){await db.query('COMMIT'); return {status:'No active hold for selected month'}}
            }
            await recordBillingActivity(db, {
              accountId,
              actorUserId,
              eventType: 'collection_hold_updated',
              summary: reason,
              details: { action, billingMonth },
            })
            await db.query('COMMIT')
          } catch (error) {
            await db.query('ROLLBACK')
            throw error
          }
          return { status: action === 'hold' ? 'Held' : 'Released' }
        }
        const today = facilityDate(new Date(), account.facility_timezone)
        const [balance] = await monthlyAccounting(db, { facilityId, accountId, date: billingMonth })
        const last = (
          await db.query(
            `SELECT status,total_cents,payment_attempted_at,failure_message FROM billing_monthly_invoice
          WHERE family_billing_account_id=$1 AND billing_month=$2 ORDER BY id DESC LIMIT 1`,
            [accountId, billingMonth],
          )
        ).rows[0]
        const held = (
          await db.query(
            'SELECT reason,billing_month::text AS month FROM billing_collection_hold WHERE family_billing_account_id=$1 AND billing_month<=$2 AND released_at IS NULL ORDER BY billing_month LIMIT 1',
            [accountId, billingMonth],
          )
        ).rows[0]
        const info = {
          balance,
          lastAttempt: last?.payment_attempted_at,
          lastFailure: last?.failure_message,
          scheduledDate: householdCollectionDate(billingMonth, account.collection_day),
        }
        if (held) return { ...info, status: 'Held', reason: held.month.slice(0,7)+' · '+held.reason }
        if (today.slice(0, 7) !== month || today < info.scheduledDate)
          return { ...info, status: 'Outside current due period' }
        if (last?.status === 'paid') return { ...info, status: 'Already paid' }
        if (last?.status === 'payment_method_required')
          return { ...info, status: 'New payment method required' }
        if (/insufficient funds/i.test(last?.failure_message ?? ''))
          return { ...info, status: 'Insufficient funds' }
        if (
          last?.payment_attempted_at ||
          ['open', 'failed', 'void', 'payment_method_required'].includes(last?.status)
        )
          return { ...info, status: 'Existing invoice requires review' }
        if (!account.is_active || !account.household_monthly_billing_enabled || !account.stripe_customer_id)
          return { ...info, status: 'Billing setup incomplete' }
        if (!balance?.currentDue || balance.arrears)
          return { ...info, status: balance?.arrears ? 'Prior arrears require review' : 'No balance due' }
        const receipt = await db.query(
          `SELECT 1 FROM billing_payment p LEFT JOIN billing_payment_application pa ON pa.billing_payment_id=p.id
          LEFT JOIN billing_charge c ON c.id=pa.billing_charge_id WHERE p.family_billing_account_id=$1 AND
          p.external_status IN ('settled','succeeded','pending','processing','reconciliation_required') AND (
            to_char(c.service_period_start,'YYYY-MM')=$2 OR to_char(p.paid_at AT TIME ZONE $3,'YYYY-MM')=$2) LIMIT 1`,
          [accountId, month, account.facility_timezone],
        )
        if (receipt.rowCount) return { ...info, status: 'Payment already recorded' }
        const review = await reviewBillingTurnover(db, { accountIds: [accountId], billingMonth })
        if (!review.accounts[0]?.verified) return { ...info, status: 'Enrollment or tuition needs review' }
        const stripe = await getStripeClient()
        if (!stripe) return { ...info, status: 'Stripe unavailable' }
        const start = (
          await db.query(
            'SELECT extract(epoch FROM ($1::date::timestamp AT TIME ZONE $2))::bigint AS start',
            [billingMonth, account.facility_timezone],
          )
        ).rows[0].start
        const options = { customer: account.stripe_customer_id, created: { gte: Number(start) }, limit: 1 }
        const [charges, intents] = await Promise.all([
          stripe.charges.list(options),
          stripe.paymentIntents.list(options),
        ])
        if (charges.data.length || intents.data.length)
          return { ...info, status: 'Existing Stripe payment or attempt' }
        const customer = await stripe.customers.retrieve(account.stripe_customer_id, {
          expand: ['invoice_settings.default_payment_method'],
        })
        const method = await selectStripeCustomerPaymentMethod(stripe, customer, {
          expectedCustomerId: account.stripe_customer_id,
          billingMonth,
        })
        if (!method.readiness.ready) return { ...info, status: 'New payment method required' }
        const plan = await createLocalHouseholdInvoice(db, { accountId, billingMonth, previewOnly: true })
        if (plan.blocked || plan.invoice?.total_cents !== balance.currentDue)
          return { ...info, status: 'Invoice and ledger require review' }
        const token = createHash('sha256')
          .update(
            JSON.stringify([
              accountId,
              billingMonth,
              plan.invoice.total_cents,
              plan.lines.map((l) => [String(l.billing_charge_id), l.amount_cents]),
            ]),
          )
          .digest('hex')
        if (action === 'preview') return { ...info, status: 'Eligible', token, amount: balance.currentDue }
        if (token !== selection.token) return { ...info, status: 'Preview changed' }
        const outcome = await createHouseholdMonthlyInvoice(db, {
          account,
          billingMonth,
          actorUserId,
          automaticAttemptPolicy: 'manual',
          expectedTotalCents: balance.currentDue,
        })
        return {
          ...info,
          status: outcome.blocked || outcome.skipped || outcome.invoice?.status || 'Review required',
          amount: outcome.invoice?.total_cents,
          reason: outcome.invoice?.failure_message,
        }
      })
      results.push({ accountId, name: account.family_name, ...result })
    } catch (error) {
      console.error('[monthly collection]', accountId, error.message)
      results.push({
        accountId,
        name: account.family_name,
        status: 'Review required',
        reason: 'Check billing activity before attempting collection again.',
      })
    }
  }
  return results
}
