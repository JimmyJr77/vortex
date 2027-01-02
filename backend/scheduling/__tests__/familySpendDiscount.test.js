import test from 'node:test'
import assert from 'node:assert/strict'
import { computeOrderDiscounts } from '../discountEngine.js'
import {
  computeAccountStats,
  pickMonthlySpendTier,
  isHouseholdSpendVolumeRule,
  nextSpendTierHint,
  spendTierQualificationLabel,
  classCostCentsFromPricingBreakdown,
} from '../systemDiscounts.js'

// Mirrors the production rule: created via admin UI, so config has NO system_key
// and exclusivity_group is null. Tier thresholds are monthly-spend cents.
const familySpendRule = {
  id: 7,
  name: 'Family multi-class spend discount',
  type: 'spend_volume',
  active: true,
  amountType: 'percent',
  amountValue: 1000,
  applyTo: 'order_total',
  calcBase: 'post',
  priority: 100,
  stackable: true,
  exclusivityGroup: null,
  config: { promo_code: 'SPND-FAMILYMULT', promo_code_auto_generated: true },
  tiers: [
    { threshold: 15000, amountType: 'percent', amountValue: 500, minPaidEnrollments: 2 },
    { threshold: 25000, amountType: 'percent', amountValue: 1000, minPaidEnrollments: 2 },
    { threshold: 30000, amountType: 'percent', amountValue: 1500, minPaidEnrollments: 2 },
    { threshold: 45000, amountType: 'percent', amountValue: 2000, minPaidEnrollments: 3 },
    { threshold: 60000, amountType: 'percent', amountValue: 2500, minPaidEnrollments: 3 },
    { threshold: 75000, amountType: 'percent', amountValue: 3000, minPaidEnrollments: 4 },
    { threshold: 90000, amountType: 'percent', amountValue: 3500, minPaidEnrollments: 4 },
    { threshold: 105000, amountType: 'percent', amountValue: 4000, minPaidEnrollments: 5 },
  ],
}

const halfTimeRule = {
  id: 9,
  name: '50% Off',
  type: 'promo_code',
  active: true,
  amountType: 'percent',
  amountValue: 5000,
  applyTo: 'order_total',
  calcBase: 'pre',
  priority: 1,
  stackable: true,
  exclusivityGroup: null,
  scopeLevel: 'global',
  scopeRefId: null,
  startsAt: '2026-01-01T05:00:00.000Z',
  endsAt: '2027-01-01T04:59:59.000Z',
  config: { code: '50OFFVORTEX26', discountKind: 'amount' },
  tiers: [],
}

function makeLine(overrides) {
  return {
    memberId: 1,
    familyId: 1,
    includeInSubtotal: true,
    ...overrides,
  }
}

function attachStats(lines) {
  const paid = lines.filter((l) => (l.baseCents ?? 0) > 0)
  const spend = paid.reduce((sum, l) => sum + l.baseCents, 0)
  for (const line of lines) {
    line.accountPaidClassCount = paid.length
    line.accountMonthlyCents = spend
    line.accountAllLines = lines
  }
  return lines
}

test('admin-created spend rule without system_key is treated as household rule', () => {
  assert.equal(isHouseholdSpendVolumeRule(familySpendRule), true)
})

test('classCostCentsFromPricingBreakdown uses per-line price not order totals', () => {
  assert.equal(
    classCostCentsFromPricingBreakdown({
      line: { listCents: 15000, baseCents: 15000 },
      totals: { subtotalCents: 45000 },
    }),
    15000,
  )
})

test('pickMonthlySpendTier selects 25% at $600 with 4 paid classes', () => {
  const stats = computeAccountStats(
    Array.from({ length: 4 }, () => ({ listCents: 15000, finalCents: 15000, baseCents: 15000 })),
  )
  assert.equal(stats.paidClassCount, 4)
  assert.equal(stats.accountMonthlyCents, 60000)
  const tier = pickMonthlySpendTier(familySpendRule, stats)
  assert.equal(tier.amountValue, 2500)
})

test('1 existing + 3 new classes at $150 each gets 25% of $600 = $150', () => {
  const shadow = makeLine({
    key: 'account-db-101',
    signupId: 101,
    formId: 10,
    baseCents: 15000,
    listCents: 15000,
    finalCents: 15000,
    includeInSubtotal: false,
    shadowOnly: true,
  })
  const cart = [1, 2, 3].map((i) =>
    makeLine({ key: `new-${i}`, formId: 10 + i, baseCents: 15000, listCents: 15000, finalCents: 15000 }),
  )
  const lines = attachStats([shadow, ...cart])

  const result = computeOrderDiscounts({
    lines,
    rules: [familySpendRule],
    promoCodes: [],
    caps: {},
  })

  assert.equal(result.totalDiscountCents, 15000)
  assert.equal(result.orderDiscounts.length, 1)
  const d = result.orderDiscounts[0]
  assert.equal(d.amountCents, 15000)
  assert.equal(d.name, 'Family multi-class spend discount')
  assert.equal(d.qualifiedLabel, '25% off for a minimum of 3 Classes and $600')
  assert.equal(d.nextTierHint, '$150 more will unlock a 30% discount.')
})

test('existing-only shadow lines receive proportional spend discount per class', () => {
  const lines = attachStats(
    [101, 102, 103, 104].map((id) =>
      makeLine({
        key: `account-db-${id}`,
        signupId: id,
        formId: 10 + id,
        baseCents: 15000,
        listCents: 15000,
        finalCents: 15000,
        includeInSubtotal: false,
        shadowOnly: true,
      }),
    ),
  )

  const result = computeOrderDiscounts({
    lines,
    rules: [familySpendRule],
    promoCodes: [],
    caps: {},
  })

  assert.equal(result.totalDiscountCents, 15000)
  assert.equal(result.accountLines.length, 4)
  for (const line of result.accountLines) {
    assert.equal(line.finalCents, 11250)
    assert.equal(line.discountCents, 3750)
  }
})

test('persisted 50% rule reduces spend before the later family tier is selected', () => {
  const lines = attachStats(
    [96, 97, 98].map((id) =>
      makeLine({
        key: `account-db-${id}`,
        signupId: id,
        formId: 29,
        baseCents: 15000,
        listCents: 15000,
        finalCents: 15000,
        includeInSubtotal: false,
        shadowOnly: true,
        manualDiscountPct: 50,
        manualDiscountRuleId: 9,
        manualDiscountReason: 'half-time athlete',
      }),
    ),
  )

  const result = computeOrderDiscounts({
    lines,
    rules: [familySpendRule, halfTimeRule],
    now: Date.parse('2026-12-15T12:00:00.000Z'),
    promoCodes: [],
    caps: {},
  })

  // $450 -> 50% = $225 qualifying spend. At 3 classes, $225 earns the
  // configured 5% family tier, so the final is $213.75 ($71.25/class).
  assert.equal(result.totalDiscountCents, 23625)
  assert.equal(result.accountLines.reduce((sum, line) => sum + line.finalCents, 0), 21375)
  assert.deepEqual(result.accountLines.map((line) => line.finalCents), [7125, 7125, 7125])
  for (const line of result.accountLines) {
    const promoDiscount = line.applied.find((entry) => entry.ruleId === 9)
    const householdDiscount = line.applied.find((entry) => entry.ruleId === 7)
    assert.deepEqual(
      {
        name: promoDiscount.name,
        type: promoDiscount.type,
        source: promoDiscount.source,
        amountType: promoDiscount.amountType,
        amountValue: promoDiscount.amountValue,
        promoCode: promoDiscount.promoCode,
        amountCents: promoDiscount.amountCents,
      },
      {
        name: '50% Off',
        type: 'promo_code',
        source: 'promo_code',
        amountType: 'percent',
        amountValue: 5000,
        promoCode: '50OFFVORTEX26',
        amountCents: 7500,
      },
    )
    assert.deepEqual(
      {
        name: householdDiscount.name,
        type: householdDiscount.type,
        source: householdDiscount.source,
        amountType: householdDiscount.amountType,
        amountValue: householdDiscount.amountValue,
        qualifiedClassCount: householdDiscount.qualifiedClassCount,
        qualifyingSubtotalCents: householdDiscount.qualifyingSubtotalCents,
        amountCents: householdDiscount.amountCents,
      },
      {
        name: 'Family multi-class spend discount',
        type: 'spend_volume',
        source: 'automatic',
        amountType: 'percent',
        amountValue: 500,
        qualifiedClassCount: 3,
        qualifyingSubtotalCents: 22500,
        amountCents: 375,
      },
    )
  }
  const familyDiscount = result.orderDiscounts.find((entry) => entry.ruleId === 7)
  assert.equal(familyDiscount.amountCents, 1125)
  assert.equal(familyDiscount.qualifiedLabel, '5% off for a minimum of 2 Classes and $150')
})

test('managed promo assignments expire without falling back to legacy signup fields', () => {
  const lines = attachStats(
    [96, 97, 98].map((id) =>
      makeLine({
        key: `account-db-${id}`,
        signupId: id,
        formId: 29,
        baseCents: 15000,
        listCents: 15000,
        finalCents: 15000,
        includeInSubtotal: false,
        shadowOnly: true,
        manualDiscountPct: 50,
        manualDiscountRuleId: 9,
        managedDiscountAssignment: true,
      }),
    ),
  )

  const result = computeOrderDiscounts({
    lines,
    rules: [familySpendRule, halfTimeRule],
    promoCodes: [],
    caps: {},
    now: Date.parse('2027-01-01T12:00:00.000Z'),
  })

  assert.deepEqual(result.accountLines.map((line) => line.finalCents), [12000, 12000, 12000])
  assert.equal(
    result.accountLines.some((line) => line.applied.some((entry) => entry.ruleId === 9)),
    false,
  )
})

test('2 classes at $300 total gets 15% and hint requires 1 more class at $150', () => {
  const shadow = makeLine({
    key: 'account-db-101',
    signupId: 101,
    formId: 10,
    baseCents: 15000,
    listCents: 15000,
    finalCents: 15000,
    includeInSubtotal: false,
    shadowOnly: true,
  })
  const cart = makeLine({
    key: 'new-1',
    formId: 11,
    baseCents: 15000,
    listCents: 15000,
    finalCents: 15000,
  })
  const lines = attachStats([shadow, cart])

  const result = computeOrderDiscounts({
    lines,
    rules: [familySpendRule],
    promoCodes: [],
    caps: {},
  })

  assert.equal(result.totalDiscountCents, 4500)
  const d = result.orderDiscounts[0]
  assert.equal(d.qualifiedLabel, '15% off for a minimum of 2 Classes and $300')
  assert.equal(d.nextTierHint, '1 more class at $150 or more will unlock a 20% discount.')
})

for (const scenario of [
  { name: 'Goodwin #51', prices: [15000, 15000], expectedNet: 25500 },
  { name: 'Nicolosi #61', prices: [15000, 15000, 15000, 15000, 10000], expectedNet: 52500 },
  { name: 'Caballero #63', prices: [15000, 15000], expectedNet: 25500 },
  { name: 'Jackson #68', prices: [15000, 15000, 10000, 10000], expectedNet: 40000 },
  { name: 'Campbell #59', prices: [15000, 15000], expectedNet: 25500 },
]) {
  test(`${scenario.name} resolves one family tier across sibling athletes`, () => {
    const lines = attachStats(
      scenario.prices.map((baseCents, index) =>
        makeLine({
          key: `family-${scenario.name}-${index}`,
          signupId: 1000 + index,
          memberId: index % 2 === 0 ? 201 : 202,
          formId: 300 + index,
          baseCents,
          listCents: baseCents,
          finalCents: baseCents,
          includeInSubtotal: false,
          shadowOnly: true,
        }),
      ),
    )
    const result = computeOrderDiscounts({
      lines,
      rules: [familySpendRule],
      promoCodes: [],
      caps: {},
    })
    assert.equal(
      result.accountLines.reduce((sum, line) => sum + line.finalCents, 0),
      scenario.expectedNet,
    )
    const memberBySignup = new Map(lines.map((line) => [line.signupId, line.memberId]))
    assert.deepEqual(
      [...new Set(result.accountLines.map((line) => memberBySignup.get(line.signupId)))].sort(),
      [201, 202],
    )
  })
}

test('spendTierQualificationLabel includes reward and minimums', () => {
  assert.equal(
    spendTierQualificationLabel({
      threshold: 60000,
      minPaidEnrollments: 3,
      amountType: 'percent',
      amountValue: 2500,
    }),
    '25% off for a minimum of 3 Classes and $600',
  )
  assert.equal(
    spendTierQualificationLabel({ threshold: 15000, amountType: 'percent', amountValue: 500 }),
    '5% off for a minimum of $150',
  )
})

test('nextSpendTierHint omits class requirement when count already met', () => {
  const applied = familySpendRule.tiers[4] // $600 / 25%
  const hint = nextSpendTierHint(
    familySpendRule,
    applied,
    { paidClassCount: 4, accountMonthlyCents: 60000 },
  )
  assert.equal(hint, '$150 more will unlock a 30% discount.')
})

test('nextSpendTierHint omits spend when only classes are missing', () => {
  // 2 classes but $800 spend: qualifies for the $300/15% tier (higher tiers need 3+ classes).
  const applied = familySpendRule.tiers[2] // $300 / 15%
  const hint = nextSpendTierHint(
    familySpendRule,
    applied,
    { paidClassCount: 2, accountMonthlyCents: 80000 },
  )
  assert.equal(hint, '1 more class will unlock a 20% discount.')
})

test('nextSpendTierHint returns null at the top tier', () => {
  const applied = familySpendRule.tiers[7] // $1050 / 40%
  const hint = nextSpendTierHint(
    familySpendRule,
    applied,
    { paidClassCount: 6, accountMonthlyCents: 120000 },
  )
  assert.equal(hint, null)
})

test('free-form discounts reduce the household spend tier before a pre-base high-priority family rule', () => {
  const lines = attachStats([
    makeLine({ key: 'a', signupId: 1, shadowOnly: true, includeInSubtotal: false, baseCents: 15000, manualDiscountCents: 5000 }),
    makeLine({ key: 'b', signupId: 2, shadowOnly: true, includeInSubtotal: false, baseCents: 15000 }),
  ])
  const result = computeOrderDiscounts({ lines, rules: [{ ...familySpendRule, calcBase: 'pre', priority: -100 }] })
  // $300 less $50 manual = $250, then the 10% household tier = $225.
  assert.equal(result.accountLines.reduce((total, line) => total + line.finalCents, 0), 22500)
  assert.deepEqual(result.accountLines[0].applied.map(entry => entry.source), ['manual', 'automatic'])
})

test('dated manual discounts apply only to their assigned student and before the family discount', () => {
  const rule = { id: -1, type: 'manual', name: 'Scholarship', amountType: 'fixed', amountValue: 5000,
    applyTo: 'class', calcBase: 'pre', active: true, priority: 9999, stackable: true, config: { assignmentOnly: true } }
  const lines = attachStats([
    makeLine({ key: 'a', signupId: 1, shadowOnly: true, includeInSubtotal: false, baseCents: 15000,
      managedDiscountAssignment: true, managedDiscountAssignments: [{ manualDiscountRuleId: -1, manualDiscountCents: 5000 }] }),
    makeLine({ key: 'b', signupId: 2, shadowOnly: true, includeInSubtotal: false, baseCents: 15000 }),
  ])
  const result = computeOrderDiscounts({ lines, rules: [{ ...familySpendRule, calcBase: 'pre', priority: -100 }, rule] })
  assert.equal(result.accountLines.reduce((total, line) => total + line.finalCents, 0), 22500)
  assert.equal(result.accountLines[1].applied.some(entry => entry.ruleId === -1), false)
})
