export const DEFAULT_COLLECTION_DAY = 1

export function validCollectionDay(day) {
  return Number.isInteger(day) && day >= 1 && day <= 31
}

// Days 29–31 fall on the last day of a shorter month. Dates are facility-local
// calendar dates, so no timezone conversion belongs in the month arithmetic.
export function householdCollectionDate(month, collectionDay = DEFAULT_COLLECTION_DAY) {
  const [year, monthNumber] = month.split('-').map(Number)
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  return `${month.slice(0, 7)}-${String(Math.min(collectionDay, lastDay)).padStart(2, '0')}`
}

export function householdCollectionWindow(date, collectionDay = DEFAULT_COLLECTION_DAY) {
  if (date === householdCollectionDate(date, collectionDay)) return 'primary'
  if (collectionDay === DEFAULT_COLLECTION_DAY && date.endsWith('-04')) return 'default_retry'
  return null
}

// Only first monthly invoice attempts can catch up. Enrollment recovery and
// retries retain their own narrower windows.
export function monthlyInvoiceCollectionWindow(date, collectionDay = DEFAULT_COLLECTION_DAY) {
  const window = householdCollectionWindow(date, collectionDay)
  if (window) return window
  return date > householdCollectionDate(date, collectionDay) ? 'missed_initial' : null
}

export async function missedFirstCollection(db, accountId, date, collectionDay, timezone) {
  const due = householdCollectionDate(date, collectionDay)
  const result = await db.query(
    `/* missed-first-collection */ SELECT 1 FROM family_billing_account a
     WHERE a.id=$1 AND (a.created_at AT TIME ZONE $4)::date <= $2::date
       AND NOT EXISTS (SELECT 1 FROM billing_recurring_account_progress p
         JOIN billing_recurring_run run ON run.id=p.run_id
         WHERE p.family_billing_account_id=a.id AND run.collect_payments AND p.phase='collection'
           AND (run.as_of AT TIME ZONE $4)::date=$2::date AND p.status IN ('completed','blocked','skipped'))
       AND NOT EXISTS (SELECT 1 FROM billing_monthly_invoice i
         WHERE i.family_billing_account_id=a.id AND i.billing_month=$3::date)
       AND NOT EXISTS (SELECT 1 FROM billing_payment_attempt attempt
         WHERE attempt.family_billing_account_id=a.id AND (
           attempt.status IN ('reserved','pending','processing','reconciliation_required') OR
           ((attempt.created_at AT TIME ZONE $4)::date >= $3::date AND attempt.status IN ('succeeded','failed'))))
       AND NOT EXISTS (SELECT 1 FROM billing_payment p WHERE p.family_billing_account_id=a.id
         AND p.external_status IN ('settled','succeeded','pending','processing','reconciliation_required')
         AND ((p.paid_at AT TIME ZONE $4)::date >= $3::date OR EXISTS (
           SELECT 1 FROM billing_payment_application app JOIN billing_charge c ON c.id=app.billing_charge_id
           WHERE app.billing_payment_id=p.id AND c.service_period_start >= $3::date
             AND c.service_period_start < $3::date + INTERVAL '1 month')))`,
    [accountId,due,date.slice(0,7)+'-01',timezone])
  return result.rows.length > 0
}
