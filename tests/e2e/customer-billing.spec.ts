import { expect, test, type Page } from '@playwright/test'

interface CapturedRequests {
  searchQueries: string[]
  priceChanges: Array<Record<string, unknown>>
  customCharges: Array<Record<string, unknown>>
  customChargeKeys: string[]
  refunds: Array<Record<string, unknown>>
  refundKeys: string[]
  retryCount: number
  newEnrollments?: Array<Record<string, unknown>>
  externalPayments?: Array<Record<string, unknown>>
  externalPaymentKeys?: string[]
  balanceCollections?: Array<Record<string, unknown>>
  balanceCollectionKeys?: string[]
  passAdjustments?: Array<Record<string, unknown>>
  passAdjustmentKeys?: string[]
  classSwaps?: Array<Record<string, unknown>>
  classSwapKeys?: string[]
  overviewLoads?: number
  transactionLoads?: number
  collectionDayChanges?: Array<Record<string, unknown>>
}

const failedAdjustment = {
  id: 902,
  signupId: 502,
  kind: 'fixed_final_price',
  finalPriceCents: 9500,
  promoCode: null,
  effectiveFromMonth: '2026-09-01',
  effectiveThroughMonth: '2026-11-01',
  reason: 'Approved temporary rate',
  status: 'sync_failed',
  stripeSyncError: 'Test schedule synchronization failure',
  createdAt: '2026-08-20T14:00:00.000Z',
}

const overview = {
  account: {
    id: 7,
    familyId: 42,
    familyName: 'Rivera Household',
    payerMemberId: 10,
    billingEmail: 'alex.rivera@example.com',
    billingPhone: '(555) 010-2040',
    billingStreet: '12 Main Street',
    billingCity: 'New York',
    billingState: 'NY',
    billingZip: '10001',
    stripeCustomerId: 'cus_test_rivera',
    collectionDay: 1,
    accountStatus: 'active',
    isActive: true,
  },
  selectedMemberId: 11,
  members: [
    { id: 10, firstName: 'Alex', lastName: 'Rivera', name: 'Alex Rivera', email: 'alex.rivera@example.com', phone: '(555) 010-2040', isActive: true },
    { id: 11, firstName: 'Jordan', lastName: 'Rivera', name: 'Jordan Rivera', email: 'jordan@example.com', phone: '5550102040', isActive: true },
  ],
  summary: {
    chargesCents: 44500,
    paymentsCents: 35000,
    refundsCents: 5000,
    balanceCents: 14500,
    outstandingBalanceCents: 14500,
    collectibleBalanceCents: 14500,
    monthlyRecurringCents: 20500,
    monthlyRecurringDiscountCents: 3500,
    monthlyRecurringPeriod: '2026-09',
    futureCreditsCents: 0,
    paidThisMonthCents: 20500,
    monthlyTotals: { grossCents: 24000, discountCents: 3500, netCents: 20500 },
    nextBillDate: '2026-09-01',
    latestPayment: { id: 200, amountCents: 16500, paidAt: '2026-08-01T13:00:00.000Z', method: 'Visa •••• 4242' },
    stripeSync: { status: 'attention', message: 'One enrollment price schedule needs review.' },
  },
  paymentMethod: {
    available: true,
    stripeEnabled: true,
    paymentMethod: { id: 'pm_card_visa', brand: 'visa', last4: '4242', expMonth: 12, expYear: 2029 },
  },
  alerts: [{
    id: 301,
    type: 'price_schedule_drift',
    severity: 'warning',
    message: 'Wednesday Tumbling price schedule needs synchronization.',
    stripeObjectId: 'sub_test_502',
    createdAt: '2026-08-20T14:01:00.000Z',
  }],
  enrollments: [
    {
      id: 501,
      source: 'scheduling',
      memberId: 11,
      memberName: 'Jordan Rivera',
      sport_name: 'Gymnastics',
      program_name: 'Artistic Foundations',
      class_name: 'Monday Foundations',
      offering_dates: 'Aug 3, 2026 – Dec 18, 2026',
      enrollment_start_date: '2026-08-03',
      created_at: '2026-08-03T12:00:00.000Z',
      schedule: 'Mondays · 4:00 PM–5:00 PM',
      status: 'active',
      billing_status: 'active',
      billingType: 'recurring',
      classCostCents: 12000,
      automaticDiscountCents: 1500,
      automaticDiscountComponents: [{ name: 'Sibling discount', amountCents: 1500, source: 'automatic' }],
      automaticAdjustedCostCents: 10500,
      manualAdjustmentCents: 0,
      adjustedCostCents: 10500,
      activePriceAdjustment: null,
      priceAdjustments: [],
      nextBillDate: '2026-09-01',
      priceSyncStatus: 'not_required',
      priceSyncError: null,
      stripeSubscriptionScheduleId: null,
    },
    {
      id: 502,
      source: 'scheduling',
      memberId: 11,
      memberName: 'Jordan Rivera',
      sport_name: 'Tumbling',
      program_name: 'Tumbling Development',
      class_name: 'Wednesday Tumbling',
      offering_dates: 'Aug 5, 2026 – May 28, 2027',
      enrollment_start_date: '2026-08-05',
      created_at: '2026-08-05T12:00:00.000Z',
      schedule: 'Wednesdays · 5:15 PM–6:15 PM',
      status: 'active',
      billing_status: 'active',
      billingType: 'recurring',
      classCostCents: 12000,
      automaticDiscountCents: 2000,
      automaticDiscountComponents: [{ name: 'Multi-class discount', amountCents: 2000, source: 'automatic' }],
      automaticAdjustedCostCents: 10000,
      manualAdjustmentCents: 0,
      adjustedCostCents: 10000,
      activePriceAdjustment: null,
      priceAdjustments: [failedAdjustment],
      nextBillDate: '2026-09-01',
      priceSyncStatus: 'failed',
      priceSyncError: 'Test schedule synchronization failure',
      stripeSubscriptionScheduleId: null,
    },
    {
      id: 503,
      source: 'drop_in',
      memberId: 11,
      memberName: 'Jordan Rivera',
      sport_name: 'Gymnastics',
      program_name: 'Open Gym',
      class_name: 'Saturday Open Gym',
      offering_dates: 'Aug 29, 2026',
      enrollment_start_date: '2026-08-29',
      created_at: '2026-08-29T12:00:00.000Z',
      schedule: 'Saturday · 11:00 AM–12:00 PM',
      status: 'drop_in',
      billing_status: 'one_time',
      billingType: 'one_time',
      classCostCents: 2500,
      automaticDiscountCents: 0,
      automaticDiscountComponents: [],
      automaticAdjustedCostCents: 2500,
      manualAdjustmentCents: 0,
      adjustedCostCents: 2500,
      activePriceAdjustment: null,
      priceAdjustments: [],
      nextBillDate: null,
      priceSyncStatus: 'not_required',
      priceSyncError: null,
      stripeSubscriptionScheduleId: null,
    },
  ],
  waitlists: [{
    id: 601,
    source: 'waitlist',
    memberId: 11,
    memberName: 'Jordan Rivera',
    sport_name: 'Gymnastics',
    program_name: 'Artistic Foundations',
    class_name: 'Saturday Advanced',
    offering_dates: 'Sep 5, 2026 – Dec 19, 2026',
    enrollment_start_date: '2026-08-15',
    created_at: '2026-08-15T12:00:00.000Z',
    schedule: 'Saturdays · 10:00 AM–11:30 AM',
    status: 'waitlist',
    billing_status: null,
    classCostCents: 0,
    automaticDiscountCents: 0,
    automaticDiscountComponents: [],
    automaticAdjustedCostCents: 0,
    manualAdjustmentCents: 0,
    adjustedCostCents: 0,
    activePriceAdjustment: null,
    priceAdjustments: [],
    nextBillDate: null,
    priceSyncStatus: 'not_required',
    priceSyncError: null,
    stripeSubscriptionScheduleId: null,
  }],
  annualMemberships: [],
  monthlyInvoices: [],
  bundlePasses: [{
    id: 55,
    memberId: 11,
    memberName: 'Jordan Rivera',
    programsId: 91,
    packageId: 'gymnastics-10',
    packageLabel: '10-class gymnastics bundle',
    classCountPurchased: 10,
    classesRemaining: 4,
    priceCents: 18000,
    status: 'active',
    expiresAt: '2026-12-31',
    purchasedAt: '2026-07-01T14:00:00.000Z',
  }],
  bundleUsage: [{
    id: 70,
    memberPassId: 55,
    signupId: 501,
    memberId: 11,
    memberName: 'Jordan Rivera',
    programsId: 91,
    entryType: 'redemption',
    classesUsed: 1,
    creditDelta: -1,
    classesRemainingAfter: 4,
    reason: 'Monday Foundations attendance',
    packageLabel: '10-class gymnastics bundle',
    createdAt: '2026-08-24T16:00:00.000Z',
  }],
  subscriptions: [
    {
      id: 71,
      memberId: 11,
      memberName: 'Jordan Rivera',
      signupId: 501,
      description: 'Monday Foundations',
      status: 'active',
      monthlyAmountCents: 12000,
      automaticDiscountCents: 1500,
      automaticDiscountComponents: [{ name: 'Sibling discount', amountCents: 1500, source: 'automatic' }],
      manualAdjustmentCents: 0,
      discountAmountCents: 1500,
      netMonthlyCents: 10500,
      nextBillDate: '2026-09-01',
      startDate: '2026-08-03',
      endDate: null,
      stripeSubscriptionId: 'sub_test_501',
      stripeSubscriptionScheduleId: null,
      priceSyncStatus: 'synced',
      priceSyncError: null,
      activePriceAdjustment: null,
      scheduledPriceAdjustments: [],
    },
    {
      id: 72,
      memberId: 11,
      memberName: 'Jordan Rivera',
      signupId: 502,
      description: 'Wednesday Tumbling',
      status: 'active',
      monthlyAmountCents: 12000,
      automaticDiscountCents: 2000,
      automaticDiscountComponents: [{ name: 'Multi-class discount', amountCents: 2000, source: 'automatic' }],
      manualAdjustmentCents: 0,
      discountAmountCents: 2000,
      netMonthlyCents: 10000,
      nextBillDate: '2026-09-01',
      startDate: '2026-08-05',
      endDate: null,
      stripeSubscriptionId: 'sub_test_502',
      stripeSubscriptionScheduleId: null,
      priceSyncStatus: 'failed',
      priceSyncError: 'Test schedule synchronization failure',
      activePriceAdjustment: null,
      scheduledPriceAdjustments: [failedAdjustment],
    },
  ],
  adjustments: [failedAdjustment],
}

const transactions = [
  {
    entryKind: 'charge', entryType: 'recurring', refId: 100, memberId: 11,
    memberName: 'Jordan Rivera', description: 'August tuition · Monday Foundations',
    amountCents: 12000, occurredAt: '2026-08-01T12:00:00.000Z', status: 'paid',
    runningBalanceCents: 12000,
    details: { servicePeriodStart: '2026-08-01', servicePeriodEnd: '2026-08-31', enrollmentId: 501, stripeInvoiceId: 'in_test_100' },
  },
  {
    entryKind: 'payment', entryType: 'payment', refId: 200, memberId: null,
    memberName: null, description: 'Visa •••• 4242', amountCents: -16500,
    occurredAt: '2026-08-01T13:00:00.000Z', status: 'settled', runningBalanceCents: -4500,
    details: { stripePaymentIntentId: 'pi_test_200', stripeCheckoutSessionId: 'cs_test_200', receiptSentAt: '2026-08-01T13:02:00.000Z' },
  },
]

const activities = [{
  id: 800,
  eventType: 'enrollment_price_sync_failed',
  summary: 'Wednesday Tumbling price change could not be synchronized to Stripe.',
  memberId: 11,
  signupId: 502,
  relatedChargeId: null,
  relatedPaymentId: null,
  relatedRefundId: null,
  beforeValue: null,
  afterValue: failedAdjustment,
  details: { reason: 'Test schedule synchronization failure' },
  stripeObjectId: 'sub_test_502',
  actorUserId: 1,
  actorName: 'Billing Admin',
  actorType: 'admin',
  occurredAt: '2026-08-20T14:01:00.000Z',
}]

async function openCustomerBilling(page: Page, captured: CapturedRequests, outstandingCents = overview.summary.outstandingBalanceCents) {
  await page.addInitScript(() => {
    localStorage.setItem('vortex_admin', 'true')
    localStorage.setItem('adminToken', 'e2e-admin-token')
    localStorage.setItem('vortex-admin-info', JSON.stringify({ id: 1, name: 'Billing Admin', email: 'billing@example.com', isMaster: true }))
    localStorage.setItem('vortex_admin_portal', 'new-admin')
  })

  await page.context().route('**/api/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const json = (data: unknown, status = 200) => route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data }),
    })

    if (url.pathname === '/api/admin/access/me') {
      await json({
        isMasterAdmin: true,
        permissions: ['billing.view', 'billing.manage', 'family_billing.manage', 'billing.statements.manage'],
        roles: ['MASTER_ADMIN'],
        user: { id: 1 },
      })
      return
    }
    if (url.pathname === '/api/admin/notifications') {
      await json({ notifications: [], unreadCount: 0 })
      return
    }
    if (url.pathname === '/api/admin/scheduling/forms') {
      await json([{
        id: 900,
        title: 'Saturday Tumbling',
        description: 'Development tumbling for intermediate athletes.',
        startDate: '2026-09-05',
        endDate: '2026-12-19',
        signupFields: [],
        mandateWaiver: false,
        isActive: true,
        programDisplayName: 'Tumbling',
        classDisplayName: 'Saturday Tumbling',
      }])
      return
    }
    if (url.pathname === '/api/admin/scheduling/forms/900') {
      await json({
        id: 900,
        title: 'Saturday Tumbling',
        description: 'Development tumbling for intermediate athletes.',
        startDate: '2026-09-05',
        endDate: '2026-12-19',
        signupFields: [],
        mandateWaiver: false,
        isActive: true,
        programDisplayName: 'Tumbling',
        classDisplayName: 'Saturday Tumbling',
        slotGroups: [{
          id: 901,
          formId: 900,
          scheduleMode: 'day',
          maxParticipants: 12,
          signupCount: 3,
          spotsRemaining: 9,
          isFull: false,
          activeStart: '2026-09-05',
          activeEnd: '2026-12-19',
          datesTbd: false,
          isActive: true,
          occurrences: [{
            id: 902,
            slotGroupId: 901,
            formId: 900,
            scheduleMode: 'day',
            weekLetter: null,
            dayOfWeek: 6,
            dayName: 'Saturday',
            specificDate: null,
            startTime: '10:00 AM',
            endTime: '11:00 AM',
            maxParticipants: 12,
            signupCount: 3,
            spotsRemaining: 9,
            isFull: false,
            activeStart: '2026-09-05',
            activeEnd: '2026-12-19',
            datesTbd: false,
            isActive: true,
          }],
        }],
        timeSlots: [],
        schedulePreview: { weekLetter: '', days: [], specificDates: [] },
      })
      return
    }
    if (url.pathname === '/api/admin/scheduling/signups' && request.method() === 'POST') {
      captured.newEnrollments?.push(request.postDataJSON() as Record<string, unknown>)
      await json({ id: 903, status: 'confirmed' }, 201)
      return
    }
    if (url.pathname === '/api/admin/account-directory') {
      await json({
        rows: [{
          id: 11, firstName: 'Jordan', lastName: 'Rivera',
          email: 'jordan@example.com', phone: '(555) 010-2041',
          dateOfBirth: '2014-08-18', age: 12, ageGroup: 'youth',
          family: { id: 42, name: 'Rivera Household' },
          recordStatus: 'active',
          portalAccess: { status: 'active', userId: 11 },
          staffAccess: { roles: [], labels: [], status: 'none' },
          household: { isPayer: false, isGuardian: false, isDependent: true, badges: ['dependent'] },
          participation: { current: 2, upcoming: 0, paused: 0, waitlisted: 0, former: 0, total: 2, states: ['current'] },
          waiver: { status: 'current', requiredCount: 1, acceptedCount: 1, lastAcceptedAt: '2026-08-18T15:25:00.000Z' },
          dataQuality: [],
        }],
        total: 1, page: 1, pageSize: 50, totalPages: 1,
      })
      return
    }
    if (url.pathname === '/api/admin/members/11') {
      await json({
        id: 11,
        firstName: 'Jordan',
        lastName: 'Rivera',
        email: 'jordan@example.com',
        phone: '(555) 010-2041',
        username: 'jrivera',
        dateOfBirth: '2014-08-18',
        age: 12,
        familyId: 42,
        familyName: 'Rivera Household',
        familyUsername: 'rivera-family',
        billingStreet: '12 Main Street',
        billingCity: 'Bowie',
        billingState: 'MD',
        billingZip: '20715',
        status: 'enrolled',
        isActive: true,
        roles: [{ id: 'member-athlete', role: 'MEMBER_ATHLETE' }],
        children: [{ id: 12, firstName: 'Taylor', lastName: 'Rivera', email: 'taylor@example.com' }],
        hasCompletedWaivers: true,
        waiverCompletionDate: '2026-08-18T15:25:00.000Z',
      })
      return
    }
    if (url.pathname === '/api/admin/families/42') {
      await json({
        familyUsername: 'rivera-family',
        members: [
          { id: 10, firstName: 'Alex', lastName: 'Rivera', email: 'alex.rivera@example.com', isFamilyPayer: true, isActive: true },
          { id: 11, firstName: 'Jordan', lastName: 'Rivera', email: 'jordan@example.com', isActive: true },
        ],
      })
      return
    }
    if (url.pathname === '/api/admin/billing/cancellation-requests') {
      await json([])
      return
    }
    if (url.pathname === '/api/admin/customer-billing/search') {
      captured.searchQueries.push(url.searchParams.get('q') ?? '')
      await json([{ familyId: 42, familyName: 'Rivera Household', billingAccountId: 7, memberId: 11, name: 'Jordan Rivera', email: 'jordan@example.com', phone: '(555) 010-2040', isActive: true }])
      return
    }
    if (url.pathname === '/api/admin/customer-billing/families/42/overview') {
      captured.overviewLoads = (captured.overviewLoads ?? 0) + 1
      const recordedPaymentCents = (captured.externalPayments ?? [])
        .reduce((total, payment) => total + Number(payment.amountCents ?? 0), 0)
        + (captured.balanceCollections ?? [])
          .reduce((total, payment) => total + Number(payment.amountCents ?? 0), 0)
      let classesRemaining = overview.bundlePasses[0].classesRemaining
      const adjustmentUsage = (captured.passAdjustments ?? []).map((adjustment, index) => {
        const delta = Number(adjustment.delta ?? 0)
        classesRemaining += delta
        return {
          id: 900 + index,
          memberPassId: 55,
          signupId: null,
          memberId: 11,
          memberName: 'Jordan Rivera',
          programsId: 91,
          entryType: 'adjust',
          classesUsed: Math.abs(delta),
          creditDelta: delta,
          classesRemainingAfter: classesRemaining,
          reason: String(adjustment.reason ?? ''),
          packageLabel: '10-class gymnastics bundle',
          createdAt: '2026-08-31T14:00:00.000Z',
        }
      })
      await json({
        ...overview,
        account: { ...overview.account, collectionDay: captured.collectionDayChanges?.at(-1)?.collectionDay ?? overview.account.collectionDay },
        revision: `test-${captured.overviewLoads}`,
        summary: {
          ...overview.summary,
          paymentsCents: overview.summary.paymentsCents + recordedPaymentCents,
          balanceCents: overview.summary.balanceCents - recordedPaymentCents,
          outstandingBalanceCents: Math.max(0, outstandingCents - recordedPaymentCents),
          collectibleBalanceCents: overview.summary.collectibleBalanceCents - recordedPaymentCents,
        },
        bundlePasses: overview.bundlePasses.map((pass) => ({ ...pass, classesRemaining })),
        bundleUsage: [...adjustmentUsage.reverse(), ...overview.bundleUsage],
      })
      return
    }
    if (url.pathname === '/api/admin/customer-billing/families/42/collection-day' && request.method() === 'PATCH') {
      const input = request.postDataJSON()
      const changes = captured.collectionDayChanges ??= []
      changes.push(input)
      await json(input)
      return
    }
    if (url.pathname === '/api/admin/customer-billing/families/42/migration-status') {
      await json({
        accountId: 7,
        migrationId: 88,
        state: 'shadow_verified',
        parityStatus: 'matched',
        parity: { balances: true, enrollments: true },
        targetMonth: '2026-09',
        attempts: 1,
        lastError: null,
        updatedAt: '2026-08-30T12:00:00.000Z',
        run: {
          id: 9,
          key: 'pilot-2026-09',
          mode: 'pilot',
          status: 'active',
          codeVersion: 'test',
        },
        exceptions: [],
      })
      return
    }
    if (url.pathname === '/api/admin/customer-billing/enrollments/501/class-swap/preview') {
      await json({
        sourceClassName: 'Monday Foundations',
        replacementClassName: 'Saturday Tumbling',
        replacementSchedule: 'Saturday · 10:00 AM–11:00 AM',
        effectiveDate: '2026-09-01',
        sourceMonthlyCents: 10500,
        replacementMonthlyCents: 13500,
        sourceRemainingClasses: 3,
        sourceFirstPeriodCents: 2625,
        unusedSourceCreditCents: 7875,
        replacementFirstMonthCents: 10125,
        replacementRemainingClasses: 3,
        settlementKind: 'one_time_charge',
        settlementAmountCents: 2250,
        ledgerDeltaCents: 2250,
        resultingBalanceCents: 16750,
        notificationEmail: {
          subject: 'Permanent class change for Avery Rivera',
          body: 'Dear family,\n\nAvery Rivera’s schedule will change permanently beginning Tuesday, September 1, 2026.\n\nPrevious class: Monday Foundations — Monday, 4:00 PM–5:00 PM\nNew class: Saturday Tumbling — Saturday, 10:00 AM–11:00 AM\n\nPlease reply with any questions. We look forward to seeing Avery in class!\n\nThe Vortex Athletics Team',
          recipientCount: 2, missingContactCount: 0,
        },
      })
      return
    }
    if (url.pathname === '/api/admin/customer-billing/enrollments/501/class-swap') {
      const swap = request.postDataJSON() as Record<string, unknown>
      captured.classSwaps?.push(swap)
      captured.classSwapKeys?.push(request.headers()['idempotency-key'] ?? '')
      await json({
        sourceSignupId: 501,
        replacementSignupId: 904,
        settlementKind: 'one_time_charge',
        settlementAmountCents: 2250,
        ledgerDeltaCents: 2250,
        notifications: { sent: 0, pending: 2, failed: 0, recipientCount: 2, missingContactCount: 0 },
      }, 201)
      return
    }
    if (url.pathname === '/api/admin/customer-billing/families/42/transactions') {
      captured.transactionLoads = (captured.transactionLoads ?? 0) + 1
      const recordedPayments = (captured.externalPayments ?? []).map((payment, index) => ({
        entryKind: 'payment',
        entryType: 'payment',
        refId: 700 + index,
        memberId: null,
        memberName: null,
        description: `${String(payment.method ?? 'external').replaceAll('_', ' ')} payment${payment.externalReference ? ` · ${String(payment.externalReference)}` : ''}`,
        amountCents: -Number(payment.amountCents ?? 0),
        occurredAt: String(payment.paidAt ?? '2026-08-31T14:00:00.000Z'),
        status: 'recorded',
        runningBalanceCents: overview.summary.balanceCents - Number(payment.amountCents ?? 0),
        details: { externalReference: payment.externalReference ?? null },
      }))
      await json({ rows: [...recordedPayments, ...transactions], nextCursor: null })
      return
    }
    if (url.pathname === '/api/admin/customer-billing/families/42/activity') {
      await json({ rows: activities, nextCursor: null })
      return
    }
    if (url.pathname === '/api/admin/families/42/statements' && request.method() === 'GET') {
      await json([{ id: 300, statementDate: '2026-08-01', dueDate: '2026-08-10', totalCents: 20500, status: 'issued', lines: [{ id: 1, description: 'August tuition', amount_cents: 20500 }] }])
      return
    }
    if (url.pathname.endsWith('/price-adjustments/preview')) {
      const body = request.postDataJSON() as Record<string, unknown>
      await json({
        signupId: 501,
        billingSubscriptionId: 71,
        memberName: 'Jordan Rivera',
        className: 'Monday Foundations',
        kind: body.kind,
        finalPriceCents: body.finalPriceCents,
        promoCode: null,
        effectiveFromMonth: body.effectiveFromMonth,
        effectiveThroughMonth: null,
        reason: body.reason,
        standardPriceCents: 12000,
        aboveList: false,
        months: [{
          periodKey: '2026-08',
          standardPriceCents: 12000,
          automaticDiscountCents: 1500,
          automaticNetCents: 10500,
          discountComponents: [{ name: 'Sibling discount', amountCents: 1500, source: 'automatic' }],
          manualAdjustmentCents: 1500,
          adjustedCostCents: 9000,
          householdNetCents: 19000,
          postedAmountCents: 10500,
          retroactive: true,
          retroactiveDifferenceCents: -1500,
        }],
        retroactiveDifferenceCents: -1500,
        currentBalanceCents: 14500,
        resultingBalanceCents: 13000,
        stripePlan: { mode: 'subscription_schedule', prorationBehavior: 'none', revertsAfter: null },
      })
      return
    }
    if (/\/price-adjustments$/.test(url.pathname)) {
      captured.priceChanges.push(request.postDataJSON() as Record<string, unknown>)
      await json({ adjustment: { id: 903, status: 'active' }, retroactiveEntries: [{ id: 401 }] }, 201)
      return
    }
    if (url.pathname.endsWith('/retry-sync')) {
      captured.retryCount += 1
      await json({ adjustment: { ...failedAdjustment, status: 'active', stripeSyncError: null } })
      return
    }
    if (url.pathname === '/api/admin/customer-billing/families/42/custom-charges') {
      captured.customCharges.push(request.postDataJSON() as Record<string, unknown>)
      captured.customChargeKeys.push(request.headers()['idempotency-key'] ?? '')
      await json({ charge: { id: 400 }, collection: { payment: { id: 401 } }, replayed: false }, 201)
      return
    }
    if (url.pathname === '/api/admin/customer-billing/families/42/payments' && request.method() === 'POST') {
      captured.externalPayments?.push(request.postDataJSON() as Record<string, unknown>)
      captured.externalPaymentKeys?.push(request.headers()['idempotency-key'] ?? '')
      await json({ payment: { id: 701 }, replayed: false }, 201)
      return
    }
    if (url.pathname === '/api/admin/customer-billing/families/42/process-outstanding-balance' && request.method() === 'POST') {
      const collection = request.postDataJSON() as Record<string, unknown>
      captured.balanceCollections?.push(collection)
      captured.balanceCollectionKeys?.push(request.headers()['idempotency-key'] ?? '')
      const amountCents = Number(collection.amountCents ?? 0)
      await json({
        payment: { id: 702, amountCents },
        amountCents,
        remainingBalanceCents: overview.summary.balanceCents - amountCents,
      })
      return
    }
    if (url.pathname === '/api/admin/entitlements/multi-class-passes/55/adjustments' && request.method() === 'POST') {
      const adjustment = request.postDataJSON() as Record<string, unknown>
      captured.passAdjustments?.push(adjustment)
      captured.passAdjustmentKeys?.push(request.headers()['idempotency-key'] ?? '')
      const totalDelta = (captured.passAdjustments ?? []).reduce((total, row) => total + Number(row.delta ?? 0), 0)
      await json({ passId: 55, classesRemaining: overview.bundlePasses[0].classesRemaining + totalDelta, appliedDelta: Number(adjustment.delta), replayed: false }, 201)
      return
    }
    if (url.pathname.endsWith('/payments/200/refund-charges')) {
      await json({ charges: [{ id: 100, description: 'August tuition · Monday Foundations', servicePeriodStart: '2026-08-01', refundableAmountCents: 12000 }] })
      return
    }
    if (url.pathname.endsWith('/refunds/preview')) {
      await json({ remainingRefundableCents: 16500, amountCents: 12000, currentBalanceCents: 14500, resultingBalanceCents: 26500, ledgerTreatment: 'return_payment', relatedCharge: { id: 100, description: 'August tuition · Monday Foundations', amountCents: 12000 } })
      return
    }
    if (url.pathname.endsWith('/refunds')) {
      captured.refunds.push(request.postDataJSON() as Record<string, unknown>)
      captured.refundKeys.push(request.headers()['idempotency-key'] ?? '')
      await json({ refund: { id: 500, external_status: 'succeeded' }, replayed: false }, 201)
      return
    }
    await json([])
  })

  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('navigation', { name: 'Admin sections', exact: true }).getByRole('button', { name: 'Billing', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Account Billing & Enrollments', exact: true })).toBeVisible({ timeout: 30_000 })
}

async function findRiveraAccount(page: Page) {
  await page.getByLabel('Find a customer or family').fill('555-010-2040')
  await page.getByRole('button', { name: /Jordan Rivera.*Rivera Household/i }).click()
  await expect(page.getByRole('heading', { name: 'Rivera Household' })).toBeVisible()
}

test.describe('Account Billing & Enrollments administration', () => {
  test('edits a household billing day and restores the default after refresh', async ({ page }) => {
    const captured: CapturedRequests = {
      searchQueries: [], priceChanges: [], customCharges: [], customChargeKeys: [], refunds: [], refundKeys: [], retryCount: 0,
    }
    await openCustomerBilling(page, captured)
    await findRiveraAccount(page)
    await expect(page.getByText('Day 1 of each month', { exact: true })).toBeVisible()

    for (const day of [17, 1]) {
      await page.getByRole('button', { name: 'Edit billing day' }).click()
      await page.getByRole('combobox', { name: 'Collection day', exact: true }).selectOption(String(day))
      await page.getByRole('button', { name: 'Save billing day' }).click()
      await expect(page.getByText(`Day ${day} of each month`, { exact: true })).toBeVisible()
      await expect(page.getByText('Monthly billing day updated.', { exact: true })).toBeVisible()
    }
    expect(captured.collectionDayChanges).toEqual([{ collectionDay: 17 }, { collectionDay: 1 }])
  })

  test('moves a current enrollment after previewing the prorated ledger impact once', async ({ page }) => {
    const captured: CapturedRequests = {
      searchQueries: [], priceChanges: [], customCharges: [], customChargeKeys: [], refunds: [], refundKeys: [], retryCount: 0,
      classSwaps: [], classSwapKeys: [],
    }
    await openCustomerBilling(page, captured)
    await findRiveraAccount(page)

    const mondayEnrollment = page.getByRole('row', { name: /Monday Foundations/ })
    await mondayEnrollment.getByRole('button', { name: 'Modify' }).click()
    await page.getByRole('button', { name: 'Choose replacement class' }).click()

    const dialog = page.getByRole('dialog', { name: 'Move to another class' })
    await expect(dialog).toBeVisible()
    await dialog.getByLabel('Move effective date').fill('2026-09-01')
    await dialog.getByLabel('Class move reason').fill('Schedule change requested by family')
    await dialog.getByRole('button', { name: /Saturday Tumbling/ }).click()
    await dialog.getByRole('button', { name: /Saturday.*10:00 AM/ }).click()
    await dialog.getByRole('button', { name: 'Review class move' }).click()

    await expect(dialog.getByText('Billing impact')).toBeVisible()
    await expect(dialog.getByText('Original class through move date').locator('..').getByText('$26.25', { exact: true })).toBeVisible()
    await expect(dialog.getByText('Replacement class for the remaining month').locator('..').getByText('$101.25', { exact: true })).toBeVisible()
    await expect(dialog.getByText('New monthly price').locator('..').getByText('$135.00', { exact: true })).toBeVisible()
    await expect(dialog.getByText('Account after move').locator('..').getByText('$167.50', { exact: true })).toBeVisible()
    await expect(dialog.getByText('The original and replacement class lines will be prorated in place.', { exact: false })).toBeVisible()
    const email = dialog.getByLabel('Email message to parents', { exact: true })
    await expect(email).toHaveValue(/Tuesday, September 1, 2026/)
    await expect(email).toHaveValue(/Saturday Tumbling — Saturday, 10:00 AM–11:00 AM/)
    const editedEmail = `${await email.inputValue()}\nThank you for choosing Vortex Athletics.`
    await email.fill(' ')
    await expect(dialog.getByRole('button', { name: 'Confirm class move' })).toBeDisabled()
    await email.fill(editedEmail)
    expect(captured.classSwaps).toHaveLength(0)
    await dialog.getByRole('button', { name: 'Confirm class move' }).click()

    await expect(page.getByText('Class move completed. The current-month class bills and any existing payment were reconciled in place.')).toBeVisible()
    expect(captured.classSwaps).toHaveLength(1)
    expect(captured.classSwaps?.[0]).toMatchObject({
      targetFormId: 900,
      targetSlotGroupId: 901,
      targetTimeSlotId: 902,
      effectiveDate: '2026-09-01',
      reason: 'Schedule change requested by family',
      emailBody: editedEmail,
    })
    await expect(page.getByText(/2 pending; delivery will retry automatically/)).toBeVisible()
    expect(captured.classSwapKeys?.[0]).toMatch(/^class-swap-/)
    expect(captured.classSwapKeys?.[0]).toBe(captured.classSwaps?.[0].requestKey)
  })

  test('adds a family enrollment only after showing its billing-account impact', async ({ page }) => {
    const captured: CapturedRequests = { searchQueries: [], priceChanges: [], customCharges: [], customChargeKeys: [], refunds: [], refundKeys: [], retryCount: 0, newEnrollments: [] }
    await openCustomerBilling(page, captured)
    await findRiveraAccount(page)

    await page.getByRole('button', { name: 'New Enrollment', exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Add family enrollment' })).toBeVisible()
    await page.getByLabel('Family member').selectOption('11')
    await page.getByLabel('Enrollment start date').fill('2026-09-01')
    await page.getByPlaceholder('Search classes…').fill('Saturday')
    await page.getByRole('button', { name: /Saturday Tumbling/ }).click()
    await page.getByRole('button', { name: /Saturday · 10:00 AM–11:00 AM/ }).click()
    await page.getByRole('button', { name: 'Review addition' }).click()

    await expect(page.getByText('This will change the billing account for Jordan Rivera.')).toBeVisible()
    await page.getByRole('button', { name: 'Yes, add enrollment' }).click()
    await expect(page.getByText('Jordan Rivera was added to Saturday Tumbling. The billing account has been refreshed.')).toBeVisible()
    expect(captured.newEnrollments).toEqual([{
      formId: 900,
      slotGroupId: 901,
      timeSlotId: 902,
      memberId: 11,
      enrollmentStartDate: '2026-09-01',
      sendEmails: true,
    }])
  })

  test('opens the selected member in a new Account Billing & Enrollments window', async ({ page }) => {
    const captured: CapturedRequests = { searchQueries: [], priceChanges: [], customCharges: [], customChargeKeys: [], refunds: [], refundKeys: [], retryCount: 0 }
    await openCustomerBilling(page, captured)

    await page.route('**/api/admin/scheduling/enrollments/class-summaries', route => route.fulfill({ json: { success: true, data: { rows: [{
      rowKey: 'monday-foundations', formId: 1, slotGroupId: 2, timeSlotId: 3,
      sportName: 'Gymnastics', programName: 'Artistic Foundations', className: 'Monday Foundations',
      programId: 4, skillLevel: null, offeringLabel: null, offeringDates: null,
      schedule: 'Mondays · 4:00 PM–5:00 PM', formActive: true, enrollmentCount: 1, maxParticipants: 10, statusLabel: 'Active',
    }] } } }))
    await page.route('**/api/admin/scheduling/forms/1/slot-enrollments*', route => route.fulfill({ json: { success: true, data: { rows: [{
      id: 501, member_id: 11, member_first_name: 'Jordan', member_last_name: 'Rivera', family_id: 42, enrollment_start_date: '2026-08-03',
    }] } } }))
    await page.getByRole('navigation', { name: 'Admin sections', exact: true }).getByRole('button', { name: 'Enrollments', exact: true }).click()
    await page.getByRole('row', { name: /Monday Foundations/ }).click()
    const billingWindow = page.waitForEvent('popup')
    await page.getByRole('button', { name: "Open Jordan Rivera's Account Billing & Enrollments" }).click()
    const popup = await billingWindow
    await popup.waitForLoadState('domcontentloaded')

    await expect(popup.getByRole('heading', { name: 'Account Billing & Enrollments', exact: true })).toBeVisible()
    await expect(popup.getByText('Family #42 · Billing account #7')).toBeVisible()
    await expect(popup.getByRole('button', { name: 'Jordan Rivera', exact: true })).toHaveClass(/border-vortex-red/)
  })

  test('opens an exact family ID directly at the household level', async ({ page }) => {
    const captured: CapturedRequests = { searchQueries: [], priceChanges: [], customCharges: [], customChargeKeys: [], refunds: [], refundKeys: [], retryCount: 0 }
    await openCustomerBilling(page, captured)

    await page.getByLabel('Find a customer or family').fill('42')
    await expect(page.getByRole('heading', { name: 'Rivera Household' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'All family' })).toHaveClass(/bg-red-50/)
    expect(captured.searchQueries).toContain('42')
  })

  test('billing shows family and individual activity independently of enrollment', async ({ page }) => {
    const captured: CapturedRequests = { searchQueries: [], priceChanges: [], customCharges: [], customChargeKeys: [], refunds: [], refundKeys: [], retryCount: 0 }
    await openCustomerBilling(page, captured)
    await page.route('**/api/admin/customer-billing/families/42/overview*', route => route.fulfill({ json: { success: true, data: {
      ...overview,
      account: { ...overview.account, accountStatus: 'inactive', enrolled: true },
      members: overview.members.map(member => ({ ...member, active: member.id === 10, enrolled: member.id === 11 })),
    } } }))
    await findRiveraAccount(page)
    await expect(page.getByText('Inactive family', { exact: true })).toBeVisible()
    await expect(page.getByText('Enrolled family', { exact: true })).toBeVisible()
    const student = page.locator('[aria-label="Jordan Rivera status"]')
    await expect(student.getByText('Inactive', { exact: true })).toBeVisible()
    await expect(student.getByText('Enrolled', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Alex Rivera', exact: true }).click()
    const adult = page.locator('[aria-label="Alex Rivera status"]')
    await expect(adult.getByText('Active', { exact: true })).toBeVisible()
    await expect(adult.getByText('Not enrolled', { exact: true })).toBeVisible()
    await expect(page.getByText('Inactive family', { exact: true })).toBeVisible()
  })

  test('opens in Admin and renders a complete member-filtered household account', async ({ page }) => {
    const captured: CapturedRequests = { searchQueries: [], priceChanges: [], customCharges: [], customChargeKeys: [], refunds: [], refundKeys: [], retryCount: 0 }
    const consoleErrors: string[] = []
    page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()) })
    await openCustomerBilling(page, captured)

    await expect(page.getByRole('navigation', { name: 'Admin sections', exact: true }).getByRole('button', { name: 'Members & accounts', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Account Billing & Enrollments', exact: true })).toBeVisible()
    await findRiveraAccount(page)

    expect(captured.searchQueries).toContain('555-010-2040')
    await expect(page.getByText('Family #42 · Billing account #7')).toBeVisible()
    const billingContact = page.locator('details').filter({ has: page.getByText('Billing contact & payer', { exact: true }) })
    await expect(billingContact).toBeVisible()
    await expect(billingContact.locator('label')).toHaveCount(7)
    expect(await billingContact.locator('label').evaluateAll((labels) => labels.map((label) => label.firstChild?.textContent?.trim()))).toEqual([
      'Payer',
      'Billing email',
      'Billing phone',
      'Street',
      'City',
      'State',
      'ZIP',
    ])
    await expect(page.getByText('Monthly recurring fee (Sep)', { exact: true })).toBeVisible()
    await expect(page.getByText('Monthly recurring fee (Sep)', { exact: true }).locator('..').getByText('$205.00', { exact: true })).toBeVisible()
    await expect(page.getByText('Visa •••• 4242').first()).toBeVisible()
    await expect(page.getByText('Monthly household invoice · September 2026', { exact: true })).toBeVisible()
    await expect(page.getByText('Prepared locally', { exact: true })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Current & upcoming enrollments' })).toBeVisible()
    await expect(page.getByText('Monday Foundations').first()).toBeVisible()
    await expect(page.getByText('Mondays · 4:00 PM–5:00 PM')).toBeVisible()
    await expect(page.getByRole('row', { name: /Monday Foundations/ }).getByText('Autopay not set')).toBeVisible()
    await expect(page.getByRole('row', { name: /Saturday Open Gym/ }).getByText('No autopay needed')).toBeVisible()
    await expect(page.getByText('Waitlists · non-billable')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Account History' })).toBeVisible()
    await expect(page.getByText('August tuition · Monday Foundations')).toBeVisible()
    expect(consoleErrors).toEqual([])
  })

  test('records external payments and append-only pass adjustments from the modern account', async ({ page }) => {
    const captured: CapturedRequests = {
      searchQueries: [],
      priceChanges: [],
      customCharges: [],
      customChargeKeys: [],
      refunds: [],
      refundKeys: [],
      retryCount: 0,
      externalPayments: [],
      externalPaymentKeys: [],
      passAdjustments: [],
      passAdjustmentKeys: [],
      overviewLoads: 0,
      transactionLoads: 0,
    }
    await openCustomerBilling(page, captured)
    await findRiveraAccount(page)

    await expect(page.getByRole('heading', { name: 'Class bundles' })).toBeVisible()
    await expect(page.getByText('10-class gymnastics bundle')).toBeVisible()
    await expect(page.getByText('4 / 10', { exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'Record External Payment' }).click()
    const paymentDialog = page.getByRole('dialog', { name: 'Record External Payment' })
    await expect(paymentDialog).toBeVisible()
    await paymentDialog.getByRole('spinbutton', { name: 'Payment amount' }).fill('25.00')
    await paymentDialog.getByRole('combobox', { name: 'Payment method' }).selectOption('check')
    await paymentDialog.getByLabel('Payment date and time').fill('2026-08-31T09:30')
    await paymentDialog.getByLabel(/^Check or external reference/).fill('CHK-1842')
    await paymentDialog.getByLabel(/^Note/).fill('Received at the front desk.')
    await paymentDialog.getByRole('button', { name: 'Record $25.00 payment' }).click()

    await expect(page.getByText('Check payment of $25.00 recorded. It will apply to open charges in order; any remainder remains as account credit.')).toBeVisible()
    await expect(page.getByText('Account balance', { exact: true }).locator('..').getByText('$120.00', { exact: true })).toBeVisible()
    await expect(page.getByText(/check payment · CHK-1842/i)).toBeVisible()
    expect(captured.externalPayments).toHaveLength(1)
    expect(captured.externalPayments?.[0]).toMatchObject({
      amountCents: 2500,
      method: 'check',
      externalReference: 'CHK-1842',
      note: 'Received at the front desk.',
    })
    expect(String(captured.externalPayments?.[0].paidAt)).toMatch(/^2026-08-31T/)
    expect(captured.externalPaymentKeys?.[0]).toMatch(/^external-payment-/)

    await page.getByRole('button', { name: 'Adjust 10-class gymnastics bundle balance' }).click()
    const adjustmentDialog = page.getByRole('dialog', { name: 'Adjust class bundle balance' })
    await expect(adjustmentDialog).toBeVisible()
    await adjustmentDialog.getByRole('combobox', { name: 'Adjustment' }).selectOption('add')
    await adjustmentDialog.getByRole('spinbutton', { name: 'Number of classes' }).fill('2')
    await adjustmentDialog.getByLabel('Reason').fill('Owner-approved attendance credit correction.')
    await adjustmentDialog.getByRole('button', { name: 'Record adjustment' }).click()

    await expect(page.getByText('10-class gymnastics bundle adjusted by +2; 6 classes remain.')).toBeVisible()
    await expect(page.getByText('6 / 10', { exact: true })).toBeVisible()
    await page.getByText('Recent bundle usage and adjustments').click()
    await expect(page.getByText('Owner-approved attendance credit correction.')).toBeVisible()
    expect(captured.passAdjustments).toEqual([{ delta: 2, reason: 'Owner-approved attendance credit correction.' }])
    expect(captured.passAdjustmentKeys?.[0]).toMatch(/^pass-adjustment-/)
    expect(captured.passAdjustmentKeys?.[0]).not.toBe(captured.externalPaymentKeys?.[0])
    expect(captured.overviewLoads).toBeGreaterThanOrEqual(3)
    expect(captured.transactionLoads).toBeGreaterThanOrEqual(3)
  })

  test('settles a saved-card account payment once, closes the form, and refreshes the remaining balance', async ({ page }) => {
    const captured: CapturedRequests = {
      searchQueries: [],
      priceChanges: [],
      customCharges: [],
      customChargeKeys: [],
      refunds: [],
      refundKeys: [],
      retryCount: 0,
      balanceCollections: [],
      balanceCollectionKeys: [],
    }
    await openCustomerBilling(page, captured)
    await findRiveraAccount(page)

    await page.getByRole('button', { name: 'Process Payment' }).click()
    const paymentDialog = page.getByRole('dialog', { name: 'Process Payment' })
    await paymentDialog.getByLabel('Authorization source').fill('Phone authorization')
    await paymentDialog.getByLabel('Authorization note').fill('Alex Rivera approved the exact account balance by phone.')
    await paymentDialog.getByText('I confirm the exact amount of $145.00 for this saved-card charge.').click()
    await paymentDialog.getByRole('button', { name: 'Charge $145.00' }).click()

    await expect(paymentDialog).toHaveCount(0)
    await expect(page.getByText('Saved card charged $145.00 and applied to the account balance. $0.00 remains.')).toBeVisible()
    await expect(page.getByText('Account balance', { exact: true }).locator('..').getByText('$0.00', { exact: true })).toBeVisible()
    expect(captured.balanceCollections).toHaveLength(1)
    expect(captured.balanceCollections?.[0]).toMatchObject({ amountCents: 14_500 })
    expect(captured.balanceCollectionKeys?.[0]).toMatch(/^balance-/)
    expect(captured.balanceCollectionKeys?.[0]).toBe(captured.balanceCollections?.[0].requestKey)
  })

  test('takes a reader payment for a family without a saved card and refreshes the balance', async ({ page }) => {
    await openCustomerBilling(page, {
      searchQueries: [], priceChanges: [], customCharges: [], customChargeKeys: [], refunds: [], refundKeys: [], retryCount: 0,
    })
    const reader = { id: 'tmr_billing', label: 'Front desk', status: 'online', simulated: true }
    const starts: unknown[] = []
    let status: 'awaiting_card' | 'processing' | 'succeeded' | null = null
    const snapshot = () => status === null ? null : { id: 'attempt-billing', readerId: reader.id, amountCents: 14500, status, simulated: true }
    await page.route('**/api/admin/stripe-terminal/readers', (route) => route.fulfill({ json: {
      success: true, data: { enabled: true, readers: [reader], testMode: true },
    } }))
    await page.route('**/api/admin/stripe-terminal/billing/42', (route) => {
      if (route.request().method() === 'POST') {
        starts.push(route.request().postDataJSON())
        status = 'awaiting_card'
      } else if (status === 'processing') {
        status = 'succeeded'
      }
      return route.fulfill({ json: { success: true, data: snapshot() } })
    })
    await page.route('**/api/admin/stripe-terminal/billing/42/simulate', (route) => {
      expect(route.request().postDataJSON()).toEqual({ attemptId: 'attempt-billing', outcome: 'approved' })
      status = 'processing'
      return route.fulfill({ json: { success: true, data: snapshot() } })
    })
    await page.route('**/api/admin/customer-billing/families/42/overview*', (route) => route.fulfill({ json: {
      success: true,
      data: {
        ...overview,
        paymentMethod: { ...overview.paymentMethod, available: false, paymentMethod: null },
        summary: status === 'succeeded'
          ? { ...overview.summary, balanceCents: 0, outstandingBalanceCents: 0, collectibleBalanceCents: 0 }
          : overview.summary,
      },
    } }))

    await findRiveraAccount(page)
    await expect(page.getByRole('button', { name: 'Process Payment' })).toBeDisabled()
    await page.getByRole('button', { name: 'Take in-person payment' }).click()
    const dialog = page.getByRole('dialog', { name: 'Pay with Stripe card reader' })
    await dialog.getByRole('button', { name: 'Send $145.00 to reader' }).click()
    await expect(dialog.getByRole('status')).toContainText('Ask the customer to tap')
    await dialog.getByRole('button', { name: 'Simulate payment', exact: true }).click()
    await expect(dialog.getByText('Payment confirmed.', { exact: true })).toBeVisible()
    await dialog.getByRole('button', { name: 'Close Pay with Stripe card reader' }).click()
    await expect(page.getByText('Account balance', { exact: true }).locator('..').getByText('$0.00', { exact: true })).toBeVisible()
    expect(starts).toEqual([{ readerId: reader.id, expectedAmountCents: 14500 }])
  })

  test('keeps external payment recording available for a household credit balance', async ({ page }) => {
    const captured: CapturedRequests = {
      searchQueries: [],
      priceChanges: [],
      customCharges: [],
      customChargeKeys: [],
      refunds: [],
      refundKeys: [],
      retryCount: 0,
      externalPayments: [{ amountCents: 15_000, method: 'cash', paidAt: '2026-08-31T09:30:00.000Z' }],
    }
    await openCustomerBilling(page, captured)
    await findRiveraAccount(page)

    const recordPayment = page.getByRole('button', { name: 'Record External Payment' })
    await expect(recordPayment).toBeEnabled()
    await recordPayment.click()

    const paymentDialog = page.getByRole('dialog', { name: 'Record External Payment' })
    await expect(paymentDialog.getByText('Current account balance:')).toContainText('-$5.00')
    await paymentDialog.getByRole('spinbutton', { name: 'Payment amount' }).fill('25.00')
    await expect(paymentDialog.getByRole('button', { name: 'Record $25.00 payment' })).toBeEnabled()
  })

  test('previews price impact and sends authorized, idempotent collection and refund payloads', async ({ page }) => {
    const captured: CapturedRequests = { searchQueries: [], priceChanges: [], customCharges: [], customChargeKeys: [], refunds: [], refundKeys: [], retryCount: 0 }
    await openCustomerBilling(page, captured)
    await findRiveraAccount(page)

    const mondayEnrollment = page.getByRole('row', { name: /Monday Foundations/ })
    await mondayEnrollment.getByRole('button', { name: 'Modify' }).click()
    await expect(page.getByRole('dialog', { name: 'Modify enrollment' })).toBeVisible()
    await page.getByRole('spinbutton', { name: /^Final monthly price/ }).fill('90.00')
    await page.getByLabel('Administrative reason').fill('Approved family pricing through account review')
    await page.getByRole('button', { name: 'Preview billing impact' }).click()
    await expect(page.getByText('Billing changes occur on month boundaries with no proration.')).toBeVisible()
    await expect(page.getByText('−$15.00').first()).toBeVisible()
    await page.getByRole('button', { name: 'Apply reviewed price change' }).click()
    await expect(page.getByText('Enrollment price change applied successfully.')).toBeVisible()
    expect(captured.priceChanges[0]).toMatchObject({ kind: 'fixed_final_price', finalPriceCents: 9000, reason: 'Approved family pricing through account review' })

    await page.getByRole('button', { name: 'Custom charge' }).click()
    await page.getByLabel('Description').fill('Private lesson')
    await page.getByRole('textbox', { name: /^Exact amount/ }).fill('75.00')
    await page.getByText('Charge saved card', { exact: true }).click()
    await page.getByLabel('Authorization note').fill('Alex Rivera approved this exact amount by phone.')
    await page.getByText('I confirm authorization for exactly $75.00 on this attempt.').click()
    await page.getByRole('button', { name: 'Create charge and collect' }).click()
    await expect(page.getByText('Custom charge created and paid successfully with the saved card.')).toBeVisible()
    expect(captured.customCharges[0]).toMatchObject({ description: 'Private lesson', amountCents: 7500, collectionMethod: 'saved_card' })
    expect(captured.customCharges[0].authorization).toMatchObject({ source: 'phone', confirmed: true, confirmedAmountCents: 7500 })
    expect(captured.customChargeKeys[0]).toMatch(/^custom-charge-/)

    await page.getByRole('button', { name: 'Refund', exact: true }).click()
    const refundDialog = page.getByRole('dialog', { name: 'Refund card payment' })
    await refundDialog.getByRole('checkbox', { name: /August tuition · Monday Foundations/ }).check()
    await expect(refundDialog.getByRole('spinbutton', { name: /^Refund amount/ })).toHaveValue('120.00')
    await refundDialog.getByRole('combobox', { name: 'Approved exception' }).selectOption('owner_discretion')
    await refundDialog.getByLabel('Reason').fill('Owner-approved service exception')
    await refundDialog.getByLabel('Evidence or approval note').fill('Approval documented in the account correspondence.')
    await refundDialog.getByRole('button', { name: 'Preview', exact: true }).click()
    await expect(page.getByText('Balance after refund')).toBeVisible()
    await refundDialog.getByRole('button', { name: 'Refund $120.00 to original card' }).click()
    await expect(page.getByText('$120.00 refund completed.')).toBeVisible()
    expect(captured.refunds[0]).toMatchObject({ paymentId: 200, amountCents: 12000, ledgerTreatment: 'return_payment', relatedChargeIds: [100], relatedChargeId: null, exceptionCategory: 'owner_discretion' })
    expect(captured.refundKeys[0]).toMatch(/^refund-/)

    await page.getByRole('button', { name: 'Retry Stripe sync' }).click()
    await expect(page.getByText('Stripe price schedule synchronized successfully.')).toBeVisible()
    expect(captured.retryCount).toBe(1)
  })
})

for (const entryPoint of ['history', 'card membership', 'card bill', 'unpaid recipient'] as const) {
  test(`transfers annual membership through ${entryPoint} and refreshes cards and history`, async ({ page }) => {
    const captured: CapturedRequests = { searchQueries: [], priceChanges: [], customCharges: [], customChargeKeys: [], refunds: [], refundKeys: [], retryCount: 0 }
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await openCustomerBilling(page, captured)
    let transferred = false
    const calls: Array<Record<string, unknown>> = []
    const membershipDate = '2026-06-15T14:00:00.000Z'
    const renewalDate = '2027-06-15'
    const membership = (memberId: number, memberName: string, active: boolean) => ({
      memberId, memberName, active, membershipDate: active || memberId === 11 ? membershipDate : null,
      renewalDate: active || memberId === 11 ? renewalDate : null,
      membershipChargeId: active && memberId !== 12 ? 801 : null,
      billingSubscriptionId: active ? memberId + 100 : null, autoRenewal: active,
      canManageAutoRenewal: active, lifetimeMember: false, outstandingChargeId: entryPoint === 'unpaid recipient' && memberId === 10 && !transferred ? 802 : null, outstandingAmountCents: entryPoint === 'unpaid recipient' && memberId === 10 && !transferred ? 8500 : 0,
    })
    const bill = () => ({
      entryKind: 'charge', entryType: 'one_time', refId: 801, memberId: transferred ? 10 : 11,
      memberName: transferred ? 'Alex Rivera' : 'Jordan Rivera', description: 'Annual membership fee',
      billingMonths: [], amountCents: 6000, occurredAt: membershipDate, status: 'paid',
      runningBalanceCents: 0, appliedAmountCents: 6000, remainingAmountCents: 0, applications: [],
      details: { sourceType: 'additional_fee', sourceId: `1:${transferred ? 10 : 11}:2027-06-15` },
      membershipTransfer: transferred ? { previousMemberName: 'Jordan Rivera', transferredAt: '2026-09-08T16:00:00.000Z' } : null,
    })
    await page.route('**/api/admin/customer-billing/families/42/overview*', (route) => route.fulfill({ json: { success: true, data: {
      ...overview,
      members: [
        { ...overview.members[0], age: 42, accountType: 'Guardian' },
        { ...overview.members[1], age: 12, accountType: 'Youth' },
        { id: 12, firstName: 'Taylor', lastName: 'Rivera', name: 'Taylor Rivera', age: 9, accountType: 'Youth', isActive: true },
      ],
      annualMemberships: [membership(11, 'Jordan Rivera', !transferred), membership(10, 'Alex Rivera', transferred), membership(12, 'Taylor Rivera', true)],
    } } }))
    await page.route('**/api/admin/customer-billing/families/42/transactions*', (route) => route.fulfill({ json: { success: true, data: { rows: [bill()], nextCursor: null } } }))
    await page.route('**/api/admin/customer-billing/families/42/members/11/membership-transfer', async (route) => {
      calls.push(route.request().postDataJSON())
      expect(route.request().headers()['idempotency-key']).toBeTruthy()
      transferred = true
      await route.fulfill({ status: 201, json: { success: true, data: { memberId: 10 } } })
    })
    await findRiveraAccount(page)
    if (entryPoint === 'unpaid recipient') {
      const pendingCard = page.getByRole('button', { name: 'Membership actions for Alex Rivera' }).locator('../..')
      await expect(pendingCard).toContainText('Unpaid annual fee: $85.00')
      await expect(pendingCard).toContainText('No valid membership yet')
      await expect(pendingCard.getByRole('button', { name: 'Bill now', exact: true })).toBeDisabled()
    }
    if (entryPoint === 'history') {
      await page.getByRole('row').filter({ hasText: 'Annual membership fee' }).getByRole('button', { name: 'Modify', exact: true }).click()
    } else {
      await page.getByRole('button', { name: 'Membership actions for Jordan Rivera' }).click()
      await page.getByRole('button', { name: entryPoint === 'card bill' ? 'Modify bill' : 'Modify membership', exact: true }).click()
    }
    if (entryPoint === 'history' || entryPoint === 'card bill') {
      await expect(page.getByRole('heading', { name: 'Modify bill', exact: true })).toBeVisible()
      await page.getByRole('button', { name: 'Change ownership of this membership' }).click()
    }
    await expect(page.getByRole('heading', { name: 'Modify membership', exact: true })).toBeVisible()
    const options = page.getByLabel('Family member for membership transfer')
    await expect(options.locator('option[value="10"]')).toHaveText(`Alex Rivera · Guardian · Age 42${entryPoint === 'unpaid recipient' ? ' (unpaid membership bill)' : ''}`)
    await expect(options.locator('option[value="11"]')).toHaveJSProperty('disabled', true)
    await expect(options.locator('option[value="12"]')).toHaveJSProperty('disabled', true)
    await expect(options.locator('option[value="12"]')).toContainText('Youth · Age 9')
    await expect(page.getByRole('button', { name: 'Transfer membership', exact: true })).toBeDisabled()
    await expect(options.locator('option[value="10"]')).toHaveJSProperty('disabled', false)
    await options.selectOption('10')
    if (entryPoint === 'unpaid recipient') await expect(page.getByText(/Any unpaid annual fee covered by this transferred membership/)).toBeVisible()
    if (entryPoint === 'card membership') await page.screenshot({ path: '/tmp/vortex-membership-transfer-dialog.png', fullPage: true })
    await page.getByRole('button', { name: 'Transfer membership', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByText('Transferred from Jordan Rivera on 09/08/26')).toBeVisible()
    const originalCard = page.getByRole('button', { name: 'Membership actions for Jordan Rivera' }).locator('../..')
    const newCard = page.getByRole('button', { name: 'Membership actions for Alex Rivera' }).locator('../..')
    await expect(originalCard).toContainText('Not valid · Auto-renewal No')
    await expect(newCard).toContainText('Valid · Auto-renewal Yes')
    await expect(newCard).toContainText('Member since')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ targetMemberId: 10, membershipDate, renewalDate })
    if (entryPoint === 'history' || entryPoint === 'card bill') expect(calls[0].chargeId).toBe(801)
    expect(errors).toEqual([])
    if (entryPoint === 'card membership') {
      await originalCard.screenshot({ path: '/tmp/vortex-membership-original-card.png' })
      await newCard.screenshot({ path: '/tmp/vortex-membership-new-card.png' })
      await page.getByText('Transferred from Jordan Rivera on 09/08/26').scrollIntoViewIfNeeded()
      await page.screenshot({ path: '/tmp/vortex-membership-history.png' })
    }
  })
}

for (const choice of [
  {name:'Current account balance',amount:14500},
  {name:'Outstanding balance',amount:4500},
  {name:'Custom amount',amount:6000},
]) {
  test(`process payment selects ${choice.name} with outstanding-first explanation`,async({page})=>{
    const captured: CapturedRequests={searchQueries:[],priceChanges:[],customCharges:[],customChargeKeys:[],refunds:[],refundKeys:[],retryCount:0,balanceCollections:[],balanceCollectionKeys:[]}
    await openCustomerBilling(page,captured,4500)
    await findRiveraAccount(page)
    await page.getByRole('button',{name:'Process Payment'}).click()
    const dialog=page.getByRole('dialog',{name:'Process Payment'})
    const radios=dialog.getByRole('radio')
    await expect(radios.nth(0)).toHaveAccessibleName(/Current account balance/)
    await expect(radios.nth(1)).toHaveAccessibleName(/Outstanding balance/)
    await expect(radios.nth(2)).toHaveAccessibleName(/Custom amount/)
    await dialog.getByRole('radio',{name:new RegExp(choice.name)}).check()
    if(choice.name==='Custom amount')await dialog.getByRole('spinbutton').fill('60.00')
    await expect(dialog.getByText('Payments apply to outstanding charges first, then the current recurring bill.')).toBeVisible()
    await dialog.getByLabel('Authorization source').fill('Synthetic test')
    await dialog.getByLabel('Authorization note').fill('Mock payment only')
    await dialog.getByRole('checkbox').check()
    await dialog.getByRole('button',{name:`Charge $${(choice.amount/100).toFixed(2)}`,exact:true}).click()
    expect(captured.balanceCollections?.[0]).toMatchObject({amountCents:choice.amount})
    await expect(dialog).toHaveCount(0)
  })
}

test('process payment uses current card eligibility and explains a reserved balance', async ({ page }) => {
  const captured: CapturedRequests = { searchQueries: [], priceChanges: [], customCharges: [], customChargeKeys: [], refunds: [], refundKeys: [], retryCount: 0, balanceCollections: [] }
  await openCustomerBilling(page, captured)
  let reservedForPaymentAttemptsCents = overview.summary.collectibleBalanceCents
  await page.route('**/api/admin/customer-billing/families/42/overview*', (route) => route.fulfill({ json: {
    success: true,
    data: {
      ...overview,
      account: { ...overview.account, householdMonthlyBillingEnabled: false },
      summary: {
        ...overview.summary,
        stripeSync: { status: 'warning', message: 'Recurring enrollment is not yet connected to automatic monthly collection.' },
        reservedForPaymentAttemptsCents,
        hasResumableBalanceCheckout: reservedForPaymentAttemptsCents > 0,
        collectibleBalanceCents: overview.summary.collectibleBalanceCents - reservedForPaymentAttemptsCents,
      },
      paymentMethod: {
        ...overview.paymentMethod,
        available: false,
        paymentMethod: null,
        immediatePaymentMethod: overview.paymentMethod.paymentMethod,
      },
    },
  } }))
  await page.route('**/api/admin/customer-billing/families/42/resume-balance-checkout', (route) => {
    expect(route.request().method()).toBe('POST')
    return route.fulfill({ json: { success: true, data: { url: 'https://checkout.stripe.com/pay/test', amountCents: 14500 } } })
  })

  await findRiveraAccount(page)
  const processPayment = page.getByRole('button', { name: 'Process Payment' })
  await expect(page.getByText('Autopay setup required', { exact: true })).toBeVisible()
  await expect(processPayment).toBeDisabled()
  await expect(processPayment).toHaveAccessibleDescription(/existing payment attempt is holding \$145\.00/)
  await page.getByRole('button', { name: 'Open existing checkout' }).click()
  await expect(page.getByText('The family payer can use this Stripe link to finish the existing $145.00 checkout.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open', exact: true })).toHaveAttribute('href', 'https://checkout.stripe.com/pay/test')
  expect(captured.balanceCollections).toEqual([])

  reservedForPaymentAttemptsCents = 0
  await page.getByRole('button', { name: 'Refresh account' }).click()
  await expect(processPayment).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Open existing checkout' })).toHaveCount(0)
  await processPayment.click()
  await expect(page.getByRole('dialog', { name: 'Process Payment' })).toContainText('visa •••• 4242')
})

test('account refresh reassesses allocations and displays the server result', async ({ page }) => {
  const captured: CapturedRequests = { searchQueries: [], priceChanges: [], customCharges: [], customChargeKeys: [], refunds: [], refundKeys: [], retryCount: 0 }
  await openCustomerBilling(page, captured)
  await findRiveraAccount(page)
  let reassessed = false
  await page.route('**/api/admin/customer-billing/families/*/refresh', async (route) => {
    expect(route.request().method()).toBe('POST')
    reassessed = true
    await route.fulfill({ json: { success: true, data: { reassessment: { corrected: true, message: 'Account refreshed. Payment allocations corrected.' } } } })
  })
  await page.getByRole('button', { name: 'Refresh account', exact: true }).click()
  await expect(page.getByText('Account refreshed. Payment allocations corrected.')).toBeVisible()
  expect(reassessed).toBe(true)
})

test('beginning-of-month cancellation previews a full-month credit before confirmation', async ({ page }) => {
  const captured: CapturedRequests = { searchQueries: [], priceChanges: [], customCharges: [], customChargeKeys: [], refunds: [], refundKeys: [], retryCount: 0 }
  await openCustomerBilling(page, captured)
  await findRiveraAccount(page)
  await page.getByRole('row', { name: /Monday Foundations/ }).getByRole('button', { name: 'Modify' }).click()
  const dialog = page.getByRole('dialog', { name: 'Modify enrollment' })
  await dialog.getByRole('button', { name: 'Cancel or remove this class enrollment' }).click()
  await dialog.getByRole('radio', { name: /At the beginning of this month/ }).check()
  await dialog.getByLabel('Administrative reason', { exact: true }).last().fill('Remove the full month')
  await page.route('**/api/admin/customer-billing/enrollments/*/cancellation/preview', async (route) => {
    expect(route.request().postDataJSON()).toEqual({ mode: 'beginning_of_month', reason: 'Remove the full month' })
    await route.fulfill({ json: { success: true, data: { mode: 'beginning_of_month', effectiveDate: '2026-09-01', lastActiveDate: '2026-08-31', postedAmountCents: 10500, creditCents: 10500, remainingClasses: 0, creditRatio: 1 } } })
  })
  await dialog.getByRole('button', { name: 'Review cancellation and billing impact' }).click()
  await expect(dialog.getByText('Full-month account credit', { exact: true })).toBeVisible()
  await expect(dialog.getByText('2026-09-01', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Confirm cancellation', exact: true })).toBeVisible()
})

test('custom charge history supports description and amount edits, deletion, and emailing the bill', async ({ page }) => {
  const captured: CapturedRequests = { searchQueries: [], priceChanges: [], customCharges: [], customChargeKeys: [], refunds: [], refundKeys: [], retryCount: 0 }
  await openCustomerBilling(page, captured)
  const changes: Array<Record<string, unknown>> = []
  let emailed = false
  const bill = { entryKind: 'charge', entryType: 'one_time', refId: 221, memberId: 11, memberName: 'Jordan Rivera', description: 'September custom tuition', amountCents: 15000, remainingAmountCents: 15000, occurredAt: '2026-09-29T12:00:00Z', status: 'unpaid', runningBalanceCents: 15000, details: { sourceType: 'manual' } }
  await page.route('**/api/admin/customer-billing/families/42/transactions*', (route) => route.fulfill({ json: { success: true, data: { rows: [bill], nextCursor: null } } }))
  await page.route('**/api/admin/customer-billing/families/42/charges/221/adjustments', async (route) => {
    const change = route.request().postDataJSON()
    changes.push(change)
    bill.description = change.description
    bill.amountCents = change.finalAmountCents
    bill.remainingAmountCents = change.finalAmountCents
    await route.fulfill({ json: { success: true, data: {} } })
  })
  await page.route('**/api/admin/customer-billing/families/42/charges/221/payment-request', async (route) => {
    emailed = true
    await route.fulfill({ json: { success: true, data: { recipientEmail: 'billing@example.com', amountCents: 15000 } } })
  })
  await findRiveraAccount(page)
  await page.getByRole('button', { name: 'Send payment request for September custom tuition' }).click()
  await expect.poll(() => emailed).toBe(true)
  await page.getByRole('row').filter({ hasText: 'September custom tuition' }).getByRole('button', { name: 'Modify', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Modify bill' })
  await dialog.getByLabel('Description', { exact: true }).fill('Corrected tuition')
  await dialog.getByRole('spinbutton', { name: /^Charge amount/ }).fill('155.00')
  await dialog.getByLabel('Reason', { exact: true }).fill('Correct description and amount')
  await dialog.getByRole('button', { name: 'Save bill modification' }).click()
  await expect.poll(() => changes.length).toBe(1)
  expect(changes[0]).toMatchObject({ description: 'Corrected tuition', finalAmountCents: 15500, appliesTo: 'current_term' })
  await page.getByRole('row').filter({ hasText: 'Corrected tuition' }).getByRole('button', { name: 'Modify', exact: true }).click()
  await dialog.getByRole('button', { name: 'Delete amount' }).click()
  await expect(dialog.getByRole('spinbutton', { name: /^Charge amount/ })).toHaveValue('0.00')
  await dialog.getByRole('button', { name: 'Save bill modification' }).click()
  await expect.poll(() => changes.length).toBe(2)
  expect(changes[1].finalAmountCents).toBe(0)
  await expect(page.getByRole('button', { name: 'Payment request unavailable because Corrected tuition is paid' })).toBeDisabled()
  await page.screenshot({ path: 'artifacts/custom-charge-history.png', fullPage: true })
})

for (const entryPoint of ['enrollments', 'history'] as const) {
  test(`Delete Enrollment from ${entryPoint} requires confirmation and refreshes the account`, async ({ page }) => {
    const captured: CapturedRequests = { searchQueries: [], priceChanges: [], customCharges: [], customChargeKeys: [], refunds: [], refundKeys: [], retryCount: 0 }
    await openCustomerBilling(page, captured)
    let deleted = false
    const preview = { signupId: 501, canDelete: true, reason: null, removedAmountCents: 10500 }
    await page.route('**/api/admin/customer-billing/**/deletion-preview', (route) => route.fulfill({ json: { success: true, data: preview } }))
    await page.route('**/api/admin/customer-billing/charges/*/enrollment-deletion-preview', (route) => route.fulfill({ json: { success: true, data: preview } }))
    await page.route('**/api/admin/customer-billing/enrollments/501', async (route) => {
      expect(route.request().method()).toBe('DELETE')
      deleted = true
      await route.fulfill({ json: { success: true, data: { signupId: 501 } } })
    })
    if (entryPoint === 'history') {
      await page.route('**/api/admin/customer-billing/families/42/transactions*', (route) => route.fulfill({ json: { success: true, data: { rows: [{ entryKind: 'charge', entryType: 'recurring', refId: 221, memberId: 11, memberName: 'Jordan Rivera', description: 'Old unpaid enrollment', amountCents: 10500, remainingAmountCents: 10500, occurredAt: '2026-09-29T12:00:00Z', status: 'unpaid', runningBalanceCents: 10500, details: { sourceType: 'scheduling_signup', sourceId: '999' } }], nextCursor: null } } }))
    }
    await findRiveraAccount(page)
    await page.getByRole('row', { name: entryPoint === 'enrollments' ? /Monday Foundations/ : /Old unpaid enrollment/ }).getByRole('button', { name: 'Modify', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: entryPoint === 'enrollments' ? 'Modify enrollment' : 'Modify bill', exact: true })
    await dialog.getByRole('button', { name: 'Delete Enrollment', exact: true }).click()
    expect(deleted).toBe(false)
    const loadsBefore = captured.overviewLoads ?? 0
    await dialog.getByRole('button', { name: 'Confirm Delete Enrollment', exact: true }).click()
    await expect(dialog).not.toBeVisible()
    expect(deleted).toBe(true)
    await expect.poll(() => captured.overviewLoads ?? 0).toBeGreaterThan(loadsBefore)
  })
}

test('paid enrollment does not offer Delete Enrollment', async ({ page }) => {
  const captured: CapturedRequests = { searchQueries: [], priceChanges: [], customCharges: [], customChargeKeys: [], refunds: [], refundKeys: [], retryCount: 0 }
  await openCustomerBilling(page, captured)
  await page.route('**/api/admin/customer-billing/**/deletion-preview', (route) => route.fulfill({ json: { success: true, data: { signupId: 501, canDelete: false, reason: 'This enrollment has payment history and cannot be deleted.' } } }))
  await findRiveraAccount(page)
  const preview = page.waitForResponse('**/deletion-preview')
  await page.getByRole('row', { name: /Monday Foundations/ }).getByRole('button', { name: 'Modify', exact: true }).click()
  await preview
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Delete Enrollment', exact: true })).toHaveCount(0)
})


test('historical receipts use Account History and cannot initiate financial actions',async({page})=>{
  const captured: CapturedRequests={searchQueries:[],priceChanges:[],customCharges:[],customChargeKeys:[],refunds:[],refundKeys:[],retryCount:0}
  await openCustomerBilling(page,captured)
  await page.route('**/api/admin/customer-billing/families/42/transactions*',route=>route.fulfill({json:{success:true,data:{rows:[{
    entryKind:'payment',entryType:'payment',refId:-900,memberId:null,memberName:null,
    description:'Previous tuition payment',amountCents:-5000,occurredAt:'2026-03-01T12:00:00Z',status:'settled',runningBalanceCents:0,
    details:{historicalOnly:true,sourceSystem:'Jackrabbit',sourceId:'fixture-900',sourceData:{Type:'Payment',Note:'Original tuition receipt'},stripePaymentIntentId:'pi_fixture_historical'},
  }],nextCursor:null}}}))
  await findRiveraAccount(page)
  await expect(page.getByRole('heading',{name:'Account History'})).toBeVisible()
  const row=page.getByRole('row',{name:/Previous tuition payment/})
  await expect(row).toBeVisible()
  await expect(row.getByRole('button',{name:'Refund',exact:true})).toHaveCount(0)
  await expect(row.getByRole('button',{name:/Resend.*receipt/})).toHaveCount(0)
  await row.getByRole('button',{name:'Expand transaction -900'}).click()
  await expect(page.getByText(/Original tuition receipt/)).toBeVisible()
  await expect(page.getByRole('heading',{name:/Jackrabbit history/i})).toHaveCount(0)
})

test('staff preview the payer and amount before sending temporary billing access', async ({ page }) => {
  const captured: CapturedRequests = { searchQueries: [], priceChanges: [], customCharges: [], customChargeKeys: [], refunds: [], refundKeys: [], retryCount: 0 }
  await openCustomerBilling(page, captured)
  await findRiveraAccount(page)
  const preview = { payerMemberId: 10, payerName: 'Alex Rivera', recipientEmail: 'alex.rivera@example.com', amountCents: 14500, payerRevision: 2,
    availableAmountCents: 14500, selectionRevision: 'selection-revision-test', charges: [
      { chargeId: 71, memberName: 'Alex Rivera', description: 'Tornadoes Thursday', billingMonth: '2026-12', classKey: 'subscription:1', availableCents: 6000 },
      { chargeId: 72, memberName: 'Alex Rivera', description: 'Tornadoes Thursday', billingMonth: '2027-01', classKey: 'subscription:1', availableCents: 6000 },
      { chargeId: 73, memberName: 'Sam Rivera', description: 'Tornadoes Tuesday', billingMonth: '2026-12', classKey: 'subscription:2', availableCents: 1000 },
      { chargeId: 74, memberName: 'Sam Rivera', description: 'Tornadoes Tuesday', billingMonth: '2027-01', classKey: 'subscription:2', availableCents: 1500 },
    ] }
  let sent = 0
  await page.route('**/api/admin/customer-billing/families/42/payer-request-preview', route => route.fulfill({ json: { success: true, data: { payerName: preview.payerName, amountCents: preview.amountCents } } }), { times: 1 })
  await page.getByRole('button', { name: 'Send billing request', exact: true }).click()
  const updating = page.getByRole('dialog', { name: 'Send billing request', exact: true })
  await expect(updating.getByRole('alert')).toHaveText('Billing request options are updating. Close this window and refresh in a few minutes.')
  await updating.getByRole('button', { name: 'Close', exact: true }).click()
  await page.route('**/api/admin/customer-billing/families/42/payer-request-preview', route => route.fulfill({ json: { success: true, data: preview } }))
  await page.route('**/api/admin/customer-billing/families/42/payer-requests', async route => {
    expect(route.request().postDataJSON()).toEqual({ payerMemberId: 10, payerRevision: 2, recipientEmail: preview.recipientEmail, selectionRevision: preview.selectionRevision, selectedChargeIds: [71], amountCents: 4000, adminMessage: 'December Thursday tuition only. Please pay $40 now.' })
    expect(route.request().headers()['idempotency-key']).toMatch(/^payer-request-/)
    sent++
    await route.fulfill({ json: { success: true, data: { ...preview, amountCents: 4000, id: 91 } } })
  })
  await page.getByRole('button', { name: 'Send billing request', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Send billing request', exact: true })
  await expect(dialog.getByText('alex.rivera@example.com', { exact: true })).toBeVisible()
  const amount = dialog.getByLabel('Requested payment amount ($)')
  await expect(amount).toHaveValue('145.00')
  await dialog.getByRole('checkbox', { name: 'January 2027', exact: true }).uncheck()
  await expect(amount).toHaveValue('70.00')
  await dialog.getByRole('group', { name: 'Classes and fees to include' }).getByRole('checkbox', { name: /Tornadoes Tuesday/ }).uncheck()
  await expect(amount).toHaveValue('60.00')
  await amount.fill('61.00')
  await expect(dialog.getByRole('button', { name: /Send setup and payment request/ })).toBeDisabled()
  await amount.fill('40.00')
  await dialog.getByLabel('Message to payer').fill('December Thursday tuition only. Please pay $40 now.')
  expect(sent).toBe(0)
  await dialog.getByRole('button', { name: 'Send setup and payment request · $40.00' }).click()
  await expect(page.getByText('Billing setup and payment request sent to alex.rivera@example.com for $40.00.', { exact: true })).toBeVisible()
  expect(sent).toBe(1)
})

test('staff can apply only assigned account credit to the selected request bills before sending', async ({ page }) => {
  const captured: CapturedRequests = { searchQueries: [], priceChanges: [], customCharges: [], customChargeKeys: [], refunds: [], refundKeys: [], retryCount: 0 }
  await openCustomerBilling(page, captured); await findRiveraAccount(page)
  let applied = false, creditCalls = 0, sends = 0
  const preview = () => ({ payerMemberId: 10, payerName: 'Alex Rivera', recipientEmail: 'alex.rivera@example.com', payerRevision: 2,
    amountCents: 13000, availableAmountCents: 13000, selectionRevision: applied ? 'after-credit' : 'before-credit', availableCreditCents: applied ? 0 : 2000,
    credits: applied ? [] : [{ creditId: 900, description: 'Previously assigned household credit', availableCents: 2000 }], charges: [
      { chargeId: 71, memberName: 'Alex Rivera', description: 'Tornadoes Thursday', billingMonth: '2026-12', classKey: 'subscription:1', availableCents: applied ? 4000 : 6000, creditAppliedCents: applied ? 2000 : 0 },
      { chargeId: 72, memberName: 'Alex Rivera', description: 'Tornadoes Thursday', billingMonth: '2027-01', classKey: 'subscription:1', availableCents: 9000 },
    ] })
  await page.route('**/api/admin/customer-billing/families/42/payer-request-preview', route => route.fulfill({ json: { success: true, data: preview() } }))
  await page.route('**/api/admin/customer-billing/families/42/apply-existing-credit', async route => {
    expect(route.request().postDataJSON()).toEqual({ creditId: 900, amountCents: 2000, selectedChargeIds: [71] })
    expect(route.request().headers()['idempotency-key']).toMatch(/^apply-credit-/)
    creditCalls++; applied = true
    await route.fulfill({ status: 503, json: { success: false, message: 'The credit result could not be confirmed. Refresh before continuing.' } })
  })
  await page.route('**/api/admin/customer-billing/families/42/payer-requests', async route => { sends++; await route.fulfill({ json: { success: true } }) })
  await page.getByRole('button', { name: 'Send billing request', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Send billing request', exact: true })
  await dialog.getByRole('checkbox', { name: 'January 2027', exact: true }).uncheck()
  await expect(dialog.getByLabel('Requested payment amount ($)')).toHaveValue('60.00')
  const creditSection = dialog.getByRole('region', { name: 'Apply existing account credit' })
  await expect(creditSection.getByRole('combobox', { name: 'Account credit', exact: true })).toContainText('Previously assigned household credit')
  await expect(creditSection.getByRole('button', { name: 'Add credit', exact: true })).toHaveCount(0)
  await creditSection.getByLabel('Credit to apply ($)').fill('21.00')
  await expect(creditSection.getByRole('button', { name: 'Apply credit to selected bills' })).toBeDisabled()
  await creditSection.getByLabel('Credit to apply ($)').fill('20.00')
  await expect(dialog.getByRole('button', { name: /Send setup and payment request/ })).toBeDisabled()
  expect(creditCalls).toBe(0)
  await creditSection.getByRole('button', { name: 'Apply credit to selected bills' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('The credit result could not be confirmed. Refresh before continuing.')
  await expect(dialog.getByRole('button', { name: /Send setup and payment request/ })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Refresh bills and available credit' }).click()
  await expect(dialog.getByLabel('Requested payment amount ($)')).toHaveValue('40.00')
  await expect(dialog.getByText('Credit applied: $20.00', { exact: true })).toBeVisible()
  await expect(dialog.getByText('There is no unused credit assigned to this account.', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Send setup and payment request · $40.00' })).toBeEnabled()
  expect(creditCalls).toBe(1); expect(sends).toBe(0)
})
