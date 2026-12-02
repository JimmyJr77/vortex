import { classifyEnrollmentBillingPeriod } from './familyEnrollmentPricing.js'
import { facilityDate } from './canonicalBillingMigrationState.js'

/** Start from the enrollment so an absent account or subscription stays visible. */
export async function enrollmentCoverage(db, { date = null, facilityId = null, accountId = null } = {}) {
  const { rows } = await db.query(
    `SELECT s.id AS signup_id,s.status AS signup_status,s.enrollment_start_date,s.created_at AS signup_created_at,
    s.pricing_breakdown,s.pause_effective_date,s.cancel_effective_date,m.id AS member_id,m.facility_id,s.form_id,
    f.start_date AS form_start_date,f.end_date AS form_end_date,g.active_start AS group_active_start,
    g.active_end AS group_active_end,o.start_date AS offering_start_date,o.end_date AS offering_end_date,facility.timezone,
    a.id AS account_id,b.id AS subscription_id,b.next_bill_date,b.end_date, b.status AS subscription_status
    FROM scheduling_signup s JOIN member m ON m.id=s.member_id JOIN scheduling_form f ON f.id=s.form_id
    JOIN facility ON facility.id=m.facility_id
    LEFT JOIN scheduling_slot_group g ON g.id=s.slot_group_id LEFT JOIN scheduling_offering o ON o.id=g.offering_id
    LEFT JOIN LATERAL (SELECT DISTINCT fm.family_id FROM family_member fm WHERE fm.member_id=m.id AND fm.is_active
      UNION SELECT m.family_id WHERE NOT EXISTS(SELECT 1 FROM family_member history WHERE history.member_id=m.id)) household ON TRUE
    LEFT JOIN family_billing_account a ON a.family_id=household.family_id AND a.is_active
    LEFT JOIN billing_subscription b ON b.family_billing_account_id=a.id AND b.source_type='scheduling_signup'
      AND b.source_id=s.id::text AND b.status IN ('active','paused')
    WHERE s.status='confirmed' AND s.orphaned_at IS NULL AND s.archived_at IS NULL AND f.deleted_at IS NULL
      AND ($1::bigint IS NULL OR m.facility_id=$1) AND ($2::bigint IS NULL OR a.id=$2)`,
    [facilityId, accountId],
  )
  return rows.flatMap((row) => {
    const month = (date ?? facilityDate(new Date(), row.timezone)).slice(0, 7)
    const eligibility = classifyEnrollmentBillingPeriod(row, month)
    if (!eligibility.billable || row.subscription_status === 'paused') return []
    const issue = !row.account_id
      ? 'Missing household billing account'
      : !row.subscription_id
        ? 'Missing monthly subscription'
        : !row.next_bill_date && !eligibility.allowsNoNextBill
          ? 'Missing class renewal date'
          : null
    return [
      {
        signupId: Number(row.signup_id),
        facilityId: Number(row.facility_id),
        accountId: row.account_id ? Number(row.account_id) : null,
        month,
        issue,
      },
    ]
  })
}
