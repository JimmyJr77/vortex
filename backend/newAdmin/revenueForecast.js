import { resolveFamilyEnrollmentPricing } from '../billing/familyEnrollmentPricing.js'
import { loadSchedulingCalendarRows } from '../scheduling/calendarQuery.js'
import { expandCalendarRange } from '../scheduling/calendarExpansion.js'
import { currentHouseholdLinkSql } from './householdStatus.js'
import { revenueDimensions } from './billingDashboardMetrics.js'

export function nextRevenueMonth(today) {
  return new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 1)).toISOString().slice(0, 7)
}

// Monthly tuition is reduced by the proportion of scheduled sessions that will
// not be delivered. This is a service-revenue estimate, not a cash collection
// promise or a change to the actual billing policy.
export function buildNextMonthForecast({ key, enrollments = [], pricingLines = [], calendarRows = [] }) {
  const startDate = `${key}-01`
  const endDate = new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)), 0)).toISOString().slice(0, 10)
  const events = expandCalendarRange({ startDate, endDate, rows: calendarRows }).events
  const byGroup = new Map()
  for (const event of events) {
    const list = byGroup.get(event.slotGroupId) ?? []
    list.push(event)
    byGroup.set(event.slotGroupId, list)
  }
  const bySignup = new Map(enrollments.map(row => [Number(row.id), row]))
  const result = { key, expectedCents: 0, monthlyTuitionCents: 0, excludedCents: 0,
    enrollmentCount: 0, unscheduledEnrollmentCount: 0, breakdowns: { class: {}, gender: {}, age: {} } }
  const seen = new Set()
  for (const line of pricingLines) {
    const signup = bySignup.get(Number(line.signupId))
    if (!signup || seen.has(Number(signup.id))) continue
    seen.add(Number(signup.id))
    const net = Math.max(0, Math.round(Number(line.netCents) || 0))
    const scheduled = (byGroup.get(Number(signup.slot_group_id)) ?? [])
      .filter(event => signup.time_slot_id == null || event.timeSlotId === Number(signup.time_slot_id))
    const bounds = [signup.cancel_effective_date, signup.pause_effective_date].filter(Boolean).sort()
    const eligible = scheduled.filter(event => !event.isCancelled && event.slotActive && event.slotGroupActive && event.classActive
      && (!signup.enrollment_start_date || event.date >= signup.enrollment_start_date)
      && (!bounds[0] || event.date < bounds[0]))
    const rows = calendarRows.filter(row => Number(row.slot_group_id) === Number(signup.slot_group_id)
      && (signup.time_slot_id == null || Number(row.id) === Number(signup.time_slot_id)))
    const unknownSchedule = !rows.length || rows.every(row => row.dates_tbd || row.sg_dates_tbd)
    const excluded = (bounds[0] && bounds[0] <= startDate) || signup.enrollment_start_date > endDate
    const inactive = rows.length > 0 && rows.every(row => !row.is_active || !row.sg_is_active || row.class_is_active === false)
    const ratio = excluded || inactive ? 0 : unknownSchedule ? 1 : scheduled.length ? eligible.length / scheduled.length : 0
    const cents = Math.round(net * ratio)
    result.monthlyTuitionCents += net
    result.expectedCents += cents
    result.enrollmentCount++
    if (unknownSchedule && !excluded && !inactive) result.unscheduledEnrollmentCount++
    for (const [group, label] of Object.entries(revenueDimensions(signup, startDate))) {
      result.breakdowns[group][label] = (result.breakdowns[group][label] ?? 0) + cents
    }
  }
  result.excludedCents = result.monthlyTuitionCents - result.expectedCents
  return result
}

export async function loadNextMonthForecast(db, facilityId, today, {
  pricingResolver = resolveFamilyEnrollmentPricing, calendarLoader = loadSchedulingCalendarRows,
} = {}) {
  const key = nextRevenueMonth(today)
  const { rows: enrollments } = await db.query(`/* new-admin:revenue-forecast */
    SELECT signup.id, signup.slot_group_id, signup.time_slot_id,
      signup.enrollment_start_date::text, signup.cancel_effective_date::text, signup.pause_effective_date::text,
      family.id AS family_id, member.gender, member.date_of_birth::text,
      COALESCE(class.display_name, class.name, form.title) AS class_name
    FROM scheduling_signup signup
    JOIN member ON member.id=signup.member_id AND member.facility_id=$1
    JOIN family ON family.facility_id=$1 AND ${currentHouseholdLinkSql('member', 'family.id')}
    JOIN scheduling_form form ON form.id=signup.form_id AND form.deleted_at IS NULL
    JOIN scheduling_slot_group slot_group ON slot_group.id=signup.slot_group_id AND slot_group.is_active IS TRUE
    JOIN program class ON class.id=form.program_id AND class.facility_id=$1
      AND class.archived IS NOT TRUE AND class.is_active IS TRUE
    WHERE signup.status='confirmed' AND signup.orphaned_at IS NULL AND signup.archived_at IS NULL`, [facilityId])
  if (!enrollments.length) return buildNextMonthForecast({ key })
  // Cache shared catalog/discount reads for this snapshot only. Return copies
  // because the canonical pricing helpers may annotate their query results.
  const reads = new Map()
  const pricingDb = { query: async (sql, params = []) => {
    const cacheKey = JSON.stringify([sql, params])
    if (!reads.has(cacheKey)) reads.set(cacheKey, db.query(sql, params))
    const result = await reads.get(cacheKey)
    return { ...result, rows: structuredClone(result.rows) }
  } }
  const calendarRows = await calendarLoader(pricingDb, { facilityId,
    slotGroupIds: [...new Set(enrollments.map(row => Number(row.slot_group_id)).filter(Boolean))] })
  const pricingLines = []
  for (const familyId of new Set(enrollments.map(row => Number(row.family_id)))) {
    const pricing = await pricingResolver(pricingDb, { familyId, periodKey: key, strictPricing: true })
    pricingLines.push(...pricing.lines)
  }
  return buildNextMonthForecast({ key, enrollments, pricingLines, calendarRows })
}
