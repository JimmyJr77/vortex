import { enrollmentCoverage } from '../billing/enrollmentCoverage.js'
import { registerEmailPool } from '../email/emailDeliveryStore.js'
import { prepareUpcomingBilling } from '../billing/upcomingBillingPreparation.js'
import { recurringBillingOutcome, recordRecurringBillingExceptions, isRecurringBillingReviewHold } from '../billing/recurringBillingOutcome.js'
/**
 * CLI entrypoint for the monthly recurring-charge generator.
 * Schedule via cron, e.g. daily:  0 6 * * *  cd backend && npm run billing:recurring
 * Safe to run more often than monthly — posting is idempotent per subscription/period.
 */

import 'dotenv/config'
import pg from 'pg'
import { generateRecurringCharges } from './generateRecurringCharges.js'
import { reviewBillingTurnover, recordBillingTurnoverReview } from '../billing/billingTurnoverReview.js'
import { expirePassCredits } from '../programs/multiClassPass.js'
import { assertRequiredBillingSchema } from '../billing/billingSchemaReadiness.js'
import { configureBillingWorkerPool } from '../billing/billingDatabaseRecovery.js'
import { createRecurringBillingProgress } from '../billing/recurringBillingProgress.js'
import { facilityDate, nextBillingMonth } from '../billing/canonicalBillingMigrationState.js'
import { householdCollectionWindow } from '../billing/householdCollectionSchedule.js'

const { Pool } = pg

function resolveSsl(connectionString) {
  if (process.env.DATABASE_SSL === 'false') return false
  if (process.env.DATABASE_SSL === 'true') return { rejectUnauthorized: false }
  if (process.env.NODE_ENV === 'production') return { rejectUnauthorized: false }
  const value = String(connectionString || '')
  if (/render\.com|neon\.tech|supabase\.co|rds\.amazonaws\.com/i.test(value)) {
    return { rejectUnauthorized: false }
  }
  return false
}

async function main() {
  const connectionString = process.env.DATABASE_URL || process.env.DB_URL
  const collectPayments = process.argv.includes('--collect')
  const postOnly = process.argv.includes('--post-only')
  const reviewOnly = process.argv.includes('--review-only') || (!collectPayments && !postOnly)
  if (process.argv.includes('--review-only') && (collectPayments || postOnly)) throw new Error('Review mode cannot post or collect.')
  const pool = configureBillingWorkerPool(new Pool({
    connectionString,
    ...(reviewOnly ? { options: '-c default_transaction_read_only=on' } : {}),
    user: process.env.DB_USER || 'postgres',
    host: process.env.DB_HOST || 'localhost',
    database: process.env.DB_NAME || 'vortex_athletics',
    password: process.env.DB_PASSWORD || 'password',
    port: process.env.DB_PORT || 5432,
    ssl: resolveSsl(connectionString),
    connectionTimeoutMillis: 15000,
    keepAlive: true,
  }))
  registerEmailPool(pool)
  const stopping = new AbortController()
  const stop = () => stopping.abort(new Error('Recurring billing interrupted by process shutdown.'))
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  const asOf = new Date()
  let progress
  let finished = false

  try {
    await assertRequiredBillingSchema(pool)
    if (reviewOnly) {
      const review = await reviewBillingTurnover(pool)
      console.log(JSON.stringify(review, null, 2))
      if (review.issueAccountCount) process.exitCode = 1
      return
    }
    progress = await createRecurringBillingProgress(pool, { asOf, collectPayments })
    console.log(JSON.stringify({ event: 'recurring_billing_started', runId: progress.runId }))
    if (collectPayments) {
      const { activateEnrollmentHouseholdBilling, recordEnrollmentAutoBillingAttention } = await import('../billing/enrollmentAutoBilling.js')
      const { getStripeClient } = await import('../billing/stripeBilling.js')
      const stripe = await getStripeClient()
      const accounts = await pool.query(`SELECT account.id, account.payer_member_id FROM family_billing_account account
        WHERE account.is_active=TRUE AND account.household_monthly_billing_enabled=FALSE
          AND account.stripe_customer_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM billing_subscription subscription WHERE subscription.family_billing_account_id=account.id
            AND subscription.source_type='scheduling_signup' AND subscription.status='active')
          AND NOT EXISTS (SELECT 1 FROM billing_account_migration migration WHERE migration.family_billing_account_id=account.id)`)
      if (stripe) for (const account of accounts.rows) {
        stopping.signal.throwIfAborted()
        try { await activateEnrollmentHouseholdBilling(pool, { accountId: Number(account.id), stripe }) }
        catch (error) {
          process.exitCode = 1
          await recordEnrollmentAutoBillingAttention(pool, { memberId: account.payer_member_id, signupIds: [], reason: error.message })
        }
      }
    }
    const preparation = await prepareUpcomingBilling(pool, { now: asOf, onProgress: progress.record, signal: stopping.signal })
    const preparedAccountIds=new Set(preparation.map(row=>Number(row.accountId)))
    const result = await generateRecurringCharges(pool, { asOf, collectPayments, preparedAccountIds, onProgress: progress.record, signal: stopping.signal })
    const heldAccountIds = new Set([
      ...preparation.filter((row) => row.status === 'blocked').map((row) => Number(row.accountId)),
      ...(result.blockedAccountIds ?? []),
    ])
    await recordRecurringBillingExceptions(pool, {
      blockedAccounts: [...new Map([
        ...preparation.filter((row) => row.status === 'blocked'),
        ...(result.blockedAccounts ?? []),
      ].map((row) => [Number(row.accountId), row])).values()],
      completedAccountIds: result.completedAccountIds.filter((id) => !heldAccountIds.has(id)),
    })
    const enrollmentRecovery = []
    if (collectPayments) {
      const { completeEnrollmentAutoBilling, recordEnrollmentAutoBillingAttention } = await import('../billing/enrollmentAutoBilling.js')
      const candidates = await pool.query(`SELECT DISTINCT account.id, account.payer_member_id, account.collection_day, facility.timezone
        FROM family_billing_account account
        JOIN family ON family.id=account.family_id
        JOIN facility ON facility.id=family.facility_id
        JOIN billing_charge charge ON charge.family_billing_account_id=account.id
        WHERE account.is_active=TRUE AND account.household_monthly_billing_enabled=TRUE
          AND COALESCE(charge.service_period_start,charge.created_at::date) <= ($1::timestamptz AT TIME ZONE facility.timezone)::date
          AND charge.source_type IN ('scheduling_signup','additional_fee') AND charge.amount_cents>0
          AND charge.collection_status NOT IN ('paid','failed','processing')
          AND charge.stripe_checkout_session_id IS NULL`, [asOf])
      for (const candidate of candidates.rows) {
        stopping.signal.throwIfAborted()
        if (result.blockedAccountIds?.includes(Number(candidate.id))) continue
        if (preparation.some(row=>Number(row.accountId)===Number(candidate.id) && row.status==='blocked'
            && row.billingMonth !== nextBillingMonth(facilityDate(asOf,candidate.timezone).slice(0,7)+'-01'))) continue
        if (!householdCollectionWindow(facilityDate(asOf, candidate.timezone), candidate.collection_day)) continue
        await progress.record({ accountId: Number(candidate.id), phase: 'enrollment_recovery', status: 'running' })
        let recoveryResult
        try {
          const outcome = await completeEnrollmentAutoBilling(pool, { accountId: Number(candidate.id), scheduledRecovery: true, now: asOf })
          if (!['complete','feature_disabled','outside_automatic_collection_window'].includes(outcome.status)) {
            const error = new Error(outcome.status)
            error.code = outcome.status
            throw error
          }
          recoveryResult = { status: 'completed', result: outcome }
        } catch (error) {
          const entry = { accountId: Number(candidate.id), code: error.code, message: error.message }
          enrollmentRecovery.push(entry)
          if (!isRecurringBillingReviewHold(entry.code)) process.exitCode = 1
          await recordEnrollmentAutoBillingAttention(pool, { memberId: candidate.payer_member_id,
            signupIds: [], reason: error.message })
          recoveryResult = { status: 'blocked', result: entry }
        }
        await progress.record({ accountId: Number(candidate.id), phase: 'enrollment_recovery', ...recoveryResult })
      }
    }
    const review = await reviewBillingTurnover(pool)
    await recordBillingTurnoverReview(pool, review)
    const gaps=(await enrollmentCoverage(pool)).filter(row=>row.issue)
    for (const gap of gaps) {
      await pool.query(`INSERT INTO stripe_billing_alert(stripe_event_id,family_billing_account_id,alert_type,severity,message,details)
        VALUES($1,$2,'enrollment_billing_gap','warning',$3,$4::jsonb)
        ON CONFLICT(stripe_event_id) DO UPDATE SET message=excluded.message,details=excluded.details,
          family_billing_account_id=excluded.family_billing_account_id,resolved_at=NULL,action_status='open'`,
        [`enrollment-billing-gap:${gap.signupId}`,gap.accountId,gap.issue,JSON.stringify(gap)])
    }
    await pool.query(`UPDATE stripe_billing_alert SET resolved_at=now(),action_status='resolved'
      WHERE alert_type='enrollment_billing_gap' AND resolved_at IS NULL AND NOT(stripe_event_id=ANY($1::text[]))`,
      [gaps.map(g=>`enrollment-billing-gap:${g.signupId}`)])
    const outcome = recurringBillingOutcome({ preparation, enrollmentRecovery, result, review, operationalFailure: Boolean(process.exitCode) })
    if (outcome.exitCode) process.exitCode = outcome.exitCode
    const status = await progress.finish(outcome.status, outcome)
    finished = true
    if (status === 'failed') process.exitCode = 1
    console.log(JSON.stringify({ event: 'recurring_billing_outcome', ...outcome, status, runId: progress.runId }))
    console.log(
      `[billing:recurring] processed ${result.subscriptionsProcessed} subscription(s), ` +
        `posted ${result.chargesPosted} charge(s) across ${result.periodsAdvanced} period(s), ` +
        `and created ${result.householdInvoicesCreated ?? 0} household invoice(s).`,
    )
    try {
      const expired = await expirePassCredits(pool)
      if (expired.expiredPasses > 0) {
        console.log(
          `[billing:recurring] expired ${expired.expiredPasses} pass(es), ${expired.expiredCredits} credit(s).`,
        )
      }
    } catch (expErr) {
      console.warn('[billing:recurring] pass expiry sweep failed:', expErr?.message || expErr)
    }
    if (Number(result.accountsBlocked) > 0) {
      console.error(
        `[billing:recurring] ${result.accountsBlocked} account(s) were quarantined: ` +
          `${(result.blockedAccounts ?? [])
            .map((entry) => `${entry.accountId} (${entry.code})`)
            .join(', ') || (result.blockedAccountIds ?? []).join(', ') || 'unknown'}.`,
      )
    }
  } catch (err) {
    console.error('[billing:recurring] failed:', err?.message || err)
    process.exitCode = 1
    if (progress && !finished) {
      await progress.finish(stopping.signal.aborted ? 'interrupted' : 'failed', {}, err)
        .catch(error => console.error('[billing:recurring] could not finalize durable progress:', error.message))
    }
  } finally {
    process.removeListener('SIGTERM', stop)
    process.removeListener('SIGINT', stop)
    await pool.end()
  }
}

main()
