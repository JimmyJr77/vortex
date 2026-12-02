import { ensureRecurringEnrollmentMappings } from './recurringEnrollmentMappings.js'
import { facilityDate, nextBillingMonth } from './canonicalBillingMigrationState.js'
import { withBillingAccountCollectionLock } from './billingAccountCollectionLock.js'
import { reconcileCanonicalRecurringChargesForMonth, reconcileUpcomingProvisionalChargesForAccount } from './canonicalRecurringChargePosting.js'

/** Prepare upcoming ledgers independently of historical collection checks.
 * Manual-collection households still need a bill. Legacy remote subscriptions
 * remain excluded so this cannot introduce a second collector/ledger owner. */
export async function prepareUpcomingBilling(db, { now = new Date(), onProgress = async () => {}, signal } = {}) {
  const accounts = await db.query(`SELECT account.id,facility.timezone FROM family_billing_account account
    JOIN family ON family.id=account.family_id JOIN facility ON facility.id=family.facility_id
    WHERE account.is_active=TRUE AND NOT EXISTS (
      SELECT 1 FROM billing_subscription subscription
      WHERE subscription.family_billing_account_id=account.id
        AND subscription.status='active' AND subscription.stripe_subscription_id IS NOT NULL
    ) AND NOT EXISTS (
      SELECT 1 FROM billing_account_migration migration
      WHERE migration.family_billing_account_id=account.id
        AND migration.state NOT IN ('verified','rolled_back','failed_rolled_back','superseded')
        AND NOT EXISTS (SELECT 1 FROM billing_account_migration verified
          WHERE verified.family_billing_account_id=account.id AND verified.state='verified')
    ) ORDER BY account.id`)
  const results = []
  for (const account of accounts.rows) {
    signal?.throwIfAborted()
    await onProgress({ accountId: Number(account.id), phase: 'preparation', status: 'running' })
    let result
    let preparingMonth
    try {
      result = {accountId:Number(account.id),...await withBillingAccountCollectionLock(db,account.id,
        async (client) => {
          const today=facilityDate(now,account.timezone)
          const currentMonth=`${today.slice(0,7)}-01`
          preparingMonth=currentMonth
          await ensureRecurringEnrollmentMappings(client,{accountId:account.id,billingMonth:currentMonth})
          const missingDate=await client.query(`SELECT s.id FROM billing_subscription s
            JOIN scheduling_signup e ON e.id::text=s.source_id AND e.status='confirmed'
            WHERE s.family_billing_account_id=$1 AND s.source_type='scheduling_signup'
              AND s.status='active' AND s.auto_renewal AND s.next_bill_date IS NULL
              AND e.cancel_effective_date IS NULL AND e.pause_effective_date IS NULL AND s.end_date IS NULL
              AND EXISTS (SELECT 1 FROM billing_charge c WHERE c.subscription_id=s.id
                AND c.service_period_start=$2::date AND c.billing_interval='month') LIMIT 1`,[account.id,currentMonth])
          if (missingDate.rowCount) await reconcileCanonicalRecurringChargesForMonth(client,{
            accountId:account.id,billingMonth:currentMonth,facilityTimeZone:account.timezone,now,apply:true,recurringRun:true})
          preparingMonth=nextBillingMonth(currentMonth)
          await ensureRecurringEnrollmentMappings(client,{accountId:account.id,billingMonth:preparingMonth})
          return reconcileUpcomingProvisionalChargesForAccount(client,{accountId:account.id,now})
        })}
    } catch (error) {
      result = {accountId:Number(account.id),status:'blocked',billingMonth:preparingMonth,code:error.code,message:error.message}
    }
    await onProgress({ accountId: Number(account.id), phase: 'preparation',
      status: result.status === 'blocked' ? 'blocked' : 'completed', result })
    results.push(result)
  }
  return results
}
