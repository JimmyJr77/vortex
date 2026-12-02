import { enrollmentCoverage } from './enrollmentCoverage.js'
import { accountingLedgerCte } from './accountingReport.js'
import { settledRefundPredicate } from './billingLedgerSql.js'
import { ACCOUNTING_BALANCES_CTE } from './accountingBalances.js'

/** Apply household payments before assigning the remaining amounts to service months. */
export async function monthlyAccounting(db, { date, facilityId = null, accountId = null }) {
  const sql = `${accountingLedgerCte({ allFacilities: true })}${ACCOUNTING_BALANCES_CTE}
    SELECT a.id AS account_id, a.family_name, a.facility_id, a.timezone, bal.balance_cents,
      GREATEST(0,COALESCE((SELECT SUM(p.amount_cents) FROM scoped_payments p WHERE p.family_billing_account_id=a.id
        AND NOT p.historical_only AND p.external_status IN ('settled','succeeded') AND to_char(p.paid_at AT TIME ZONE a.timezone,'YYYY-MM')<$1),0)
        -COALESCE((SELECT SUM(c.amount_cents) FROM charges c WHERE c.family_billing_account_id=a.id AND NOT c.historical_only
          AND to_char(COALESCE(c.service_period_start,(c.created_at AT TIME ZONE a.timezone)::date),'YYYY-MM')<$1),0)
        -COALESCE((SELECT SUM(r.amount_cents) FROM scoped_refunds r WHERE r.family_billing_account_id=a.id AND NOT r.historical_only
          AND ${settledRefundPredicate('r')} AND to_char(r.created_at AT TIME ZONE a.timezone,'YYYY-MM')<$1),0)) AS opening_credit,
      COALESCE(SUM(l.remaining_cents) FILTER (WHERE substring(coalesce(l.service_period_start,l.billed_date),1,7)<$1),0) AS arrears,
      COALESCE(SUM(l.remaining_cents) FILTER (WHERE substring(coalesce(l.service_period_start,l.billed_date),1,7)=$1),0) AS current_due,
      COALESCE(SUM(l.remaining_cents) FILTER (WHERE substring(coalesce(l.service_period_start,l.billed_date),1,7)>$1),0) AS future,
      COALESCE(jsonb_agg(jsonb_build_object('id',l.id,'description',l.description,'serviceDate',COALESCE(l.service_period_start,l.billed_date),
        'billed',l.original_cents,'adjustment',l.adjustment_cents,'paid',l.paid_cents,'paymentDate',l.last_paid_date,
        'appliedCredit',l.credit_applied_cents,'householdFunds',l.account_funds_cents,'remaining',l.remaining_cents)
        ORDER BY l.id) FILTER (WHERE substring(coalesce(l.service_period_start,l.billed_date),1,7)=$1),'[]') AS lines
    FROM scoped_accounts a JOIN account_balances bal ON bal.id=a.id
    JOIN family_billing_account account ON account.id=a.id AND account.is_active
    LEFT JOIN report_lines l ON l.account_id=a.id AND l.source='vortex' AND l.status NOT IN ('historical','voided')
    WHERE ($2::bigint IS NULL OR a.facility_id=$2) AND ($3::bigint IS NULL OR a.id=$3)
    GROUP BY a.id,a.family_name,a.facility_id,a.timezone,bal.balance_cents
    ORDER BY a.family_name,a.id`
  const coverage = await enrollmentCoverage(db, { date, facilityId, accountId })
  return (await db.query(sql, [date.slice(0, 7), facilityId, accountId])).rows.map((row) => ({
    enrolled: coverage.some((e) => e.accountId === Number(row.account_id)),
    setupIssue: coverage.find((e) => e.accountId === Number(row.account_id) && e.issue)?.issue,
    openingCredit: Number(row.opening_credit),
    accountId: Number(row.account_id),
    name: row.family_name,
    arrears: Number(row.arrears),
    currentDue: Number(row.current_due),
    future: Number(row.future),
    credit: Math.max(0, -Number(row.balance_cents)),
    lines: row.lines,
  }))
}
