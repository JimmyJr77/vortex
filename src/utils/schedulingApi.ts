import { adminApiRequest, getApiUrl } from './api'
import { getBusinessAcquisition } from './businessAcquisition'
import { dateInputValue } from './dateUtils'
import { ENROLL_PATH, type EnrollSiteKey } from '../config/enrollSites'
import {
  adaptFormEnrollSitesBody,
  getSchedulingEnrollApiCapabilities,
} from './schedulingEnrollApi'
import { randomUUID } from './uuid'
import type { VortexEmailSignature } from './emailSignature'

export type { EnrollSiteKey }

const checkoutRequestKeys = new Map<string, string>()

function stableCheckoutValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableCheckoutValue)
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .filter((key) => record[key] !== undefined)
        .map((key) => [key, stableCheckoutValue(record[key])]),
    )
  }
  return value
}

function checkoutPayloadFingerprint(value: unknown): string {
  const serialized = JSON.stringify(stableCheckoutValue(value))
  let left = 0x811c9dc5
  let right = 0x9e3779b9
  for (let index = 0; index < serialized.length; index += 1) {
    const code = serialized.charCodeAt(index)
    left = Math.imul(left ^ code, 0x01000193)
    right = Math.imul(right ^ code, 0x85ebca6b)
  }
  return `${(left >>> 0).toString(16).padStart(8, '0')}${(right >>> 0).toString(16).padStart(8, '0')}`
}

/** Keep one request key for repeated clicks/retries of the same in-page checkout intent. */
function checkoutRequestKey(kind: string, payload: unknown): string {
  const identity = `${kind}:${checkoutPayloadFingerprint(payload)}`
  const existing = checkoutRequestKeys.get(identity)
  if (existing) return existing
  const storageKey = `vortex:checkout-idempotency:${identity}`
  try {
    const stored = globalThis.sessionStorage?.getItem(storageKey)
    if (stored) {
      checkoutRequestKeys.set(identity, stored)
      return stored
    }
  } catch {
    // Storage can be disabled; the in-memory guard still covers repeat clicks.
  }
  const created = randomUUID()
  checkoutRequestKeys.set(identity, created)
  try {
    globalThis.sessionStorage?.setItem(storageKey, created)
  } catch {
    // See above; checkout correctness still rests on the server-side binding.
  }
  if (checkoutRequestKeys.size > 100) {
    checkoutRequestKeys.delete(checkoutRequestKeys.keys().next().value as string)
  }
  return created
}

function normalizeSchedulingDate(value: string | null | undefined): string | null {
  const iso = dateInputValue(value)
  return iso || null
}

export interface SchedulingTimeSlot {
  id: number
  slotGroupId?: number | null
  formId: number
  scheduleMode: 'day' | 'date'
  weekLetter: string | null
  dayOfWeek: number | null
  dayName: string | null
  specificDate: string | null
  startTime: string
  endTime: string
  maxParticipants: number
  signupCount: number
  waitlistCount?: number
  spotsRemaining: number
  isFull: boolean
  hasWaitlist?: boolean
  activeStart: string | null
  activeEnd: string | null
  datesTbd: boolean
  inheritsFormDates?: boolean
  inheritsOfferingDates?: boolean
  isActive: boolean
  displayLabel?: string
}

export interface DailyRosterAthlete {
  signupId: number
  source: 'scheduling' | 'drop_in'
  memberId: number | null
  firstName: string
  lastName: string
  name: string
  age: number | null
  payerName: string | null
  email: string
  phone: string
  status: string
  enrollmentType: 'monthly' | 'temporary_block' | 'one_time' | 'drop_in'
  billingType: 'recurring' | 'one_time'
  amountCents: number
  benefitType: string | null
}

export interface DailyRosterClass {
  eventId: string
  formId: number
  slotGroupId: number
  timeSlotId: number
  programName: string | null
  className: string
  offeringLabel: string | null
  startTime: string | null
  endTime: string | null
  timeLabel: string
  athletes: DailyRosterAthlete[]
  athleteCount: number
}

export interface DailyRoster {
  date: string
  dateLabel: string
  timeZone: string
  classes: DailyRosterClass[]
  classCount: number
  athleteCount: number
}

export interface SchedulingSlotGroup {
  id: number
  formId: number
  offeringId?: number | null
  scheduleMode: 'day' | 'date'
  maxParticipants: number
  signupCount: number
  waitlistCount?: number
  spotsRemaining: number
  isFull: boolean
  hasWaitlist?: boolean
  activeStart: string | null
  activeEnd: string | null
  datesTbd: boolean
  inheritsFormDates?: boolean
  inheritsOfferingDates?: boolean
  isActive: boolean
  displayLabel?: string
  occurrences: SchedulingTimeSlot[]
}

export interface SchedulePreviewWeek {
  weekLetter: string
  days: { dayName: string; times: { startTime: string; endTime: string }[] }[]
}

export interface SchedulePreview {
  weeks: SchedulePreviewWeek[]
  specificDates: { date: string; times: { startTime: string; endTime: string }[] }[]
}

export interface SchedulingMonthlyPricing {
  totalSlots: number
  freeSlotsRemaining: number
  costPerSlotMonthly: number
  nonDiscountedMonthly: number
  discountMonthly: number
  discountedMonthly: number
  hasFreeSlots: boolean
  hasPricing: boolean
  hoursPerSlotMonthly?: number | null
  costUnit?: CostUnit | null
}

export interface SignupOrderPreviewClass {
  id?: number
  formId: number
  formTitle: string
  slotLabel: string
  slotKey?: string
  slotGroupId?: number
  timeSlotId?: number | null
  offeringId?: number | null
  status?: string
  memberId?: number | null
  memberName?: string | null
  sportName?: string | null
  programName?: string | null
  className?: string
  offeringDates?: string | null
  scheduleDays?: string | null
  scheduleTimes?: string | null
  displayLine?: string
  incrementalMonthly?: number
  monthlyPrice?: number
  passCreditCents?: number
  passItems?: FreePassLineItem[]
  hoursPerMonth?: number | null
  isNew: boolean
  multiClassPassApplied?: boolean
  classesRemainingAfterEnrollment?: number
  lineType?: 'slot' | 'multi_class_pass'
  selectedPricingOptionKey?: string | null
  programsId?: number | null
  billingType?: 'recurring' | 'one_time'
}

export interface MultiClassPassPurchasePreview {
  lineType: 'multi_class_pass'
  programsId: number
  packageId: string
  label: string
  classCount: number
  priceCents: number
  priceDollars: number
}

export interface SignupOrderPreviewFormSummary {
  formId: number
  formTitle: string
  existingSlotCount: number
  newSlotCount: number
  totalSlotCount: number
  pricingBefore: SchedulingMonthlyPricing | null
  pricingAfter: SchedulingMonthlyPricing | null
  incrementalMonthly: number
  discountMonthly: number
  usesWeeklyTierPricing?: boolean
  weeklyTierTotalMonthly?: number | null
  weeklyTierLabel?: string | null
  weeklyTierBeforeLabel?: string | null
}

export interface OrderDiscountAppliedLine {
  ruleId: number
  name: string
  type: string
  amountCents: number
  kind: 'discount' | 'free'
  /** Tier requirements the account satisfied, e.g. "3 Classes and $600". */
  qualifiedLabel?: string | null
  /** What unlocks the next tier, e.g. "$150 more will unlock a 30% discount." */
  nextTierHint?: string | null
}

export interface OrderDiscountLine {
  key: string
  baseCents: number
  discountCents: number
  finalCents: number
  applied: OrderDiscountAppliedLine[]
}

export interface OrderDiscountSummary {
  ruleId: number
  name: string
  type: string
  amountCents: number
  qualifiedLabel?: string | null
  nextTierHint?: string | null
}

export interface OrderDiscountBreakdown {
  enabled: boolean
  lines: OrderDiscountLine[]
  orderDiscounts: OrderDiscountSummary[]
  freeGrants: Array<{ ruleId: number; lineKey: string; unit: string; quantity: number; amountCents: number; lifetimeOwnerWaiver?: boolean }>
  subtotalCents: number
  totalDiscountCents: number
  totalCents: number
}

export type AdditionalFeeApplyBasis =
  | 'per_order'
  | 'per_slot'
  | 'per_class'
  | 'per_offering'
  | 'per_month'
  | 'per_year'

export type AdditionalFeeTriggerType = 'each_enrollment' | 'new_member' | 'once_per_year'

export interface AdditionalFee {
  id: number
  facilityId: number | null
  name: string
  description: string | null
  amountCents: number
  applyBasis: AdditionalFeeApplyBasis
  applyInterval: number
  triggerType: AdditionalFeeTriggerType
  scopeLevel: DiscountScopeLevel
  scopeRefId: number | null
  active: boolean
  startsAt: string | null
  endsAt: string | null
  priority: number
  config: Record<string, unknown>
}

export type AdditionalFeeInput = Omit<AdditionalFee, 'id' | 'facilityId'>

export interface AdditionalFeeLineItem {
  feeId: number
  name: string
  applyBasis: AdditionalFeeApplyBasis
  applyInterval: number
  triggerType: AdditionalFeeTriggerType
  quantity: number
  amountCents: number
  /** Price before a membership discount code is applied. */
  grossAmountCents?: number
  /** One-time discount applied by an annual-membership promo code. */
  discountCents?: number
  promoCode?: string | null
  recurring: boolean
  scopeLevel: DiscountScopeLevel
}

export interface AdditionalFeesBreakdown {
  enabled: boolean
  items: AdditionalFeeLineItem[]
  totalOneTimeCents: number
  totalMonthlyCents: number
  totalCents: number
}

export interface FirstMonthProrationItem {
  slotKey: string
  formId: number
  formTitle?: string
  displayLine?: string | null
  remainingClasses: number | null
  classesPerMonth: number
  ratio: number
  monthlyNetCents: number
  proratedCents: number
  prepaidFirstMonthCents?: number
  classStartsFutureMonth: boolean
  firstBillDate: string
  firstServicePeriodStart?: string
  firstServicePeriodEnd?: string
}

export interface FirstMonthProrationBreakdown {
  enabled: boolean
  periodStart: string | null
  periodEnd: string | null
  classesPerMonth: number
  items: FirstMonthProrationItem[]
  totalCents: number
  totalProratedCents?: number
  totalPrepaidCents?: number
}

export interface CarriedForwardLineItem {
  key: string
  kind: string
  label: string
  detail?: string | null
  amountCents: number
  applyOnMonth?: string | null
}

export interface CarriedForwardBreakdown {
  enabled: boolean
  items: CarriedForwardLineItem[]
  creditsCents: number
  debitsCents: number
  totalCents: number
}

export interface SignupOrderPreview {
  memberId: number | null
  familyId?: number | null
  existingClasses: SignupOrderPreviewClass[]
  newSignups: SignupOrderPreviewClass[]
  passPurchases?: MultiClassPassPurchasePreview[]
  passPurchaseTotalCents?: number
  passBalancesByProgram?: Record<string, number>
  passRedemptionPreview?: Array<{
    programsId: number
    slotKey: string
    classesRemainingAfter: number
  }>
  formSummaries: SignupOrderPreviewFormSummary[]
  existingMonthlyTotal: number
  newSignupMonthlyTotal: number
  estimatedMonthlyTotal: number
  totalDiscountMonthly: number
  freePasses?: FreePassBreakdown
  discounts?: OrderDiscountBreakdown
  firstMonth?: FirstMonthProrationBreakdown
  oneTimeTuition?: {
    items: Array<{ slotKey: string; formTitle: string; displayLine?: string; amountCents: number }>
    totalCents: number
  }
  additionalFees?: AdditionalFeesBreakdown
  additionalFeesMonthly?: number
  additionalFeesOneTime?: number
  carriedForward?: CarriedForwardBreakdown
  hasPricing: boolean
  disclaimer: string
}

export type FreePassBenefitUnit =
  | 'slot'
  | 'offering'
  | 'day'
  | 'week'
  | 'month'
  | 'hour'
  | 'specific_date'
export type FreePassApplicationMethod = 'waive_enrollment' | 'monthly_prorate'
export type FreePassScopeLevel = 'global' | 'sport' | 'program' | 'class' | 'offering'

export interface FreePassTemplate {
  id: number
  facilityId: number | null
  name: string
  description: string | null
  active: boolean
  startsAt: string | null
  endsAt: string | null
  benefitUnit: FreePassBenefitUnit
  benefitQuantity: number
  applicationMethod: FreePassApplicationMethod
  scopeLevel: FreePassScopeLevel
  scopeRefId: number | null
  dayOfWeek: number | null
  offeringIds: number[]
  sportIds: number[]
  eligibility: Record<string, unknown>
  issuance: Record<string, unknown>
  debitsFreeClassAllowance: boolean
  stackable: boolean
  exclusivityGroup: string | null
  maxRedemptions: number | null
  maxRedemptionsPerMember: number | null
  redeemedCount: number
  config: Record<string, unknown>
}

export type FreePassTemplateInput = Omit<
  FreePassTemplate,
  'id' | 'facilityId' | 'redeemedCount'
>

export interface FreePassAttachment {
  id?: number
  scopeLevel: 'program' | 'class'
  scopeRefId: number
  passTemplateId: number
  autoApply: boolean
  sortOrder: number
}

export type BenefitScopeLevel = 'program' | 'class'

export interface PricingBenefitSelection {
  id?: number
  scopeLevel: BenefitScopeLevel
  scopeRefId: number
  benefitType: 'discount_rule' | 'free_pass'
  benefitId: number
  autoApply: boolean
  allowMemberCode: boolean
  sortOrder: number
}

export interface PricingBenefitSelectionInput {
  benefitType: 'discount_rule' | 'free_pass'
  benefitId: number
  autoApply: boolean
  allowMemberCode: boolean
  sortOrder?: number
}

export interface MemberFreePassGrant {
  id: number
  memberId: number
  passTemplateId: number
  quantityGranted: number
  quantityRemaining: number
  issuedAt: string
  expiresAt: string | null
  issuedBy: 'promo' | 'admin' | 'auto'
  sourceRef: string | null
  templateName: string | null
}

export interface FreePassLineItem {
  lineKey: string
  templateId: number
  templateName: string
  creditCents: number
  benefitUnit: FreePassBenefitUnit
  prorated?: boolean
}

export interface FreePassBreakdown {
  enabled: boolean
  items: FreePassLineItem[]
  totalCreditCents: number
  redemptions: Array<Record<string, unknown>>
}

export const FREE_PASS_BENEFIT_LABELS: Record<FreePassBenefitUnit, string> = {
  slot: 'Slot (full enrollment)',
  offering: 'Offering (full run)',
  day: 'Day(s)',
  week: 'Week(s)',
  month: 'Month(s)',
  hour: 'Hour(s)',
  specific_date: 'Specific date(s)',
}

export const DAY_OF_WEEK_LABELS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
]

export type CostUnit =
  | 'per_slot'
  | 'per_class'
  | 'per_week'
  | 'per_month'
  | 'per_offering'
  | 'per_hour'

export const COST_UNIT_LABELS: Record<CostUnit, string> = {
  per_slot: 'Per slot',
  per_class: 'Per class',
  per_week: 'Per week',
  per_month: 'Per month',
  per_offering: 'Per offering',
  per_hour: 'Per hour',
}

export const COST_AMOUNT_LABELS: Record<CostUnit, string> = {
  per_slot: 'Cost ($)',
  per_class: 'Cost ($)',
  per_week: 'Cost per week ($)',
  per_month: 'Cost per month ($)',
  per_offering: 'Cost per offering ($)',
  per_hour: 'Cost per hour ($)',
}

export type DiscountType =
  | 'promo_code'
  | 'school'
  | 'city'
  | 'multi_class'
  | 'multi_child'
  | 'spend_volume'
  | 'free_classes'

export type DiscountAmountType = 'percent' | 'fixed'
export type DiscountApplyTo = 'per_class' | 'order_total'
export type DiscountCalcBase = 'pre' | 'post'
export type DiscountScopeLevel = 'global' | 'sport' | 'program' | 'class' | 'offering'

export interface DiscountRuleTier {
  id?: number
  threshold: number
  amountType: DiscountAmountType
  amountValue: number
  minMonthlyCents?: number | null
  minPaidEnrollments?: number | null
  minPerClassCents?: number | null
  maxDiscountCents?: number | null
}

export interface DiscountRuleConfig {
  code?: string
  discountKind?: 'amount' | 'free_access'
  amount_applies_to?: string
  benefit_type?: string
  application_method?: string
  class_offering_ids?: number[]
  eligibility_rules?: Array<{
    field: 'school' | 'graduation_year' | 'grade_level'
    operator: 'is' | 'is_not' | 'in' | 'not_in'
    value: string | number | string[] | number[]
  }>
  school_names?: string[]
  match?: 'exact' | 'contains'
  cities?: string[]
  grant_unit?: 'days' | 'weeks' | 'months' | 'offering' | 'slot'
  quantity?: number
  offering_id?: number | null
  [key: string]: unknown
}

export interface DiscountRule {
  id: number
  facilityId: number | null
  name: string
  description: string | null
  type: DiscountType
  amountType: DiscountAmountType
  amountValue: number
  applyTo: DiscountApplyTo
  calcBase: DiscountCalcBase
  priority: number
  stackable: boolean
  exclusivityGroup: string | null
  maxDiscountCents: number | null
  scopeLevel: DiscountScopeLevel
  scopeRefId: number | null
  active: boolean
  startsAt: string | null
  endsAt: string | null
  maxRedemptions: number | null
  redeemedCount: number
  config: DiscountRuleConfig
  tiers: DiscountRuleTier[]
}

export type DiscountRuleInput = Omit<DiscountRule, 'id' | 'facilityId' | 'redeemedCount'>

export interface DiscountGlobalSettings {
  maxFreeUnitsTotal: number | null
  maxDiscountRedemptionsTotal: number | null
}

export type PromoCodeSourceType = 'discount' | 'free_pass'

export interface PromoCodeRegistryEntry {
  code: string
  sourceType: PromoCodeSourceType
  sourceId: number
  sourceName: string
  ruleType?: DiscountType
  benefitUnit?: string
  subtypeLabel: string
  active: boolean
  autoGenerated: boolean
  redeemedCount: number
  maxRedemptions: number | null
  startsAt: string | null
  endsAt: string | null
}

export interface SchedulingFormSummary {
  id: number
  title: string
  description: string | null
  startDate: string | null
  endDate: string | null
  signupFields: string[]
  mandateWaiver: boolean
  isActive: boolean
  enrollSites?: EnrollSiteKey[]
  programsId?: number | null
  programDisplayName?: string | null
  classDisplayName?: string | null
  maxSlotsPerUser?: number | null
  slotCostMonthlyCents?: number
  costUnit?: CostUnit
  freeSlotsPerUser?: number
  maxFreeSlotsTotal?: number | null
  pricingOverridesProgram?: boolean
  formMaxSlotsPerUser?: number | null
  formSlotCostMonthlyCents?: number
  formCostUnit?: CostUnit | null
  formFreeSlotsPerUser?: number
  formMaxFreeSlotsTotal?: number | null
  programMaxSlotsPerUser?: number | null
  programSlotCostMonthlyCents?: number
  programCostUnit?: CostUnit | null
  programFreeSlotsPerUser?: number
  programMaxFreeSlotsTotal?: number | null
}

export interface SchedulingFormDetail extends SchedulingFormSummary {
  slotGroups: SchedulingSlotGroup[]
  timeSlots: SchedulingTimeSlot[]
  schedulePreview: SchedulePreview
}

export type CalendarFormActiveFilter = 'all' | 'active' | 'inactive'

export interface PublicSchedulingClassOption {
  id: number
  displayName: string
  programName: string | null
  formId: number
}

export function schedulingSignupPath(
  formId: number,
): string {
  return schedulingEnrollPath({ formId })
}

export function schedulingEnrollPath(options?: {
  formId?: number
  programsId?: number
  offeringId?: number | null
  slotGroupId?: number | null
  timeSlotId?: number | null
  enrollmentStartDate?: string | null
}): string {
  if (!options?.formId && options?.programsId == null) {
    return ENROLL_PATH
  }
  const params = new URLSearchParams()
  if (options.formId != null) {
    params.set('form', String(options.formId))
  } else if (options.programsId != null) {
    params.set('programsId', String(options.programsId))
  }
  if (options.offeringId != null) {
    params.set('offeringId', String(options.offeringId))
  }
  if (options.slotGroupId != null) {
    params.set('slotGroupId', String(options.slotGroupId))
  }
  if (options.timeSlotId != null) {
    params.set('timeSlotId', String(options.timeSlotId))
  }
  if (options.enrollmentStartDate) {
    params.set('enrollmentStartDate', options.enrollmentStartDate)
  }
  return `${ENROLL_PATH}?${params.toString()}`
}

export function buildSchedulingSignupUrl(
  formId: number,
): string {
  const path = schedulingSignupPath(formId)
  if (typeof window !== 'undefined') {
    return `${window.location.origin}${path}`
  }
  return path
}

export interface SchedulingCalendarEvent {
  id: string
  date: string
  startTime: string
  endTime: string
  formId: number
  classEventId: number | null
  programsId: number | null
  programName: string | null
  className: string
  classDescription: string | null
  skillLevel: string | null
  ageMin: number | null
  ageMax: number | null
  skillRequirements: string | null
  offeringId: number | null
  offeringLabel: string | null
  offeringStartDate: string | null
  offeringEndDate: string | null
  slotGroupId: number
  timeSlotId: number
  maxParticipants: number
  signupCount: number
  waitlistCount: number
  spotsRemaining: number
  isFull: boolean
  formActive: boolean
  enrollVisible?: boolean
  classActive: boolean
  slotGroupActive: boolean
  slotActive: boolean
  isCancelled: boolean
  isCancelledByDay?: boolean
  isIndividuallyCancelled?: boolean
  isTrialAssessment: boolean
  weekLetter?: string | null
}

interface CalendarOccurrenceStatus {
  date: string
  slotId: number
  cancelled: boolean
  emailBody?: string
  notifications?: CalendarCancellationNotifications
  notificationSummaryUnavailable?: boolean
}

interface CalendarDayStatus {
  date: string
  cancelled: boolean
  emailBody?: string
  notifications?: CalendarCancellationNotifications
  notificationSummaryUnavailable?: boolean
}

export interface CalendarCancellationNotifications {
  sent: number
  pending: number
  failed: number
  recipientCount: number
  missingContactCount: number
}

export interface CalendarCancellationPreview {
  subject: string
  body: string
  recipientCount: number
  missingContactCount: number
  signature?: VortexEmailSignature
  affectedSessions: { className: string; date: string; startTime: string; endTime: string }[]
}

export interface SchedulingCalendarTbd {
  formId: number
  classEventId: number | null
  programsId: number | null
  programName: string | null
  className: string
  classDescription: string | null
  skillLevel: string | null
  ageMin: number | null
  ageMax: number | null
  skillRequirements: string | null
  offeringId: number | null
  offeringLabel: string | null
  offeringStartDate?: string | null
  slotGroupId: number
  timeSlotId: number
  maxParticipants: number
  signupCount: number
  waitlistCount: number
  spotsRemaining: number
  isFull: boolean
  formActive: boolean
  enrollVisible?: boolean
  classActive: boolean
  slotGroupActive: boolean
  scheduleMode: 'day' | 'date'
  weekLetter: string | null
  dayOfWeek: number | null
  dayName: string | null
  specificDate?: string | null
  startTime: string
  endTime: string
}

export interface SchedulingCalendarMonth {
  year: number
  month: number
  startDate: string
  endDate: string
  events: SchedulingCalendarEvent[]
  tbdPatterns: SchedulingCalendarTbd[]
  cancelledDates?: string[]
}

export interface SchedulingOrphanedSnapshot {
  formTitle: string
  slotLabel: string
  occurrences?: {
    weekLetter?: string | null
    dayOfWeek?: number | null
    specificDate?: string | null
    startTime?: string
    endTime?: string
    scheduleMode?: string
  }[]
  activeStart?: string | null
  activeEnd?: string | null
  slotGroupId: number
}

export interface SchedulingOrphanedSignup {
  id: number
  formId: number
  formTitle: string
  memberId?: number | null
  firstName?: string
  lastName?: string
  email?: string
  phone?: string | null
  statusAtOrphaning: 'confirmed' | 'waitlisted' | 'cancelled'
  orphanedAt: string
  orphanedSnapshot: SchedulingOrphanedSnapshot
}

export interface SchedulingSignup {
  id: number
  formId: number
  memberId?: number | null
  timeSlotId?: number | null
  slotGroupId?: number | null
  responses: Record<string, string | boolean | number | string[]>
  firstName?: string
  lastName?: string
  email?: string
  phone?: string | null
  status: 'confirmed' | 'waitlisted' | 'cancelled'
  signupNumber?: number | null
  maxParticipants?: number | null
  waitlistPosition?: number | null
  totalSlotsForUser?: number
  profileComplete?: boolean
  adminStub?: boolean
  pricing?: SchedulingMonthlyPricing
  createdAt: string
  slotLabel?: string
  formTitle?: string
  confirmationEmailSentAt?: string | null
  waiverEmailSentAt?: string | null
  promotionEmailSentAt?: string | null
  demotionEmailSentAt?: string | null
  archivedAt?: string | null
  enrollmentStartDate?: string | null
}

export interface SchedulingEmailCheckResult {
  exists: boolean
  hasPassword: boolean
  firstName: string | null
  lastName: string | null
  profileComplete: boolean | null
}

export interface SchedulingAuthSession {
  signupAuthToken: string
  memberId: number
  profileComplete: boolean
  mustChangePassword?: boolean
  firstName: string
  lastName: string
  email: string
}

export interface SlotBatchPayload {
  offeringId?: number | null
  activeDatesMode: 'inherit' | 'custom' | 'tbd'
  activeStart?: string | null
  activeEnd?: string | null
  scheduleMode: 'day' | 'date'
  maxParticipants: number
  daySchedule?: {
    weeks: {
      weekLetter: string
      days: {
        dayOfWeek: number
        activeStart?: string | null
        activeEnd?: string | null
        times: { startTime: string; endTime: string; maxParticipants?: number }[]
      }[]
    }[]
  }
  dateSchedule?: {
    entries: {
      type: 'single' | 'range'
      date?: string
      startDate?: string
      endDate?: string
      times: { startTime: string; endTime: string; maxParticipants?: number }[]
    }[]
  }
}

export interface SchedulingSignupCompleteDetail {
  completed: boolean
  formId?: number
  formIds?: number[]
  email?: string
}

export interface ProgramClassSlotOption {
  slotGroupId: number
  timeSlotId: number
  label: string
  isFull: boolean
  spotsRemaining: number
  waitlistCount: number
  alreadySignedUp?: boolean
  scheduleMode: 'day' | 'date'
  dayOfWeek: number | null
  dayName: string | null
  specificDate: string | null
  startTime: string
  endTime: string
  weekLetter: string | null
}

export interface ProgramClassOption {
  key: string
  formId: number
  formTitle: string
  slots: ProgramClassSlotOption[]
}

export interface ProgramSignupOptions {
  programsId: number | null
  options: ProgramClassOption[]
}

async function parseJson<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => null)
  if (!response.ok || !data.success) {
    if (response.status === 404) {
      if (data?.message) throw new Error(data.message)
      throw new Error(
        'This scheduling endpoint is not on the server yet (404). Redeploy the Render backend (vortex-backend) from the latest main branch, then confirm /api/health shows schedulingFreePasses: true and schedulingBenefitSelections: true.',
      )
    }
    throw new Error(data?.message || 'Request failed')
  }
  return data.data as T
}

export async function fetchPublicSchedulingForms(): Promise<SchedulingFormSummary[]> {
  const res = await fetch(`${getApiUrl()}/api/scheduling/forms`)
  return parseJson(res)
}

const SCHEDULING_MEMBER_EMAIL_KEY = 'vortex_scheduling_member_email'

export function saveSchedulingMemberEmail(email: string): void {
  try {
    localStorage.setItem(SCHEDULING_MEMBER_EMAIL_KEY, email.trim().toLowerCase())
  } catch {
    /* private browsing / storage blocked */
  }
}

export function getSchedulingMemberEmail(): string | null {
  try {
    return localStorage.getItem(SCHEDULING_MEMBER_EMAIL_KEY)
  } catch {
    return null
  }
}

export interface MemberSchedulingSignup {
  formId: number
  slotGroupId: number
  timeSlotId: number | null
}

export function memberSignupSlotKey(signup: {
  formId: number
  slotGroupId: number
  timeSlotId: number | null
}): string {
  return `${signup.formId}:${signup.slotGroupId}:${signup.timeSlotId ?? 'none'}`
}

/** Active slot-level signups for this email. */
export async function fetchMySchedulingSignups(email: string): Promise<MemberSchedulingSignup[]> {
  const res = await fetch(`${getApiUrl()}/api/scheduling/my-signups`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim().toLowerCase() }),
  })
  const data = await parseJson<{ signups: MemberSchedulingSignup[]; formIds: number[] }>(res)
  return data.signups ?? []
}

export async function fetchSignupOrderPreview(payload: {
  formId: number
  email?: string
  signupAuthToken?: string
  anonymousEstimate?: boolean
  signups: Array<{
    lineType?: 'slot' | 'multi_class_pass'
    formId?: number
    slotGroupId?: number
    timeSlotId?: number
    enrollmentStartDate?: string
    selectedPricingOptionKey?: string
    useMultiClassPass?: boolean
    programsId?: number
    packageId?: string
  }>
  promoCodes?: string[]
  currentSchool?: string | null
  graduationYear?: number | null
}): Promise<SignupOrderPreview> {
  const res = await fetch(`${getApiUrl()}/api/scheduling/signups/order-preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      formId: payload.formId,
      email: payload.email?.trim().toLowerCase(),
      signupAuthToken: payload.signupAuthToken,
      anonymousEstimate: payload.anonymousEstimate ?? false,
      signups: payload.signups,
      promoCodes: payload.promoCodes ?? [],
      currentSchool: payload.currentSchool ?? null,
      graduationYear: payload.graduationYear ?? null,
    }),
  })
  return parseJson(res)
}

export async function validateSchedulingPromoCode(code: string): Promise<{
  valid: boolean
  message?: string
  code?: string
  ruleId?: number
  name?: string
  amountType?: DiscountAmountType
  amountValue?: number
}> {
  const res = await fetch(`${getApiUrl()}/api/scheduling/promo/validate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  })
  return parseJson(res)
}

/** @deprecated Prefer fetchMySchedulingSignups for slot-level state. */
export async function fetchMySchedulingFormIds(email: string): Promise<number[]> {
  const res = await fetch(`${getApiUrl()}/api/scheduling/my-signups`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: email.trim().toLowerCase() }),
  })
  const data = await parseJson<{ formIds: number[] }>(res)
  return data.formIds ?? []
}

export async function fetchPublicSchedulingOfferings(
  formId: number,
): Promise<SchedulingOffering[]> {
  const res = await fetch(`${getApiUrl()}/api/scheduling/forms/${formId}/offerings`)
  return parseJson(res)
}

export async function fetchPublicSchedulingForm(
  id: number,
  options?: { fromEvent?: boolean },
): Promise<SchedulingFormDetail> {
  const params = new URLSearchParams()
  if (options?.fromEvent) params.set('fromEvent', '1')
  const qs = params.toString() ? `?${params.toString()}` : ''
  const res = await fetch(`${getApiUrl()}/api/scheduling/forms/${id}${qs}`)
  return parseJson(res)
}

export async function fetchProgramSignupOptions(
  formId: number,
  options?: { email?: string },
): Promise<ProgramSignupOptions> {
  const params = new URLSearchParams()
  if (options?.email) params.set('email', options.email.trim().toLowerCase())
  const qs = params.toString() ? `?${params.toString()}` : ''
  const res = await fetch(`${getApiUrl()}/api/scheduling/forms/${formId}/program-options${qs}`)
  return parseJson(res)
}

export async function checkSchedulingEmail(
  formId: number,
  email: string,
): Promise<SchedulingEmailCheckResult> {
  const res = await fetch(`${getApiUrl()}/api/scheduling/auth/check-email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ formId, email }),
  })
  return parseJson(res)
}

export async function loginSchedulingAuth(
  formId: number,
  email: string,
  password: string,
): Promise<SchedulingAuthSession> {
  const res = await fetch(`${getApiUrl()}/api/scheduling/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ formId, email, password }),
  })
  return parseJson(res)
}

export async function loginSchedulingAuthFromMemberSession(
  formId: number,
  memberToken: string,
  targetMemberId?: number,
): Promise<SchedulingAuthSession> {
  const res = await fetch(`${getApiUrl()}/api/scheduling/auth/member-session`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${memberToken}`,
    },
    body: JSON.stringify(
      targetMemberId != null ? { formId, targetMemberId } : { formId },
    ),
  })
  return parseJson(res)
}

export interface MemberEnrollmentCancelResult {
  signupId: number
  requestId?: number
  effectiveDate: string | null
  immediate: boolean
  pendingReview?: boolean
  isFixedTerm?: boolean
}

/** Cancel a family member's scheduling enrollment. Billing changes on the 1st unless waitlisted. */
export async function memberCancelEnrollment(
  signupId: number,
  memberToken: string,
  reason?: string,
): Promise<MemberEnrollmentCancelResult> {
  const res = await fetch(`${getApiUrl()}/api/members/enrollments/${signupId}/cancel`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${memberToken}`,
    },
    body: JSON.stringify({ reason: reason?.trim() || null }),
  })
  return parseJson<MemberEnrollmentCancelResult>(res)
}

export async function changeSchedulingAuthPassword(
  formId: number,
  signupAuthToken: string,
  password: string,
): Promise<SchedulingAuthSession> {
  const res = await fetch(`${getApiUrl()}/api/scheduling/auth/change-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ formId, signupAuthToken, password }),
  })
  return parseJson(res)
}

export async function requestSchedulingMagicLink(formId: number, email: string): Promise<void> {
  const res = await fetch(`${getApiUrl()}/api/scheduling/auth/magic-link`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ formId, email }),
  })
  const data = await res.json()
  if (!res.ok || !data.success) {
    throw new Error(data.message || 'Failed to send sign-in link')
  }
}

export async function verifySchedulingAuthToken(
  formId: number,
  email: string,
  token: string,
): Promise<SchedulingAuthSession> {
  const res = await fetch(`${getApiUrl()}/api/scheduling/auth/verify-token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ formId, email, token }),
  })
  return parseJson(res)
}

export async function submitSchedulingSignup(payload: {
  formId: number
  slotGroupId: number
  timeSlotId?: number
  enrollmentStartDate: string
  responses: Record<string, string | boolean | number | string[]>
  signupAuthToken?: string
  password?: string
  promoCodes?: string[]
}): Promise<SchedulingSignup> {
  const res = await fetch(`${getApiUrl()}/api/scheduling/signups`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  return parseJson(res)
}

export async function submitSchedulingSignupBatch(payload: {
  signups: Array<{
    lineType?: 'slot' | 'multi_class_pass'
    formId?: number
    slotGroupId?: number
    timeSlotId?: number
    enrollmentStartDate?: string
    selectedPricingOptionKey?: string
    useMultiClassPass?: boolean
    programsId?: number
    packageId?: string
  }>
  responses: Record<string, string | boolean | number | string[]>
  signupAuthToken?: string
  password?: string
  promoCodes?: string[]
}): Promise<{ signups: SchedulingSignup[] }> {
  const res = await fetch(`${getApiUrl()}/api/scheduling/signups/batch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  return parseJson(res)
}

/** Start Stripe Checkout for enrollment (pay-then-commit). Requires member JWT. */
export interface FamilyEnrollmentBatch {
  signupAuthToken: string
  signups: Parameters<typeof fetchSignupOrderPreview>[0]['signups']
  responses?: Record<string, string | boolean | number | string[]>
}

export async function fetchFamilyEnrollmentPreview(memberToken: string, familyBatches: FamilyEnrollmentBatch[], promoCodes: string[]): Promise<SignupOrderPreview> {
  const response = await fetch(`${getApiUrl()}/api/members/billing/family-enrollment-preview`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${memberToken}` },
    body: JSON.stringify({ familyBatches, promoCodes }),
  })
  return parseJson<SignupOrderPreview>(response)
}

/** Retry at most once, after Stripe has confirmed the old checkout is unpaid
 * and closed. Never resend an ambiguous payment or close a second conflict. */
async function requestPurchaseCheckout(
  endpoint: string, token: string, body: string, originalKey: string,
): Promise<Response> {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
  const send = (key: string) => fetch(`${getApiUrl()}/api/members/billing/${endpoint}`, {
    method: 'POST', headers: { ...headers, 'Idempotency-Key': key }, body,
  })
  const replacement = `vortex:checkout-idempotency:replacement:${endpoint}:${originalKey}`
  let currentKey = checkoutRequestKeys.get(replacement)
  try {
    currentKey ??= globalThis.sessionStorage?.getItem(replacement) ?? undefined
  } catch { /* Keep using the in-memory key when storage is unavailable. */ }
  currentKey ??= originalKey
  const response = await send(currentKey)
  if (response.status !== 409) return response
  const recovery = (await response.clone().json().catch(() => null))?.checkoutRecovery
  if (recovery?.state === 'expired') {
    // This exact request key is terminal. Keep the replacement stable if the
    // response gets lost or the user returns to the same cart.
    const nextKey = checkoutRequestKey('expired-checkout', { endpoint, currentKey })
    checkoutRequestKeys.set(replacement, nextKey)
    try {
      globalThis.sessionStorage?.setItem(replacement, nextKey)
    } catch { /* The in-memory replacement still covers retries on this page. */ }
    return send(nextKey)
  }
  if (recovery?.state === 'released') return send(currentKey)
  if (recovery?.state !== 'open') return response
  const { kind, id, amountCents } = recovery
  const item = kind === 'annual_membership' ? 'annual membership' : 'class enrollment'
  const amount = (amountCents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
  if (!window.confirm(
    `Your earlier ${amount} ${item} checkout is still unpaid. Close that payment link and continue with your current order?\n\nClosing the link won’t charge your card. Choose Cancel to keep the earlier link open.`,
  )) throw new Error('Your earlier checkout is still open. Your current order was not submitted.')
  const closed = await fetch(`${getApiUrl()}/api/members/billing/close-unpaid-checkout`, {
    method: 'POST', headers, body: JSON.stringify({ kind, id, amountCents }),
  })
  const result = await parseJson<{ state: string }>(closed)
  if (result?.state !== 'released') throw new Error('Check your previous payment with staff before continuing.')
  return send(currentKey)
}

export async function createEnrollmentCheckoutSession(
  memberToken: string,
  payload: {
    familyBatches?: FamilyEnrollmentBatch[]
    signups?: Array<{
      lineType?: 'slot' | 'multi_class_pass'
      formId?: number
      slotGroupId?: number
      timeSlotId?: number
      enrollmentStartDate?: string
      selectedPricingOptionKey?: string
      useMultiClassPass?: boolean
      programsId?: number
      packageId?: string
    }>
    signupAuthToken?: string
    promoCodes?: string[]
    responses?: Record<string, string | boolean | number | string[]>
    /** GA4 ids captured at checkout start so the webhook-side purchase event keeps attribution. */
    analytics?: { gaClientId?: string; gaSessionId?: string }
    /** Reuse after an uncertain network result to replay the same Checkout safely. */
    idempotencyKey?: string
  },
): Promise<{
  url?: string
  skipCheckout?: boolean
  alreadyCompleted?: boolean
  requiresReview?: boolean
  status?: 'completed' | 'already_completed' | 'quarantined'
  pendingEnrollmentId?: number
  preview?: SignupOrderPreview
}> {
  const { idempotencyKey, ...requestPayload } = payload
  const requestKey = idempotencyKey ?? checkoutRequestKey('enrollment', requestPayload)
  const res = await requestPurchaseCheckout(
    'enrollment-checkout-session', memberToken, JSON.stringify({ ...requestPayload, acquisition: getBusinessAcquisition() }), requestKey,
  )
  return parseJson<{
    url?: string
    skipCheckout?: boolean
    alreadyCompleted?: boolean
    requiresReview?: boolean
    status?: 'completed' | 'already_completed' | 'quarantined'
    pendingEnrollmentId?: number
    preview?: SignupOrderPreview
  }>(res)
}

export type AnnualMembershipOffer = {
  available: boolean
  active: boolean
  fee: { feeId: number; name: string; amountCents: number; description?: string | null } | null
  renewsOn: string | null
  cycleStart: string | null
  amountCents: number
  sportName: string
  programName: string
}

export async function fetchAnnualMembershipOffer(
  memberToken: string,
  memberId: number,
): Promise<AnnualMembershipOffer> {
  const res = await fetch(
    `${getApiUrl()}/api/members/billing/annual-membership?memberId=${encodeURIComponent(String(memberId))}`,
    { headers: { Authorization: `Bearer ${memberToken}` } },
  )
  return parseJson<AnnualMembershipOffer>(res)
}

export async function createAnnualMembershipCheckoutSession(
  memberToken: string,
  payload: {
    memberId?: number
    memberIds?: number[]
    promoCode?: string
    /** Optional discount code keyed by athlete member id. */
    promoCodesByMemberId?: Record<number, string>
    successUrl?: string
    cancelUrl?: string
    /** Reuse after an uncertain network result to replay the same Checkout safely. */
    idempotencyKey?: string
  },
): Promise<{
  url?: string
  checkoutSessionId?: string
  free?: boolean
  skipCheckout?: boolean
  alreadyCompleted?: boolean
  requiresReview?: boolean
  status?: 'completed' | 'already_active' | 'quarantined'
  memberIds?: number[]
  renewsOn?: string
}> {
  const { idempotencyKey, ...requestPayload } = payload
  const requestKey = idempotencyKey ?? checkoutRequestKey('annual-membership', requestPayload)
  const res = await requestPurchaseCheckout(
    'annual-membership-checkout', memberToken, JSON.stringify(requestPayload), requestKey,
  )
  return parseJson<{
    url?: string
    checkoutSessionId?: string
    free?: boolean
    skipCheckout?: boolean
    alreadyCompleted?: boolean
    requiresReview?: boolean
    status?: 'completed' | 'already_active' | 'quarantined'
    memberIds?: number[]
    renewsOn?: string
  }>(res)
}

export type AnnualMembershipPreviewAthlete = {
  memberId: number
  name: string
  active: boolean
  available: boolean
  grossCents: number
  discountCents: number
  netCents: number
  promoCode: string | null
  promoValid: boolean
  promoError: string | null
  waived: boolean
}

export type AnnualMembershipPreview = {
  feeAmountCents: number
  athletes: AnnualMembershipPreviewAthlete[]
  totalGrossCents: number
  totalDiscountCents: number
  totalNetCents: number
  allWaived: boolean
}

export async function previewAnnualMembershipCheckout(
  memberToken: string,
  payload: {
    memberId?: number
    memberIds?: number[]
    promoCode?: string
    promoCodesByMemberId?: Record<number, string>
  },
): Promise<AnnualMembershipPreview> {
  const res = await fetch(`${getApiUrl()}/api/members/billing/annual-membership-preview`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${memberToken}`,
    },
    body: JSON.stringify(payload),
  })
  return parseJson<AnnualMembershipPreview>(res)
}

export async function confirmAnnualMembershipCheckoutSession(
  memberToken: string,
  payload: { checkoutSessionId: string },
): Promise<{ status: string; renewsOn?: string | null }> {
  const res = await fetch(`${getApiUrl()}/api/members/billing/confirm-annual-membership-checkout`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${memberToken}`,
    },
    body: JSON.stringify(payload),
  })
  return parseJson<{ status: string; renewsOn?: string | null }>(res)
}

const PENDING_ENROLLMENT_STORAGE_KEY = 'vortex_pending_enrollment_id'

export function storePendingEnrollmentId(pendingEnrollmentId: number): void {
  sessionStorage.setItem(PENDING_ENROLLMENT_STORAGE_KEY, String(pendingEnrollmentId))
}

export function readPendingEnrollmentId(): number | null {
  const raw = sessionStorage.getItem(PENDING_ENROLLMENT_STORAGE_KEY)
  if (!raw) return null
  const id = Number(raw)
  return Number.isFinite(id) && id > 0 ? id : null
}

export function clearPendingEnrollmentId(): void {
  sessionStorage.removeItem(PENDING_ENROLLMENT_STORAGE_KEY)
}

export type EnrollmentPurchaseSummary = {
  transactionId: string
  valueCents: number
  currency: string
  enrollmentType?: string
  paymentType?: string
}

/** Confirm paid enrollment after Stripe redirect (backup when webhook is delayed). */
export async function confirmEnrollmentCheckoutSession(
  memberToken: string,
  payload: { checkoutSessionId?: string; pendingEnrollmentId?: number },
): Promise<{
  status: 'completed' | 'already_completed' | 'none' | string
  /** True only on the first confirm after payment — gates the fire-once vortex_purchase push. */
  firstConfirmation?: boolean
  purchase?: EnrollmentPurchaseSummary
}> {
  const res = await fetch(`${getApiUrl()}/api/members/billing/confirm-enrollment-checkout`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${memberToken}`,
    },
    body: JSON.stringify({
      checkoutSessionId: payload.checkoutSessionId,
      pendingEnrollmentId: payload.pendingEnrollmentId,
    }),
  })
  return parseJson<{
    status: string
    firstConfirmation?: boolean
    purchase?: EnrollmentPurchaseSummary
  }>(res)
}

export function enrollmentDueNowCents(preview: SignupOrderPreview): number {
  const fees = Math.round((preview.additionalFeesOneTime ?? 0) * 100)
  const firstMonth = preview.firstMonth?.totalCents ?? 0
  const oneTimeTuition = preview.oneTimeTuition?.totalCents ?? 0
  const passes = preview.passPurchaseTotalCents ?? 0
  const carriedForward = preview.carriedForward?.totalCents ?? 0
  return Math.max(0, fees + firstMonth + oneTimeTuition + passes + (carriedForward > 0 ? carriedForward : 0))
}

export function enrollmentNeedsPayment(preview: SignupOrderPreview): boolean {
  const dueNow = enrollmentDueNowCents(preview)
  const discounts = preview.discounts
  const lifetimeWaivedKeys = new Set((discounts?.enabled ? discounts.freeGrants : [])
    .filter((grant) => grant.lifetimeOwnerWaiver === true && grant.amountCents > 0)
    .filter((grant) => discounts?.lines.some((line) => line.key === grant.lineKey
      && line.finalCents === 0 && grant.amountCents >= line.baseCents))
    .map((grant) => grant.lineKey))
  const hasRecurring = (preview.newSignups ?? []).some(
    (line) =>
      line.billingType === 'recurring' &&
      !line.multiClassPassApplied &&
      !lifetimeWaivedKeys.has(line.slotKey ?? '') &&
      (line.monthlyPrice ?? line.incrementalMonthly ?? 0) > 0,
  )
  const hasPassPurchase = (preview.passPurchases?.length ?? 0) > 0
  return dueNow > 0 || hasRecurring || hasPassPurchase
}

export async function adminFetchDiscountRules(): Promise<{
  rules: DiscountRule[]
  globalSettings: DiscountGlobalSettings
}> {
  const res = await adminApiRequest('/api/admin/scheduling/discount-rules')
  return parseJson(res)
}

export async function adminFetchPromoCodes(): Promise<PromoCodeRegistryEntry[]> {
  const res = await adminApiRequest('/api/admin/scheduling/promo-codes')
  return parseJson(res)
}

export async function adminCreateDiscountRule(input: DiscountRuleInput): Promise<DiscountRule> {
  const res = await adminApiRequest('/api/admin/scheduling/discount-rules', {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return parseJson(res)
}

export async function adminUpdateDiscountRule(
  id: number,
  input: DiscountRuleInput,
): Promise<DiscountRule> {
  const res = await adminApiRequest(`/api/admin/scheduling/discount-rules/${id}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  })
  return parseJson(res)
}

export async function adminDeleteDiscountRule(id: number): Promise<void> {
  const res = await adminApiRequest(`/api/admin/scheduling/discount-rules/${id}`, {
    method: 'DELETE',
  })
  await parseJson(res)
}

export async function adminUpdateDiscountSettings(
  settings: DiscountGlobalSettings,
): Promise<void> {
  const res = await adminApiRequest('/api/admin/scheduling/discount-settings', {
    method: 'PUT',
    body: JSON.stringify(settings),
  })
  await parseJson(res)
}

export async function adminFetchAdditionalFees(): Promise<AdditionalFee[]> {
  const res = await adminApiRequest('/api/admin/scheduling/additional-fees')
  const data = await parseJson<{ fees: AdditionalFee[] }>(res)
  return data.fees
}

export async function adminCreateAdditionalFee(input: AdditionalFeeInput): Promise<AdditionalFee> {
  const res = await adminApiRequest('/api/admin/scheduling/additional-fees', {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return parseJson(res)
}

export async function adminUpdateAdditionalFee(
  id: number,
  input: AdditionalFeeInput,
): Promise<AdditionalFee> {
  const res = await adminApiRequest(`/api/admin/scheduling/additional-fees/${id}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  })
  return parseJson(res)
}

export async function adminDeleteAdditionalFee(id: number): Promise<void> {
  const res = await adminApiRequest(`/api/admin/scheduling/additional-fees/${id}`, {
    method: 'DELETE',
  })
  await parseJson(res)
}

export async function adminFetchFreePasses(): Promise<FreePassTemplate[]> {
  const res = await adminApiRequest('/api/admin/scheduling/free-passes')
  return parseJson(res)
}

export async function adminCreateFreePass(input: FreePassTemplateInput): Promise<FreePassTemplate> {
  const res = await adminApiRequest('/api/admin/scheduling/free-passes', {
    method: 'POST',
    body: JSON.stringify(input),
  })
  return parseJson(res)
}

export async function adminUpdateFreePass(
  id: number,
  input: FreePassTemplateInput,
): Promise<FreePassTemplate> {
  const res = await adminApiRequest(`/api/admin/scheduling/free-passes/${id}`, {
    method: 'PUT',
    body: JSON.stringify(input),
  })
  return parseJson(res)
}

export async function adminDeleteFreePass(id: number): Promise<void> {
  const res = await adminApiRequest(`/api/admin/scheduling/free-passes/${id}`, {
    method: 'DELETE',
  })
  await parseJson(res)
}

export async function adminFetchPassAttachments(
  scopeLevel: 'program' | 'class',
  scopeRefId: number,
): Promise<FreePassAttachment[]> {
  const res = await adminApiRequest(
    `/api/admin/scheduling/pricing-pass-attachments?scopeLevel=${scopeLevel}&scopeRefId=${scopeRefId}`,
  )
  return parseJson(res)
}

export async function adminSavePassAttachments(payload: {
  scopeLevel: 'program' | 'class'
  scopeRefId: number
  attachments: Array<{
    passTemplateId: number
    autoApply?: boolean
    sortOrder?: number
  }>
}): Promise<FreePassAttachment[]> {
  const res = await adminApiRequest('/api/admin/scheduling/pricing-pass-attachments', {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
  return parseJson(res)
}

export async function adminFetchBenefitSelections(
  scopeLevel: BenefitScopeLevel,
  scopeRefId: number,
): Promise<PricingBenefitSelection[]> {
  const res = await adminApiRequest(
    `/api/admin/scheduling/pricing-benefit-selections?scopeLevel=${scopeLevel}&scopeRefId=${scopeRefId}`,
  )
  return parseJson(res)
}

export async function adminSaveBenefitSelections(payload: {
  scopeLevel: BenefitScopeLevel
  scopeRefId: number
  selections: PricingBenefitSelectionInput[]
}): Promise<PricingBenefitSelection[]> {
  const res = await adminApiRequest('/api/admin/scheduling/pricing-benefit-selections', {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
  return parseJson(res)
}

export async function adminFetchMemberFreePasses(memberId: number): Promise<MemberFreePassGrant[]> {
  const res = await adminApiRequest(`/api/admin/scheduling/members/${memberId}/free-passes`)
  return parseJson(res)
}

export async function adminIssueMemberFreePass(
  memberId: number,
  payload: { passTemplateId: number; quantity?: number; expiresAt?: string | null; sourceRef?: string },
): Promise<MemberFreePassGrant> {
  const res = await adminApiRequest(`/api/admin/scheduling/members/${memberId}/free-passes`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  return parseJson(res)
}

export interface MemberDropInBenefits {
  annualMember: boolean
  annualCycleStartedAt: string | null
  annualCycleExpiresAt: string | null
  annualCreditsGranted: number
  annualCreditsRemaining: number
  adminCreditsRemaining: number
  freePassesRemaining: number
  trialAvailable: boolean
  discountPercent: number
}

export async function adminFetchMemberDropInBenefits(memberId: number): Promise<MemberDropInBenefits> {
  const res = await adminApiRequest(`/api/admin/scheduling/members/${memberId}/drop-in-benefits`)
  return parseJson(res)
}

export async function adminAddMemberDropInCredits(
  memberId: number,
  quantity: number,
): Promise<MemberDropInBenefits> {
  const res = await adminApiRequest(`/api/admin/scheduling/members/${memberId}/drop-in-credits`, {
    method: 'POST',
    body: JSON.stringify({ quantity }),
  })
  return parseJson(res)
}

export async function adminSimulateFreePasses(payload: {
  promoCodes?: string[]
  isFirstTimeEnrollee?: boolean
  /** @deprecated use isFirstTimeEnrollee */
  isNewMember?: boolean
  lines: Array<{
    key?: string
    formId?: number | null
    programId?: number | null
    sportId?: number | null
    offeringId?: number | null
    slotGroupId?: number | null
    timeSlotId?: number | null
    memberId?: number | null
    memberSchool?: string | null
    memberGraduationYear?: number | null
    baseCents: number
  }>
}): Promise<FreePassBreakdown> {
  const res = await adminApiRequest('/api/admin/scheduling/free-passes/simulate', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  return parseJson(res)
}

export interface MemberPricingSignupRow {
  id: number
  formTitle: string
  slotLabel: string
  pricingBreakdown: {
    line?: OrderDiscountLine
    orderDiscounts?: OrderDiscountSummary[]
    totals?: { subtotalCents: number; totalDiscountCents: number; totalCents: number }
  } | null
}

export interface MemberPricingSummary {
  member: { id: number; firstName: string; lastName: string }
  preview: SignupOrderPreview
  signupRows: MemberPricingSignupRow[]
}

export async function adminFetchMemberPricingSummary(memberId: number): Promise<MemberPricingSummary> {
  const res = await adminApiRequest(`/api/admin/scheduling/members/${memberId}/pricing-summary`)
  return parseJson(res)
}

export type AdminEnrollmentStatus =
  | 'confirmed'
  | 'waitlisted'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'active'

export interface AdminEnrollmentRow {
  waitlist_position?: number | null
  actions?: Array<{ id: number; status: 'pending' | 'applied' | 'cancelled'; requested_status: string; effective_date: string; requested_at: string; last_error: string | null }>

  discount_assignment?: { fromMonth: string; throughMonth: string | null; name: string; amountType: 'percent' | 'fixed'; amountValue: number; duration: 'once' | 'monthly' | 'months'; durationMonths: number | null } | null
  id: number
  source: 'scheduling' | 'drop_in'
  sport_name: string | null
  program_name: string | null
  class_name: string | null
  class_context_line?: string | null
  program_id: number | null
  form_id: number | null
  slot_group_id: number | null
  time_slot_id: number | null
  offering_id: number | null
  offering_label: string | null
  offering_dates: string | null
  enrollment_start_date: string | null
  schedule: string | null
  status: string
  cancel_effective_date?: string | null
  cancel_requested_at?: string | null
  billing_status: string | null
  class_cost_cents: number | null
  adjusted_cost_cents: number | null
  manual_discount_cents: number | null
  manual_discount_pct: number | null
  manual_discount_reason: string | null
  manual_discount_rule_id: number | null
  pause_effective_date: string | null
  pause_mode: 'next_month' | 'prorated' | null
  completed_at: string | null
  created_at: string | null
  enrollment_type?: 'monthly' | 'temporary_block' | 'one_time' | 'drop_in'
  enrollmentType?: 'monthly' | 'temporary_block' | 'one_time' | 'drop_in'
  attendance_date?: string | null
  attendanceDate?: string | null
  billing_type?: 'recurring' | 'one_time'
  billingType?: 'recurring' | 'one_time'
  amount_cents?: number
  benefit_type?: string | null
}

export interface AdminMemberEnrollments {
  member: { id: number; firstName: string; lastName: string } | null
  rows: AdminEnrollmentRow[]
}

export async function adminFetchMemberEnrollments(memberId: number): Promise<AdminMemberEnrollments> {
  const res = await adminApiRequest(`/api/admin/scheduling/members/${memberId}/enrollments`)
  return parseJson(res)
}

export interface AdminPortalEnrollmentRow {
  id: number
  member_id: number
  member_first_name: string
  member_last_name: string
  class_name: string
  sport_name?: string | null
  program_name?: string | null
  class_context_line?: string | null
  program_id?: number | null
  form_id?: number | null
  slot_group_id?: number | null
  time_slot_id?: number | null
  offering_id?: number | null
  offering_label?: string | null
  offering_start_date?: string | null
  offering_end_date?: string | null
  offering_dates?: string | null
  enrollment_start_date?: string | null
  slot_label: string
  status: string
  cancel_effective_date?: string | null
  cancel_requested_at?: string | null
  created_at?: string | null
  source?: 'scheduling' | 'drop_in'
  enrollment_type?: 'monthly' | 'temporary_block' | 'one_time' | 'drop_in'
  enrollmentType?: 'monthly' | 'temporary_block' | 'one_time' | 'drop_in'
  attendance_date?: string | null
  attendanceDate?: string | null
  billing_type?: 'recurring' | 'one_time'
  billingType?: 'recurring' | 'one_time'
}

export interface AdminMemberWithEnrollments {
  id: number
  firstName: string
  lastName: string
  enrollments: AdminPortalEnrollmentRow[]
}

export interface AdminEnrollmentsByMemberResponse {
  members: AdminMemberWithEnrollments[]
}

export async function adminFetchEnrollmentsByMember(): Promise<AdminEnrollmentsByMemberResponse> {
  const res = await adminApiRequest('/api/admin/scheduling/enrollments/by-member')
  return parseJson(res)
}

export interface AdminClassRegistrationSummary {
  rowKey: string
  formId: number
  slotGroupId: number
  timeSlotId: number | null
  sportName: string | null
  programName: string | null
  className: string
  programId: number | null
  skillLevel: string | null
  offeringLabel: string | null
  offeringDates: string | null
  schedule: string
  formActive: boolean
  enrollmentCount: number
  maxParticipants: number
  statusLabel: string
}

export interface AdminClassRegistrationSummariesResponse {
  rows: AdminClassRegistrationSummary[]
}

export async function adminFetchClassRegistrationSummaries(): Promise<AdminClassRegistrationSummariesResponse> {
  const res = await adminApiRequest('/api/admin/scheduling/enrollments/class-summaries')
  return parseJson(res)
}

export interface AdminFormSlotEnrollmentRow extends AdminEnrollmentRow {
  member_id: number
  member_first_name: string
  member_last_name: string
  family_id: number | null
}

export async function adminFetchFormSlotEnrollments(
  formId: number,
  slotGroupId: number,
  timeSlotId?: number | null,
): Promise<{ rows: AdminFormSlotEnrollmentRow[] }> {
  const params = new URLSearchParams({ slotGroupId: String(slotGroupId) })
  if (timeSlotId != null) params.set('timeSlotId', String(timeSlotId))
  const res = await adminApiRequest(
    `/api/admin/scheduling/forms/${formId}/slot-enrollments?${params.toString()}`,
  )
  return parseJson(res)
}

/** Update a scheduling enrollment's lifecycle status (confirmed/paused/completed/cancelled). */
export async function adminUpdateEnrollmentStatus(
  id: number,
  status: Exclude<AdminEnrollmentStatus, 'active'>,
  options?: { pauseMode?: 'next_month' | 'prorated'; cancelScheduledPause?: boolean; effectiveDate?: string; requestKey?: string; cancelScheduledAction?: boolean },
): Promise<void> {
  const body: Record<string, unknown> = { status }
  if (options?.pauseMode) body.pauseMode = options.pauseMode
  if (options?.cancelScheduledPause) body.cancelScheduledPause = true
  if (options?.effectiveDate) body.effectiveDate = options.effectiveDate
  if (options?.requestKey) body.requestKey = options.requestKey
  if (options?.cancelScheduledAction) body.cancelScheduledAction = true
  const res = await adminApiRequest(`/api/admin/scheduling/signups/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  })
  await parseJson(res)
}

export type SignupDiscountPayload = {
  duration?: 'once' | 'monthly' | 'months'
  durationMonths?: number
  effectiveFromMonth?: string
  requestKey?: string
} & (
  | { mode: 'manual'; amountCents?: number; percent?: number; reason?: string }
  | { mode: 'rule'; ruleId: number; reason?: string }
  | { mode: 'clear' }
)

export async function adminSetSignupDiscount(id: number, payload: SignupDiscountPayload): Promise<void> {
  const res = await adminApiRequest(`/api/admin/scheduling/signups/${id}/discount`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  await parseJson(res)
}

export async function adminDeleteEnrollment(id: number): Promise<void> {
  const res = await adminApiRequest(
    `/api/admin/scheduling/enrollments/${id}`,
    { method: 'DELETE' },
  )
  await parseJson(res)
}

export async function adminSimulateDiscountOrder(payload: {
  promoCodes?: string[]
  lines: Array<{
    key?: string
    formId?: number | null
    programId?: number | null
    sportId?: number | null
    offeringId?: number | null
    memberCity?: string | null
    memberSchool?: string | null
    classOrdinal?: number
    childOrdinal?: number
    baseCents: number
  }>
}): Promise<OrderDiscountBreakdown> {
  const res = await adminApiRequest('/api/admin/scheduling/discount-simulate', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  return parseJson(res)
}

export async function adminFetchSchedulingForms(): Promise<SchedulingFormSummary[]> {
  const res = await adminApiRequest('/api/admin/scheduling/forms')
  return parseJson(res)
}

export async function adminFetchDailyRoster(date: string): Promise<DailyRoster> {
  const params = new URLSearchParams({ date })
  const res = await adminApiRequest(`/api/admin/scheduling/daily-roster?${params.toString()}`)
  return parseJson(res)
}

export async function adminEmailDailyRoster(
  date: string,
  to: string,
  idempotencyKey?: string,
): Promise<{ date: string; recipient: string; classCount: number; athleteCount: number }> {
  const res = await adminApiRequest('/api/admin/scheduling/daily-roster/email', {
    method: 'POST',
    headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
    body: JSON.stringify({ date, to }),
  })
  return parseJson(res)
}

export async function fetchPublicSchedulingCalendar(params: {
  year?: number
  month?: number
  startDate?: string
  endDate?: string
  programsId?: number | null
  programId?: number | null
  signal?: AbortSignal
}): Promise<SchedulingCalendarMonth> {
  const qs = new URLSearchParams()
  if (params.startDate && params.endDate) {
    qs.set('startDate', params.startDate)
    qs.set('endDate', params.endDate)
  } else if (params.year != null && params.month != null) {
    qs.set('year', String(params.year))
    qs.set('month', String(params.month))
  }
  if (params.programsId != null) {
    qs.set('programsId', String(params.programsId))
  }
  if (params.programId != null) {
    qs.set('programId', String(params.programId))
  }
  const res = await fetch(`${getApiUrl()}/api/scheduling/calendar?${qs.toString()}`, { signal: params.signal })
  return parseJson(res)
}

export async function fetchPublicSchedulingClasses(): Promise<PublicSchedulingClassOption[]> {
  const res = await fetch(`${getApiUrl()}/api/public/scheduling/classes`)
  return parseJson(res)
}

export async function adminFetchSchedulingCalendarClasses(): Promise<PublicSchedulingClassOption[]> {
  const res = await adminApiRequest('/api/admin/scheduling/classes')
  return parseJson(res)
}

export async function adminFetchSchedulingCalendar(params: {
  year?: number
  month?: number
  startDate?: string
  endDate?: string
  programsId?: number | null
  programId?: number | null
  formActive?: CalendarFormActiveFilter
  signal?: AbortSignal
}): Promise<SchedulingCalendarMonth> {
  const qs = new URLSearchParams({
    formActive: params.formActive ?? 'all',
  })
  if (params.startDate && params.endDate) {
    qs.set('startDate', params.startDate)
    qs.set('endDate', params.endDate)
  } else if (params.year != null && params.month != null) {
    qs.set('year', String(params.year))
    qs.set('month', String(params.month))
  }
  if (params.programsId != null) {
    qs.set('programsId', String(params.programsId))
  }
  if (params.programId != null) {
    qs.set('programId', String(params.programId))
  }
  const res = await adminApiRequest(`/api/admin/scheduling/calendar?${qs.toString()}`, {
    signal: params.signal,
    cache: 'no-store',
  })
  return parseJson(res)
}

export async function adminSetCalendarOccurrenceStatus(
  status: CalendarOccurrenceStatus,
): Promise<CalendarOccurrenceStatus> {
  const res = await adminApiRequest('/api/admin/scheduling/calendar/occurrence', {
    method: 'PUT',
    body: JSON.stringify(status),
  })
  return parseJson(res)
}

export async function adminSetCalendarDayStatus(status: CalendarDayStatus): Promise<CalendarDayStatus> {
  const res = await adminApiRequest('/api/admin/scheduling/calendar/day', {
    method: 'PUT',
    body: JSON.stringify(status),
  })
  return parseJson(res)
}

export async function adminPreviewCalendarCancellation(
  selection: { date: string; slotId?: number },
  signal?: AbortSignal,
): Promise<CalendarCancellationPreview> {
  const res = await adminApiRequest('/api/admin/scheduling/calendar/cancellation-preview', {
    method: 'POST',
    body: JSON.stringify(selection),
    signal,
  })
  return parseJson(res)
}

export async function adminFetchSchedulingForm(id: number): Promise<SchedulingFormDetail> {
  const res = await adminApiRequest(`/api/admin/scheduling/forms/${id}`)
  return parseJson(res)
}

export async function adminSaveSchedulingForm(
  payload: Partial<SchedulingFormSummary> & { title: string },
  id?: number,
): Promise<SchedulingFormSummary> {
  const res = await adminApiRequest(
    id ? `/api/admin/scheduling/forms/${id}` : '/api/admin/scheduling/forms',
    {
      method: id ? 'PUT' : 'POST',
      body: JSON.stringify({
        title: payload.title,
        description: payload.description,
        startDate: normalizeSchedulingDate(payload.startDate),
        endDate: normalizeSchedulingDate(payload.endDate),
        isActive: payload.isActive,
        maxSlotsPerUser: payload.maxSlotsPerUser ?? null,
        slotCostMonthlyCents: payload.slotCostMonthlyCents ?? 0,
        costUnit: payload.costUnit ?? undefined,
        freeSlotsPerUser: payload.freeSlotsPerUser ?? 0,
        maxFreeSlotsTotal: payload.maxFreeSlotsTotal ?? null,
        pricingOverridesProgram: payload.pricingOverridesProgram,
      }),
    },
  )
  return parseJson(res)
}

export async function resetClassPricing(formId: number): Promise<SchedulingFormSummary> {
  const res = await adminApiRequest(`/api/admin/scheduling/forms/${formId}/pricing/reset`, {
    method: 'POST',
  })
  return parseJson(res)
}

export async function adminUpdateSignupFields(
  formId: number,
  signupFields: string[],
  mandateWaiver?: boolean,
): Promise<SchedulingFormSummary> {
  const res = await adminApiRequest(`/api/admin/scheduling/forms/${formId}/signup-fields`, {
    method: 'PUT',
    body: JSON.stringify({ signupFields, mandateWaiver: Boolean(mandateWaiver) }),
  })
  return parseJson(res)
}

export async function adminDeleteSchedulingForm(id: number): Promise<void> {
  const res = await adminApiRequest(`/api/admin/scheduling/forms/${id}`, { method: 'DELETE' })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.message || 'Failed to delete form')
  }
}

export async function adminSetSchedulingFormEnrollSites(
  formId: number,
  enrollSites: EnrollSiteKey[],
): Promise<SchedulingFormSummary> {
  const capabilities = await getSchedulingEnrollApiCapabilities()
  const body = adaptFormEnrollSitesBody(enrollSites, capabilities.schedulingEnrollSites)
  const res = await adminApiRequest(`/api/admin/scheduling/forms/${formId}/active`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  })
  return parseJson(res)
}

/** @deprecated Use adminSetSchedulingFormEnrollSites */
export async function adminSetSchedulingFormActive(
  formId: number,
  isActive: boolean,
): Promise<SchedulingFormSummary> {
  const res = await adminApiRequest(`/api/admin/scheduling/forms/${formId}/active`, {
    method: 'PATCH',
    body: JSON.stringify({ isActive }),
  })
  return parseJson(res)
}

export interface SchedulingOffering {
  id: number
  formId: number
  startDate: string
  endDate: string | null
  evergreen?: boolean
  label: string | null
  isSelected: boolean
  createdAt: string
  updatedAt: string
}

export function formatOfferingDateRange(offering: {
  startDate: string
  endDate?: string | null
  evergreen?: boolean
  label?: string | null
}): string {
  const evergreen = offering.evergreen || !offering.endDate
  if (evergreen) {
    return offering.startDate ? `${offering.startDate} · Ongoing` : 'Ongoing'
  }
  return `${offering.startDate} to ${offering.endDate}`
}

export async function adminFetchOfferings(
  formId: number,
): Promise<SchedulingOffering[]> {
  const res = await adminApiRequest(`/api/admin/scheduling/forms/${formId}/offerings`)
  return parseJson(res)
}

export interface FormActiveDatesResult {
  form: SchedulingFormSummary
  offering: SchedulingOffering
}

/** Set class Active dates (session / evergreen). Syncs form + selected offering. */
export async function adminUpdateFormActiveDates(
  formId: number,
  payload: { startDate?: string | null; endDate?: string | null; evergreen?: boolean },
): Promise<FormActiveDatesResult> {
  const res = await adminApiRequest(`/api/admin/scheduling/forms/${formId}/active-dates`, {
    method: 'PUT',
    body: JSON.stringify({
      startDate: payload.startDate,
      ...(payload.evergreen ? { evergreen: true } : { endDate: payload.endDate ?? null }),
    }),
  })
  return parseJson(res)
}

/** Ensure a class has Active dates backing (selected offering). Creates one if missing. */
export async function adminEnsureFormActiveDates(
  formId: number,
  seed?: { startDate?: string | null; endDate?: string | null },
): Promise<SchedulingOffering> {
  const existing = await adminFetchOfferings(formId)
  const selected = existing.find((o) => o.isSelected) ?? existing[0]
  if (selected) return selected
  const startDate = seed?.startDate ?? null
  const endDate = seed?.endDate ?? null
  const result = await adminUpdateFormActiveDates(
    formId,
    endDate
      ? { startDate, endDate }
      : { startDate, evergreen: true },
  )
  return result.offering
}

export async function adminCreateOffering(
  formId: number,
  payload: { startDate?: string | null; endDate?: string | null; evergreen?: boolean; label?: string | null },
): Promise<SchedulingOffering> {
  const res = await adminApiRequest(`/api/admin/scheduling/forms/${formId}/offerings`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  return parseJson(res)
}

export async function adminUpdateOffering(
  id: number,
  payload: Partial<{ startDate: string | null; endDate: string | null; evergreen: boolean; label: string | null }>,
): Promise<SchedulingOffering> {
  const res = await adminApiRequest(`/api/admin/scheduling/offerings/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  })
  return parseJson(res)
}

export async function adminSelectOffering(id: number): Promise<SchedulingOffering> {
  const res = await adminApiRequest(`/api/admin/scheduling/offerings/${id}/select`, {
    method: 'PATCH',
  })
  return parseJson(res)
}

export async function adminDeleteOffering(id: number): Promise<void> {
  const res = await adminApiRequest(`/api/admin/scheduling/offerings/${id}`, { method: 'DELETE' })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.message || 'Failed to delete offering')
  }
}

export async function adminCreateSlotBatch(
  formId: number,
  payload: SlotBatchPayload,
): Promise<SchedulingSlotGroup> {
  const res = await adminApiRequest(`/api/admin/scheduling/forms/${formId}/slot-batches`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  const data = await res.json()
  if (!res.ok || !data.success) throw new Error(data.message || 'Failed')
  return data.data
}

export async function adminUpdateSlotGroup(id: number, payload: SlotBatchPayload): Promise<SchedulingSlotGroup> {
  const res = await adminApiRequest(`/api/admin/scheduling/slot-groups/${id}`, {
    method: 'PATCH', body: JSON.stringify(payload),
  })
  return parseJson(res)
}

export async function adminUpdateTimeSlot(
  id: number,
  payload: SlotBatchPayload,
): Promise<SchedulingTimeSlot> {
  const res = await adminApiRequest(`/api/admin/scheduling/time-slots/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  })
  return parseJson(res)
}

export async function adminDeleteTimeSlot(id: number): Promise<void> {
  const res = await adminApiRequest(`/api/admin/scheduling/time-slots/${id}`, { method: 'DELETE' })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.message || 'Failed to delete time slot')
  }
}

export async function adminDeleteSlotGroup(id: number): Promise<void> {
  const res = await adminApiRequest(`/api/admin/scheduling/slot-groups/${id}`, { method: 'DELETE' })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.message || 'Failed to delete time slot')
  }
}

export async function adminFetchSignups(
  formId?: number,
  options?: { archived?: boolean },
): Promise<SchedulingSignup[]> {
  const params = new URLSearchParams()
  if (formId) params.set('formId', String(formId))
  if (options?.archived) params.set('archived', 'true')
  const qs = params.toString() ? `?${params.toString()}` : ''
  const res = await adminApiRequest(`/api/admin/scheduling/signups${qs}`)
  return parseJson(res)
}

export async function adminCreateSignup(payload: {
  reenrollFromSignupId?: number
  formId: number
  slotGroupId: number
  timeSlotId?: number
  enrollmentStartDate: string
  memberId?: number
  email?: string
  firstName?: string
  lastName?: string
  phone?: string
  responses?: Record<string, string | boolean | number | string[]>
  sendEmails?: boolean
}): Promise<SchedulingSignup> {
  const res = await adminApiRequest('/api/admin/scheduling/signups', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  return parseJson(res)
}

export async function adminFetchOrphanedSignups(formId: number): Promise<SchedulingOrphanedSignup[]> {
  const res = await adminApiRequest(`/api/admin/scheduling/orphaned-signups?formId=${formId}`)
  return parseJson(res)
}

export async function adminReEnrollOrphanedSignup(
  orphanId: number,
  payload: { targetFormId: number; slotGroupId: number },
): Promise<SchedulingSignup> {
  const res = await adminApiRequest(`/api/admin/scheduling/orphaned-signups/${orphanId}/re-enroll`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  return parseJson(res)
}

export async function adminDeleteOrphanedSignup(orphanId: number): Promise<void> {
  const res = await adminApiRequest(`/api/admin/scheduling/orphaned-signups/${orphanId}`, {
    method: 'DELETE',
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.message || 'Failed to remove orphaned signup')
  }
}

export async function adminUpdateSignupStatus(
  id: number,
  status: 'confirmed' | 'cancelled',
): Promise<SchedulingSignup> {
  const res = await adminApiRequest(`/api/admin/scheduling/signups/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  })
  return parseJson(res)
}

export async function adminArchiveSignup(id: number, archived: boolean): Promise<SchedulingSignup> {
  const res = await adminApiRequest(`/api/admin/scheduling/signups/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ archived }),
  })
  return parseJson(res)
}

export async function adminResendSignupEmail(
  id: number,
  emailType: 'confirmation' | 'waiver',
): Promise<SchedulingSignup> {
  const res = await adminApiRequest(`/api/admin/scheduling/signups/${id}/resend-email`, {
    method: 'POST',
    body: JSON.stringify({ emailType }),
  })
  return parseJson(res)
}

export async function adminResetSignupMemberPassword(
  signupId: number,
  payload: { mode: 'manual' | 'email_temp'; password?: string },
): Promise<{ message: string }> {
  const res = await adminApiRequest(`/api/admin/scheduling/signups/${signupId}/member-password`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  })
  const data = await res.json()
  if (!res.ok || !data.success) {
    throw new Error(data.message || 'Failed to reset password')
  }
  return { message: data.message || 'Password updated' }
}

/** @deprecated Use adminResetSignupMemberPassword */
export async function adminUpdateSignupMemberPassword(
  signupId: number,
  password: string,
): Promise<void> {
  await adminResetSignupMemberPassword(signupId, { mode: 'manual', password })
}

export async function adminUpdateSlotGroupMax(
  id: number,
  maxParticipants: number,
): Promise<SchedulingSlotGroup> {
  const res = await adminApiRequest(`/api/admin/scheduling/slot-groups/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ maxParticipants }),
  })
  return parseJson(res)
}

export const SCHEDULING_DAYS = [
  { value: 0, label: 'Sunday' },
  { value: 1, label: 'Monday' },
  { value: 2, label: 'Tuesday' },
  { value: 3, label: 'Wednesday' },
  { value: 4, label: 'Thursday' },
  { value: 5, label: 'Friday' },
  { value: 6, label: 'Saturday' },
]

export const DAY_ABBREVIATIONS = ['Sun', 'M', 'Tu', 'W', 'Th', 'F', 'Sat'] as const

export function dayAbbrev(dayOfWeek: number | null | undefined): string | null {
  if (dayOfWeek == null) return null
  return DAY_ABBREVIATIONS[dayOfWeek] ?? null
}

/** True when day-mode slots span more than one week letter (e.g. A and B). */
export function schedulingHasMultipleWeeks(groups: SchedulingSlotGroup[]): boolean {
  const letters = new Set<string>()
  for (const group of groups) {
    if (group.scheduleMode === 'date') continue
    for (const occ of group.occurrences) {
      letters.add(occ.weekLetter || 'A')
    }
  }
  return letters.size > 1
}

/** True when a single slot group's day-mode occurrences span multiple week letters. */
export function slotGroupHasMultipleWeekLetters(
  items: Array<{ weekLetter?: string | null; scheduleMode?: string | null }>,
): boolean {
  const letters = new Set<string>()
  for (const item of items) {
    if (item.scheduleMode === 'date') continue
    letters.add(item.weekLetter?.trim() || 'A')
  }
  return letters.size > 1
}

/** Build slotGroupId → week letters for calendar / class schedule views. */
export function weekLettersBySlotGroup(
  items: Array<{
    slotGroupId: number
    weekLetter?: string | null
    scheduleMode?: string | null
  }>,
): Map<number, Set<string>> {
  const map = new Map<number, Set<string>>()
  for (const item of items) {
    if (item.scheduleMode === 'date') continue
    if (!map.has(item.slotGroupId)) map.set(item.slotGroupId, new Set())
    map.get(item.slotGroupId)!.add(item.weekLetter?.trim() || 'A')
  }
  return map
}

export function includeWeekForSlotGroup(
  weekMap: Map<number, Set<string>>,
  slotGroupId: number,
): boolean {
  return (weekMap.get(slotGroupId)?.size ?? 0) > 1
}

/** User-facing occurrence label; week letter only when multiple weeks exist. */
export function formatSchedulingOccurrenceLabel(
  occ: SchedulingTimeSlot,
  options: { includeWeek: boolean; formatTime?: (time: string) => string },
): string {
  const formatTime =
    options.formatTime ??
    ((time: string) => {
      const [h, m] = time.split(':').map(Number)
      const period = h >= 12 ? 'PM' : 'AM'
      const hour = h % 12 || 12
      return `${hour}:${String(m).padStart(2, '0')} ${period}`
    })

  const parts: string[] = []
  if (options.includeWeek) {
    parts.push(`${occ.weekLetter?.trim() || 'A'}-Week`)
  }
  if (occ.scheduleMode === 'date' && occ.specificDate) {
    parts.push(occ.specificDate)
  } else if (occ.dayName) {
    parts.push(occ.dayName)
  } else if (occ.dayOfWeek != null) {
    parts.push(SCHEDULING_DAYS.find((d) => d.value === occ.dayOfWeek)?.label ?? '')
  }
  if (occ.startTime && occ.endTime) {
    parts.push(`${formatTime(occ.startTime)} – ${formatTime(occ.endTime)}`)
  }
  return parts.filter(Boolean).join(' · ')
}

export const WEEK_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')
