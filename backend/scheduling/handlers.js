import { prepareDatedEnrollmentAction, processDueEnrollmentActions } from './datedEnrollmentActions.js'
import { scheduleCapacity, scheduleCountsSql, scheduleSignupCountSql } from './scheduleCapacity.js'
import { resolveAdminSignupResponses } from './adminSignupContact.js'
import { saveAssessmentTime } from './trialAssessmentSchedule.js'
import { recordBillingActivity } from '../billing/billingActivity.js'
import { createEnrollmentPriceAdjustment } from '../billing/customerBillingAdjustments.js'
import { requireAdminFacilityScope } from '../billing/adminFacilityScope.js'
import { billConfirmedRegistration } from './registrationBilling.js'
import { requireSignupCheckout } from './signupPaymentGate.js'
import crypto from 'crypto'
import Joi from 'joi'
import jwt from 'jsonwebtoken'
import { resolveJwtSecret } from '../auth/jwtSecret.js'
import { normalizeOptionalPhoneNumber, normalizePhoneNumber } from '../phoneNumbers.js'
import {
  countActiveSignupsForMember,
  countActiveSignupsForPricingScope,
  createMemberStub,
  findMemberByEmail,
  findMemberById,
  updateMemberPassword,
} from '../members/createMemberStub.js'
import { notifyEnrollmentReceipt, notifyWelcomeNewMember } from '../email/memberNotifications.js'
import { isValidEmail, resolveMemberContactEmail } from '../email/memberContact.js'
import { notifySignupStatusChange, notifyTimeSlotScheduleChange } from '../platform/messageSchedulingThreads.js'
import {
  buildDailyRoster,
  dateInTimeZone,
  emailDailyRosterManually,
  validateRosterDate,
} from './dailyRoster.js'
import { sendRegistrationNotification } from './registrationNotificationEmail.js'
import { broadcastMessageEvent } from '../platform/messageRealtime.js'
import { sendDemotionEmail } from './demotionEmail.js'
import { sendMagicLinkEmail } from './magicLinkEmail.js'
import { sendPromotionEmail } from './promotionEmail.js'
import {
  generateTemporaryPassword,
  sendTemporaryPasswordEmail,
} from './tempPasswordEmail.js'
import { sendWaiverEmail } from './waiverEmail.js'
import { buildSignupOrderPreview, loadMemberScopeSignups, pricingScopeKey, WeeklyTierSlotLimitError } from './orderPricing.js'
import { persistDiscountSnapshot } from './discountEngine.js'
import { persistSignupCharges } from './persistSignupCharges.js'
import { getStripeClient } from '../billing/stripeBilling.js'
import { createEnrollmentStripeSubscriptions, createEnrollmentAnnualMembershipSubscriptions } from '../billing/stripeEnrollmentCheckout.js'
import {
  safeCancelSubscriptionsForSource,
  cancelSubscriptionsForSource,
  reactivateSubscriptionForSource,
  setSubscriptionPausedForSource,
} from './billingSubscriptions.js'
import { ensureEnrollmentLifecycleColumns, updateSignupLifecycleStatus } from './enrollmentLifecycle.js'
import { trySavepoint } from './transactionSavepoint.js'
import { persistEnrollmentPauseBilling, handleEnrollmentPauseBilling, syncFamilyEnrollmentDiscounts, applyScheduledPauses, schedulePauseNextMonth, applyImmediatePause, clearScheduledPause } from './pauseEnrollmentBilling.js'
import { buildAdminMemberEnrollments, autoCompleteEndedEnrollments } from './adminEnrollmentsView.js'
import {
  buildAdminEnrollmentsByMember,
  buildAdminClassRegistrationSummaries,
  buildAdminFormSlotEnrollments,
} from './adminRegistrationsOverview.js'
import {
  persistMultiClassPassPurchaseCharge,
  persistPassRedemptionCharge,
} from './persistMultiClassPassCharges.js'
import {
  createMemberPassPurchase,
  loadProgramPassPackages,
  redeemPassForSignup,
  safeRestorePassCreditsForSignup,
  selectPassForRedemption,
} from '../programs/multiClassPass.js'
import { countAllocatedFreeSlotsForMember } from './freeSlotAllocation.js'
import { computeMonthlyPricing, buildReceiptPricingSummary } from './pricing.js'
import {
  hoursPerMonthForEnrollment,
  loadTimeSlotsBySlotGroupIds,
} from './slotHours.js'
import { persistFreePassRedemptions } from './freePassEngine.js'
import {
  loadEffectivePricingForForm,
  loadProgramPricingRow,
  resolveFormProgramsId,
  resolveEffectiveFormPricing,
} from '../programs/pricingDefaults.js'
import {
  generateMagicToken,
  issueSignupAuthToken,
  storeMagicToken,
  verifyMagicToken,
  verifyMemberPassword,
  verifySignupAuthToken,
} from './signupAuth.js'
import {
  buildSignupPositionMessage,
  computeSignupPositions,
  demoteToWaitlist,
  loadSignupContext,
  promoteFromWaitlist,
  rebalanceCapacity,
} from './waitlist.js'
import {
  DEFAULT_SIGNUP_FIELDS,
  mergeSignupFieldsForSave,
  normalizeSignupResponsePhones,
  validateSignupResponses,
} from './signupFieldCatalog.js'
import { updateScheduleSlots } from './updateScheduleSlots.js'
import { expandSlotBatch } from './slotExpansion.js'
import { expandCalendarRange } from './calendarExpansion.js'
import {
  loadSchedulingClasses,
  loadSchedulingCalendar,
  parseCalendarDateRange,
  setSchedulingOccurrenceCancellation,
} from './calendarQuery.js'
import { setSchedulingDayCancellation } from './dayCancellation.js'
import { calendarCancellationSummary, previewCalendarCancellation, queueCalendarCancellation,
  retireCalendarCancellation, validateCancellationEmailBody, wakeCalendarCancellationNotifier } from './calendarCancellationNotifications.js'
import { linkMemberToSchoolFromName } from '../schools/handlers.js'
import { loadGroupDisplayLabels, slotLabelForSignupRow, buildSlotDisplayLabel, buildGroupDisplayLabel } from './slotDisplayLabel.js'
import { resolveSlotActiveDates } from './slotActiveDates.js'
import { sortOccurrenceRows, sortSlotGroups } from './slotSort.js'
import { normalizeEnrollmentStartDate } from './enrollmentStartDate.js'
import { assertEnrollmentDateAvailable } from './enrollmentDateAvailability.js'
import { billingDateKey } from '../billing/customerBillingPricing.js'
import {
  authorizeSignupBatchPayer,
  findExplicitlyLinkedSchedulingMember,
} from './signupPayerAuthorization.js'

function enrollmentDueNowCents(preview) {
  if (!preview) return 0
  const fees = Math.round((Number(preview.additionalFeesOneTime) || 0) * 100)
  const firstMonth = Math.round(Number(preview.firstMonth?.totalCents) || 0)
  const oneTimeTuition = Math.round(Number(preview.oneTimeTuition?.totalCents) || 0)
  const passes = Math.round(Number(preview.passPurchaseTotalCents) || 0)
  const carriedForward = Math.max(0, Math.round(Number(preview.carriedForward?.totalCents) || 0))
  return Math.max(0, fees + firstMonth + oneTimeTuition + passes + carriedForward)
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

async function buildOrphanSnapshot(db, groupId) {
  const groupRes = await db.query(
    `
    SELECT sg.*, f.title AS form_title, f.start_date AS form_start_date, f.end_date AS form_end_date
    FROM scheduling_slot_group sg
    JOIN scheduling_form f ON f.id = sg.form_id
    WHERE sg.id = $1
    `,
    [groupId],
  )
  if (groupRes.rows.length === 0) return null

  const group = groupRes.rows[0]
  const form = { start_date: group.form_start_date, end_date: group.form_end_date }
  const slotsRes = await db.query(
    `
    SELECT * FROM scheduling_time_slot
    WHERE slot_group_id = $1
    ORDER BY week_letter NULLS LAST, day_of_week NULLS LAST, specific_date NULLS LAST, start_time, id
    `,
    [groupId],
  )
  const occurrences = slotsRes.rows
  const dates = resolveSlotActiveDates(group, form)
  return {
    formTitle: group.form_title,
    slotLabel: buildGroupDisplayLabel(occurrences),
    occurrences: occurrences.map((row) => ({
      weekLetter: row.week_letter || null,
      dayOfWeek: row.day_of_week,
      specificDate: formatDateOnly(row.specific_date),
      startTime: formatTime(row.start_time),
      endTime: formatTime(row.end_time),
      scheduleMode: row.schedule_mode || 'day',
    })),
    activeStart: dates.activeStart,
    activeEnd: dates.activeEnd,
    slotGroupId: Number(groupId),
  }
}

/** Move all signups on a group to orphaned state before slot/group delete. */
async function orphanSignupsForSlotGroup(db, groupId) {
  const snapshot = await buildOrphanSnapshot(db, groupId)
  if (!snapshot) return

  const orphaned = await db.query(
    `
    UPDATE scheduling_signup
    SET
      status_at_orphaning = status,
      orphaned_snapshot = $2::jsonb,
      orphaned_at = NOW(),
      slot_group_id = NULL,
      time_slot_id = NULL,
      status = 'cancelled'
    WHERE slot_group_id = $1 AND orphaned_at IS NULL
    RETURNING id
    `,
    [groupId, JSON.stringify(snapshot)],
  )

  // Stop future recurring billing and restore any consumed pass credits.
  for (const row of orphaned.rows) {
    await safeCancelSubscriptionsForSource(db, { sourceType: 'scheduling_signup', sourceId: row.id })
    await safeRestorePassCreditsForSignup(db, { signupId: row.id, reason: 'Class removed' })
  }
}

export async function insertSignupForMember(
  client,
  {
    formId,
    formRow,
    slotGroupId,
    memberId,
    responses,
    firstOccurrenceId,
    formTitle,
    mandateWaiver,
    groupDisplayLabel,
    firstOccurrenceLabel,
    adminStub = false,
    pricingOptionKey = null,
    enrollmentStartDate = null,
  },
) {
  await assertEnrollmentDateAvailable(client, {
    formId, slotGroupId, timeSlotId: firstOccurrenceId,
    enrollmentStartDate, lock: true,
  })
  const activeCount = await countActiveSignupsForPricingScope(client, formRow, memberId)
  const { effectiveDbRow } = await loadEffectivePricingForForm(client, formRow)
  const maxSlots =
    effectiveDbRow.max_slots_per_user != null ? Number(effectiveDbRow.max_slots_per_user) : null
  if (maxSlots != null && activeCount >= maxSlots) {
    const err = new Error(
      `Maximum of ${maxSlots} slot${maxSlots === 1 ? '' : 's'} reached for this form`,
    )
    err.code = 'MAX_SLOTS'
    throw err
  }

  const lock = await client.query(
    `
    SELECT sg.max_participants,
      ${scheduleSignupCountSql('sg.id')} + pending_registration_holds(sg.id,$3) AS signup_count
    FROM scheduling_slot_group sg
    WHERE sg.id = $1 AND sg.form_id = $2 AND sg.is_active = TRUE
    FOR UPDATE OF sg
    `,
    [slotGroupId, formId, memberId],
  )

  if (lock.rows.length === 0) {
    const err = new Error('Time slot not available')
    err.code = 'SLOT_UNAVAILABLE'
    throw err
  }

  const { max_participants, signup_count } = lock.rows[0]
  const signupStatus =
    Number(signup_count) < Number(max_participants) ? 'confirmed' : 'waitlisted'

  const reserved = (await client.query(`SELECT id, email FROM scheduling_signup WHERE member_id=$1 AND slot_group_id=$2
    AND status='pending_setup' ORDER BY reserved_until DESC,id LIMIT 1 FOR UPDATE`, [memberId,slotGroupId])).rows[0]
  const reservedId = reserved?.id
  if (!isValidEmail(responses.email)) {
    const contact = await resolveMemberContactEmail(client, { id: memberId }, { includeBillingPayer: true })
    const email = contact?.email || reserved?.email
    if (!isValidEmail(email)) {
      const error = new Error('Add a contact email for the athlete or their household before registering.')
      error.statusCode = 400
      throw error
    }
    responses = { ...responses, email }
  }
  const insert = await client.query(
    reservedId ? `UPDATE scheduling_signup SET
      form_id=$1,time_slot_id=$2,slot_group_id=$3,member_id=$4,first_name=$5,last_name=$6,email=$7,phone=$8,
      field_responses=$9,responses=$10,status=$11,admin_stub=$12,pricing_option_key=$13,enrollment_start_date=COALESCE($14::date,CURRENT_DATE)
      WHERE id=$15 RETURNING *` : `
    INSERT INTO scheduling_signup
      (form_id, time_slot_id, slot_group_id, member_id,
       first_name, last_name, email, phone, field_responses, responses, status, admin_stub,
       pricing_option_key, enrollment_start_date)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
            COALESCE($14::date, CURRENT_DATE))
    RETURNING *
    `,
    [
      formId,
      firstOccurrenceId,
      slotGroupId,
      memberId,
      responses.first_name || null,
      responses.last_name || null,
      responses.email,
      responses.phone || null,
      JSON.stringify(responses),
      JSON.stringify(responses),
      signupStatus,
      adminStub,
      pricingOptionKey || null,
      normalizeEnrollmentStartDate(enrollmentStartDate),
      ...(reservedId ? [reservedId] : []),
    ],
  )

  const signupId = insert.rows[0].id
  const positions = await computeSignupPositions(client, slotGroupId, signupId)
  const totalSlotsAfter = activeCount + 1
  const freeGranted = await countAllocatedFreeSlotsForMember(
    client,
    formRow,
    memberId,
    effectiveDbRow,
  )

  const pricingOptions = {}
  if ((effectiveDbRow?.cost_unit ?? 'per_month') === 'per_hour') {
    const memberSignups = await loadMemberScopeSignups(client, formRow, memberId)
    const groupIds = [...new Set(memberSignups.map((s) => s.slotGroupId))]
    const timeSlotsByGroup = await loadTimeSlotsBySlotGroupIds(client, groupIds)
    pricingOptions.slotHoursPerMonth = memberSignups.map((s) =>
      hoursPerMonthForEnrollment(timeSlotsByGroup.get(s.slotGroupId) || [], {
        timeSlotId: s.timeSlotId,
      }),
    )
  }

  const pricing = computeMonthlyPricing(
    effectiveDbRow,
    totalSlotsAfter,
    freeGranted,
    pricingOptions,
  )
  positions.pricing = pricing

  return {
    signupRow: insert.rows[0],
    signupId,
    signupStatus,
    positions,
    pricing,
    slotLabel: groupDisplayLabel || firstOccurrenceLabel || '',
    formTitle,
    mandateWaiver,
    responses,
  }
}

async function sendSignupNotificationEmails(pool, {
  signupStatus,
  signupId,
  memberId,
  responses,
  formTitle,
  slotLabel,
  pricing,
  mandateWaiver,
}) {
  let confirmationEmailSentAt = null
  let waiverEmailSentAt = null

  if (memberId) {
    try {
      const receipt = await notifyEnrollmentReceipt(pool, {
        memberId: Number(memberId),
        programName: formTitle || 'Class',
        slotLabel: slotLabel || '',
        status: signupStatus === 'waitlisted' ? 'waitlisted' : 'confirmed',
        schedulingSignupId: signupId,
        athleteName: `${responses.first_name || ''} ${responses.last_name || ''}`.trim() || undefined,
        pricingSummary: buildReceiptPricingSummary(pricing),
      })
      if (receipt.sent) confirmationEmailSentAt = new Date().toISOString()
    } catch (emailErr) {
      console.error('[scheduling] enrollment receipt email failed:', emailErr.message)
    }
  }

  if (mandateWaiver) {
    try {
      await sendWaiverEmail({
        parentFirstName: String(responses.parent_first_name || ''),
        parentEmail: String(responses.parent_email || ''),
        athleteFirstName: String(responses.first_name || ''),
        athleteLastName: String(responses.last_name || ''),
        formTitle,
      })
      waiverEmailSentAt = new Date().toISOString()
    } catch (emailErr) {
      console.error('[scheduling] waiver email failed:', emailErr.message)
    }
  }

  if (confirmationEmailSentAt || waiverEmailSentAt) {
    await pool.query(
      `
      UPDATE scheduling_signup
      SET confirmation_email_sent_at = COALESCE($1, confirmation_email_sent_at),
          waiver_email_sent_at = COALESCE($2, waiver_email_sent_at)
      WHERE id = $3
      `,
      [confirmationEmailSentAt, waiverEmailSentAt, signupId],
    )
  }
}

async function notifyEnrollmentReceiptForSignup(pool, signupId, statusOverride) {
  const ctx = await loadSignupContext(pool, signupId)
  if (!ctx?.signup?.member_id) return { sent: false }

  const signup = ctx.signup
  const status =
    statusOverride ?? (signup.status === 'waitlisted' ? 'waitlisted' : 'confirmed')
  const responses =
    signup.responses && Object.keys(signup.responses).length > 0
      ? signup.responses
      : signup.field_responses || {}

  return notifyEnrollmentReceipt(pool, {
    memberId: Number(signup.member_id),
    programName: ctx.formTitle || 'Class',
    slotLabel: ctx.slotLabel || '',
    status,
    schedulingSignupId: signupId,
    athleteName:
      `${responses.first_name || ctx.registrantFirstName || ''} ${responses.last_name || ''}`.trim() ||
      undefined,
  })
}

function mapOrphanedSignupRow(row) {
  const responses = row.responses && Object.keys(row.responses).length > 0
    ? row.responses
    : row.field_responses || {}
  const snapshot = row.orphaned_snapshot || {}
  return {
    id: Number(row.id),
    formId: Number(row.form_id),
    formTitle: row.form_title || snapshot.formTitle || '',
    memberId: row.member_id != null ? Number(row.member_id) : null,
    firstName: responses.first_name || row.first_name,
    lastName: responses.last_name || row.last_name,
    email: responses.email || row.email,
    phone: responses.phone || row.phone,
    statusAtOrphaning: row.status_at_orphaning,
    orphanedAt: row.orphaned_at,
    orphanedSnapshot: snapshot,
  }
}

function formatTime(t) {
  if (!t) return null
  const s = String(t)
  return s.length >= 5 ? s.slice(0, 5) : s
}

function formatDateOnly(value) {
  if (value == null || value === '') return null
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null
    const y = value.getUTCFullYear()
    const m = String(value.getUTCMonth() + 1).padStart(2, '0')
    const d = String(value.getUTCDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
  }
  const s = String(value).trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10)
  return null
}

async function isFormLinkedToActiveEvent(pool, formId) {
  const result = await pool.query(
    `
    SELECT id FROM events
    WHERE scheduling_form_id = $1
      AND COALESCE(archived, FALSE) = FALSE
    LIMIT 1
    `,
    [formId],
  )
  return result.rows.length > 0
}

function parseSignupFields(row) {
  const raw = row.signup_fields
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw)
    } catch {
      return [...DEFAULT_SIGNUP_FIELDS]
    }
  }
  return [...DEFAULT_SIGNUP_FIELDS]
}

function mapFormRow(row, programRow = null) {
  const effective = resolveEffectiveFormPricing(programRow, row)
  const enrollSites = Array.isArray(row.enroll_sites)
    ? row.enroll_sites
    : row.is_active
      ? ['athletics', 'gymnastics', 'basketball']
      : []
  return {
    id: Number(row.id),
    title: row.title,
    description: row.description,
    startDate: formatDateOnly(row.start_date),
    endDate: formatDateOnly(row.end_date),
    signupFields: parseSignupFields(row),
    mandateWaiver: Boolean(row.mandate_waiver),
    isActive: row.is_active,
    enrollSites,
    programsId: row.programs_id != null ? Number(row.programs_id) : null,
    pricingOverridesProgram: effective.pricingOverridesProgram,
    maxSlotsPerUser: effective.maxSlotsPerUser,
    slotCostMonthlyCents: effective.slotCostMonthlyCents,
    freeSlotsPerUser: effective.freeSlotsPerUser,
    maxFreeSlotsTotal: effective.maxFreeSlotsTotal,
    formMaxSlotsPerUser: effective.formMaxSlotsPerUser,
    formSlotCostMonthlyCents: effective.formSlotCostMonthlyCents,
    formFreeSlotsPerUser: effective.formFreeSlotsPerUser,
    formMaxFreeSlotsTotal: effective.formMaxFreeSlotsTotal,
    programMaxSlotsPerUser: effective.programMaxSlotsPerUser,
    programSlotCostMonthlyCents: effective.programSlotCostMonthlyCents,
    programFreeSlotsPerUser: effective.programFreeSlotsPerUser,
    programMaxFreeSlotsTotal: effective.programMaxFreeSlotsTotal,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

async function mapFormRowWithPricing(db, row) {
  const programRow =
    row.programs_id != null ? await loadProgramPricingRow(db, Number(row.programs_id)) : null
  return mapFormRow(row, programRow)
}

function programClassOptionKey(formId) {
  return `${formId}`
}

function programSlotSignupKey(formId, slotGroupId, timeSlotId) {
  return `${formId}:${slotGroupId}:${timeSlotId ?? 'none'}`
}

function buildProgramClassOptionsFromDetail(detail, { signedUpSlotKeys = null } = {}) {
  const slots = []
  for (const group of detail.slotGroups) {
    for (const occ of group.occurrences) {
      const slotKey = programSlotSignupKey(detail.id, group.id, occ.id)
      slots.push({
        slotGroupId: group.id,
        timeSlotId: occ.id,
        label: group.displayLabel || occ.displayLabel || '',
        isFull: group.isFull,
        spotsRemaining: group.spotsRemaining,
        waitlistCount: group.waitlistCount ?? 0,
        alreadySignedUp: signedUpSlotKeys?.has(slotKey) ?? false,
        scheduleMode: occ.scheduleMode || group.scheduleMode || 'day',
        dayOfWeek: occ.dayOfWeek ?? null,
        dayName: occ.dayName ?? null,
        specificDate: occ.specificDate ?? null,
        startTime: occ.startTime,
        endTime: occ.endTime,
        weekLetter: occ.weekLetter ?? null,
      })
    }
  }
  if (slots.length === 0) return []
  return [{
    key: programClassOptionKey(detail.id),
    formId: detail.id,
    formTitle: detail.title,
    slots,
  }]
}

async function loadFormProgramsId(pool, formId) {
  const res = await pool.query(
    'SELECT program_id, programs_id FROM scheduling_form WHERE id = $1',
    [formId],
  )
  return res.rows[0] ? resolveFormProgramsId(pool, res.rows[0]) : null
}

async function hydrateFormClassMasterProgramsId(pool, formRow) {
  if (!formRow) return formRow
  return {
    ...formRow,
    programs_id: await resolveFormProgramsId(pool, formRow),
  }
}

async function issueSignupAuthForForm(pool, formId, member, {
  actorMemberId = member?.id,
  familyBillingAccountId = null,
  authorityGrant = 'self',
} = {}) {
  const programsId = await loadFormProgramsId(pool, formId)
  return issueSignupAuthToken({
    formId,
    memberId: member.id,
    email: member.email,
    programsId,
    actorMemberId,
    familyBillingAccountId,
    authorityGrant,
  })
}

async function resolveSignupEntryForInsert(pool, entry) {
  const formRes = await pool.query('SELECT * FROM scheduling_form WHERE id = $1', [entry.formId])
  if (formRes.rows.length === 0 || formRes.rows[0].deleted_at || !formRes.rows[0].is_active) {
    const err = new Error('Scheduling form not available')
    err.code = 'FORM_UNAVAILABLE'
    throw err
  }
  const formRow = await hydrateFormClassMasterProgramsId(pool, formRes.rows[0])
  const detail = await loadFormDetail(pool, entry.formId)
  if (!detail) {
    const err = new Error('Scheduling form not available')
    err.code = 'FORM_UNAVAILABLE'
    throw err
  }

  const group = detail.slotGroups.find((g) => g.id === entry.slotGroupId)
  if (!group) {
    const err = new Error('Invalid time slot group')
    err.code = 'INVALID_ENTRY'
    throw err
  }

  const firstOccurrence =
    (entry.timeSlotId != null
      ? group.occurrences.find((o) => o.id === entry.timeSlotId)
      : null) ?? group.occurrences[0]
  if (!firstOccurrence) {
    const err = new Error('Time slot has no schedule entries')
    err.code = 'INVALID_ENTRY'
    throw err
  }
  if (entry.timeSlotId != null && firstOccurrence.id !== entry.timeSlotId) {
    const err = new Error('Invalid time slot selection')
    err.code = 'INVALID_ENTRY'
    throw err
  }

  return {
    formRow,
    detail,
    group,
    firstOccurrence,
  }
}

function mapOfferingRow(row) {
  const endDate = row.end_date ? formatDateOnly(row.end_date) : null
  return {
    id: Number(row.id),
    formId: Number(row.form_id),
    startDate: formatDateOnly(row.start_date),
    endDate,
    evergreen: endDate == null,
    // Offering descriptions/labels are retired product-wide.
    label: null,
    isSelected: Boolean(row.is_selected),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function validateOfferingDateRange(startDate, endDate, evergreen) {
  const start = formatDateOnly(startDate)
  if (startDate && !start) return { ok: false, message: 'Invalid start date' }
  if (evergreen) return { ok: true, startDate: start, endDate: null }
  const end = formatDateOnly(endDate)
  if (endDate && !end) return { ok: false, message: 'Invalid end date' }
  if (start && end && end < start) {
    return { ok: false, message: 'End date must be on or after the start date.' }
  }
  return { ok: true, startDate: start, endDate: end }
}

/**
 * Keep scheduling_form (+ selected offering) Active dates aligned with slot groups
 * so billing/catalog can resolve class start from form or group active_start.
 */
async function syncFormActiveDatesFromSlotGroups(client, formId) {
  const agg = await client.query(
    `
    SELECT
      COUNT(*) AS group_count,
      CASE WHEN COUNT(*) FILTER (WHERE active_start IS NULL) > 0 THEN NULL
        ELSE MIN(active_start) END AS start_date,
      CASE
        WHEN COUNT(*) FILTER (WHERE active_end IS NULL AND dates_tbd IS NOT TRUE) > 0
          THEN NULL
        ELSE MAX(active_end)
      END AS end_date
    FROM scheduling_slot_group
    WHERE form_id = $1
      AND dates_tbd IS NOT TRUE
    `,
    [formId],
  )
  const startDate = formatDateOnly(agg.rows[0]?.start_date)
  if (Number(agg.rows[0]?.group_count) === 0) return null
  const endDate = formatDateOnly(agg.rows[0]?.end_date)

  const formUpdate = await client.query(
    `
    UPDATE scheduling_form
    SET start_date = $2, end_date = $3, updated_at = now()
    WHERE id = $1 AND deleted_at IS NULL
    RETURNING *
    `,
    [formId, startDate, endDate],
  )

  const offeringRes = await client.query(
    `
    SELECT id FROM scheduling_offering
    WHERE form_id = $1
    ORDER BY is_selected DESC NULLS LAST, start_date DESC NULLS LAST, id DESC
    LIMIT 1
    FOR UPDATE
    `,
    [formId],
  )
  if (offeringRes.rows.length > 0) {
    await client.query(
      `
      UPDATE scheduling_offering
      SET start_date = $2, end_date = $3, label = NULL, is_selected = TRUE, updated_at = now()
      WHERE id = $1
      `,
      [offeringRes.rows[0].id, startDate, endDate],
    )
    await client.query(
      `UPDATE scheduling_offering SET is_selected = FALSE, updated_at = now()
       WHERE form_id = $1 AND id <> $2`,
      [formId, offeringRes.rows[0].id],
    )
  } else {
    await client.query(
      `
      INSERT INTO scheduling_offering (form_id, start_date, end_date, label, is_selected)
      VALUES ($1, $2, $3, NULL, TRUE)
      `,
      [formId, startDate, endDate],
    )
  }

  return formUpdate.rows[0] ?? null
}

async function syncOfferingDatesToSlotGroups(client, offeringId, { newStart, newEnd, oldStart, oldEnd }) {
  const groupRes = await client.query(
    `
    UPDATE scheduling_slot_group sg
    SET active_start = $2,
        active_end = $3,
        updated_at = now()
    WHERE sg.offering_id = $1
      AND sg.dates_tbd = FALSE
      AND (
        sg.inherits_offering_dates = TRUE
        OR (
          sg.active_start IS NOT DISTINCT FROM $4::date
          AND sg.active_end IS NOT DISTINCT FROM $5::date
        )
      )
    RETURNING id
    `,
    [offeringId, newStart, newEnd, oldStart, oldEnd],
  )
  const groupIds = groupRes.rows.map((r) => r.id)
  if (groupIds.length === 0) return 0

  await client.query(
    `
    UPDATE scheduling_time_slot ts
    SET active_start = $2,
        active_end = $3,
        updated_at = now()
    WHERE ts.slot_group_id = ANY($1::bigint[])
      AND ts.dates_tbd = FALSE
      AND (
        (ts.active_start IS NULL AND ts.active_end IS NULL)
        OR (
          ts.active_start IS NOT DISTINCT FROM $4::date
          AND ts.active_end IS NOT DISTINCT FROM $5::date
        )
      )
    `,
    [groupIds, newStart, newEnd, oldStart, oldEnd],
  )
  return groupIds.length
}

function mapSlotRow(
  row,
  signupCount = 0,
  form = null,
  offeringById = null,
  groupRow = null,
  siblingRows = null,
) {
  const availability = scheduleCapacity(groupRow?.max_participants ?? row.max_participants, signupCount, groupRow?.reserved_count)
  let dates = resolveSlotActiveDates(row, form, offeringById)
  if (
    groupRow?.inherits_offering_dates &&
    !row.dates_tbd &&
    !row.active_start &&
    !row.active_end
  ) {
    dates = resolveSlotActiveDates(groupRow, form, offeringById)
  }
  const dayOfWeek = row.day_of_week
  return {
    id: Number(row.id),
    slotGroupId: row.slot_group_id != null ? Number(row.slot_group_id) : null,
    formId: Number(row.form_id),
    scheduleMode: row.schedule_mode || 'day',
    weekLetter: row.week_letter || null,
    dayOfWeek: dayOfWeek,
    dayName: dayOfWeek != null ? DAY_NAMES[dayOfWeek] : null,
    specificDate: formatDateOnly(row.specific_date),
    startTime: formatTime(row.start_time),
    endTime: formatTime(row.end_time),
    ...availability,
    activeStart: dates.activeStart,
    activeEnd: dates.activeEnd,
    datesTbd: dates.datesTbd,
    inheritsFormDates: dates.inheritsFormDates,
    inheritsOfferingDates: dates.inheritsOfferingDates,
    isActive: row.is_active,
    displayLabel: buildSlotDisplayLabel(row, { siblingRows: siblingRows ?? undefined }),
  }
}

function mapSlotGroupRow(
  groupRow,
  occurrenceRows,
  signupCount,
  form,
  waitlistCount = 0,
  offeringById = null,
) {
  const availability = scheduleCapacity(groupRow.max_participants, signupCount, groupRow.reserved_count)
  const waitlist = Number(waitlistCount)
  const dates = resolveSlotActiveDates(groupRow, form, offeringById)
  const sortedOccurrenceRows = sortOccurrenceRows(occurrenceRows || [])
  const occurrences = sortedOccurrenceRows.map((row) =>
    mapSlotRow(row, availability.signupCount, form, offeringById, groupRow, sortedOccurrenceRows),
  )
  return {
    id: Number(groupRow.id),
    formId: Number(groupRow.form_id),
    offeringId: groupRow.offering_id != null ? Number(groupRow.offering_id) : null,
    scheduleMode: groupRow.schedule_mode || 'day',
    ...availability,
    waitlistCount: waitlist,
    hasWaitlist: waitlist > 0,
    activeStart: dates.activeStart,
    activeEnd: dates.activeEnd,
    datesTbd: dates.datesTbd,
    inheritsFormDates: dates.inheritsFormDates,
    inheritsOfferingDates: dates.inheritsOfferingDates,
    isActive: groupRow.is_active,
    displayLabel: buildGroupDisplayLabel(sortedOccurrenceRows),
    occurrences,
  }
}

async function mapUpdatedSlot(pool, row, form = null) {
  if (row.slot_group_id != null) {
    const group = (await pool.query(`SELECT sg.*, ${scheduleCountsSql('sg.id')}
      FROM scheduling_slot_group sg WHERE sg.id = $1`, [row.slot_group_id])).rows[0]
    if (group) return mapSlotRow(row, group.signup_count, form, null, group)
  }
  const { rows: [count] } = await pool.query(`SELECT COUNT(*)::int AS enrolled FROM scheduling_signup
    WHERE time_slot_id = $1 AND status = 'confirmed' AND orphaned_at IS NULL AND archived_at IS NULL`, [row.id])
  return mapSlotRow(row, count.enrolled, form)
}

function filterSlotRowsByVisibility(rows, _form, includeInactive) {
  if (includeInactive) return rows
  const today = new Date().toISOString().slice(0, 10)
  return rows.filter((slot) => {
    if (slot.schedule_mode === 'date' && slot.max_participants === 0) return false
    if (slot.dates_tbd) return true
    const activeEnd =
      formatDateOnly(slot.active_end) ?? formatDateOnly(slot.end_date) ?? null
    // Hide only after a slot has ended — allow signup before active_start.
    if (activeEnd && activeEnd < today) return false
    return true
  })
}

function buildSchedulePreview(timeSlots) {
  const daySlots = timeSlots.filter((s) => s.scheduleMode === 'day')
  const dateSlots = timeSlots.filter((s) => s.scheduleMode === 'date')

  const weekMap = new Map()
  for (const slot of daySlots) {
    const letter = slot.weekLetter || 'A'
    if (!weekMap.has(letter)) weekMap.set(letter, new Map())
    const dayMap = weekMap.get(letter)
    const dayKey = slot.dayOfWeek ?? -1
    if (!dayMap.has(dayKey)) dayMap.set(dayKey, { dayName: slot.dayName, times: [] })
    dayMap.get(dayKey).times.push({ startTime: slot.startTime, endTime: slot.endTime })
  }

  const weeks = [...weekMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([weekLetter, dayMap]) => ({
      weekLetter,
      days: [...dayMap.values()].sort((a, b) => {
        const ai = DAY_NAMES.indexOf(a.dayName)
        const bi = DAY_NAMES.indexOf(b.dayName)
        return ai - bi
      }),
    }))

  const datesByDate = new Map()
  for (const slot of dateSlots) {
    const d = slot.specificDate || 'TBD'
    if (!datesByDate.has(d)) datesByDate.set(d, [])
    datesByDate.get(d).push({ startTime: slot.startTime, endTime: slot.endTime })
  }

  return {
    weeks,
    specificDates: [...datesByDate.entries()].map(([date, times]) => ({ date, times })),
  }
}

function mapSignupRow(row, positions = {}) {
  const responses = row.responses && Object.keys(row.responses).length > 0
    ? row.responses
    : row.field_responses || {}
  return {
    id: Number(row.id),
    formId: Number(row.form_id),
    memberId: row.member_id != null ? Number(row.member_id) : null,
    timeSlotId: row.time_slot_id != null ? Number(row.time_slot_id) : null,
    slotGroupId: row.slot_group_id != null ? Number(row.slot_group_id) : null,
    responses,
    firstName: responses.first_name || row.first_name,
    lastName: responses.last_name || row.last_name,
    email: responses.email || row.email,
    phone: responses.phone || row.phone,
    status: row.status,
    signupNumber: positions.signupNumber ?? null,
    maxParticipants: positions.maxParticipants ?? null,
    waitlistPosition: positions.waitlistPosition ?? null,
    totalSlotsForUser: row.total_slots_for_user != null ? Number(row.total_slots_for_user) : undefined,
    profileComplete: row.profile_complete != null ? Boolean(row.profile_complete) : undefined,
    adminStub: Boolean(row.admin_stub),
    createdAt: row.created_at,
    slotLabel: row.slot_label,
    formTitle: row.form_title,
    confirmationEmailSentAt: row.confirmation_email_sent_at || null,
    waiverEmailSentAt: row.waiver_email_sent_at || null,
    promotionEmailSentAt: row.promotion_email_sent_at || null,
    demotionEmailSentAt: row.demotion_email_sent_at || null,
    archivedAt: row.archived_at || null,
    enrollmentStartDate: formatDateOnly(row.enrollment_start_date),
    pricing: positions.pricing ?? undefined,
  }
}

async function attachPositionsToSignups(db, rows) {
  const groupIds = [...new Set(rows.map((r) => r.slot_group_id).filter(Boolean).map(Number))]
  const positionMap = new Map()
  if (!groupIds.length) {
    return rows.map((row) => mapSignupRow(row, {}))
  }

  const maxRes = await db.query(
    'SELECT id, max_participants FROM scheduling_slot_group WHERE id = ANY($1::bigint[])',
    [groupIds],
  )
  const maxByGroup = new Map(
    maxRes.rows.map((r) => [Number(r.id), Number(r.max_participants ?? 0)]),
  )

  const posRes = await db.query(
    `
      SELECT id, slot_group_id, status,
        ROW_NUMBER() OVER (
          PARTITION BY slot_group_id, status
          ORDER BY CASE WHEN status='waitlisted' THEN COALESCE(waitlisted_at,created_at) ELSE created_at END, id
        ) AS rn
      FROM scheduling_signup
      WHERE slot_group_id = ANY($1::bigint[])
        AND status IN ('confirmed', 'waitlisted')
        AND orphaned_at IS NULL
        AND archived_at IS NULL
    `,
    [groupIds],
  )
  for (const p of posRes.rows) {
    const groupId = Number(p.slot_group_id)
    positionMap.set(Number(p.id), {
      signupNumber: p.status === 'confirmed' ? Number(p.rn) : null,
      waitlistPosition: p.status === 'waitlisted' ? Number(p.rn) : null,
      maxParticipants: maxByGroup.get(groupId) ?? 0,
    })
  }

  return rows.map((row) => mapSignupRow(row, positionMap.get(Number(row.id)) || {}))
}

async function sendPromotionEmails(db, promotedRows) {
  for (const row of promotedRows) {
    const ctx = await loadSignupContext(db, row.id)
    if (!ctx?.registrantEmail) continue
    const positions = await computeSignupPositions(db, row.slot_group_id, row.id)
    try {
      await sendPromotionEmail({
        registrantFirstName: ctx.registrantFirstName,
        registrantEmail: ctx.registrantEmail,
        formTitle: ctx.formTitle,
        slotLabel: ctx.slotLabel,
        signupNumber: positions.signupNumber,
        maxParticipants: positions.maxParticipants,
      })
      await db.query(
        'UPDATE scheduling_signup SET promotion_email_sent_at = now() WHERE id = $1',
        [row.id],
      )
    } catch (emailErr) {
      console.error('[scheduling] promotion email failed:', emailErr.message)
    }
  }
}

async function sendDemotionEmails(db, demotedRows) {
  for (const row of demotedRows) {
    const ctx = await loadSignupContext(db, row.id)
    if (!ctx?.registrantEmail) continue
    const positions = await computeSignupPositions(db, row.slot_group_id, row.id)
    try {
      await sendDemotionEmail({
        registrantFirstName: ctx.registrantFirstName,
        registrantEmail: ctx.registrantEmail,
        formTitle: ctx.formTitle,
        slotLabel: ctx.slotLabel,
        waitlistPosition: positions.waitlistPosition,
      })
      await db.query(
        'UPDATE scheduling_signup SET demotion_email_sent_at = now() WHERE id = $1',
        [row.id],
      )
    } catch (emailErr) {
      console.error('[scheduling] demotion email failed:', emailErr.message)
    }
  }
}

async function loadFormDetail(
  pool,
  formId,
  { includeInactive = false } = {},
) {
  const formRes = await pool.query('SELECT * FROM scheduling_form WHERE id = $1', [formId])
  if (formRes.rows.length === 0) return null

  const form = formRes.rows[0]
  if (form.deleted_at) return null
  if (!includeInactive) {
    // Class-backed forms inherit availability from Class Setup. The form flag
    // remains meaningful only for standalone scheduling forms.
    if (form.program_id == null && !form.is_active) {
      return null
    }

    if (form.program_id != null) {
      const { resolveProgramsSchema } = await import('../programs/schema.js')
      const schema = await resolveProgramsSchema(pool)
      const parentActiveColumn = await pool.query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_name = $1 AND column_name = 'is_active' LIMIT 1`,
        [schema.programsTable],
      )
      const activeParentClause =
        parentActiveColumn.rows.length > 0 ? 'AND COALESCE(pr.is_active, TRUE) = TRUE' : ''
      const activeClass = await pool.query(
        `SELECT p.${schema.programFkColumn} AS programs_id
         FROM program p
         INNER JOIN ${schema.programsTable} pr ON pr.id = p.${schema.programFkColumn}
         WHERE p.id = $1
           AND COALESCE(p.archived, FALSE) = FALSE
           AND COALESCE(p.is_active, TRUE) = TRUE
           AND COALESCE(pr.archived, FALSE) = FALSE
           ${activeParentClause}
         LIMIT 1`,
        [Number(form.program_id)],
      )
      if (activeClass.rows.length === 0) return null
      form.programs_id = Number(activeClass.rows[0].programs_id)
    }
  } else if (form.program_id != null) {
    form.programs_id = await resolveFormProgramsId(pool, form)
  }

  const slotParams = [formId]
  const groupWhere = includeInactive
    ? `sg.form_id = $1`
    : `sg.form_id = $1 AND sg.is_active = TRUE`

  const groupsRes = await pool.query(
    `
    SELECT sg.*, ${scheduleCountsSql('sg.id')}
    FROM scheduling_slot_group sg
    WHERE ${groupWhere}
    ORDER BY sg.id
    `,
    slotParams,
  )

  const slotWhere = includeInactive ? 'ts.form_id = $1' : 'ts.form_id = $1 AND ts.is_active = TRUE'
  const slotsRes = await pool.query(
    `
    SELECT ts.*
    FROM scheduling_time_slot ts
    WHERE ${slotWhere}
    ORDER BY ts.slot_group_id, ts.week_letter NULLS LAST, ts.day_of_week NULLS LAST,
      ts.specific_date NULLS LAST, ts.start_time, ts.id
    `,
    slotParams,
  )

  const filteredOccurrences = filterSlotRowsByVisibility(slotsRes.rows, form, includeInactive)
  const occurrencesByGroup = new Map()
  for (const row of filteredOccurrences) {
    const gid = row.slot_group_id
    if (gid == null) continue
    if (!occurrencesByGroup.has(gid)) occurrencesByGroup.set(gid, [])
    occurrencesByGroup.get(gid).push(row)
  }

  const offeringsRes = await pool.query(
    'SELECT * FROM scheduling_offering WHERE form_id = $1',
    [formId],
  )
  const offeringById = new Map(offeringsRes.rows.map((o) => [Number(o.id), o]))

  const slotGroups = sortSlotGroups(
    groupsRes.rows
      .filter((g) => (occurrencesByGroup.get(g.id) || []).length > 0)
      .map((g) =>
        mapSlotGroupRow(
          g,
          occurrencesByGroup.get(g.id),
          g.signup_count,
          form,
          g.waitlist_count,
          offeringById,
        ),
      ),
  )

  const timeSlots = filteredOccurrences.map((s) => {
    const group = groupsRes.rows.find((g) => g.id === s.slot_group_id)
    const groupCount = group ? Number(group.signup_count) : 0
    return mapSlotRow(s, groupCount, form, offeringById, group ?? null)
  })

  let programRow = null
  if (form.programs_id != null) {
    // Ensure pricing columns (pricing_cost_options, multi_class_pass_packages) exist before
    // reading them — the public offerings/enroll path can be hit on a fresh boot before any
    // program-management route has lazily applied migrations 048/049.
    try {
      const { ensureProgramPricingColumns } = await import('../programs/schema.js')
      await ensureProgramPricingColumns(pool)
    } catch (err) {
      console.warn('[scheduling] ensureProgramPricingColumns:', err.message)
    }
    programRow = await loadProgramPricingRow(pool, Number(form.programs_id))
  }

  return {
    ...mapFormRow(form, programRow),
    slotGroups,
    timeSlots,
    schedulePreview: buildSchedulePreview(timeSlots),
  }
}

const formSchema = Joi.object({
  title: Joi.string().trim().min(1).max(255).required(),
  description: Joi.string().trim().allow('', null).optional(),
  startDate: Joi.alternatives().try(Joi.date().iso(), Joi.string().allow('')).allow(null).optional(),
  endDate: Joi.alternatives().try(Joi.date().iso(), Joi.string().allow('')).allow(null).optional(),
  isActive: Joi.boolean().optional(),
  maxSlotsPerUser: Joi.number().integer().min(1).allow(null).optional(),
  slotCostMonthlyCents: Joi.number().integer().min(0).optional(),
  costUnit: Joi.string()
    .valid('per_slot', 'per_class', 'per_week', 'per_month', 'per_offering', 'per_hour')
    .optional(),
  freeSlotsPerUser: Joi.number().integer().min(0).optional(),
  maxFreeSlotsTotal: Joi.number().integer().min(0).allow(null).optional(),
  pricingOverridesProgram: Joi.boolean().optional(),
})

function sanitizeOfferingBody(body = {}) {
  const input = { ...(body ?? {}) }
  if (input.evergreen) {
    delete input.endDate
  }
  return input
}

const offeringSchema = Joi.object({
  startDate: Joi.string().allow('', null).optional(),
  evergreen: Joi.boolean().valid(true).optional(),
  endDate: Joi.string().allow('', null).optional(),
  label: Joi.string().max(255).allow('', null).optional(),
})

const offeringUpdateSchema = Joi.object({
  startDate: Joi.string().allow('', null).optional(),
  evergreen: Joi.boolean().valid(true).optional(),
  endDate: Joi.string().allow('', null).optional(),
  label: Joi.string().max(255).allow('', null).optional(),
})

/** Class-level Active dates (session / evergreen). Dual-writes form + selected offering. */
const formActiveDatesSchema = Joi.object({
  startDate: Joi.string().allow('', null).optional(),
  evergreen: Joi.boolean().valid(true).optional(),
  endDate: Joi.string().allow('', null).optional(),
})

const signupFieldsSchema = Joi.object({
  signupFields: Joi.array().items(Joi.string().trim().min(1)).min(1).required(),
  mandateWaiver: Joi.boolean().optional(),
})

const timeBlockSchema = Joi.object({
  startTime: Joi.string().pattern(/^\d{2}:\d{2}(:\d{2})?$/).required(),
  endTime: Joi.string().pattern(/^\d{2}:\d{2}(:\d{2})?$/).required(),
  maxParticipants: Joi.number().integer().min(1).optional(),
})

const slotBatchSchema = Joi.object({
  offeringId: Joi.number().integer().allow(null).optional(),
  activeDatesMode: Joi.string().valid('inherit', 'custom', 'tbd').required(),
  activeStart: Joi.string().allow(null, '').optional(),
  activeEnd: Joi.string().allow(null, '').optional(),
  scheduleMode: Joi.string().valid('day', 'date').required(),
  maxParticipants: Joi.number().integer().min(1).default(10),
  daySchedule: Joi.when('scheduleMode', {
    is: 'day',
    then: Joi.object({
      weeks: Joi.array().items(
        Joi.object({
          weekLetter: Joi.string().max(2).required(),
          days: Joi.array().items(
            Joi.object({
              dayOfWeek: Joi.number().integer().min(0).max(6).required(),
              activeStart: Joi.string().allow(null, '').optional(),
              activeEnd: Joi.string().allow(null, '').optional(),
              times: Joi.array().items(timeBlockSchema).min(1).required(),
            }),
          ).min(1).required(),
        }),
      ).min(1).required(),
    }).required(),
    otherwise: Joi.optional(),
  }),
  dateSchedule: Joi.when('scheduleMode', {
    is: 'date',
    then: Joi.object({
      entries: Joi.array().items(
        Joi.object({
          type: Joi.string().valid('single', 'range').required(),
          date: Joi.when('type', { is: 'single', then: Joi.string().required(), otherwise: Joi.optional() }),
          startDate: Joi.when('type', { is: 'range', then: Joi.string().required(), otherwise: Joi.optional() }),
          endDate: Joi.when('type', { is: 'range', then: Joi.string().required(), otherwise: Joi.optional() }),
          times: Joi.array().items(timeBlockSchema).min(1).required(),
        }),
      ).min(1).required(),
    }).required(),
    otherwise: Joi.optional(),
  }),
})

const enrollmentStartDateSchema = Joi.string()
  .trim()
  .pattern(/^\d{4}-\d{2}-\d{2}$/)
  .custom((value, helpers) =>
    normalizeEnrollmentStartDate(value) ? value : helpers.error('any.invalid'),
  )
  .messages({
    'any.invalid': 'Enrollment start date must be a valid date.',
    'any.required': 'Enrollment start date is required.',
    'string.empty': 'Enrollment start date is required.',
    'string.pattern.base': 'Enrollment start date must use YYYY-MM-DD format.',
  })

const schedulingNewPassword = Joi.string().min(6).max(72, 'utf8')

const signupSchema = Joi.object({
  formId: Joi.number().integer().required(),
  slotGroupId: Joi.number().integer().required(),
  timeSlotId: Joi.number().integer().optional(),
  responses: Joi.object().default({}),
  signupAuthToken: Joi.string().trim().optional(),
  password: schedulingNewPassword.optional(),
  promoCodes: Joi.array().items(Joi.string().trim().max(100)).max(10).default([]),
  enrollmentStartDate: enrollmentStartDateSchema.required(),
}).custom((val, helpers) => {
  if (!val.signupAuthToken && !val.password) {
    return helpers.error('any.custom', { message: 'Sign in or set an account password to continue' })
  }
  if (val.signupAuthToken && val.password) {
    return helpers.error('any.custom', { message: 'Provide either sign-in session or new password, not both' })
  }
  return val
})

const slotSignupItemSchema = Joi.object({
  lineType: Joi.string().valid('slot').default('slot'),
  formId: Joi.number().integer().required(),
  slotGroupId: Joi.number().integer().required(),
  timeSlotId: Joi.number().integer().optional(),
  selectedPricingOptionKey: Joi.string().trim().optional(),
  useMultiClassPass: Joi.boolean().optional(),
  enrollmentStartDate: enrollmentStartDateSchema.required(),
})

const passSignupItemSchema = Joi.object({
  lineType: Joi.string().valid('multi_class_pass').required(),
  programsId: Joi.number().integer().required(),
  packageId: Joi.string().trim().required(),
})

const signupItemSchema = Joi.alternatives().try(passSignupItemSchema, slotSignupItemSchema)

export const batchSignupSchema = Joi.object({
  signups: Joi.array().items(signupItemSchema).min(1).max(20).required(),
  responses: Joi.object().default({}),
  signupAuthToken: Joi.string().trim().optional(),
  password: schedulingNewPassword.optional(),
  promoCodes: Joi.array().items(Joi.string().trim().max(100)).max(10).default([]),
}).custom((val, helpers) => {
  if (!val.signupAuthToken && !val.password) {
    return helpers.error('any.custom', { message: 'Sign in or set an account password to continue' })
  }
  if (val.signupAuthToken && val.password) {
    return helpers.error('any.custom', { message: 'Provide either sign-in session or new password, not both' })
  }
  return val
})

const programOptionsQuerySchema = Joi.object({
  email: Joi.string().email().optional(),
})

const adminSignupSchema = Joi.object({
  reenrollFromSignupId: Joi.number().integer().positive().optional(),
  formId: Joi.number().integer().required(),
  slotGroupId: Joi.number().integer().required(),
  timeSlotId: Joi.number().integer().optional(),
  memberId: Joi.number().integer().optional(),
  email: Joi.string().email().optional(),
  firstName: Joi.string().trim().optional(),
  lastName: Joi.string().trim().optional(),
  phone: Joi.string().trim().allow('', null).optional(),
  responses: Joi.object().default({}),
  sendEmails: Joi.boolean().default(true),
  enrollmentStartDate: enrollmentStartDateSchema.required(),
}).custom((val, helpers) => {
  if (!val.memberId && !val.email) {
    return helpers.error('any.custom', { message: 'memberId or email required' })
  }
  return val
})

function signupResponsesFromRow(row) {
  return row.responses && Object.keys(row.responses).length > 0
    ? row.responses
    : row.field_responses || {}
}

function computeAdminStub(profileComplete, signupFields, responses, mandateWaiver) {
  if (!profileComplete) return true
  const errors = validateSignupResponses(signupFields, responses, { mandateWaiver })
  return errors.length > 0
}

function effectiveAdminStub(row, signupFields, mandateWaiver) {
  if (!row.admin_stub) return false
  const responses = signupResponsesFromRow(row)
  const profileComplete = row.profile_complete != null ? Boolean(row.profile_complete) : false
  return computeAdminStub(profileComplete, signupFields, responses, mandateWaiver)
}

const checkEmailSchema = Joi.object({
  formId: Joi.number().integer().required(),
  email: Joi.string().email().required(),
})

const memberSignupsSchema = Joi.object({
  email: Joi.string().email().required(),
})

const orderPreviewSchema = Joi.object({
  formId: Joi.number().integer().required(),
  email: Joi.string().email().optional(),
  signupAuthToken: Joi.string().trim().optional(),
  anonymousEstimate: Joi.boolean().default(false),
  signups: Joi.array().items(signupItemSchema).max(20).default([]),
  promoCodes: Joi.array().items(Joi.string().trim().max(100)).max(10).default([]),
  currentSchool: Joi.string().trim().allow('', null).max(200).optional(),
  graduationYear: Joi.number().integer().min(2000).max(2100).allow(null).optional(),
}).custom((val, helpers) => {
  if (!val.signupAuthToken && !val.email && !val.anonymousEstimate) {
    return helpers.error('any.custom', { message: 'Email or sign-in session is required' })
  }
  return val
})

const authLoginSchema = Joi.object({
  formId: Joi.number().integer().required(),
  email: Joi.string().email().required(),
  password: Joi.string().required(),
})

const magicLinkSchema = Joi.object({
  formId: Joi.number().integer().required(),
  email: Joi.string().email().required(),
})

const verifyTokenSchema = Joi.object({
  formId: Joi.number().integer().required(),
  email: Joi.string().email().required(),
  token: Joi.string().required(),
})

const authMemberSessionSchema = Joi.object({
  formId: Joi.number().integer().required(),
  targetMemberId: Joi.number().integer().optional(),
})

const memberPasswordUpdateSchema = Joi.object({
  mode: Joi.string().valid('manual', 'email_temp').required(),
  password: Joi.when('mode', {
    is: 'manual',
    then: schedulingNewPassword.required(),
    otherwise: Joi.forbidden(),
  }),
})

const dailyRosterEmailSchema = Joi.object({
  date: Joi.string().trim().required(),
  to: Joi.string().trim().email().max(320).required(),
})

const authChangePasswordSchema = Joi.object({
  formId: Joi.number().integer().required(),
  signupAuthToken: Joi.string().trim().required(),
  password: schedulingNewPassword.required(),
})

export function createSchedulingHandlers(pool, { sendTemporaryEmail = sendTemporaryPasswordEmail } = {}) {
  return {
    async listPublicForms(req, res) {
      try {
        const { resolveProgramsSchema } = await import('../programs/schema.js')
        const schema = await resolveProgramsSchema(pool)
        const programActiveColumn = await pool.query(
          `SELECT 1 FROM information_schema.columns
           WHERE table_name = $1 AND column_name = 'is_active' LIMIT 1`,
          [schema.programsTable],
        )
        const parentProgramActiveClause =
          programActiveColumn.rows.length > 0
            ? 'AND COALESCE(pr.is_active, TRUE) = TRUE'
            : ''

        const result = await pool.query(
          `
          SELECT
            sf.*,
            p.display_name AS class_display_name,
            COALESCE(
              NULLIF(TRIM(pr.display_name), ''),
              NULLIF(TRIM(pr.name), '')
            ) AS program_display_name,
            p.${schema.programFkColumn} AS resolved_programs_id
          FROM scheduling_form sf
          LEFT JOIN program p ON p.id = sf.program_id
          LEFT JOIN ${schema.programsTable} pr ON pr.id = p.${schema.programFkColumn}
          WHERE sf.deleted_at IS NULL
            AND sf.program_id IS NOT NULL
            AND p.archived = FALSE
            AND p.is_active = TRUE
            AND COALESCE(p.is_trial_assessment, FALSE) = FALSE
            AND p.${schema.programFkColumn} IS NOT NULL
            AND pr.archived = FALSE
            ${parentProgramActiveClause}
            AND EXISTS (
              SELECT 1
              FROM scheduling_slot_group sg
              INNER JOIN scheduling_time_slot ts
                ON ts.form_id = sf.id
                AND ts.slot_group_id = sg.id
                AND ts.is_active = TRUE
              WHERE sg.form_id = sf.id
                AND sg.is_active = TRUE
            )
          ORDER BY pr.display_name NULLS LAST, p.display_name NULLS LAST, sf.title ASC
          `,
        )
        res.json({
          success: true,
          data: result.rows.map((row) => {
            const resolvedProgramsId =
              row.resolved_programs_id != null ? Number(row.resolved_programs_id) : null
            return {
              ...mapFormRow({ ...row, programs_id: resolvedProgramsId }),
              programDisplayName: row.program_display_name ?? null,
              classDisplayName: row.class_display_name ?? null,
            }
          }),
        })
      } catch (err) {
        console.error('[scheduling] listPublicForms:', err)
        res.status(500).json({ success: false, message: 'Failed to load scheduling forms' })
      }
    },

    async getPublicForm(req, res) {
      try {
        const formId = Number(req.params.id)

        const assessment = await pool.query(`SELECT 1 FROM scheduling_form sf JOIN program p ON p.id = sf.program_id
          WHERE sf.id = $1 AND p.is_trial_assessment = TRUE`, [formId])
        if (assessment.rows.length) return res.status(400).json({ success: false, message: 'Book this Trial Assessment through the free-trial signup at /newpage.' })

        if (req.query.fromEvent === '1') {
          const formRes = await pool.query(
            'SELECT id, is_active, deleted_at FROM scheduling_form WHERE id = $1',
            [formId],
          )
          if (formRes.rows.length === 0 || formRes.rows[0].deleted_at || !formRes.rows[0].is_active) {
            return res.status(404).json({ success: false, message: 'Scheduling form not found' })
          }
          if (!(await isFormLinkedToActiveEvent(pool, formId))) {
            return res.status(404).json({ success: false, message: 'Scheduling form not found' })
          }
        }

        const detail = await loadFormDetail(pool, formId)
        if (!detail) {
          return res.status(404).json({ success: false, message: 'Scheduling form not found' })
        }
        res.json({ success: true, data: detail })
      } catch (err) {
        console.error('[scheduling] getPublicForm:', err)
        res.status(500).json({ success: false, message: 'Failed to load scheduling form' })
      }
    },

    /** Other bookable class options under the same parent program. */
    async listPublicOfferings(req, res) {
      try {
        const formId = Number(req.params.formId)
        const detail = await loadFormDetail(pool, formId)
        if (!detail) {
          return res.status(404).json({ success: false, message: 'Scheduling form not found' })
        }

        const result = await pool.query(
          `SELECT * FROM scheduling_offering WHERE form_id = $1 ORDER BY start_date DESC, id DESC`,
          [formId],
        )

        const data = result.rows
          .map(mapOfferingRow)
          .filter((offering) =>
            detail.slotGroups.some(
              (group) =>
                group.offeringId === offering.id &&
                (group.occurrences?.length ?? 0) > 0,
            ),
          )

        res.json({ success: true, data })
      } catch (err) {
        console.error('[scheduling] listPublicOfferings:', err)
        res.status(500).json({ success: false, message: 'Failed to load offerings' })
      }
    },

    async getProgramSignupOptions(req, res) {
      try {
        const formId = Number(req.params.id)
        const { error, value } = programOptionsQuerySchema.validate(req.query)
        if (error) {
          return res.status(400).json({ success: false, message: error.details[0].message })
        }

        const requestedForm = await loadFormDetail(pool, formId)
        if (!requestedForm) {
          return res.status(404).json({ success: false, message: 'Scheduling form not found' })
        }

        const programsId = requestedForm.programsId

        let signedUpSlotKeys = new Set()
        if (value.email) {
          const member = await findMemberByEmail(pool, value.email)
          if (member) {
            const signupRes = await pool.query(
              `SELECT form_id, slot_group_id, time_slot_id
               FROM scheduling_signup
               WHERE member_id = $1
                 AND orphaned_at IS NULL
                 AND status IN ('confirmed', 'waitlisted')`,
              [member.id],
            )
            signedUpSlotKeys = new Set(
              signupRes.rows.map((r) =>
                programSlotSignupKey(
                  Number(r.form_id),
                  Number(r.slot_group_id),
                  r.time_slot_id != null ? Number(r.time_slot_id) : null,
                ),
              ),
            )
          }
        }

        const { resolveProgramsSchema } = await import('../programs/schema.js')
        const schema = await resolveProgramsSchema(pool)
        const parentActiveColumn = await pool.query(
          `SELECT 1 FROM information_schema.columns
           WHERE table_name = $1 AND column_name = 'is_active' LIMIT 1`,
          [schema.programsTable],
        )
        const activeParentClause =
          parentActiveColumn.rows.length > 0 ? 'AND COALESCE(pr.is_active, TRUE) = TRUE' : ''

        const siblingRes = await pool.query(
          programsId != null
            ? `
              SELECT sf.id
              FROM scheduling_form sf
              INNER JOIN program class_event ON class_event.id = sf.program_id
              INNER JOIN ${schema.programsTable} pr
                ON pr.id = class_event.${schema.programFkColumn}
              WHERE sf.deleted_at IS NULL
                AND class_event.${schema.programFkColumn} = $1
                AND COALESCE(class_event.archived, FALSE) = FALSE
                AND COALESCE(class_event.is_active, TRUE) = TRUE
                AND COALESCE(class_event.is_trial_assessment, FALSE) = FALSE
                AND COALESCE(pr.archived, FALSE) = FALSE
                ${activeParentClause}
                AND EXISTS (
                  SELECT 1
                  FROM scheduling_slot_group sg
                  INNER JOIN scheduling_time_slot ts
                    ON ts.form_id = sf.id
                    AND ts.slot_group_id = sg.id
                    AND ts.is_active = TRUE
                  WHERE sg.form_id = sf.id
                    AND sg.is_active = TRUE
                )
              ORDER BY sf.title, sf.id
              `
            : `
              SELECT sf.id
              FROM scheduling_form sf
              WHERE sf.deleted_at IS NULL
                AND sf.is_active = TRUE
                AND sf.program_id IS NOT NULL
                AND sf.id = $1
              `,
          programsId != null ? [programsId] : [formId],
        )

        const options = []
        for (const row of siblingRes.rows) {
          const siblingId = Number(row.id)
          const detail = await loadFormDetail(pool, siblingId)
          if (!detail) continue
          const classOptions = buildProgramClassOptionsFromDetail(detail, { signedUpSlotKeys })
          options.push(...classOptions)
        }

        res.json({
          success: true,
          data: {
            programsId,
            options,
          },
        })
      } catch (err) {
        console.error('[scheduling] getProgramSignupOptions:', err)
        res.status(500).json({ success: false, message: 'Failed to load program signup options' })
      }
    },

    async checkEmail(req, res) {
      try {
        const { error, value } = checkEmailSchema.validate(req.body)
        if (error) {
          return res.status(400).json({ success: false, message: error.details[0].message })
        }
        const member = await findMemberByEmail(pool, value.email)
        res.json({
          success: true,
          data: {
            exists: Boolean(member),
            hasPassword: Boolean(member?.has_password),
            firstName: member?.first_name || null,
            lastName: member?.last_name || null,
            profileComplete: member?.profile_complete != null ? Boolean(member.profile_complete) : null,
          },
        })
      } catch (err) {
        console.error('[scheduling] checkEmail:', err)
        res.status(500).json({ success: false, message: 'Failed to check email' })
      }
    },

    /** Active scheduling signups for this member (slot-level). */
    async listMemberSignedUpForms(req, res) {
      try {
        const { error, value } = memberSignupsSchema.validate(req.body)
        if (error) {
          return res.status(400).json({ success: false, message: error.details[0].message })
        }
        const member = await findMemberByEmail(pool, value.email)
        if (!member) {
          return res.json({ success: true, data: { signups: [], formIds: [] } })
        }
        const result = await pool.query(
          `SELECT form_id, slot_group_id, time_slot_id
           FROM scheduling_signup
           WHERE member_id = $1
             AND orphaned_at IS NULL
             AND status IN ('confirmed', 'waitlisted')`,
          [member.id],
        )
        const signups = result.rows.map((r) => ({
          formId: Number(r.form_id),
          slotGroupId: Number(r.slot_group_id),
          timeSlotId: r.time_slot_id != null ? Number(r.time_slot_id) : null,
        }))
        res.json({
          success: true,
          data: {
            signups,
            formIds: [...new Set(signups.map((s) => s.formId))],
          },
        })
      } catch (err) {
        console.error('[scheduling] listMemberSignedUpForms:', err)
        res.status(500).json({ success: false, message: 'Failed to load signups' })
      }
    },

    async adminMemberPricingSummary(req, res) {
      try {
        const memberId = Number(req.params.memberId)
        if (!Number.isFinite(memberId)) {
          return res.status(400).json({ success: false, message: 'Invalid member id' })
        }

        const memberRes = await pool.query(
          `SELECT id, first_name, last_name, billing_city FROM member WHERE id = $1`,
          [memberId],
        )
        if (memberRes.rows.length === 0) {
          return res.status(404).json({ success: false, message: 'Member not found' })
        }
        const memberRow = memberRes.rows[0]

        let school = null
        let graduationYear = null
        try {
          const signupRes = await pool.query(
            `SELECT responses FROM scheduling_signup
             WHERE member_id = $1 AND orphaned_at IS NULL
             ORDER BY created_at DESC LIMIT 1`,
            [memberId],
          )
          const raw = signupRes.rows[0]?.responses
          const responses = typeof raw === 'string' ? JSON.parse(raw) : raw
          if (responses?.current_school) school = String(responses.current_school).trim()
          if (responses?.graduation_year != null && responses.graduation_year !== '') {
            graduationYear = Number(responses.graduation_year)
          }
        } catch {
          /* optional context */
        }

        const preview = await buildSignupOrderPreview(pool, {
          memberId,
          newSignups: [],
          promoCodes: [],
          memberContext: {
            city: memberRow.billing_city ?? null,
            school,
            graduationYear: Number.isFinite(graduationYear) ? graduationYear : null,
          },
        })

        const signupRes = await pool.query(
          `
          SELECT s.id, s.pricing_breakdown, sf.title AS form_title,
                 s.slot_group_id, s.time_slot_id,
                 ts.week_letter, ts.schedule_mode, ts.specific_date, ts.day_of_week,
                 ts.start_time, ts.end_time
          FROM scheduling_signup s
          JOIN scheduling_form sf ON sf.id = s.form_id AND sf.deleted_at IS NULL
          JOIN scheduling_slot_group sg ON sg.id = s.slot_group_id
          LEFT JOIN scheduling_time_slot ts ON ts.id = s.time_slot_id
          WHERE s.member_id = $1
            AND s.orphaned_at IS NULL
            AND s.status IN ('confirmed', 'waitlisted')
          ORDER BY sf.title, s.id
          `,
          [memberId],
        )

        const groupIds = signupRes.rows
          .filter((row) => row.time_slot_id == null && row.slot_group_id != null)
          .map((row) => Number(row.slot_group_id))
        const { labels: groupLabels, rowsByGroupId } = await loadGroupDisplayLabels(pool, groupIds)

        res.json({
          success: true,
          data: {
            member: {
              id: Number(memberRow.id),
              firstName: memberRow.first_name,
              lastName: memberRow.last_name,
            },
            preview,
            signupRows: signupRes.rows.map((row) => ({
              id: Number(row.id),
              formTitle: row.form_title,
              slotLabel: slotLabelForSignupRow(row, groupLabels, rowsByGroupId),
              pricingBreakdown: row.pricing_breakdown ?? null,
            })),
          },
        })
      } catch (err) {
        console.error('[scheduling] adminMemberPricingSummary:', err)
        res.status(500).json({ success: false, message: 'Failed to load member pricing' })
      }
    },

    async adminMemberEnrollments(req, res) {
      try {
        const memberId = Number(req.params.memberId)
        if (!Number.isFinite(memberId)) {
          return res.status(400).json({ success: false, message: 'Invalid member id' })
        }
        try {
          await autoCompleteEndedEnrollments(pool, { memberId })
        } catch (sweepErr) {
          console.warn('[scheduling] auto-complete sweep:', sweepErr.message)
        }
        try {
          await applyScheduledPauses(pool)
        } catch (pauseSweepErr) {
          console.warn('[scheduling] scheduled-pause sweep:', pauseSweepErr.message)
        }
        await processDueEnrollmentActions(pool, { facilityId: req.canonicalAccess?.facilityId ?? null, memberId })
        const result = await buildAdminMemberEnrollments(pool, memberId)
        if (!result.member) {
          return res.status(404).json({ success: false, message: 'Member not found' })
        }
        res.json({ success: true, data: result })
      } catch (err) {
        console.error('[scheduling] adminMemberEnrollments:', err)
        res.status(500).json({ success: false, message: 'Failed to load enrollments' })
      }
    },

    async adminEnrollmentsByMember(req, res) {
      try {
        const result = await buildAdminEnrollmentsByMember(pool)
        res.json({ success: true, data: result })
      } catch (err) {
        console.error('[scheduling] adminEnrollmentsByMember:', err)
        res.status(500).json({ success: false, message: 'Failed to load enrollments by member' })
      }
    },

    async adminClassRegistrationSummaries(req, res) {
      try {
        const result = await buildAdminClassRegistrationSummaries(pool)
        res.json({ success: true, data: result })
      } catch (err) {
        console.error('[scheduling] adminClassRegistrationSummaries:', err)
        res.status(500).json({ success: false, message: 'Failed to load class registrations' })
      }
    },

    async adminDailyRoster(req, res) {
      try {
        const date = req.query.date == null ? dateInTimeZone() : validateRosterDate(req.query.date)
        if (!date) {
          return res.status(400).json({ success: false, message: 'date must be a valid YYYY-MM-DD date' })
        }
        const result = await buildDailyRoster(pool, date)
        res.json({ success: true, data: result })
      } catch (err) {
        console.error('[scheduling] adminDailyRoster:', err)
        res.status(500).json({ success: false, message: 'Failed to generate daily roster' })
      }
    },

    async adminEmailDailyRoster(req, res) {
      const { error, value } = dailyRosterEmailSchema.validate(req.body, {
        abortEarly: true,
        stripUnknown: true,
      })
      if (error) {
        return res.status(400).json({ success: false, message: error.details[0]?.message || 'A valid date and email address are required' })
      }

      const date = validateRosterDate(value.date)
      if (!date) {
        return res.status(400).json({ success: false, message: 'date must be a valid YYYY-MM-DD date' })
      }

      try {
        const idempotencyKey = String(req.get('Idempotency-Key') || '').trim() || undefined
        const result = await emailDailyRosterManually(pool, {
          date,
          to: value.to,
          idempotencyKey,
        })

        if (!result.delivery.sent) {
          return res.status(409).json({
            success: false,
            message: result.delivery.reason === 'duplicate'
              ? 'This schedule email was already sent for this request.'
              : 'The schedule email was not sent. Please try again shortly.',
          })
        }

        return res.json({
          success: true,
          data: {
            date: result.roster.date,
            recipient: result.recipient,
            classCount: result.roster.classCount,
            athleteCount: result.roster.athleteCount,
          },
        })
      } catch (err) {
        console.error('[scheduling] adminEmailDailyRoster:', err?.cause || err)
        return res.status(503).json({
          success: false,
          message: err?.message || 'Failed to send daily schedule email',
        })
      }
    },

    async adminFormSlotEnrollments(req, res) {
      try {
        const formId = Number(req.params.formId)
        const slotGroupId = Number(req.query.slotGroupId)
        const timeSlotId =
          req.query.timeSlotId != null && req.query.timeSlotId !== ''
            ? Number(req.query.timeSlotId)
            : null
        if (!Number.isFinite(formId) || !Number.isFinite(slotGroupId)) {
          return res.status(400).json({ success: false, message: 'formId and slotGroupId are required' })
        }
        const result = await buildAdminFormSlotEnrollments(pool, {
          formId,
          slotGroupId,
          timeSlotId: Number.isFinite(timeSlotId) ? timeSlotId : null,
        })
        res.json({ success: true, data: result })
      } catch (err) {
        console.error('[scheduling] adminFormSlotEnrollments:', err)
        res.status(500).json({ success: false, message: 'Failed to load class enrollments' })
      }
    },

    async adminSetSignupDiscount(req, res) {
      const signupId = Number(req.params.id)
      if (!Number.isFinite(signupId)) {
        return res.status(400).json({ success: false, message: 'Invalid signup id' })
      }
      try {
        const facilityId = requireAdminFacilityScope({ facilityId: req.canonicalAccess?.facilityId ?? req.platformAuth?.user?.facility_id ?? null })
        const result = await createEnrollmentPriceAdjustment(pool, {
          signupId, facilityId, actorUserId: req.platformAuth?.user?.id ?? req.adminId ?? null,
          input: { ...req.body, kind: 'enrollment_discount' },
        })
        if (result.adjustment.status === 'sync_failed') {
          return res.status(409).json({ success: false, message: 'The discount was saved but billing synchronization needs a retry from the account pricing history.', data: result })
        }
        const family = await pool.query('SELECT family_id FROM family_billing_account WHERE id = (SELECT family_billing_account_id FROM enrollment_price_adjustment WHERE id = $1)', [result.adjustment.id])
        if (family.rows[0]?.family_id) await syncFamilyEnrollmentDiscounts(pool, Number(family.rows[0].family_id), { strict: true })
        res.json({ success: true, data: result })
      } catch (err) {
        console.error('[scheduling] adminSetSignupDiscount:', err)
        res.status(err.statusCode ?? 400).json({ success: false, message: err?.message || 'Failed to apply discount' })
      }
    },

    async adminDeleteEnrollment(req, res) {
      const id = Number(req.params.id)
      if (!Number.isFinite(id)) {
        return res.status(400).json({ success: false, message: 'Invalid id' })
      }
      const source = 'scheduling'
      const client = await pool.connect()
      try {
        try {
          await ensureEnrollmentLifecycleColumns(pool)
        } catch (schemaErr) {
          console.warn('[scheduling] delete schema ensure:', schemaErr?.message ?? schemaErr)
        }
        await client.query('BEGIN')

        const existing = await client.query(
          'SELECT id, slot_group_id, status FROM scheduling_signup WHERE id = $1 FOR UPDATE',
          [id],
        )
        if (existing.rows.length === 0) {
          await client.query('ROLLBACK')
          return res.status(404).json({ success: false, message: 'Enrollment not found' })
        }
        const signup = existing.rows[0]
        await safeCancelSubscriptionsForSource(client, { sourceType: 'scheduling_signup', sourceId: id })
        await safeRestorePassCreditsForSignup(client, { signupId: id, reason: 'Enrollment deleted' })
        let promotedRows = []
        if (signup.status === 'confirmed' && signup.slot_group_id) {
          promotedRows =
            (await trySavepoint(
              client,
              () => promoteFromWaitlist(client, signup.slot_group_id, 1),
              { logPrefix: '[scheduling] delete promote waitlist' },
            )) ?? []
        }
        await client.query('DELETE FROM scheduling_signup WHERE id = $1', [id])
        await client.query('COMMIT')
        if (promotedRows.length > 0) {
          await sendPromotionEmails(pool, promotedRows)
        }
        res.json({ success: true })
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        console.error('[scheduling] adminDeleteEnrollment:', err)
        res.status(500).json({
          success: false,
          message: err?.message || 'Failed to delete enrollment',
        })
      } finally {
        client.release()
      }
    },

    async previewSignupOrder(req, res) {
      try {
        const { error, value } = orderPreviewSchema.validate(req.body, { stripUnknown: true })
        if (error) {
          return res.status(400).json({ success: false, message: error.details[0].message })
        }

        const formRes = await pool.query(
          'SELECT id, programs_id FROM scheduling_form WHERE id = $1 AND deleted_at IS NULL',
          [value.formId],
        )
        if (formRes.rows.length === 0) {
          return res.status(404).json({ success: false, message: 'Scheduling form not available' })
        }
        const formRow = await hydrateFormClassMasterProgramsId(pool, formRes.rows[0])

        let memberId = null
        if (value.signupAuthToken) {
          const auth = verifySignupAuthToken(value.signupAuthToken, value.formId, {
            programsId: formRow.programs_id != null ? Number(formRow.programs_id) : null,
          })
          memberId = Number(auth.memberId)
        } else if (value.email) {
          const member = await findMemberByEmail(pool, value.email)
          memberId = member?.id != null ? Number(member.id) : null
        }

        let memberCity = null
        if (memberId != null) {
          try {
            const mRes = await pool.query('SELECT billing_city FROM member WHERE id = $1', [memberId])
            memberCity = mRes.rows[0]?.billing_city ?? null
          } catch {
            memberCity = null
          }
        }

        const preview = await buildSignupOrderPreview(pool, {
          memberId,
          newSignups: value.signups,
          promoCodes: value.promoCodes || [],
          memberContext: {
            city: memberCity,
            school: value.currentSchool || null,
            graduationYear: value.graduationYear ?? null,
          },
        })

        res.json({ success: true, data: preview })
      } catch (err) {
        console.error('[scheduling] previewSignupOrder:', err)
        if (err instanceof WeeklyTierSlotLimitError || err?.name === 'WeeklyTierSlotLimitError') {
          return res.status(400).json({ success: false, message: err.message })
        }
        if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
          return res.status(401).json({ success: false, message: 'Sign-in session expired. Please sign in again.' })
        }
        res.status(500).json({ success: false, message: 'Failed to load order preview' })
      }
    },

    async authLogin(req, res) {
      try {
        const { error, value } = authLoginSchema.validate(req.body)
        if (error) {
          return res.status(400).json({ success: false, message: error.details[0].message })
        }
        const member = await findMemberByEmail(pool, value.email)
        if (!member) {
          return res.status(401).json({ success: false, message: 'No account found for this email' })
        }
        const valid = await verifyMemberPassword(member, value.password)
        if (!valid) {
          return res.status(401).json({ success: false, message: 'Incorrect password' })
        }
        const signupAuthToken = await issueSignupAuthForForm(pool, value.formId, member)
        res.json({
          success: true,
          data: {
            signupAuthToken,
            memberId: Number(member.id),
            profileComplete: Boolean(member.profile_complete),
            mustChangePassword: Boolean(member.must_change_password),
            firstName: member.first_name,
            lastName: member.last_name,
            email: member.email,
          },
        })
      } catch (err) {
        console.error('[scheduling] authLogin:', err)
        res.status(500).json({ success: false, message: 'Failed to sign in' })
      }
    },

    async authChangePassword(req, res) {
      try {
        const { error, value } = authChangePasswordSchema.validate(req.body)
        if (error) {
          return res.status(400).json({ success: false, message: error.details[0].message })
        }

        const formRes = await pool.query(
          'SELECT id, programs_id FROM scheduling_form WHERE id = $1 AND deleted_at IS NULL',
          [value.formId],
        )
        if (formRes.rows.length === 0) {
          return res.status(404).json({ success: false, message: 'Scheduling form not available' })
        }
        const formRow = await hydrateFormClassMasterProgramsId(pool, formRes.rows[0])
        const auth = verifySignupAuthToken(value.signupAuthToken, value.formId, {
          programsId: formRow.programs_id != null ? Number(formRow.programs_id) : null,
        })
        const memberId = Number(auth.memberId)
        const signupAuthority = auth.signupAuthority
        if (signupAuthority.actorMemberId !== memberId) {
          return res.status(403).json({
            success: false,
            message: 'Only the member can change this enrollment account password.',
          })
        }

        const client = await pool.connect()
        let member
        let signupAuthToken
        try {
          await client.query('BEGIN')
          member = await updateMemberPassword(client, memberId, value.password, { requireTemporaryPassword: true })
          signupAuthToken = await issueSignupAuthForForm(client, value.formId, member, {
            actorMemberId: signupAuthority.actorMemberId,
            familyBillingAccountId: signupAuthority.familyBillingAccountId,
            authorityGrant: signupAuthority.grant,
          })
          await client.query('COMMIT')
        } catch (txErr) {
          await client.query('ROLLBACK')
          throw txErr
        } finally {
          client.release()
        }

        res.json({
          success: true,
          data: {
            signupAuthToken,
            memberId,
            profileComplete: Boolean(member?.profile_complete),
            mustChangePassword: false,
            firstName: member?.first_name || '',
            lastName: member?.last_name || '',
            email: member?.email || '',
          },
        })
      } catch (err) {
        console.error('[scheduling] authChangePassword:', err)
        if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
          return res.status(401).json({ success: false, message: 'Sign-in session expired. Please sign in again.' })
        }
        res.status(err.statusCode || 500).json({ success: false, message: err.message || 'Failed to update password' })
      }
    },

    async authMagicLink(req, res) {
      try {
        const { error, value } = magicLinkSchema.validate(req.body)
        if (error) {
          return res.status(400).json({ success: false, message: error.details[0].message })
        }
        const member = await findMemberByEmail(pool, value.email)
        if (!member) {
          return res.json({ success: true, message: 'If an account exists, a sign-in link has been sent.' })
        }
        const formRes = await pool.query(
          'SELECT title FROM scheduling_form WHERE id = $1 AND deleted_at IS NULL',
          [value.formId],
        )
        const token = generateMagicToken()
        await storeMagicToken(pool, {
          token,
          email: value.email,
          formId: value.formId,
          memberId: member.id,
        })
        try {
          await sendMagicLinkEmail({
            email: value.email,
            formId: value.formId,
            formTitle: formRes.rows[0]?.title || 'Scheduling',
            token,
          })
        } catch (emailErr) {
          console.error('[scheduling] magic link email failed:', emailErr.message)
          return res.status(503).json({
            success: false,
            message: emailErr.message || 'Failed to send sign-in email',
          })
        }
        res.json({ success: true, message: 'If an account exists, a sign-in link has been sent.' })
      } catch (err) {
        console.error('[scheduling] authMagicLink:', err)
        res.status(500).json({ success: false, message: 'Failed to send sign-in link' })
      }
    },

    async authVerifyToken(req, res) {
      try {
        const { error, value } = verifyTokenSchema.validate(req.body)
        if (error) {
          return res.status(400).json({ success: false, message: error.details[0].message })
        }
        const row = await verifyMagicToken(pool, {
          token: value.token,
          formId: value.formId,
          email: value.email,
        })
        const member = await findMemberById(pool, row.member_id)
        if (!member) {
          return res.status(404).json({ success: false, message: 'Account not found' })
        }
        const signupAuthToken = await issueSignupAuthForForm(pool, value.formId, member)
        res.json({
          success: true,
          data: {
            signupAuthToken,
            memberId: Number(member.id),
            profileComplete: Boolean(member.profile_complete),
            mustChangePassword: Boolean(member.must_change_password),
            firstName: member.first_name,
            lastName: member.last_name,
            email: member.email,
          },
        })
      } catch (err) {
        console.error('[scheduling] authVerifyToken:', err)
        res.status(401).json({ success: false, message: err.message || 'Invalid or expired link' })
      }
    },

    async authMemberSession(req, res) {
      try {
        const { error, value } = authMemberSessionSchema.validate(req.body)
        if (error) {
          return res.status(400).json({ success: false, message: error.details[0].message })
        }

        const token = req.headers.authorization?.split(' ')[1]?.trim()
        if (!token) {
          return res.status(401).json({ success: false, message: 'No token provided' })
        }

        let decoded
        try {
          decoded = jwt.verify(token, resolveJwtSecret())
        } catch (err) {
          console.error('[scheduling] authMemberSession token verify failed:', err.message)
          return res.status(401).json({ success: false, message: 'Invalid token' })
        }

        const userId = Number(decoded.userId)
        if (!Number.isSafeInteger(userId) || userId <= 0) {
          return res.status(401).json({ success: false, message: 'Token missing user identity' })
        }

        const member = await findExplicitlyLinkedSchedulingMember(pool, userId)
        if (!member) {
          return res.status(403).json({
            success: false,
            code: 'MEMBER_ACCOUNT_LINK_REQUIRED',
            message: 'A linked member profile is required to enroll.',
          })
        }

        // Optionally enroll a different active member of the payer's canonical
        // household (chosen in the member portal).
        let enrollMember = member
        if (value.targetMemberId && Number(value.targetMemberId) !== Number(member.id)) {
          const target = await findMemberById(pool, value.targetMemberId)
          if (!target) {
            return res.status(404).json({ success: false, message: 'Selected family member not found' })
          }
          enrollMember = target
        }

        const authority = await authorizeSignupBatchPayer(pool, {
          actorMemberId: member.id,
          targetMemberId: enrollMember.id,
        })
        const signupAuthToken = await issueSignupAuthForForm(pool, value.formId, enrollMember, {
          actorMemberId: member.id,
          familyBillingAccountId: authority.familyBillingAccountId,
          authorityGrant:
            authority.kind === 'household_payer' ? 'household_payer' : 'self',
        })
        res.json({
          success: true,
          data: {
            signupAuthToken,
            memberId: Number(enrollMember.id),
            profileComplete: Boolean(enrollMember.profile_complete),
            mustChangePassword: Boolean(enrollMember.must_change_password),
            firstName: enrollMember.first_name,
            lastName: enrollMember.last_name,
            email: enrollMember.email,
          },
        })
      } catch (err) {
        console.error('[scheduling] authMemberSession:', err)
        res.status(err?.statusCode ?? 500).json({
          success: false,
          message: err?.statusCode ? err.message : 'Failed to start signup session',
        })
      }
    },

    async createSignup(req, res) {
      try {
        const { error, value } = signupSchema.validate(req.body, { abortEarly: false })
        if (error) {
          const msg = error.details[0]?.message || 'Validation error'
          return res.status(400).json({
            success: false,
            message: msg,
            errors: error.details.map((d) => d.message),
          })
        }

        const formRes = await pool.query('SELECT * FROM scheduling_form WHERE id = $1', [value.formId])
        if (formRes.rows.length === 0 || formRes.rows[0].deleted_at || !formRes.rows[0].is_active) {
          return res.status(404).json({ success: false, message: 'Scheduling form not available' })
        }
        const formRow = await hydrateFormClassMasterProgramsId(pool, formRes.rows[0])
        const detail = await loadFormDetail(pool, value.formId)
        if (!detail) {
          return res.status(404).json({ success: false, message: 'Scheduling form not available' })
        }

        const group = detail.slotGroups.find((g) => g.id === value.slotGroupId)
        if (!group) {
          return res.status(400).json({ success: false, message: 'Invalid time slot group' })
        }
        const firstOccurrence =
          (value.timeSlotId != null
            ? group.occurrences.find((o) => o.id === value.timeSlotId)
            : null) ?? group.occurrences[0]
        if (!firstOccurrence) {
          return res.status(400).json({ success: false, message: 'Time slot has no schedule entries' })
        }
        if (value.timeSlotId != null && firstOccurrence.id !== value.timeSlotId) {
          return res.status(400).json({ success: false, message: 'Invalid time slot selection' })
        }

        let memberId = null
        let createdNewStubMemberId = null
        let responses = normalizeSignupResponsePhones(value.responses)

        if (value.signupAuthToken) {
          const auth = verifySignupAuthToken(value.signupAuthToken, value.formId, {
            programsId: formRow.programs_id != null ? Number(formRow.programs_id) : null,
          })
          memberId = Number(auth.memberId)
          const member = await findMemberById(pool, memberId)
          if (!member) {
            return res.status(401).json({ success: false, message: 'Account not found' })
          }
          responses = {
            first_name: member.first_name,
            last_name: member.last_name,
            email: member.email,
            phone: normalizePhoneNumber(member.phone) ?? member.phone,
            ...responses,
          }
        } else if (value.password) {
          const validationErrors = validateSignupResponses(detail.signupFields, responses, {
            mandateWaiver: detail.mandateWaiver,
          })
          if (validationErrors.length > 0) {
            return res.status(400).json({ success: false, message: validationErrors[0], errors: validationErrors })
          }
        }

        const client = await pool.connect()
        try {
          await client.query('BEGIN')

          if (value.password && !memberId) {
            memberId = await createMemberStub(client, {
              firstName: String(responses.first_name || ''),
              lastName: String(responses.last_name || ''),
              email: String(responses.email || ''),
              password: value.password,
              phone: responses.phone ? String(responses.phone) : null,
            })
            createdNewStubMemberId = memberId
          }

          if (!memberId) {
            await client.query('ROLLBACK')
            return res.status(400).json({ success: false, message: 'Could not resolve member account' })
          }

          let orderPreviewSnapshot = null
          let discountBreakdown = null
          let freePassBreakdown = null
          const preview = await buildSignupOrderPreview(client, {
            memberId,
            newSignups: [
              {
                formId: value.formId,
                slotGroupId: value.slotGroupId,
                timeSlotId: firstOccurrence.id,
                formTitle: detail.title,
                enrollmentStartDate: value.enrollmentStartDate,
              },
            ],
            promoCodes: value.promoCodes || [],
            memberContext: {
              city: null,
              school: responses.current_school != null ? String(responses.current_school).trim() : null,
              graduationYear:
                responses.graduation_year != null && responses.graduation_year !== ''
                  ? Number(responses.graduation_year)
                  : null,
            },
          })
          orderPreviewSnapshot = preview
          discountBreakdown = preview.discounts
          freePassBreakdown = preview.freePasses


          requireSignupCheckout(orderPreviewSnapshot)

          const signupResult = await insertSignupForMember(client, {
            formId: value.formId,
            formRow,
            slotGroupId: value.slotGroupId,
            memberId,
            responses,
            firstOccurrenceId: firstOccurrence.id,
            formTitle: detail.title,
            mandateWaiver: detail.mandateWaiver,
            groupDisplayLabel: group.displayLabel,
            firstOccurrenceLabel: firstOccurrence.displayLabel,
            enrollmentStartDate: value.enrollmentStartDate,
          })

          const currentSchool = responses.current_school != null ? String(responses.current_school).trim() : ''
          if (currentSchool) {
            await linkMemberToSchoolFromName(client, memberId, currentSchool, 'signup')
          }

          // Confirming an enrollment and creating its tuition must succeed
          // together. Annual membership is purchased through its own checkout.
          if (signupResult.signupStatus === 'confirmed') {
            await persistSignupCharges(client, {
              memberId,
              signups: [{ signupId: signupResult.signupId, formId: value.formId,
                slotGroupId: value.slotGroupId, timeSlotId: firstOccurrence.id,
                formTitle: detail.title, slotLabel: signupResult.slotLabel }],
              preview: { ...orderPreviewSnapshot, additionalFees: { enabled: false, items: [] } },
            })
          }

          if (freePassBreakdown?.enabled && freePassBreakdown.redemptions?.length) {
            const lineKey = programSlotSignupKey(value.formId, value.slotGroupId, firstOccurrence.id)
            await persistFreePassRedemptions(client, {
              signupId: signupResult.signupId,
              memberId,
              redemptions: freePassBreakdown.redemptions.filter((r) => r.lineKey === lineKey || r.lineKey == null),
            })
          }

          if (discountBreakdown?.enabled) {
            const lineKey = programSlotSignupKey(value.formId, value.slotGroupId, firstOccurrence.id)
            await persistDiscountSnapshot(client, {
              breakdown: discountBreakdown,
              keyToSignupId: { [lineKey]: signupResult.signupId },
              fallbackSignupId: signupResult.signupId,
              strict: true,
            })
          }

          await client.query('COMMIT')
          if (signupResult.signupStatus === 'confirmed') {
            const { completeHouseholdEnrollmentSetup } = await import('../billing/householdEnrollmentSetup.js')
            await completeHouseholdEnrollmentSetup(pool, { memberId })
          }

          if (createdNewStubMemberId) {
            void notifyWelcomeNewMember(pool, createdNewStubMemberId, { context: 'scheduling_stub' })
          }

          const { signupId, signupStatus, positions, pricing } = signupResult

          await sendSignupNotificationEmails(pool, {
            signupStatus,
            signupId,
            memberId,
            responses,
            formTitle: detail.title,
            slotLabel: signupResult.slotLabel,
            pricing,
            mandateWaiver: detail.mandateWaiver,
          })

          try {
            await sendRegistrationNotification(pool, { signupIds: [signupId], paidCents: 0 })
          } catch (emailErr) {
            console.error('[scheduling] team registration alert failed:', emailErr.message)
          }

          const refreshed = await pool.query('SELECT * FROM scheduling_signup WHERE id = $1', [signupId])
          const positionMessage = buildSignupPositionMessage({
            status: signupStatus,
            ...positions,
          })

          res.json({
            success: true,
            message: positionMessage,
            data: mapSignupRow(refreshed.rows[0], positions),
          })
        } catch (txErr) {
          await client.query('ROLLBACK')
          if (txErr.code === 'MAX_SLOTS') {
            return res.status(400).json({ success: false, message: txErr.message })
          }
          if (txErr.code === 'SLOT_UNAVAILABLE') {
            return res.status(400).json({ success: false, message: txErr.message })
          }
          if (txErr.message?.includes('already exists')) {
            return res.status(400).json({ success: false, message: txErr.message })
          }
          throw txErr
        } finally {
          client.release()
        }
      } catch (err) {
        console.error('[scheduling] createSignup:', err)
        if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
          return res.status(401).json({ success: false, message: 'Sign-in session expired. Please sign in again.' })
        }
        res.status(err?.statusCode ?? 500).json({ success: false, message: err.message || 'Failed to submit signup' })
      }
    },

    async createSignupBatch(req, res) {
      try {
        const settlement = req.enrollmentSettlement ?? null
        const signupDb = settlement?.client ?? pool
        const stripeCheckoutSessionId = String(
          req.billingCheckout?.stripeCheckoutSessionId ?? '',
        ).trim() || null
        const billingCheckoutPreview = req.billingCheckout?.preview ?? null
        const billingCheckoutPurchasedAt = req.billingCheckout?.purchasedAt ?? null
        const { error, value } = batchSignupSchema.validate(req.body, {
          abortEarly: false,
          // Stripe pending enrollment payloads may include analytics attribution;
          // strip those so signup commit does not fail with "analytics is not allowed".
          stripUnknown: true,
        })
        if (error) {
          const msg = error.details[0]?.message || 'Validation error'
          return res.status(400).json({
            success: false,
            message: msg,
            errors: error.details.map((d) => d.message),
          })
        }

        const slotSignups = value.signups.filter((s) => s.lineType !== 'multi_class_pass')
        const passSignups = value.signups.filter((s) => s.lineType === 'multi_class_pass')

        const seenKeys = new Set()
        for (const entry of slotSignups) {
          const key = programSlotSignupKey(
            entry.formId,
            entry.slotGroupId,
            entry.timeSlotId ?? null,
          )
          if (seenKeys.has(key)) {
            return res.status(400).json({
              success: false,
              message: 'Duplicate slot selection in signup batch',
            })
          }
          seenKeys.add(key)
        }

        const resolvedEntries = []
        for (const entry of slotSignups) {
          try {
            const resolved = await resolveSignupEntryForInsert(signupDb, entry)
            resolvedEntries.push({ entry, ...resolved })
          } catch (resolveErr) {
            if (resolveErr.code === 'FORM_UNAVAILABLE' || resolveErr.code === 'INVALID_ENTRY') {
              return res.status(400).json({ success: false, message: resolveErr.message })
            }
            throw resolveErr
          }
        }

        const primaryFormRow = resolvedEntries[0]?.formRow ?? null
        let memberId = null
        let createdNewStubMemberId = null
        let signupAuthority = null
        const preserveLegacy = Boolean(stripeCheckoutSessionId || settlement)
        let responses = normalizeSignupResponsePhones(value.responses, { preserveLegacy })

        if (value.signupAuthToken) {
          const authFormId =
            resolvedEntries[0]?.entry.formId ??
            slotSignups[0]?.formId ??
            value.signups.find((s) => s.formId != null)?.formId ??
            null
          const authProgramsId =
            primaryFormRow?.programs_id != null
              ? Number(primaryFormRow.programs_id)
              : passSignups[0]?.programsId ?? null
          const auth = verifySignupAuthToken(value.signupAuthToken, authFormId, {
            programsId: authProgramsId,
          })
          memberId = Number(auth.memberId)
          signupAuthority = auth.signupAuthority
          const member = await findMemberById(signupDb, memberId)
          if (!member) {
            return res.status(401).json({ success: false, message: 'Account not found' })
          }
          for (const resolved of resolvedEntries) {
            verifySignupAuthToken(value.signupAuthToken, resolved.entry.formId, {
              programsId:
                resolved.formRow.programs_id != null ? Number(resolved.formRow.programs_id) : null,
            })
          }
          for (const passEntry of passSignups) {
            verifySignupAuthToken(value.signupAuthToken, null, {
              programsId: Number(passEntry.programsId),
            })
          }
          responses = {
            first_name: member.first_name,
            last_name: member.last_name,
            email: member.email,
            phone: normalizePhoneNumber(member.phone) ?? member.phone,
            ...responses,
          }
        } else if (value.password && resolvedEntries.length > 0) {
          const validationErrors = validateSignupResponses(
            resolvedEntries[0].detail.signupFields,
            responses,
            { mandateWaiver: resolvedEntries[0].detail.mandateWaiver },
          )
          if (validationErrors.length > 0) {
            return res.status(400).json({
              success: false,
              message: validationErrors[0],
              errors: validationErrors,
            })
          }
        }

        const client = settlement?.client ?? await pool.connect()
        try {
          if (!settlement) await client.query('BEGIN')

          if (value.password && !memberId) {
            memberId = await createMemberStub(client, {
              firstName: String(responses.first_name || ''),
              lastName: String(responses.last_name || ''),
              email: String(responses.email || ''),
              password: value.password,
              phone: responses.phone ? String(responses.phone) : null,
            })
            createdNewStubMemberId = memberId
          }

          if (!memberId) {
            if (!settlement) await client.query('ROLLBACK')
            return res.status(400).json({ success: false, message: 'Could not resolve member account' })
          }

          // This is the mandatory authorization boundary for every batch path:
          // direct HTTP, no-payment checkout, Stripe-disabled operation, pass
          // purchase, and Stripe's internal pending-enrollment commit all reach
          // this check before preview or any enrollment/billing mutation.
          await authorizeSignupBatchPayer(client, {
            actorMemberId: signupAuthority?.actorMemberId ?? memberId,
            targetMemberId: memberId,
            expectedFamilyBillingAccountId:
              signupAuthority?.familyBillingAccountId ?? null,
          })

          for (const resolved of resolvedEntries) {
            const existing = await client.query(
              `
              SELECT id FROM scheduling_signup
              WHERE member_id = $1
                AND slot_group_id = $2
                AND time_slot_id = $3
                AND orphaned_at IS NULL
                AND status IN ('confirmed', 'waitlisted')
              LIMIT 1
              `,
              [memberId, resolved.entry.slotGroupId, resolved.firstOccurrence.id],
            )
            if (existing.rows.length > 0) {
              const err = new Error('You are already signed up for one of the selected slots')
              err.code = 'ALREADY_SIGNED_UP'
              throw err
            }
          }

          const byPricingScope = new Map()
          for (const resolved of resolvedEntries) {
            const scope = pricingScopeKey(resolved.formRow)
            if (!byPricingScope.has(scope)) byPricingScope.set(scope, [])
            byPricingScope.get(scope).push(resolved)
          }

          for (const [, entries] of byPricingScope) {
            const activeCount = await countActiveSignupsForPricingScope(
              client,
              entries[0].formRow,
              memberId,
            )
            const { effectiveDbRow } = await loadEffectivePricingForForm(client, entries[0].formRow)
            const maxSlots =
              effectiveDbRow.max_slots_per_user != null
                ? Number(effectiveDbRow.max_slots_per_user)
                : null
            if (maxSlots != null && activeCount + entries.length > maxSlots) {
              const err = new Error(
                `Maximum of ${maxSlots} slot${maxSlots === 1 ? '' : 's'} reached for this program`,
              )
              err.code = 'MAX_SLOTS'
              throw err
            }
          }

          let discountBreakdown = null
          let freePassBreakdown = null
          let orderPreviewSnapshot = null
          if (billingCheckoutPreview) {
            discountBreakdown = billingCheckoutPreview.discounts ?? null
            freePassBreakdown = billingCheckoutPreview.freePasses ?? null
            orderPreviewSnapshot = billingCheckoutPreview
          } else {
            const preview = await buildSignupOrderPreview(client, {
              memberId,
              newSignups: [
                ...resolvedEntries.map((resolved) => ({
                  formId: resolved.entry.formId,
                  slotGroupId: resolved.entry.slotGroupId,
                  timeSlotId: resolved.firstOccurrence.id,
                  formTitle: resolved.detail.title,
                  selectedPricingOptionKey: resolved.entry.selectedPricingOptionKey,
                  useMultiClassPass: resolved.entry.useMultiClassPass,
                  enrollmentStartDate: resolved.entry.enrollmentStartDate,
                  lineType: 'slot',
                })),
                ...passSignups.map((p) => ({
                  lineType: 'multi_class_pass',
                  programsId: p.programsId,
                  packageId: p.packageId,
                })),
              ],
              promoCodes: value.promoCodes || [],
              memberContext: {
                city: null,
                school: responses.current_school != null ? String(responses.current_school).trim() : null,
                graduationYear:
                  responses.graduation_year != null && responses.graduation_year !== ''
                    ? Number(responses.graduation_year)
                    : null,
              },
            })
            discountBreakdown = preview.discounts
            freePassBreakdown = preview.freePasses
            orderPreviewSnapshot = preview
          }


          requireSignupCheckout(orderPreviewSnapshot, req.billingCheckout)

          const signupResults = []
          for (const resolved of resolvedEntries) {
            const signupResult = await insertSignupForMember(client, {
              formId: resolved.entry.formId,
              formRow: resolved.formRow,
              slotGroupId: resolved.entry.slotGroupId,
              memberId,
              responses,
              firstOccurrenceId: resolved.firstOccurrence.id,
              formTitle: resolved.detail.title,
              mandateWaiver: resolved.detail.mandateWaiver,
              groupDisplayLabel: resolved.group.displayLabel,
              firstOccurrenceLabel: resolved.firstOccurrence.displayLabel,
              pricingOptionKey: resolved.entry.selectedPricingOptionKey ?? null,
              enrollmentStartDate: resolved.entry.enrollmentStartDate,
            })
            signupResults.push(signupResult)
          }

          const purchasedPasses = []
          for (const passEntry of passSignups) {
            const programsId = Number(passEntry.programsId)
            const packages = await loadProgramPassPackages(client, programsId)
            const pkg = packages.find((p) => p.id === passEntry.packageId)
            if (!pkg) {
              const err = new Error('Multi-class pass package is no longer available')
              err.code = 'INVALID_PASS'
              throw err
            }
            const created = await createMemberPassPurchase(client, {
              memberId,
              programsId,
              packageDef: pkg,
            })
            purchasedPasses.push({ ...created, programsId, packageDef: pkg })
          }

          const passRedemptionResults = []
          if (orderPreviewSnapshot?.newSignups) {
            for (let index = 0; index < resolvedEntries.length; index += 1) {
              const resolved = resolvedEntries[index]
              const signupId = signupResults[index]?.signupId
              if (signupId == null) continue
              const lineKey = programSlotSignupKey(
                resolved.entry.formId,
                resolved.entry.slotGroupId,
                resolved.firstOccurrence.id,
              )
              const previewLine = orderPreviewSnapshot.newSignups.find((l) => l.slotKey === lineKey)
              if (!previewLine?.multiClassPassApplied || previewLine.programsId == null) continue
              const passRow = await selectPassForRedemption(
                client,
                memberId,
                Number(previewLine.programsId),
              )
              if (!passRow) {
                const error = new Error('The class pass is no longer available. Review the price and try again.')
                error.statusCode = 409
                throw error
              }
              const redemption = await redeemPassForSignup(client, {
                memberPassId: Number(passRow.id),
                signupId,
                memberId,
                programsId: Number(previewLine.programsId),
              })
              passRedemptionResults.push({
                signupId,
                ...redemption,
                formTitle: resolved.detail.title,
                slotLabel: signupResults[index]?.slotLabel ?? '',
              })
            }
          }

          const currentSchool =
            responses.current_school != null ? String(responses.current_school).trim() : ''
          if (currentSchool) {
            await linkMemberToSchoolFromName(client, memberId, currentSchool, 'signup')
          }

          // Bridge the created signups into the persisted family billing ledger.
          for (const redemption of passRedemptionResults) {
            await persistPassRedemptionCharge(client, {
              memberId,
              signupId: redemption.signupId,
              formTitle: redemption.formTitle,
              slotLabel: redemption.slotLabel,
              packageLabel: redemption.packageLabel,
              classesRemainingAfter: redemption.classesRemainingAfter,
            })
          }

          const passRedemptionSignupIds = new Set(passRedemptionResults.map((r) => r.signupId))
          await persistSignupCharges(client, {
            memberId,
            signups: signupResults
              .map((result, index) => ({ result, index }))
              .filter(({ result }) => !passRedemptionSignupIds.has(result.signupId))
              .map(({ result, index }) => ({
                signupId: result.signupId,
                formId: resolvedEntries[index].entry.formId,
                slotGroupId: resolvedEntries[index].entry.slotGroupId,
                timeSlotId: resolvedEntries[index].firstOccurrence.id,
                formTitle: result.formTitle,
                slotLabel: result.slotLabel,
              })),
            preview: orderPreviewSnapshot,
            stripeCheckoutSessionId,
            purchasedAt: billingCheckoutPurchasedAt,
          })

          const { resolveProgramsSchema } = await import('../programs/schema.js')
          const schema = await resolveProgramsSchema(client)
          for (const purchased of purchasedPasses) {
            const progRes = await client.query(
              `SELECT display_name FROM ${schema.programsTable} WHERE id = $1`,
              [purchased.programsId],
            )
            await persistMultiClassPassPurchaseCharge(client, {
              memberId,
              passId: purchased.passId,
              programsId: purchased.programsId,
              packageLabel: purchased.packageDef.label,
              priceCents: purchased.packageDef.priceCents,
              programDisplayName: progRes.rows[0]?.display_name ?? null,
              stripeCheckoutSessionId,
            })
          }


          if (freePassBreakdown?.enabled && freePassBreakdown.redemptions?.length) {
            for (let index = 0; index < resolvedEntries.length; index += 1) {
              const resolved = resolvedEntries[index]
              const signupId = signupResults[index]?.signupId
              if (signupId == null) continue
              const lineKey = programSlotSignupKey(
                resolved.entry.formId,
                resolved.entry.slotGroupId,
                resolved.firstOccurrence.id,
              )
              const lineRedemptions = freePassBreakdown.redemptions.filter((r) => r.lineKey === lineKey)
              if (lineRedemptions.length) {
                await persistFreePassRedemptions(client, {
                  signupId,
                  memberId,
                  redemptions: lineRedemptions,
                })
              }
            }
          }

          if (discountBreakdown?.enabled) {
            const keyToSignupId = {}
            resolvedEntries.forEach((resolved, index) => {
              const key = programSlotSignupKey(
                resolved.entry.formId,
                resolved.entry.slotGroupId,
                resolved.firstOccurrence.id,
              )
              const signupId = signupResults[index]?.signupId
              if (signupId != null) keyToSignupId[key] = signupId
            })
            await persistDiscountSnapshot(client, {
              breakdown: discountBreakdown,
              keyToSignupId,
              fallbackSignupId: signupResults[0]?.signupId ?? null,
              strict: true,
            })
          }

          const sendNotifications = async () => {
            if (!stripeCheckoutSessionId) {
              const { completeHouseholdEnrollmentSetup } = await import('../billing/householdEnrollmentSetup.js')
              await completeHouseholdEnrollmentSetup(pool, { memberId })
            }
            if (createdNewStubMemberId) {
              void notifyWelcomeNewMember(pool, createdNewStubMemberId, { context: 'scheduling_stub' })
            }
            for (const signupResult of signupResults) {
              await sendSignupNotificationEmails(pool, {
                ...signupResult,
                memberId,
              })
            }
            try {
              await sendRegistrationNotification(pool, {
                signupIds: signupResults.map((result) => result.signupId),
                paidCents: enrollmentDueNowCents(orderPreviewSnapshot),
              })
            } catch (emailErr) {
              console.error('[scheduling] team registration alert failed:', emailErr.message)
            }
          }
          if (settlement) {
            settlement.afterCommit.push(sendNotifications)
          } else {
            await client.query('COMMIT')
            await sendNotifications()
          }

          const mappedSignups = []
          for (const signupResult of signupResults) {
            const { signupId, positions } = signupResult
            const refreshed = await client.query('SELECT * FROM scheduling_signup WHERE id = $1', [
              signupId,
            ])
            mappedSignups.push({
              ...mapSignupRow(refreshed.rows[0], positions),
              formTitle: signupResult.formTitle,
              slotLabel: signupResult.slotLabel,
              pricing: signupResult.pricing,
            })
          }

          res.json({
            success: true,
            message:
              mappedSignups.length === 1
                ? buildSignupPositionMessage({
                    status: mappedSignups[0].status,
                    signupNumber: mappedSignups[0].signupNumber,
                    maxParticipants: mappedSignups[0].maxParticipants,
                    waitlistPosition: mappedSignups[0].waitlistPosition,
                  })
                : mappedSignups.length > 0
                  ? `Signed up for ${mappedSignups.length} classes`
                  : purchasedPasses.length > 0
                    ? `Purchased ${purchasedPasses.length} multi-class pass(es)`
                    : 'Enrollment complete',
            data: { signups: mappedSignups, purchasedPasses },
          })
        } catch (txErr) {
          if (!settlement) await client.query('ROLLBACK')
          if (txErr.code === 'MAX_SLOTS') {
            return res.status(400).json({ success: false, message: txErr.message })
          }
          if (txErr.code === 'SLOT_UNAVAILABLE') {
            return res.status(400).json({ success: false, message: txErr.message })
          }
          if (txErr.code === 'ALREADY_SIGNED_UP') {
            return res.status(400).json({ success: false, message: txErr.message })
          }
          if (txErr.message?.includes('already exists')) {
            return res.status(400).json({ success: false, message: txErr.message })
          }
          throw txErr
        } finally {
          if (!settlement) client.release()
        }
      } catch (err) {
        console.error('[scheduling] createSignupBatch:', err)
        if (err instanceof WeeklyTierSlotLimitError || err?.name === 'WeeklyTierSlotLimitError') {
          return res.status(400).json({ success: false, message: err.message })
        }
        if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
          return res.status(401).json({ success: false, message: 'Sign-in session expired. Please sign in again.' })
        }
        res.status(err?.statusCode ?? 500).json({
          success: false,
          message: err.message || 'Failed to submit signups',
        })
      }
    },

    async getAdminCalendar(req, res) {
      try {
        const facilityId = requireAdminFacilityScope({ facilityId: req.canonicalAccess?.facilityId })
        const range = parseCalendarDateRange(req.query)
        if (range.error) {
          return res.status(400).json({ success: false, message: range.error })
        }

        const programsId = req.query.programsId != null ? Number(req.query.programsId) : null
        if (req.query.programsId != null && !Number.isInteger(programsId)) {
          return res.status(400).json({ success: false, message: 'Invalid programsId' })
        }

        const programId = req.query.programId != null ? Number(req.query.programId) : null
        if (req.query.programId != null && !Number.isInteger(programId)) {
          return res.status(400).json({ success: false, message: 'Invalid programId' })
        }

        const formActive = String(req.query.formActive || 'all').toLowerCase()
        if (!['all', 'active', 'inactive'].includes(formActive)) {
          return res.status(400).json({ success: false, message: 'Invalid formActive filter' })
        }

        const data = await loadSchedulingCalendar(pool, {
          startDate: range.startDate,
          endDate: range.endDate,
          facilityId,
          programsId,
          programId,
          formActive,
          includeCancelled: true,
        })
        res.json({ success: true, data })
      } catch (err) {
        if (err.statusCode === 403) return res.status(403).json({ success: false, message: err.message })
        console.error('[scheduling] getAdminCalendar:', err)
        res.status(500).json({ success: false, message: 'Failed to load calendar' })
      }
    },

    async previewCalendarCancellation(req, res) {
      try {
        const facilityId = requireAdminFacilityScope({ facilityId: req.canonicalAccess?.facilityId })
        const { date, slotId = null } = req.body || {}
        const { recipients: _recipients, ...data } = await previewCalendarCancellation(pool, { facilityId, date, slotId })
        res.json({ success: true, data })
      } catch (err) {
        const status = [400,403,404].includes(err.statusCode) ? err.statusCode : 500
        res.status(status).json({ success: false, message: status===500 ? 'Failed to prepare cancellation email.' : err.message })
      }
    },

    async updateCalendarOccurrence(req, res) {
      try {
        const facilityId = requireAdminFacilityScope({ facilityId: req.canonicalAccess?.facilityId })
        const { slotId, cancelled } = req.body || {}
        const date = typeof req.body?.date === 'string' && validateRosterDate(req.body.date)
        if (!Number.isSafeInteger(slotId) || slotId <= 0 || !date || date.startsWith('0000-') || typeof cancelled !== 'boolean') {
          return res.status(400).json({ success: false, message: 'A valid slot, class date and cancellation status are required.' })
        }
        const emailBody = cancelled ? validateCancellationEmailBody(req.body?.emailBody) : undefined
        const scope = { facilityId, slotId, date }
        const data = await setSchedulingOccurrenceCancellation(pool, { ...scope, cancelled,
          beforeCancellation: client => queueCalendarCancellation(client, { ...scope, emailBody }),
          onRestore: client => retireCalendarCancellation(client, scope) })
        if (!data) return res.status(404).json({ success: false, message: 'Class session not found on that date.' })
        if (cancelled) {
          try { data.notifications = await calendarCancellationSummary(pool, scope) }
          catch { data.notificationSummaryUnavailable = true }
          wakeCalendarCancellationNotifier(pool)
        }
        res.json({ success: true, data })
      } catch (err) {
        if ([400,403,404,409].includes(err.statusCode)) return res.status(err.statusCode).json({ success: false, message: err.message })
        console.error('[scheduling] updateCalendarOccurrence:', err)
        res.status(500).json({ success: false, message: 'Failed to update class session.' })
      }
    },

    async updateCalendarDay(req, res) {
      try {
        const facilityId = requireAdminFacilityScope({ facilityId: req.canonicalAccess?.facilityId })
        const { cancelled } = req.body || {}
        const date = typeof req.body?.date === 'string' && validateRosterDate(req.body.date)
        if (!date || date.startsWith('0000-') || typeof cancelled !== 'boolean') {
          return res.status(400).json({ success: false, message: 'A valid class date and cancellation status are required.' })
        }
        const emailBody = cancelled ? validateCancellationEmailBody(req.body?.emailBody) : undefined
        const scope = { facilityId, date }
        const data = await setSchedulingDayCancellation(pool, { ...scope, cancelled,
          beforeCancellation: client => queueCalendarCancellation(client, { ...scope, emailBody }),
          onRestore: client => retireCalendarCancellation(client, scope) })
        if (cancelled) {
          try { data.notifications = await calendarCancellationSummary(pool, scope) }
          catch { data.notificationSummaryUnavailable = true }
          wakeCalendarCancellationNotifier(pool)
        }
        res.json({ success: true, data })
      } catch (err) {
        if ([400,403].includes(err.statusCode)) return res.status(err.statusCode).json({ success: false, message: err.message })
        console.error('[scheduling] updateCalendarDay:', err)
        res.status(500).json({ success: false, message: 'Failed to update classes for this day.' })
      }
    },

    async listAdminSchedulingClasses(req, res) {
      try {
        const facilityId = requireAdminFacilityScope({ facilityId: req.canonicalAccess?.facilityId })
        const data = await loadSchedulingClasses(pool, { facilityId })
        res.json({ success: true, data })
      } catch (err) {
        if (err.statusCode === 403) return res.status(403).json({ success: false, message: err.message })
        console.error('[scheduling] listAdminSchedulingClasses:', err)
        res.status(500).json({ success: false, message: 'Failed to load classes' })
      }
    },

    async getPublicCalendar(req, res) {
      try {
        const range = parseCalendarDateRange(req.query)
        if (range.error) {
          return res.status(400).json({ success: false, message: range.error })
        }

        const programsId = req.query.programsId != null ? Number(req.query.programsId) : null
        if (req.query.programsId != null && !Number.isInteger(programsId)) {
          return res.status(400).json({ success: false, message: 'Invalid programsId' })
        }

        const programId = req.query.programId != null ? Number(req.query.programId) : null
        if (req.query.programId != null && !Number.isInteger(programId)) {
          return res.status(400).json({ success: false, message: 'Invalid programId' })
        }

        const data = await loadSchedulingCalendar(pool, {
          startDate: range.startDate,
          endDate: range.endDate,
          programsId,
          programId,
          formActive: 'active',
          publicOnly: true,
        })
        res.json({ success: true, data })
      } catch (err) {
        console.error('[scheduling] getPublicCalendar:', err)
        res.status(500).json({ success: false, message: 'Failed to load calendar' })
      }
    },

    async listPublicSchedulingClasses(_req, res) {
      try {
        const data = await loadSchedulingClasses(pool)
        res.json({ success: true, data })
      } catch (err) {
        console.error('[scheduling] listPublicSchedulingClasses:', err)
        res.status(500).json({ success: false, message: 'Failed to load classes' })
      }
    },

    async listAdminForms(_req, res) {
      try {
        const { resolveProgramsSchema } = await import('../programs/schema.js')
        const schema = await resolveProgramsSchema(pool)
        const result = await pool.query(
          `SELECT sf.*,
             p.display_name AS class_display_name,
             COALESCE(
               NULLIF(TRIM(pr.display_name), ''),
               NULLIF(TRIM(pr.name), '')
             ) AS program_display_name,
             CASE
               WHEN p.id IS NOT NULL THEN p.${schema.programFkColumn}
               ELSE sf.programs_id
             END AS resolved_programs_id
           FROM scheduling_form sf
           LEFT JOIN program p ON p.id = sf.program_id
           LEFT JOIN ${schema.programsTable} pr
             ON pr.id = COALESCE(p.${schema.programFkColumn}, sf.programs_id)
           WHERE sf.deleted_at IS NULL
           ORDER BY sf.created_at DESC`,
        )
        res.json({
          success: true,
          data: result.rows.map((row) => ({
            ...mapFormRow({
              ...row,
              programs_id:
                row.resolved_programs_id != null ? Number(row.resolved_programs_id) : null,
            }),
            programDisplayName: row.program_display_name ?? null,
            classDisplayName: row.class_display_name ?? null,
          })),
        })
      } catch (err) {
        console.error('[scheduling] listAdminForms:', err)
        res.status(500).json({ success: false, message: 'Failed to load forms' })
      }
    },

    async getAdminForm(req, res) {
      try {
        const detail = await loadFormDetail(pool, Number(req.params.id), {
          includeInactive: true,
        })
        if (!detail) {
          return res.status(404).json({ success: false, message: 'Form not found' })
        }
        res.json({ success: true, data: detail })
      } catch (err) {
        console.error('[scheduling] getAdminForm:', err)
        res.status(500).json({ success: false, message: 'Failed to load form' })
      }
    },

    async createAdminForm(req, res) {
      try {
        const { error, value } = formSchema.validate(req.body)
        if (error) {
          return res.status(400).json({ success: false, message: error.details[0].message })
        }
        const result = await pool.query(
          `
          INSERT INTO scheduling_form (
            title, description, start_date, end_date, is_active, signup_fields,
            max_slots_per_user, slot_cost_monthly_cents, free_slots_per_user
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
          RETURNING *
          `,
          [
            value.title,
            value.description || null,
            formatDateOnly(value.startDate),
            formatDateOnly(value.endDate),
            value.isActive !== false,
            JSON.stringify([...DEFAULT_SIGNUP_FIELDS]),
            value.maxSlotsPerUser ?? null,
            value.slotCostMonthlyCents ?? 0,
            value.freeSlotsPerUser ?? 0,
          ],
        )
        res.json({ success: true, data: await mapFormRowWithPricing(pool, result.rows[0]) })
      } catch (err) {
        console.error('[scheduling] createAdminForm:', err)
        res.status(500).json({ success: false, message: 'Failed to create form' })
      }
    },

    async updateAdminForm(req, res) {
      try {
        const { error, value } = formSchema.validate(req.body)
        if (error) {
          return res.status(400).json({ success: false, message: error.details[0].message })
        }
        const existing = await pool.query(
          'SELECT * FROM scheduling_form WHERE id = $1 AND deleted_at IS NULL',
          [req.params.id],
        )
        if (existing.rows.length === 0) {
          return res.status(404).json({ success: false, message: 'Form not found' })
        }
        const formRow = existing.rows[0]
        const programRow =
          formRow.programs_id != null
            ? await loadProgramPricingRow(pool, Number(formRow.programs_id))
            : null

        let overrides = value.pricingOverridesProgram
        if (overrides === undefined) {
          overrides = Boolean(formRow.pricing_overrides_program)
        }

        let maxSlots =
          value.maxSlotsPerUser !== undefined ? value.maxSlotsPerUser : formRow.max_slots_per_user
        let costCents =
          value.slotCostMonthlyCents !== undefined
            ? value.slotCostMonthlyCents
            : Number(formRow.slot_cost_monthly_cents ?? 0)
        let freeSlots =
          value.freeSlotsPerUser !== undefined
            ? value.freeSlotsPerUser
            : Number(formRow.free_slots_per_user ?? 0)
        let maxFreeTotal =
          value.maxFreeSlotsTotal !== undefined
            ? value.maxFreeSlotsTotal
            : formRow.max_free_slots_total
        let costUnit =
          value.costUnit !== undefined ? value.costUnit : formRow.cost_unit ?? 'per_month'

        if (overrides && !formRow.pricing_overrides_program) {
          const effective = resolveEffectiveFormPricing(programRow, formRow)
          if (value.maxSlotsPerUser === undefined) maxSlots = effective.maxSlotsPerUser
          if (value.slotCostMonthlyCents === undefined) costCents = effective.slotCostMonthlyCents
          if (value.freeSlotsPerUser === undefined) freeSlots = effective.freeSlotsPerUser
          if (value.maxFreeSlotsTotal === undefined) maxFreeTotal = effective.maxFreeSlotsTotal
          if (value.costUnit === undefined) costUnit = effective.costUnit
        }

        const result = await pool.query(
          `
          UPDATE scheduling_form
          SET title = $1, description = $2, start_date = $3, end_date = $4,
              is_active = COALESCE($5, is_active),
              max_slots_per_user = $6,
              slot_cost_monthly_cents = COALESCE($7, slot_cost_monthly_cents),
              free_slots_per_user = COALESCE($8, free_slots_per_user),
              max_free_slots_total = $9,
              pricing_overrides_program = $10,
              cost_amount_cents = COALESCE($7, cost_amount_cents),
              cost_unit = COALESCE($12, cost_unit),
              updated_at = now()
          WHERE id = $11 AND deleted_at IS NULL
          RETURNING *
          `,
          [
            value.title,
            value.description || null,
            formatDateOnly(value.startDate),
            formatDateOnly(value.endDate),
            value.isActive,
            maxSlots !== undefined ? maxSlots : null,
            costCents,
            freeSlots,
            maxFreeTotal !== undefined ? maxFreeTotal : null,
            overrides,
            req.params.id,
            costUnit,
          ],
        )
        if (result.rows.length === 0) {
          return res.status(404).json({ success: false, message: 'Form not found' })
        }
        const { scheduleStripeCatalogSync, syncClassOverrideCatalog } = await import(
          '../billing/stripeCatalogSync.js'
        )
        scheduleStripeCatalogSync(`form ${req.params.id}`, () =>
          syncClassOverrideCatalog(pool, Number(req.params.id)),
        )
        res.json({ success: true, data: await mapFormRowWithPricing(pool, result.rows[0]) })
      } catch (err) {
        console.error('[scheduling] updateAdminForm:', err)
        res.status(500).json({ success: false, message: 'Failed to update form' })
      }
    },

    async resetAdminFormPricing(req, res) {
      try {
        const { resetClassPricingToProgram } = await import('../programs/pricingDefaults.js')
        const { ensureProgramPricingColumns } = await import('../programs/schema.js')
        await ensureProgramPricingColumns(pool)
        const ok = await resetClassPricingToProgram(pool, Number(req.params.id))
        if (!ok) {
          return res.status(404).json({ success: false, message: 'Form not found' })
        }
        const existing = await pool.query(
          'SELECT * FROM scheduling_form WHERE id = $1 AND deleted_at IS NULL',
          [req.params.id],
        )
        const { scheduleStripeCatalogSync, syncClassOverrideCatalog } = await import(
          '../billing/stripeCatalogSync.js'
        )
        scheduleStripeCatalogSync(`form ${req.params.id}`, () =>
          syncClassOverrideCatalog(pool, Number(req.params.id)),
        )
        res.json({ success: true, data: await mapFormRowWithPricing(pool, existing.rows[0]) })
      } catch (err) {
        console.error('[scheduling] resetAdminFormPricing:', err)
        res.status(500).json({ success: false, message: 'Failed to reset pricing' })
      }
    },

    async updateSignupFields(req, res) {
      try {
        const { error, value } = signupFieldsSchema.validate(req.body)
        if (error) {
          return res.status(400).json({ success: false, message: error.details[0].message })
        }
        const mandateWaiver = Boolean(value.mandateWaiver)
        const mergedFields = mergeSignupFieldsForSave(value.signupFields, mandateWaiver)
        const result = await pool.query(
          `
          UPDATE scheduling_form
          SET signup_fields = $1, mandate_waiver = $2, updated_at = now()
          WHERE id = $3 AND deleted_at IS NULL
          RETURNING *
          `,
          [JSON.stringify(mergedFields), mandateWaiver, req.params.id],
        )
        if (result.rows.length === 0) {
          return res.status(404).json({ success: false, message: 'Form not found' })
        }
        res.json({ success: true, data: mapFormRow(result.rows[0]) })
      } catch (err) {
        console.error('[scheduling] updateSignupFields:', err)
        res.status(500).json({ success: false, message: 'Failed to update signup fields' })
      }
    },

    async patchAdminFormActive(req, res) {
      try {
        const { normalizeEnrollSites } = await import('./enrollSites.js')
        let enrollSites = null
        if (Array.isArray(req.body.enrollSites)) {
          enrollSites = normalizeEnrollSites(req.body.enrollSites, false)
        }
        const isActive =
          enrollSites != null ? enrollSites.length > 0 : Boolean(req.body.isActive)
        if (enrollSites == null && req.body.isActive === false) {
          enrollSites = []
        } else if (enrollSites == null && req.body.isActive === true) {
          enrollSites = normalizeEnrollSites(null, true)
        }
        const result = await pool.query(
          `
          UPDATE scheduling_form
          SET is_active = $1, enroll_sites = $2, updated_at = now()
          WHERE id = $3 AND deleted_at IS NULL
          RETURNING *
          `,
          [isActive, enrollSites, req.params.id],
        )
        if (result.rows.length === 0) {
          return res.status(404).json({ success: false, message: 'Form not found' })
        }
        res.json({ success: true, data: mapFormRow(result.rows[0]) })
      } catch (err) {
        console.error('[scheduling] patchAdminFormActive:', err)
        res.status(500).json({ success: false, message: 'Failed to update form visibility' })
      }
    },

    async deleteAdminForm(req, res) {
      try {
        await pool.query(
          `UPDATE events SET scheduling_form_id = NULL, updated_at = CURRENT_TIMESTAMP
           WHERE scheduling_form_id = $1`,
          [req.params.id],
        )
        const result = await pool.query(
          `
          UPDATE scheduling_form
          SET deleted_at = now(), is_active = FALSE, updated_at = now()
          WHERE id = $1 AND deleted_at IS NULL
          RETURNING id
          `,
          [req.params.id],
        )
        if (result.rows.length === 0) {
          return res.status(404).json({ success: false, message: 'Form not found' })
        }
        res.json({ success: true, message: 'Form deleted' })
      } catch (err) {
        console.error('[scheduling] deleteAdminForm:', err)
        res.status(500).json({ success: false, message: 'Failed to delete form' })
      }
    },

    /**
     * Set class Active dates on the scheduling form and keep the selected
     * (or sole) offering in sync for legacy FK/pricing scopes. Labels are cleared.
     */
    async updateFormActiveDates(req, res) {
      const client = await pool.connect()
      try {
        const { error, value } = formActiveDatesSchema.validate(sanitizeOfferingBody(req.body))
        if (error) {
          return res.status(400).json({ success: false, message: error.details[0].message })
        }
        const formId = Number(req.params.id)
        const evergreen = Boolean(value.evergreen)
        const validated = validateOfferingDateRange(value.startDate, value.endDate, evergreen)
        if (!validated.ok) {
          return res.status(400).json({ success: false, message: validated.message })
        }
        const { startDate, endDate } = validated

        await client.query('BEGIN')
        const formRes = await client.query(
          `SELECT * FROM scheduling_form WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
          [formId],
        )
        if (formRes.rows.length === 0) {
          await client.query('ROLLBACK')
          return res.status(404).json({ success: false, message: 'Form not found' })
        }

        const formUpdate = await client.query(
          `
          UPDATE scheduling_form
          SET start_date = $2, end_date = $3, updated_at = now()
          WHERE id = $1 AND deleted_at IS NULL
          RETURNING *
          `,
          [formId, startDate, endDate],
        )

        const offeringRes = await client.query(
          `
          SELECT * FROM scheduling_offering
          WHERE form_id = $1
          ORDER BY is_selected DESC NULLS LAST, start_date DESC NULLS LAST, id DESC
          FOR UPDATE
          `,
          [formId],
        )

        let offeringRow = offeringRes.rows[0] ?? null
        let oldStart = null
        let oldEnd = null

        if (!offeringRow) {
          const inserted = await client.query(
            `
            INSERT INTO scheduling_offering (form_id, start_date, end_date, label, is_selected)
            VALUES ($1, $2, $3, NULL, TRUE)
            RETURNING *
            `,
            [formId, startDate, endDate],
          )
          offeringRow = inserted.rows[0]
        } else {
          oldStart = formatDateOnly(offeringRow.start_date)
          oldEnd = formatDateOnly(offeringRow.end_date)
          if (!offeringRow.is_selected) {
            await client.query(
              `UPDATE scheduling_offering SET is_selected = FALSE, updated_at = now() WHERE form_id = $1`,
              [formId],
            )
          }
          const updated = await client.query(
            `
            UPDATE scheduling_offering
            SET start_date = $2, end_date = $3, label = NULL, is_selected = TRUE, updated_at = now()
            WHERE id = $1
            RETURNING *
            `,
            [offeringRow.id, startDate, endDate],
          )
          offeringRow = updated.rows[0]
          if (oldStart !== startDate || oldEnd !== endDate) {
            await syncOfferingDatesToSlotGroups(client, Number(offeringRow.id), {
              newStart: startDate,
              newEnd: endDate,
              oldStart,
              oldEnd,
            })
          }
        }

        await client.query('COMMIT')
        res.json({
          success: true,
          data: {
            form: await mapFormRowWithPricing(pool, formUpdate.rows[0]),
            offering: mapOfferingRow(offeringRow),
          },
        })
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        console.error('[scheduling] updateFormActiveDates:', err)
        res.status(500).json({ success: false, message: 'Failed to update active dates' })
      } finally {
        client.release()
      }
    },

    async listOfferings(req, res) {
      try {
        const formId = Number(req.params.formId)
        const result = await pool.query(
          'SELECT * FROM scheduling_offering WHERE form_id = $1 ORDER BY start_date DESC, id DESC',
          [formId],
        )
        // Labels are retired — never surface offering descriptions to clients.
        res.json({
          success: true,
          data: result.rows.map((row) => mapOfferingRow({ ...row, label: null })),
        })
      } catch (err) {
        console.error('[scheduling] listOfferings:', err)
        res.status(500).json({ success: false, message: 'Failed to load active dates' })
      }
    },

    async createOffering(req, res) {
      try {
        const { error, value } = offeringSchema.validate(sanitizeOfferingBody(req.body))
        if (error) {
          return res.status(400).json({ success: false, message: error.details[0].message })
        }
        const formId = Number(req.params.formId)
        const evergreen = Boolean(value.evergreen)
        const validated = validateOfferingDateRange(value.startDate, value.endDate, evergreen)
        if (!validated.ok) {
          return res.status(400).json({ success: false, message: validated.message })
        }
        const { startDate, endDate } = validated
        const countRes = await pool.query(
          'SELECT COUNT(*)::int AS c FROM scheduling_offering WHERE form_id = $1',
          [formId],
        )
        const isFirst = Number(countRes.rows[0].c) === 0
        const result = await pool.query(
          `
          INSERT INTO scheduling_offering (form_id, start_date, end_date, label, is_selected)
          VALUES ($1, $2, $3, NULL, $4)
          RETURNING *
          `,
          [formId, startDate, endDate, isFirst],
        )
        res.json({ success: true, data: mapOfferingRow({ ...result.rows[0], label: null }) })
      } catch (err) {
        console.error('[scheduling] createOffering:', err)
        res.status(500).json({ success: false, message: 'Failed to create active dates' })
      }
    },

    async updateOffering(req, res) {
      const client = await pool.connect()
      try {
        const { error, value } = offeringUpdateSchema.validate(sanitizeOfferingBody(req.body))
        if (error) {
          return res.status(400).json({ success: false, message: error.details[0].message })
        }
        await client.query('BEGIN')
        const existingRes = await client.query(
          'SELECT * FROM scheduling_offering WHERE id = $1 FOR UPDATE',
          [req.params.id],
        )
        if (existingRes.rows.length === 0) {
          await client.query('ROLLBACK')
          return res.status(404).json({ success: false, message: 'Offering not found' })
        }
        const existing = existingRes.rows[0]

        const updates = []
        const vals = []
        let n = 1
        if (value.startDate !== undefined) {
          updates.push(`start_date = $${n++}`)
          vals.push(formatDateOnly(value.startDate))
        }
        if (value.evergreen === true) {
          updates.push('end_date = NULL')
        } else if (value.endDate !== undefined) {
          updates.push(`end_date = $${n++}`)
          vals.push(formatDateOnly(value.endDate))
        }
        // Offering labels/descriptions are retired — always clear on update.
        updates.push(`label = $${n++}`)
        vals.push(null)
        if (updates.length === 0) {
          await client.query('ROLLBACK')
          return res.status(400).json({ success: false, message: 'No fields to update' })
        }

        const newStart =
          value.startDate !== undefined
            ? formatDateOnly(value.startDate)
            : formatDateOnly(existing.start_date)
        const newEnd =
          value.evergreen === true
            ? null
            : value.endDate !== undefined
              ? formatDateOnly(value.endDate)
              : formatDateOnly(existing.end_date)
        const willBeEvergreen = newEnd == null
        const validated = validateOfferingDateRange(newStart, newEnd, willBeEvergreen)
        if (!validated.ok) {
          await client.query('ROLLBACK')
          return res.status(400).json({ success: false, message: validated.message })
        }

        updates.push('updated_at = now()')
        vals.push(req.params.id)
        const result = await client.query(
          `UPDATE scheduling_offering SET ${updates.join(', ')} WHERE id = $${n} RETURNING *`,
          vals,
        )
        const updated = result.rows[0]

        const oldStart = formatDateOnly(existing.start_date)
        const oldEnd = formatDateOnly(existing.end_date)
        const datesChanged = oldStart !== validated.startDate || oldEnd !== validated.endDate
        if (datesChanged) {
          await syncOfferingDatesToSlotGroups(client, Number(updated.id), {
            newStart: validated.startDate,
            newEnd: validated.endDate,
            oldStart,
            oldEnd,
          })
        }

        await client.query('COMMIT')
        res.json({ success: true, data: mapOfferingRow(updated) })
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        console.error('[scheduling] updateOffering:', err)
        res.status(500).json({ success: false, message: 'Failed to update offering' })
      } finally {
        client.release()
      }
    },

    async selectOffering(req, res) {
      try {
        const offeringRes = await pool.query(
          'SELECT * FROM scheduling_offering WHERE id = $1',
          [req.params.id],
        )
        if (offeringRes.rows.length === 0) {
          return res.status(404).json({ success: false, message: 'Offering not found' })
        }
        const row = offeringRes.rows[0]
        await pool.query(
          `UPDATE scheduling_offering SET is_selected = FALSE, updated_at = now()
           WHERE form_id = $1`,
          [row.form_id],
        )
        const result = await pool.query(
          `UPDATE scheduling_offering SET is_selected = TRUE, updated_at = now()
           WHERE id = $1 RETURNING *`,
          [req.params.id],
        )
        res.json({ success: true, data: mapOfferingRow(result.rows[0]) })
      } catch (err) {
        console.error('[scheduling] selectOffering:', err)
        res.status(500).json({ success: false, message: 'Failed to select offering' })
      }
    },

    async deleteOffering(req, res) {
      try {
        const refs = await pool.query(
          'SELECT COUNT(*)::int AS c FROM scheduling_slot_group WHERE offering_id = $1',
          [req.params.id],
        )
        if (Number(refs.rows[0].c) > 0) {
          return res.status(409).json({
            success: false,
            message: 'Cannot delete: slots reference this offering',
          })
        }
        const result = await pool.query(
          'DELETE FROM scheduling_offering WHERE id = $1 RETURNING id',
          [req.params.id],
        )
        if (result.rows.length === 0) {
          return res.status(404).json({ success: false, message: 'Offering not found' })
        }
        res.json({ success: true, message: 'Offering deleted' })
      } catch (err) {
        console.error('[scheduling] deleteOffering:', err)
        res.status(500).json({ success: false, message: 'Failed to delete offering' })
      }
    },

    async createSlotBatch(req, res) {
      try {
        const { error, value } = slotBatchSchema.validate(req.body, { abortEarly: false })
        if (error) {
          return res.status(400).json({
            success: false,
            message: error.details[0].message,
            errors: error.details.map((d) => d.message),
          })
        }

        const rows = expandSlotBatch(value)
        if (rows.length === 0) {
          return res.status(400).json({ success: false, message: 'No slots to create' })
        }

        const batchActiveStart =
          value.activeDatesMode === 'custom' ? formatDateOnly(value.activeStart) : null
        const batchActiveEnd =
          value.activeDatesMode === 'custom' ? formatDateOnly(value.activeEnd) : null
        const batchDatesTbd = value.activeDatesMode === 'tbd'

        let offeringRow = null
        if (value.offeringId != null) {
          const offRes = await pool.query(
            'SELECT * FROM scheduling_offering WHERE id = $1 AND form_id = $2',
            [value.offeringId, req.params.formId],
          )
          if (offRes.rows.length === 0) {
            return res.status(400).json({ success: false, message: 'Invalid offering' })
          }
          offeringRow = offRes.rows[0]
        }

        let resolvedActiveStart = batchActiveStart
        let resolvedActiveEnd = batchActiveEnd
        const inheritsOfferingDates =
          value.activeDatesMode === 'inherit' && value.offeringId != null && !batchDatesTbd
        if (value.activeDatesMode === 'inherit') {
          if (offeringRow) {
            resolvedActiveStart = formatDateOnly(offeringRow.start_date)
            resolvedActiveEnd = formatDateOnly(offeringRow.end_date)
          } else {
            const formRes = await pool.query(
              'SELECT start_date, end_date FROM scheduling_form WHERE id = $1',
              [req.params.formId],
            )
            resolvedActiveStart = formatDateOnly(formRes.rows[0]?.start_date)
            resolvedActiveEnd = formatDateOnly(formRes.rows[0]?.end_date)
          }
        }

        const client = await pool.connect()
        let groupRow = null
        const inserted = []
        try {
          await client.query('BEGIN')

          if (req.editSlotGroupId) {
            const locked = await client.query('SELECT * FROM scheduling_slot_group WHERE id=$1 AND form_id=$2 FOR UPDATE', [req.editSlotGroupId, req.params.formId])
            if (!locked.rows.length) throw new Error('Schedule not found')
            const updated = await client.query(`UPDATE scheduling_slot_group SET offering_id=$1,schedule_mode=$2,
              max_participants=$3,active_start=$4,active_end=$5,dates_tbd=$6,inherits_offering_dates=$7,
              updated_at=now() WHERE id=$8 RETURNING *`,
              [value.offeringId ?? null,value.scheduleMode,value.maxParticipants,resolvedActiveStart,
                resolvedActiveEnd,batchDatesTbd,inheritsOfferingDates,req.editSlotGroupId])
            groupRow = updated.rows[0]
            inserted.push(...await updateScheduleSlots(client, groupRow, rows))
          } else {
            const groupRes = await client.query(
              `
              INSERT INTO scheduling_slot_group (
                form_id, offering_id, schedule_mode, max_participants,
                active_start, active_end, dates_tbd, inherits_offering_dates, is_active
              ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE)
              RETURNING *
              `,
              [
                req.params.formId,
                value.offeringId ?? null,
                value.scheduleMode,
                value.maxParticipants,
                resolvedActiveStart,
                resolvedActiveEnd,
                batchDatesTbd,
                inheritsOfferingDates,
              ],
            )
            groupRow = groupRes.rows[0]
            const groupId = groupRow.id

            for (const row of rows) {
              const result = await client.query(
                `
                INSERT INTO scheduling_time_slot (
                  form_id, slot_group_id, schedule_mode, week_letter, day_of_week, specific_date,
                  start_time, end_time, max_participants, active_start, active_end, dates_tbd, is_active
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, TRUE)
                RETURNING *
                `,
                [
                  req.params.formId,
                  groupId,
                  row.scheduleMode,
                  row.weekLetter,
                  row.dayOfWeek,
                  row.specificDate,
                  row.startTime,
                  row.endTime,
                  value.maxParticipants,
                  row.activeStart,
                  row.activeEnd,
                  row.datesTbd,
                ],
              )
              inserted.push(result.rows[0])
            }
          }
          await syncFormActiveDatesFromSlotGroups(client, Number(req.params.formId))
          await client.query('COMMIT')
        } catch (e) {
          await client.query('ROLLBACK')
          throw e
        } finally {
          client.release()
        }

        const formRes = await pool.query('SELECT * FROM scheduling_form WHERE id = $1', [req.params.formId])
        const form = formRes.rows[0]
        const offeringById = offeringRow
          ? new Map([[Number(offeringRow.id), offeringRow]])
          : new Map()
        res.json({
          success: true,
          data: mapSlotGroupRow(groupRow, inserted, 0, form, 0, offeringById),
          count: inserted.length,
        })
      } catch (err) {
        console.error('[scheduling] createSlotBatch:', err)
        res.status(500).json({ success: false, message: 'Failed to create slots' })
      }
    },

    async updateTimeSlot(req, res) {
      try {
        if (req.body.scheduleMode) {
          const { error, value } = slotBatchSchema.validate(req.body, { abortEarly: false })
          if (error) {
            return res.status(400).json({
              success: false,
              message: error.details[0].message,
              errors: error.details.map((d) => d.message),
            })
          }

          const rows = expandSlotBatch(value)
          if (rows.length !== 1) {
            return res.status(400).json({
              success: false,
              message: 'Edit must define exactly one time slot',
            })
          }

          const row = rows[0]
          const result = await pool.query(
            `
            UPDATE scheduling_time_slot
            SET schedule_mode = $1, week_letter = $2, day_of_week = $3,
                specific_date = $4, start_time = $5, end_time = $6, max_participants = $7,
                active_start = $8, active_end = $9, dates_tbd = $10, updated_at = now()
            WHERE id = $11
            RETURNING *
            `,
            [
              row.scheduleMode,
              row.weekLetter,
              row.dayOfWeek,
              row.specificDate,
              row.startTime,
              row.endTime,
              row.maxParticipants,
              row.activeStart,
              row.activeEnd,
              row.datesTbd,
              req.params.id,
            ],
          )
          if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Time slot not found' })
          }
          const formRes = await pool.query('SELECT * FROM scheduling_form WHERE id = $1', [result.rows[0].form_id])
          try {
            const schedMsg = await notifyTimeSlotScheduleChange(pool, {
              timeSlotId: Number(req.params.id),
              changeType: 'reschedule',
              detail: 'A class time was updated. Please review your schedule.',
            })
            if (schedMsg?.threadId) {
              broadcastMessageEvent({
                type: 'message.created',
                facilityId: Number(formRes.rows[0]?.facility_id),
                threadId: schedMsg.threadId,
                data: { message_id: schedMsg.messageId },
              })
            }
          } catch (schedMsgErr) {
            console.warn('[scheduling] schedule message notify:', schedMsgErr?.message ?? schedMsgErr)
          }
          return res.json({
            success: true,
            data: await mapUpdatedSlot(pool, result.rows[0], formRes.rows[0]),
          })
        }

        const maxParticipants = Number(req.body.maxParticipants)
        if (!maxParticipants || maxParticipants < 1) {
          return res.status(400).json({ success: false, message: 'Invalid max participants' })
        }
        const result = await pool.query(
          `
          UPDATE scheduling_time_slot
          SET max_participants = $1, updated_at = now()
          WHERE id = $2
          RETURNING *
          `,
          [maxParticipants, req.params.id],
        )
        if (result.rows.length === 0) {
          return res.status(404).json({ success: false, message: 'Time slot not found' })
        }
        res.json({ success: true, data: await mapUpdatedSlot(pool, result.rows[0]) })
      } catch (err) {
        console.error('[scheduling] updateTimeSlot:', err)
        res.status(500).json({ success: false, message: 'Failed to update time slot' })
      }
    },

    async deleteTimeSlot(req, res) {
      try {
        const slotRes = await pool.query(
          'SELECT id, slot_group_id FROM scheduling_time_slot WHERE id = $1',
          [req.params.id],
        )
        if (slotRes.rows.length === 0) {
          return res.status(404).json({ success: false, message: 'Time slot not found' })
        }

        const groupId = slotRes.rows[0].slot_group_id
        if (groupId) {
          const remainingBefore = await pool.query(
            `SELECT COUNT(*)::int AS c FROM scheduling_time_slot WHERE slot_group_id = $1`,
            [groupId],
          )
          const isLastSlot = Number(remainingBefore.rows[0].c) <= 1
          if (!isLastSlot) {
            const signupRes = await pool.query(
              `SELECT COUNT(*)::int AS c FROM scheduling_signup WHERE slot_group_id = $1 AND status IN ('confirmed', 'waitlisted')`,
              [groupId],
            )
            if (Number(signupRes.rows[0].c) > 0) {
              return res.status(409).json({
                success: false,
                message: 'Cannot delete: active signups exist for this schedule',
              })
            }
          }
        }

        try {
          const formRes = await pool.query(
            `SELECT sf.facility_id FROM scheduling_slot_group sg
             JOIN scheduling_form sf ON sf.id = sg.form_id
             WHERE sg.id = $1`,
            [groupId],
          )
          const schedMsg = await notifyTimeSlotScheduleChange(pool, {
            timeSlotId: Number(req.params.id),
            changeType: 'cancel',
            detail: 'A class time slot was removed. Please review your schedule.',
          })
          if (schedMsg?.threadId) {
            broadcastMessageEvent({
              type: 'message.created',
              facilityId: Number(formRes.rows[0]?.facility_id),
              threadId: schedMsg.threadId,
              data: { message_id: schedMsg.messageId },
            })
          }
        } catch (schedMsgErr) {
          console.warn('[scheduling] slot delete message notify:', schedMsgErr?.message ?? schedMsgErr)
        }

        await pool.query('DELETE FROM scheduling_time_slot WHERE id = $1', [req.params.id])

        if (groupId) {
          const remaining = await pool.query(
            `SELECT COUNT(*)::int AS c FROM scheduling_time_slot WHERE slot_group_id = $1`,
            [groupId],
          )
          if (Number(remaining.rows[0].c) === 0) {
            await orphanSignupsForSlotGroup(pool, groupId)
            await pool.query('DELETE FROM scheduling_slot_group WHERE id = $1', [groupId])
          }
        }

        res.json({ success: true, message: 'Time slot deleted' })
      } catch (err) {
        console.error('[scheduling] deleteTimeSlot:', err)
        res.status(500).json({ success: false, message: 'Failed to delete time slot' })
      }
    },

    async deleteSlotGroup(req, res) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const existing = await client.query(
          'SELECT id, form_id FROM scheduling_slot_group WHERE id = $1 FOR UPDATE',
          [req.params.id],
        )
        if (existing.rows.length === 0) {
          await client.query('ROLLBACK')
          return res.status(404).json({ success: false, message: 'Slot group not found' })
        }
        const formId = Number(existing.rows[0].form_id)
        await orphanSignupsForSlotGroup(client, req.params.id)
        await client.query('DELETE FROM scheduling_slot_group WHERE id = $1', [req.params.id])
        await syncFormActiveDatesFromSlotGroups(client, formId)
        await client.query('COMMIT')
        res.json({ success: true, message: 'Time slot deleted' })
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        console.error('[scheduling] deleteSlotGroup:', err)
        res.status(500).json({ success: false, message: 'Failed to delete time slot' })
      } finally {
        client.release()
      }
    },

    async adminCreateSignup(req, res) {
      try {
        const facilityId = Number(req.canonicalAccess?.facilityId)
        if (!Number.isSafeInteger(facilityId) || facilityId <= 0) {
          return res.status(403).json({ success: false, message: 'An authenticated facility is required.' })
        }
        const { error, value } = adminSignupSchema.validate(req.body, { abortEarly: false })
        if (error) {
          const msg = error.details[0]?.message || 'Validation error'
          return res.status(400).json({
            success: false,
            message: msg,
            errors: error.details.map((d) => d.message),
          })
        }

        const phone = normalizeOptionalPhoneNumber(value.phone)
        const submittedResponses = normalizeSignupResponsePhones(value.responses)

        const formRes = await pool.query('SELECT * FROM scheduling_form WHERE id = $1', [value.formId])
        if (formRes.rows.length === 0 || formRes.rows[0].deleted_at || !formRes.rows[0].is_active) {
          return res.status(404).json({ success: false, message: 'Scheduling form not available' })
        }
        const formRow = await hydrateFormClassMasterProgramsId(pool, formRes.rows[0])
        const detail = await loadFormDetail(pool, value.formId)
        if (!detail) {
          return res.status(404).json({ success: false, message: 'Scheduling form not available' })
        }

        const group = detail.slotGroups.find((g) => g.id === value.slotGroupId)
        if (!group) {
          return res.status(400).json({ success: false, message: 'Invalid time slot group' })
        }
        const firstOccurrence =
          (value.timeSlotId != null
            ? group.occurrences.find((o) => o.id === value.timeSlotId)
            : null) ?? group.occurrences[0]
        if (!firstOccurrence) {
          return res.status(400).json({ success: false, message: 'Time slot has no schedule entries' })
        }
        if (value.timeSlotId != null && firstOccurrence.id !== value.timeSlotId) {
          return res.status(400).json({ success: false, message: 'Invalid time slot selection' })
        }

        const client = await pool.connect()
        try {
          await client.query('BEGIN')
          let reenrollSource = null
          if (value.reenrollFromSignupId != null) {
            const source = await client.query('SELECT * FROM scheduling_signup WHERE id = $1 FOR UPDATE', [value.reenrollFromSignupId])
            reenrollSource = source.rows[0]
            if (!reenrollSource || Number(reenrollSource.member_id) !== Number(value.memberId)) throw new Error('The previous enrollment does not belong to this student.')
            if (!['cancelled', 'completed'].includes(reenrollSource.status)) throw new Error('Only a disenrolled or completed enrollment can be reenrolled. Reactivate a paused enrollment instead.')
            const previousEnd = billingDateKey(reenrollSource.cancel_effective_date ?? reenrollSource.completed_at)
            if (previousEnd && value.enrollmentStartDate < previousEnd) throw new Error('Reenrollment cannot begin before the previous enrollment ended.')
            if (reenrollSource.re_enrolled_signup_id != null) {
              const previous = await client.query('SELECT * FROM scheduling_signup WHERE id = $1', [reenrollSource.re_enrolled_signup_id])
              if (!previous.rows[0]) throw new Error('The linked reenrollment is unavailable.')
              const positions = await computeSignupPositions(client, previous.rows[0].slot_group_id, previous.rows[0].id)
              await client.query('COMMIT')
              return res.json({ success: true, message: 'Already reenrolled. Open the latest enrollment to manage it.', data: mapSignupRow(previous.rows[0], positions) })
            }
          }

          let memberId = value.memberId != null ? Number(value.memberId) : null
          let member = null
          let createdNewStubMemberId = null

          if (memberId) {
            member = await findMemberById(client, memberId, { facilityId })
            if (!member) {
              await client.query('ROLLBACK')
              return res.status(404).json({ success: false, message: 'Member not found' })
            }
          } else {
            const email = String(value.email || '').trim()
            member = await findMemberByEmail(client, email, { facilityId })
            if (member) {
              memberId = Number(member.id)
            } else {
              const firstName = String(value.firstName || value.responses?.first_name || '').trim()
              const lastName = String(value.lastName || value.responses?.last_name || '').trim()
              if (!firstName || !lastName) {
                await client.query('ROLLBACK')
                return res.status(400).json({
                  success: false,
                  message: 'First and last name required for new accounts',
                })
              }
              const generatedPassword = crypto.randomBytes(12).toString('base64url')
              memberId = await createMemberStub(client, {
                firstName,
                lastName,
                email,
                password: generatedPassword,
                phone: phone ?? submittedResponses.phone ?? null,
                facilityId,
              })
              createdNewStubMemberId = memberId
              member = await findMemberById(client, memberId, { facilityId })
            }
          }

          const responses = await resolveAdminSignupResponses(client, member, { responses: submittedResponses, phone })
          responses.phone = normalizePhoneNumber(responses.phone) ?? responses.phone

          const profileComplete =
            member.profile_complete != null ? Boolean(member.profile_complete) : false
          const adminStub = computeAdminStub(
            profileComplete,
            detail.signupFields,
            responses,
            detail.mandateWaiver,
          )

          let billingPreview = null
          try {
            billingPreview = await buildSignupOrderPreview(client, {
              memberId,
              newSignups: [
                {
                  formId: value.formId,
                  slotGroupId: value.slotGroupId,
                  timeSlotId: firstOccurrence.id,
                  formTitle: detail.title,
                  enrollmentStartDate: value.enrollmentStartDate,
                },
              ],
              promoCodes: [],
              memberContext: {
                city: member.billing_city ?? null,
                school:
                  responses.current_school != null
                    ? String(responses.current_school).trim()
                    : null,
                graduationYear:
                  responses.graduation_year != null && responses.graduation_year !== ''
                    ? Number(responses.graduation_year)
                    : null,
                familyId: member.family_id ?? null,
              },
            })
          } catch (previewErr) {
            throw new Error(`Enrollment billing could not be priced: ${previewErr.message}`)
          }

          const signupResult = await insertSignupForMember(client, {
            formId: value.formId,
            formRow,
            slotGroupId: value.slotGroupId,
            memberId,
            responses,
            firstOccurrenceId: firstOccurrence.id,
            formTitle: detail.title,
            mandateWaiver: detail.mandateWaiver,
            groupDisplayLabel: group.displayLabel,
            firstOccurrenceLabel: firstOccurrence.displayLabel,
            adminStub,
            enrollmentStartDate: value.enrollmentStartDate,
          })

          const currentSchool =
            responses.current_school != null ? String(responses.current_school).trim() : ''
          if (currentSchool) {
            await linkMemberToSchoolFromName(client, memberId, currentSchool, 'signup')
          }

          if (signupResult.signupStatus === 'confirmed') {
            await persistSignupCharges(client, {
              memberId,
              signups: [
                {
                  signupId: signupResult.signupId,
                  formId: value.formId,
                  slotGroupId: value.slotGroupId,
                  timeSlotId: firstOccurrence.id,
                  formTitle: detail.title,
                  slotLabel: signupResult.slotLabel,
                },
              ],
              preview: billingPreview,
            })
          }

          await client.query(`INSERT INTO enrollment_action(signup_id,facility_id,requested_status,previous_status,effective_date,requested_by_user_id,request_key,status,applied_at)
            SELECT $1,m.facility_id,$2,$3,$4::date,$5,$6,'applied',now() FROM member m WHERE m.id=$7`,
          [signupResult.signupId,signupResult.signupStatus,reenrollSource?.status ?? 'new',value.enrollmentStartDate,
            req.canonicalAccess?.userId ?? req.platformAuth?.user?.id ?? req.adminId ?? null,`enroll:${signupResult.signupId}`,memberId])
          if (signupResult.signupStatus === 'waitlisted') await client.query('UPDATE scheduling_signup SET waitlisted_at=$2::date WHERE id=$1',[signupResult.signupId,value.enrollmentStartDate])
          if (reenrollSource) {
            await client.query('UPDATE scheduling_signup SET re_enrolled_at = now(), re_enrolled_signup_id = $2 WHERE id = $1', [reenrollSource.id, signupResult.signupId])
          }
          await client.query('COMMIT')

          if (createdNewStubMemberId) {
            void notifyWelcomeNewMember(pool, createdNewStubMemberId, { context: 'scheduling_stub' })
          }

          const { signupId, signupStatus, positions, pricing } = signupResult
          if (signupStatus === 'confirmed') {
            try {
              const accountRes = await pool.query(
                `SELECT fba.id, m.family_id
                 FROM member m
                 LEFT JOIN family_billing_account fba ON fba.family_id = m.family_id
                 WHERE m.id = $1
                 LIMIT 1`,
                [memberId],
              )
              const accountId = accountRes.rows[0]?.id
              const familyId = accountRes.rows[0]?.family_id
              if (accountId != null) {
                const stripe = await getStripeClient()
                if (stripe) {
                  await createEnrollmentStripeSubscriptions(pool, stripe, {
                    preview: billingPreview,
                    stripeSession: null,
                    signupIds: [signupId],
                    familyBillingAccountId: Number(accountId),
                  })
                }
              }
              if (familyId != null) {
                await syncFamilyEnrollmentDiscounts(pool, Number(familyId))
              }
              if (accountId != null) {
                await createEnrollmentAnnualMembershipSubscriptions(pool, null, {
                  preview: billingPreview, stripeSession: null, familyBillingAccountId: Number(accountId), memberId,
                })
                const { completeEnrollmentAutoBilling, recordEnrollmentAutoBillingAttention } = await import('../billing/enrollmentAutoBilling.js')
                const billing = await completeEnrollmentAutoBilling(pool, { accountId: Number(accountId), signupIds: [signupId] })
                if (billing.status !== 'complete' && billing.status !== 'feature_disabled') {
                  await recordEnrollmentAutoBillingAttention(pool, { memberId, signupIds: [signupId], reason: billing.status })
                }
              }
            } catch (billingErr) {
              const { recordEnrollmentAutoBillingAttention } = await import('../billing/enrollmentAutoBilling.js')
              await recordEnrollmentAutoBillingAttention(pool, { memberId, signupIds: [signupId], reason: billingErr.message })
              console.warn('[scheduling] admin signup recurring billing:', billingErr.message)
            }
          }
          if (value.sendEmails) {
            await sendSignupNotificationEmails(pool, {
              signupStatus,
              signupId,
              memberId,
              responses,
              formTitle: detail.title,
              slotLabel: signupResult.slotLabel,
              pricing,
              mandateWaiver: detail.mandateWaiver,
            })
          }

          const refreshed = await pool.query('SELECT * FROM scheduling_signup WHERE id = $1', [signupId])
          const positionMessage = buildSignupPositionMessage({
            status: signupStatus,
            ...positions,
          })

          res.json({
            success: true,
            message: positionMessage,
            data: {
              ...mapSignupRow(refreshed.rows[0], positions),
              adminStub,
            },
          })
        } catch (txErr) {
          await client.query('ROLLBACK')
          if (txErr.code === 'MAX_SLOTS') {
            return res.status(400).json({ success: false, message: txErr.message })
          }
          if (txErr.code === 'SLOT_UNAVAILABLE') {
            return res.status(400).json({ success: false, message: txErr.message })
          }
          if (txErr.message?.includes('already exists')) {
            return res.status(400).json({ success: false, message: txErr.message })
          }
          throw txErr
        } finally {
          client.release()
        }
      } catch (err) {
        console.error('[scheduling] adminCreateSignup:', err)
        res.status(err?.statusCode ?? 500).json({ success: false, message: err.message || 'Failed to create signup' })
      }
    },

    async listSignups(req, res) {
      try {
        const formId = req.query.formId ? Number(req.query.formId) : null
        const archivedOnly =
          req.query.archived === 'true' || req.query.archived === '1'
        const params = []
        let where = '1=1 AND s.orphaned_at IS NULL'
        where += archivedOnly ? ' AND s.archived_at IS NOT NULL' : ' AND s.archived_at IS NULL'
        if (formId) {
          params.push(formId)
          where += ` AND s.form_id = $${params.length}`
        }
        const result = await pool.query(
          `
          SELECT s.*, f.title AS form_title,
            f.signup_fields, f.mandate_waiver,
            m.profile_complete,
            ts.week_letter, ts.day_of_week, ts.specific_date, ts.start_time, ts.end_time, ts.schedule_mode
          FROM scheduling_signup s
          LEFT JOIN scheduling_time_slot ts ON ts.id = s.time_slot_id
          LEFT JOIN member m ON m.id = s.member_id
          JOIN scheduling_form f ON f.id = s.form_id
          WHERE ${where}
          ORDER BY s.created_at DESC
          `,
          params,
        )

        const groupIds = [
          ...new Set(result.rows.map((r) => r.slot_group_id).filter(Boolean).map(Number)),
        ]
        const occurrencesByGroup = new Map()
        if (groupIds.length) {
          const occRes = await pool.query(
            `
              SELECT slot_group_id,
                COALESCE(json_agg(
                  json_build_object(
                    'week_letter', o.week_letter,
                    'day_of_week', o.day_of_week,
                    'specific_date', o.specific_date,
                    'start_time', o.start_time,
                    'end_time', o.end_time,
                    'schedule_mode', o.schedule_mode
                  )
                  ORDER BY o.week_letter NULLS LAST, o.day_of_week NULLS LAST, o.specific_date NULLS LAST, o.start_time
                ), '[]'::json) AS group_occurrences
              FROM scheduling_time_slot o
              WHERE o.slot_group_id = ANY($1::bigint[])
              GROUP BY o.slot_group_id
            `,
            [groupIds],
          )
          for (const row of occRes.rows) {
            occurrencesByGroup.set(Number(row.slot_group_id), row.group_occurrences)
          }
        }

        const memberFormPairs = result.rows
          .filter((r) => r.member_id != null)
          .map((r) => ({ formId: Number(r.form_id), memberId: Number(r.member_id) }))
        const slotCountByPair = new Map()
        if (memberFormPairs.length) {
          const formIds = [...new Set(memberFormPairs.map((p) => p.formId))]
          const memberIds = [...new Set(memberFormPairs.map((p) => p.memberId))]
          const countRes = await pool.query(
            `
              SELECT form_id, member_id, COUNT(*)::int AS n
              FROM scheduling_signup
              WHERE form_id = ANY($1::bigint[])
                AND member_id = ANY($2::bigint[])
                AND status IN ('confirmed', 'waitlisted')
                AND orphaned_at IS NULL
                AND archived_at IS NULL
              GROUP BY form_id, member_id
            `,
            [formIds, memberIds],
          )
          for (const row of countRes.rows) {
            slotCountByPair.set(`${Number(row.form_id)}:${Number(row.member_id)}`, Number(row.n))
          }
        }

        for (const row of result.rows) {
          row.group_occurrences = occurrencesByGroup.get(Number(row.slot_group_id)) ?? []
          row.total_slots_for_user =
            row.member_id != null
              ? slotCountByPair.get(`${Number(row.form_id)}:${Number(row.member_id)}`) ?? 0
              : 0
        }

        const stubClearIds = []
        for (const row of result.rows) {
          if (!row.admin_stub) continue
          const signupFields = Array.isArray(row.signup_fields) ? row.signup_fields : []
          if (!effectiveAdminStub(row, signupFields, Boolean(row.mandate_waiver))) {
            stubClearIds.push(Number(row.id))
            row.admin_stub = false
          }
        }
        if (stubClearIds.length) {
          await pool.query(
            'UPDATE scheduling_signup SET admin_stub = FALSE WHERE id = ANY($1::bigint[])',
            [stubClearIds],
          )
        }

        const enriched = await attachPositionsToSignups(pool, result.rows)
        res.json({
          success: true,
          data: enriched.map((mapped, i) => {
            const row = result.rows[i]
            const signupFields = Array.isArray(row.signup_fields) ? row.signup_fields : []
            const occurrences = Array.isArray(row.group_occurrences) ? row.group_occurrences : []
            const slotLabel =
              occurrences.length > 0
                ? buildGroupDisplayLabel(occurrences)
                : buildSlotDisplayLabel(row)
            return {
              ...mapped,
              slotLabel,
              adminStub: effectiveAdminStub(row, signupFields, Boolean(row.mandate_waiver)),
            }
          }),
        })
      } catch (err) {
        console.error('[scheduling] listSignups:', err)
        res.status(500).json({ success: false, message: 'Failed to load signups' })
      }
    },

    async updateSignupStatus(req, res) {
      try {
        if (req.body.archived !== undefined) {
          const archived = Boolean(req.body.archived)
          const existing = await pool.query(
            'SELECT * FROM scheduling_signup WHERE id = $1 AND orphaned_at IS NULL',
            [req.params.id],
          )
          if (existing.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Signup not found' })
          }
          const signup = existing.rows[0]
          if (archived && signup.status !== 'cancelled') {
            return res.status(400).json({
              success: false,
              message: 'Only cancelled signups can be archived',
            })
          }
          const result = await pool.query(
            `
            UPDATE scheduling_signup
            SET archived_at = CASE WHEN $1::boolean THEN now() ELSE NULL END
            WHERE id = $2
            RETURNING *
            `,
            [archived, req.params.id],
          )
          const updatedRow = result.rows[0]
          const positions = updatedRow?.slot_group_id
            ? await computeSignupPositions(pool, updatedRow.slot_group_id, updatedRow.id)
            : {}
          return res.json({ success: true, data: mapSignupRow(updatedRow, positions) })
        }

        const status = req.body.status
        if (!['confirmed', 'waitlisted', 'cancelled', 'paused', 'completed'].includes(status)) {
          return res.status(400).json({ success: false, message: 'Invalid status' })
        }

        try {
          await ensureEnrollmentLifecycleColumns(pool)
        } catch (schemaErr) {
          console.warn('[scheduling] status schema ensure:', schemaErr?.message ?? schemaErr)
        }

        const cancelScheduledPause = Boolean(req.body.cancelScheduledPause)
        const pauseModeRequest = req.body.effectiveDate || req.body.pauseMode === 'prorated' ? 'prorated' : 'next_month'

        const client = await pool.connect()
        let updatedRow = null
        let promotedRows = []
        let previousStatus = null
        let targetStatus = status
        let scheduledPauseOnly = false
        let pauseBillingMode = null
        let datedAction = null
        let effectiveDate = req.body.effectiveDate ?? null

        try {
          await client.query('BEGIN')
          if (effectiveDate || req.body.cancelScheduledAction) {
            const account = (await client.query(`SELECT a.id FROM scheduling_signup s JOIN member m ON m.id=s.member_id
              JOIN family_billing_account a ON a.family_id=m.family_id AND a.is_active=TRUE WHERE s.id=$1`, [req.params.id])).rows[0]
            if (account) await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [`household-monthly-invoice:${account.id}`])
          }

          const existing = await client.query(
            'SELECT * FROM scheduling_signup WHERE id = $1 FOR UPDATE',
            [req.params.id],
          )
          if (existing.rows.length === 0) {
            await client.query('ROLLBACK')
            return res.status(404).json({ success: false, message: 'Signup not found' })
          }

          const signup = existing.rows[0]
          if (signup.status === 'pending_setup') throw Object.assign(new Error('This reservation is pending account setup and payment. Complete the registration invitation first.'), {statusCode:409})
          previousStatus = signup.status
          targetStatus = status
          if (req.body.cancelScheduledAction) {
            await client.query("UPDATE enrollment_action SET status='cancelled',cancelled_at=now() WHERE signup_id=$1 AND status='pending'", [signup.id])
            await client.query('COMMIT')
            return res.json({ success: true })
          }
          if (effectiveDate) {
            const prepared = await prepareDatedEnrollmentAction(client, { signup, targetStatus: status, effectiveDate,
              requestKey: req.body.requestKey, actorUserId: req.canonicalAccess?.userId ?? req.platformAuth?.user?.id ?? null,
              scheduledActionId: req.scheduledEnrollmentActionId ?? null })
            datedAction = prepared.action
            if (prepared.scheduled || prepared.replayed) {
              await client.query('COMMIT')
              return res.json({ success: true, data: { scheduled: prepared.scheduled || datedAction?.status === 'pending', effectiveDate, actionId: datedAction?.id } })
            }
            effectiveDate = datedAction.effective_date
          }
          if (status === 'paused' && !['confirmed', 'paused'].includes(previousStatus)) throw new Error('Only active enrollments can be paused.')

          if (cancelScheduledPause) {
            updatedRow = await clearScheduledPause(client, req.params.id)
            targetStatus = updatedRow.status
          } else if (status === 'paused' && previousStatus !== 'paused') {
            if (pauseModeRequest === 'next_month') {
              updatedRow = await schedulePauseNextMonth(client, req.params.id)
              targetStatus = updatedRow.status
              scheduledPauseOnly = true
            } else {
              updatedRow = await applyImmediatePause(client, req.params.id, effectiveDate ?? undefined)
              targetStatus = 'paused'
              pauseBillingMode = 'prorated'
            }
          } else {
            if (
              status === 'confirmed' &&
              (previousStatus === 'cancelled' || previousStatus === 'completed' || previousStatus === 'waitlisted' || previousStatus === 'paused') &&
              signup.slot_group_id
            ) {
              await client.query(
                'SELECT id FROM scheduling_slot_group WHERE id = $1 FOR UPDATE',
                [signup.slot_group_id],
              )
              const capRes = await client.query(
                `
                SELECT sg.max_participants,
                  ${scheduleSignupCountSql('sg.id')} + pending_registration_holds(sg.id) AS signup_count
                FROM scheduling_slot_group sg
                WHERE sg.id = $1
                `,
                [signup.slot_group_id],
              )
              if (capRes.rows.length === 0) {
                await client.query('ROLLBACK')
                return res.status(400).json({ success: false, message: 'Time slot no longer exists' })
              }
              const { max_participants, signup_count } = capRes.rows[0]
              if (datedAction && Number(signup_count) >= Number(max_participants)) throw new Error('This class is full. Increase capacity or keep the student waitlisted.')
              targetStatus = Number(signup_count) < Number(max_participants) ? 'confirmed' : 'waitlisted'
            }

            if (signup.pause_effective_date) {
              await clearScheduledPause(client, req.params.id)
            }

            const result = await updateSignupLifecycleStatus(client, req.params.id, targetStatus)
            updatedRow = result.rows[0]

            if (
              (targetStatus === 'confirmed' || targetStatus === 'waitlisted') &&
              previousStatus === 'paused'
            ) {
              await client.query(
                `UPDATE scheduling_signup SET pause_effective_date = NULL, pause_mode = NULL WHERE id = $1`,
                [req.params.id],
              )
              const refresh = await client.query('SELECT * FROM scheduling_signup WHERE id = $1', [
                req.params.id,
              ])
              updatedRow = refresh.rows[0]
            }
          }

          if (effectiveDate) {
            if (targetStatus === 'waitlisted') await client.query('UPDATE scheduling_signup SET waitlisted_at=$2::date WHERE id=$1', [signup.id, effectiveDate])
            if (targetStatus === 'cancelled') await client.query('UPDATE scheduling_signup SET cancel_effective_date=$2::date, cancel_requested_at=now() WHERE id=$1', [signup.id, effectiveDate])
            if (targetStatus === 'confirmed' && previousStatus === 'waitlisted') {
              const hadTuition = (await client.query("SELECT 1 FROM billing_subscription WHERE source_type='scheduling_signup' AND source_id=$1 LIMIT 1", [String(signup.id)])).rows.length > 0
              if (!hadTuition) await client.query('UPDATE scheduling_signup SET enrollment_start_date=$2::date WHERE id=$1', [signup.id, effectiveDate])
            }
            updatedRow = (await client.query('SELECT * FROM scheduling_signup WHERE id=$1', [signup.id])).rows[0]
          }

          if (targetStatus === 'confirmed' && previousStatus !== 'confirmed') {
            await billConfirmedRegistration(client, updatedRow)
            if (previousStatus === 'paused' || previousStatus === 'waitlisted') {
              await setSubscriptionPausedForSource(client, {
                sourceType: 'scheduling_signup', sourceId: req.params.id, paused: false,
              })
            }
          }

          if (targetStatus === 'waitlisted' && previousStatus === 'confirmed') {
            await client.query('UPDATE scheduling_signup SET pause_effective_date=$2::date WHERE id=$1', [signup.id, effectiveDate ?? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date())])
            await persistEnrollmentPauseBilling(client, { signupId: signup.id, enteringPaused: true, leavingPaused: false })
          }

          // Freeing a confirmed spot (cancel/complete) can promote from the waitlist.
          if (
            previousStatus === 'confirmed' &&
            (targetStatus === 'cancelled' || targetStatus === 'completed') &&
            signup.slot_group_id
          ) {
            promotedRows =
              (await trySavepoint(
                client,
                async () => {
                  await client.query(
                    'SELECT id FROM scheduling_slot_group WHERE id = $1 FOR UPDATE',
                    [signup.slot_group_id],
                  )
                  return promoteFromWaitlist(client, signup.slot_group_id, 1)
                },
                { logPrefix: '[scheduling] status promote waitlist' },
              )) ?? []
          }

          // Keep recurring subscriptions in sync with signup status.
          const source = { sourceType: 'scheduling_signup', sourceId: req.params.id }
          if (targetStatus === 'cancelled' && previousStatus !== 'cancelled') {
            if (datedAction && previousStatus === 'confirmed') {
              await client.query('UPDATE scheduling_signup SET pause_effective_date=$2::date WHERE id=$1', [signup.id, effectiveDate])
              await persistEnrollmentPauseBilling(client, { signupId: signup.id, enteringPaused: true, leavingPaused: false, effectiveDate })
            }
            if (datedAction) await cancelSubscriptionsForSource(client, { ...source, endDate: effectiveDate })
            else await safeCancelSubscriptionsForSource(client, source)
            await safeRestorePassCreditsForSignup(client, {
              signupId: req.params.id,
              reason: 'Enrollment cancelled',
            })
          } else if (targetStatus === 'completed' && previousStatus !== 'completed') {
            await safeCancelSubscriptionsForSource(client, source)
          } else if (targetStatus === 'confirmed' || targetStatus === 'waitlisted') {
            if (previousStatus === 'cancelled' || previousStatus === 'completed') {
              if (targetStatus === 'confirmed') await reactivateSubscriptionForSource(client, source)
            }
          }

          if ((!scheduledPauseOnly && targetStatus === 'paused' && previousStatus !== 'paused') ||
              (targetStatus === 'confirmed' && ['paused', 'waitlisted'].includes(previousStatus))) {
            await persistEnrollmentPauseBilling(client, {
              signupId: Number(updatedRow.id), enteringPaused: targetStatus === 'paused', leavingPaused: ['paused', 'waitlisted'].includes(previousStatus), effectiveDate: effectiveDate ?? undefined,
            })
          }
          if (datedAction) {
            await client.query("UPDATE enrollment_action SET status='applied',applied_at=now(),last_error=NULL WHERE id=$1", [datedAction.id])
            const account = (await client.query(`SELECT a.id FROM family_billing_account a JOIN member m ON m.family_id=a.family_id WHERE m.id=$1 AND a.is_active=TRUE`, [signup.member_id])).rows[0]
            if (account) await recordBillingActivity(client, {
              eventKey: `enrollment-action:${datedAction.id}`, accountId: Number(account.id), memberId: Number(signup.member_id), signupId: Number(signup.id),
              actorUserId: datedAction.requested_by_user_id, actorType: datedAction.requested_by_user_id ? 'admin' : 'system',
              eventType: 'enrollment_status_changed', summary: `Enrollment ${targetStatus} effective ${effectiveDate}.`,
              beforeValue: { status: previousStatus }, afterValue: { status: targetStatus, effectiveDate }, details: { effectiveDate, actionId: Number(datedAction.id) },
            })
          }
          await client.query('COMMIT')
        } catch (txErr) {
          await client.query('ROLLBACK')
          throw txErr
        } finally {
          client.release()
        }

        if (!req.skipNotifications && promotedRows.length > 0) {
          await sendPromotionEmails(pool, promotedRows)
        }

        if (updatedRow) {
          const enteringPaused =
            !scheduledPauseOnly && targetStatus === 'paused' && previousStatus !== 'paused'
          const leavingPaused =
            (targetStatus === 'confirmed' || targetStatus === 'waitlisted') && previousStatus === 'paused'
          if (enteringPaused || leavingPaused || pauseBillingMode === 'prorated') {
            try {
              await handleEnrollmentPauseBilling(pool, {
                signupId: Number(updatedRow.id),
                enteringPaused: enteringPaused || pauseBillingMode === 'prorated',
                leavingPaused,
                pauseMode: pauseBillingMode ?? 'prorated',
                persisted: true,
              })
            } catch (pauseBillErr) {
              console.warn('[scheduling] pause billing follow-up:', pauseBillErr?.message ?? pauseBillErr)
            }
          } else if (
            (targetStatus === 'waitlisted' && previousStatus !== 'waitlisted') ||
            (targetStatus === 'confirmed' && previousStatus === 'waitlisted') ||
            (targetStatus === 'cancelled' && previousStatus !== 'cancelled') ||
            (targetStatus === 'completed' && previousStatus !== 'completed') ||
            ((targetStatus === 'confirmed' || targetStatus === 'waitlisted') &&
              (previousStatus === 'cancelled' || previousStatus === 'completed'))
          ) {
            try {
              const famRes = await pool.query(
                `SELECT m.family_id FROM scheduling_signup s JOIN member m ON m.id = s.member_id WHERE s.id = $1`,
                [updatedRow.id],
              )
              const familyId = famRes.rows[0]?.family_id
              if (familyId) {
                await syncFamilyEnrollmentDiscounts(pool, Number(familyId))
              }
            } catch (syncErr) {
              console.warn('[scheduling] discount resync:', syncErr?.message ?? syncErr)
            }
          }
        }

        if (!req.skipNotifications && updatedRow && targetStatus === 'confirmed' && previousStatus === 'cancelled') {
          try {
            const receipt = await notifyEnrollmentReceiptForSignup(pool, updatedRow.id, 'confirmed')
            if (receipt.sent) {
              await pool.query(
                'UPDATE scheduling_signup SET confirmation_email_sent_at = now() WHERE id = $1',
                [updatedRow.id],
              )
            }
          } catch (emailErr) {
            console.error('[scheduling] reconfirm email failed:', emailErr.message)
          }
        } else if (!req.skipNotifications && updatedRow && targetStatus === 'waitlisted' && previousStatus === 'cancelled') {
          try {
            const receipt = await notifyEnrollmentReceiptForSignup(pool, updatedRow.id, 'waitlisted')
            if (receipt.sent) {
              await pool.query(
                'UPDATE scheduling_signup SET confirmation_email_sent_at = now() WHERE id = $1',
                [updatedRow.id],
              )
            }
          } catch (emailErr) {
            console.error('[scheduling] reconfirm waitlist email failed:', emailErr.message)
          }
        }

        if (!req.skipNotifications && updatedRow?.form_id) {
          try {
            const schedMsg = await notifySignupStatusChange(pool, updatedRow, {
              previousStatus,
              targetStatus,
              adminUserId: req.platformAuth?.user?.id ? Number(req.platformAuth.user.id) : null,
            })
            if (schedMsg?.threadId) {
              const formRes = await pool.query(
                `SELECT facility_id FROM scheduling_form WHERE id = $1`,
                [updatedRow.form_id],
              )
              broadcastMessageEvent({
                type: 'message.created',
                facilityId: Number(formRes.rows[0]?.facility_id),
                threadId: schedMsg.threadId,
                data: { message_id: schedMsg.messageId },
              })
            }
          } catch (schedMsgErr) {
            console.warn('[scheduling] signup status message notify:', schedMsgErr?.message ?? schedMsgErr)
          }
        }

        const positions = updatedRow?.slot_group_id
          ? await computeSignupPositions(pool, updatedRow.slot_group_id, updatedRow.id)
          : {}
        res.json({ success: true, data: mapSignupRow(updatedRow, positions) })
      } catch (err) {
        console.error('[scheduling] updateSignupStatus:', err)
        res.status(err.statusCode ?? 400).json({
          success: false,
          message: err?.message || 'Failed to update signup',
        })
      }
    },

    async resendSignupEmail(req, res) {
      try {
        const emailType = req.body?.emailType
        if (!['confirmation', 'waiver'].includes(emailType)) {
          return res.status(400).json({
            success: false,
            message: 'emailType must be confirmation or waiver',
          })
        }

        const signupId = Number(req.params.id)
        const ctx = await loadSignupContext(pool, signupId)
        if (!ctx) {
          return res.status(404).json({ success: false, message: 'Signup not found' })
        }

        const signup = ctx.signup

        if (emailType === 'confirmation') {
          if (signup.status === 'cancelled') {
            return res.status(400).json({
              success: false,
              message: 'Cannot resend confirmation for a cancelled signup',
            })
          }

          const receipt = await notifyEnrollmentReceiptForSignup(
            pool,
            signupId,
            signup.status === 'waitlisted' ? 'waitlisted' : 'confirmed',
          )
          if (!receipt.sent) {
            return res.status(400).json({
              success: false,
              message: 'Could not send enrollment receipt — member contact email may be missing.',
            })
          }
          await pool.query(
            'UPDATE scheduling_signup SET confirmation_email_sent_at = now() WHERE id = $1',
            [signupId],
          )
        } else {
          if (!ctx.mandateWaiver) {
            return res.status(400).json({
              success: false,
              message: 'Waiver is not mandated for this form',
            })
          }
          if (!ctx.parentEmail) {
            return res.status(400).json({ success: false, message: 'Parent email is missing' })
          }
          const responses =
            signup.responses && Object.keys(signup.responses).length > 0
              ? signup.responses
              : signup.field_responses || {}
          await sendWaiverEmail({
            parentFirstName: ctx.parentFirstName,
            parentEmail: ctx.parentEmail,
            athleteFirstName: ctx.registrantFirstName,
            athleteLastName: String(responses.last_name || signup.last_name || ''),
            formTitle: ctx.formTitle,
          })
          await pool.query(
            'UPDATE scheduling_signup SET waiver_email_sent_at = now() WHERE id = $1',
            [signupId],
          )
        }

        const refreshed = await pool.query('SELECT * FROM scheduling_signup WHERE id = $1', [signupId])
        const positions = signup.slot_group_id
          ? await computeSignupPositions(pool, signup.slot_group_id, signupId)
          : {}
        res.json({ success: true, data: mapSignupRow(refreshed.rows[0], positions) })
      } catch (err) {
        console.error('[scheduling] resendSignupEmail:', err?.cause || err)
        res.status(503).json({
          success: false,
          message: err.message || 'Failed to resend email',
        })
      }
    },

    async updateSlotGroupMax(req, res) {
      try {
        const assessment = (await pool.query(`SELECT sf.id AS form_id,p.facility_id,p.is_trial_assessment
          FROM scheduling_slot_group sg JOIN scheduling_form sf ON sf.id=sg.form_id
          JOIN program p ON p.id=sf.program_id WHERE sg.id=$1`, [req.params.id])).rows[0]
        if (assessment?.is_trial_assessment) {
          if (req.body.scheduleMode) return res.status(400).json({ success: false, message: 'Edit each private evaluation time in the assessment schedule.' })
          const client = await pool.connect()
          try {
            await client.query('BEGIN')
            const current = (await client.query(`SELECT ts.*,CASE WHEN sg.inherits_offering_dates THEN offering.start_date ELSE COALESCE(sg.active_start,sf.start_date) END AS effective_start,
              CASE WHEN sg.inherits_offering_dates THEN offering.end_date ELSE COALESCE(sg.active_end,sf.end_date) END AS effective_end
              FROM scheduling_slot_group sg JOIN scheduling_form sf ON sf.id=sg.form_id
              JOIN scheduling_time_slot ts ON ts.slot_group_id=sg.id AND ts.is_active=TRUE
              LEFT JOIN scheduling_offering offering ON offering.id=sg.offering_id
              WHERE sg.id=$1 ORDER BY ts.id`, [req.params.id])).rows[0]
            if (!current) throw Object.assign(new Error('Assessment time not found.'), { statusCode: 404 })
            const result = await saveAssessmentTime(client, { facilityId: assessment.facility_id, formId: assessment.form_id,
              slotGroupId: req.params.id, body: { scheduleMode: current.schedule_mode, dayOfWeek: current.day_of_week,
                specificDate: formatDateOnly(current.specific_date), startTime: String(current.start_time).slice(0,5), endTime: String(current.end_time).slice(0,5),
                maxParticipants: req.body.maxParticipants, activeStart: formatDateOnly(current.effective_start), activeEnd: formatDateOnly(current.effective_end) } })
            await client.query('COMMIT')
            return res.json({ success: true, data: result })
          } catch (error) {
            await client.query('ROLLBACK')
            if (error.statusCode) return res.status(error.statusCode).json({ success: false, message: error.message })
            throw error
          } finally { client.release() }
        }
        if (req.body.scheduleMode) {
          const group = (await pool.query('SELECT form_id FROM scheduling_slot_group WHERE id=$1', [req.params.id])).rows[0]
          if (!group) return res.status(404).json({ success: false, message: 'Schedule not found' })
          return createSchedulingHandlers(pool).createSlotBatch({ ...req,
            params: { ...req.params, formId: group.form_id }, editSlotGroupId: req.params.id,
          }, res)
        }

        const maxParticipants = Number(req.body.maxParticipants)
        if (!maxParticipants || maxParticipants < 1) {
          return res.status(400).json({ success: false, message: 'Invalid max participants' })
        }

        const client = await pool.connect()
        let groupRow = null
        let promotedRows = []
        let demotedRows = []

        try {
          await client.query('BEGIN')

          const groupRes = await client.query(
            'SELECT * FROM scheduling_slot_group WHERE id = $1 FOR UPDATE',
            [req.params.id],
          )
          if (groupRes.rows.length === 0) {
            await client.query('ROLLBACK')
            return res.status(404).json({ success: false, message: 'Slot group not found' })
          }

          groupRow = groupRes.rows[0]
          const oldMax = Number(groupRow.max_participants)

          await client.query(
            'UPDATE scheduling_slot_group SET max_participants = $1, updated_at = now() WHERE id = $2',
            [maxParticipants, req.params.id],
          )
          await client.query(
            'UPDATE scheduling_time_slot SET max_participants = $1, updated_at = now() WHERE slot_group_id = $2',
            [maxParticipants, req.params.id],
          )

          const { promoted, demoted } = await rebalanceCapacity(
            client,
            Number(req.params.id),
            oldMax,
            maxParticipants,
          )
          promotedRows = promoted
          demotedRows = demoted

          await client.query('COMMIT')
        } catch (txErr) {
          await client.query('ROLLBACK')
          throw txErr
        } finally {
          client.release()
        }

        if (promotedRows.length > 0) {
          await sendPromotionEmails(pool, promotedRows)
        }
        if (demotedRows.length > 0) {
          await sendDemotionEmails(pool, demotedRows)
        }

        const formRes = await pool.query('SELECT * FROM scheduling_form WHERE id = $1', [groupRow.form_id])
        const occurrencesRes = await pool.query(
          'SELECT * FROM scheduling_time_slot WHERE slot_group_id = $1 ORDER BY id',
          [req.params.id],
        )
        const updatedGroup = await pool.query(`SELECT sg.*, ${scheduleCountsSql('sg.id')} FROM scheduling_slot_group sg WHERE sg.id = $1`, [
          req.params.id,
        ])

        res.json({
          success: true,
          data: mapSlotGroupRow(
            updatedGroup.rows[0],
            occurrencesRes.rows,
            updatedGroup.rows[0].signup_count,
            formRes.rows[0],
            updatedGroup.rows[0].waitlist_count,
          ),
        })
      } catch (err) {
        console.error('[scheduling] updateSlotGroupMax:', err)
        res.status(500).json({ success: false, message: 'Failed to update capacity' })
      }
    },

    async updateSignupMemberPassword(req, res) {
      try {
        const { error, value } = memberPasswordUpdateSchema.validate(req.body)
        if (error) {
          return res.status(400).json({ success: false, message: error.details[0].message })
        }
        const facilityId = requireAdminFacilityScope({ facilityId: req.canonicalAccess?.facilityId })
        const signupRes = await pool.query(
          `SELECT signup.member_id
             FROM scheduling_signup signup
             JOIN member ON member.id = signup.member_id
            WHERE signup.id = $1 AND member.facility_id = $2`,
          [req.params.id, facilityId],
        )
        if (signupRes.rows.length === 0) {
          return res.status(404).json({ success: false, message: 'Signup not found' })
        }
        const emailTemporaryPassword = value.mode === 'email_temp'
        const passwordToSet = emailTemporaryPassword ? generateTemporaryPassword() : value.password

        const client = await pool.connect()
        try {
          await client.query('BEGIN')
          const member = await updateMemberPassword(client, signupRes.rows[0].member_id, passwordToSet, {
            mustChangePassword: emailTemporaryPassword,
            allowStaffPasswordChange: false,
          })
          if (emailTemporaryPassword) {
            const registrantEmail = String(member.loginEmail || '').trim()
            if (!isValidEmail(registrantEmail)) {
              throw Object.assign(new Error('The linked login has no valid email address.'), { statusCode: 400 })
            }
            try {
              const delivery = await sendTemporaryEmail({
                registrantFirstName: member.first_name,
                registrantEmail,
                temporaryPassword: passwordToSet,
              })
              if (!delivery?.sent) throw new Error('Email delivery was not accepted')
            } catch (emailErr) {
              console.error('[scheduling] temp password email failed:', emailErr.message)
              throw Object.assign(new Error('Could not email a temporary password. The current password is still active.'), {
                statusCode: 503,
              })
            }
          }
          await client.query('COMMIT')
        } catch (txErr) {
          await client.query('ROLLBACK')
          throw txErr
        } finally {
          client.release()
        }

        res.json({
          success: true,
          message: emailTemporaryPassword ? 'Temporary password emailed' : 'Password updated',
        })
      } catch (err) {
        console.error('[scheduling] updateSignupMemberPassword:', err)
        res.status(err.statusCode || 500).json({ success: false, message: err.message || 'Failed to update password' })
      }
    },

    async listOrphanedSignups(req, res) {
      try {
        const formId = req.query.formId ? Number(req.query.formId) : null
        if (!formId) {
          return res.status(400).json({ success: false, message: 'formId required' })
        }
        const result = await pool.query(
          `
          SELECT s.*, f.title AS form_title
          FROM scheduling_signup s
          JOIN scheduling_form f ON f.id = s.form_id
          WHERE s.form_id = $1
            AND s.orphaned_at IS NOT NULL
            AND s.re_enrolled_at IS NULL
          ORDER BY s.orphaned_at DESC, s.id DESC
          `,
          [formId],
        )
        res.json({ success: true, data: result.rows.map(mapOrphanedSignupRow) })
      } catch (err) {
        console.error('[scheduling] listOrphanedSignups:', err)
        res.status(500).json({ success: false, message: 'Failed to load orphaned signups' })
      }
    },

    async deleteOrphanedSignup(req, res) {
      try {
        const result = await pool.query(
          `
          DELETE FROM scheduling_signup
          WHERE id = $1 AND orphaned_at IS NOT NULL AND re_enrolled_at IS NULL
          RETURNING id, member_id
          `,
          [req.params.id],
        )
        if (result.rows.length === 0) {
          return res.status(404).json({ success: false, message: 'Orphaned signup not found' })
        }
        res.json({ success: true, message: 'Removed from orphaned list' })
      } catch (err) {
        console.error('[scheduling] deleteOrphanedSignup:', err)
        res.status(500).json({ success: false, message: 'Failed to remove orphaned signup' })
      }
    },

    async reEnrollOrphanedSignup(req, res) {
      try {
        const targetFormId = Number(req.body.targetFormId)
        const slotGroupId = Number(req.body.slotGroupId)
        if (!targetFormId || !slotGroupId) {
          return res.status(400).json({ success: false, message: 'targetFormId and slotGroupId required' })
        }

        const client = await pool.connect()
        let newSignupId = null
        let signupStatus = null
        let positions = null
        let responses = null
        let detail = null
        let slotLabel = ''
        let mandateWaiver = false
        let memberId = null

        try {
          await client.query('BEGIN')

          const orphanRes = await client.query(
            `
            SELECT * FROM scheduling_signup
            WHERE id = $1
            FOR UPDATE
            `,
            [req.params.id],
          )
          if (orphanRes.rows.length === 0) {
            await client.query('ROLLBACK')
            return res.status(404).json({ success: false, message: 'Orphaned signup not found' })
          }
          const orphan = orphanRes.rows[0]
          if (orphan.re_enrolled_signup_id != null) {
            const existingRes = await client.query(
              'SELECT * FROM scheduling_signup WHERE id = $1',
              [orphan.re_enrolled_signup_id],
            )
            if (existingRes.rows.length > 0) {
              const existing = existingRes.rows[0]
              const existingPositions = await computeSignupPositions(
                client,
                existing.slot_group_id,
                existing.id,
              )
              await client.query('COMMIT')
              return res.json({
                success: true,
                message: 'Athlete is already re-enrolled.',
                data: mapSignupRow(existing, existingPositions),
              })
            }
          }
          if (orphan.orphaned_at == null || orphan.re_enrolled_at != null) {
            await client.query('ROLLBACK')
            return res.status(404).json({ success: false, message: 'Orphaned signup not found' })
          }
          responses =
            orphan.responses && Object.keys(orphan.responses).length > 0
              ? orphan.responses
              : orphan.field_responses || {}

          memberId = orphan.member_id != null ? Number(orphan.member_id) : null
          if (!memberId) {
            const email = String(responses.email || orphan.email || '').trim()
            if (email) {
              const existingMember = await findMemberByEmail(client, email)
              if (existingMember) memberId = Number(existingMember.id)
            }
          }
          if (!memberId) {
            await client.query('ROLLBACK')
            return res.status(400).json({
              success: false,
              message: 'No member account linked to this signup. Create a member account first.',
            })
          }

          const formRes = await client.query('SELECT * FROM scheduling_form WHERE id = $1', [targetFormId])
          if (formRes.rows.length === 0 || formRes.rows[0].deleted_at || !formRes.rows[0].is_active) {
            await client.query('ROLLBACK')
            return res.status(404).json({ success: false, message: 'Target scheduling form not available' })
          }
          const formRow = await hydrateFormClassMasterProgramsId(client, formRes.rows[0])

          detail = await loadFormDetail(client, targetFormId)
          if (!detail) {
            await client.query('ROLLBACK')
            return res.status(404).json({ success: false, message: 'Target scheduling form not available' })
          }

          const group = detail.slotGroups.find((g) => g.id === slotGroupId)
          if (!group) {
            await client.query('ROLLBACK')
            return res.status(400).json({ success: false, message: 'Invalid time slot group' })
          }
          mandateWaiver = detail.mandateWaiver

          const firstOccurrence = group.occurrences[0]
          if (!firstOccurrence) {
            await client.query('ROLLBACK')
            return res.status(400).json({ success: false, message: 'Time slot has no schedule entries' })
          }

          const signupResult = await insertSignupForMember(client, {
            formId: targetFormId,
            formRow,
            slotGroupId,
            memberId,
            responses,
            firstOccurrenceId: firstOccurrence.id,
            formTitle: detail.title,
            mandateWaiver,
            groupDisplayLabel: group.displayLabel,
            firstOccurrenceLabel: firstOccurrence.displayLabel,
          })

          await billConfirmedRegistration(client, {
            id: signupResult.signupId, status: signupResult.signupStatus,
            member_id: memberId, form_id: targetFormId, slot_group_id: slotGroupId,
            time_slot_id: firstOccurrence.id,
          })

          newSignupId = signupResult.signupId
          signupStatus = signupResult.signupStatus
          positions = signupResult.positions
          slotLabel = signupResult.slotLabel

          await client.query(
            `
            UPDATE scheduling_signup
            SET re_enrolled_at = NOW(), re_enrolled_signup_id = $1
            WHERE id = $2
            `,
            [newSignupId, orphan.id],
          )

          await client.query('COMMIT')
        } catch (txErr) {
          await client.query('ROLLBACK')
          if (txErr.code === 'MAX_SLOTS') {
            return res.status(400).json({ success: false, message: txErr.message })
          }
          if (txErr.code === 'SLOT_UNAVAILABLE') {
            return res.status(400).json({ success: false, message: txErr.message })
          }
          throw txErr
        } finally {
          client.release()
        }

        await sendSignupNotificationEmails(pool, {
          signupStatus,
          signupId: newSignupId,
          memberId,
          responses,
          formTitle: detail.title,
          slotLabel,
          pricing: positions.pricing,
          mandateWaiver,
        })

        const refreshed = await pool.query('SELECT * FROM scheduling_signup WHERE id = $1', [newSignupId])
        res.json({
          success: true,
          message: buildSignupPositionMessage({ status: signupStatus, ...positions }),
          data: mapSignupRow(refreshed.rows[0], positions),
        })
      } catch (err) {
        console.error('[scheduling] reEnrollOrphanedSignup:', err)
        res.status(500).json({ success: false, message: err.message || 'Failed to re-enroll signup' })
      }
    },
  }
}

/** Programmatic signup batch (Stripe webhook enrollment commit). */
export async function executeSignupBatch(pool, body, billingCheckout = null, enrollmentSettlement = null) {
  const handlers = createSchedulingHandlers(pool)
  return new Promise((resolve, reject) => {
    let statusCode = 200
    const res = {
      status(code) {
        statusCode = code
        return this
      },
      json(data) {
        if (statusCode >= 400) {
          const err = new Error(data?.message || 'Signup batch failed')
          err.statusCode = statusCode
          err.payload = data
          reject(err)
        } else {
          resolve(data)
        }
      },
    }
    handlers.createSignupBatch({ body, billingCheckout, enrollmentSettlement }, res).catch(reject)
  })
}
