import assert from 'node:assert/strict'
import test from 'node:test'
import { buildNextMonthForecast, loadNextMonthForecast, nextRevenueMonth } from '../revenueForecast.js'

const enrollment = { id: 1, family_id: 1, slot_group_id: 10, time_slot_id: 100,
  enrollment_start_date: '2026-01-01', class_name: 'Team', gender: 'female', date_of_birth: '2016-12-10' }
const slot = { id: 100, slot_group_id: 10, form_id: 1, program_id: 1,
  day_of_week: 1, schedule_mode: 'day', is_active: true, sg_is_active: true, class_is_active: true,
  form_start_date: '2026-01-01', cancelled_dates: [], day_cancelled_dates: [] }
const forecast = (signup = {}, calendar = {}, cents = 10000) => buildNextMonthForecast({
  key: '2026-12', enrollments: [{ ...enrollment, ...signup }],
  pricingLines: [{ signupId: 1, netCents: cents }], calendarRows: [{ ...slot, ...calendar }],
})

test('next month follows facility date, including the December boundary', () => {
  assert.equal(nextRevenueMonth('2026-12-31'), '2027-01')
  assert.equal(nextRevenueMonth('2026-11-30'), '2026-12')
})

test('discounted tuition loses canceled sessions exactly once, including whole-day cancellations', () => {
  const result = forecast({}, { cancelled_dates: ['2026-12-07'], day_cancelled_dates: ['2026-12-07', '2026-12-14'] }, 9000)
  assert.equal(result.expectedCents, 4500)
  assert.equal(result.monthlyTuitionCents, 9000)
  assert.equal(result.excludedCents, 4500)
  assert.deepEqual(result.breakdowns, { class: { Team: 4500 }, gender: { Girls: 4500 }, age: { 'Age 9': 4500 } })
  assert.equal(forecast({}, { cancelled_dates: ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28'] }).expectedCents, 0)
})

test('enrollment starts, cancellations, pauses and inactive classes reduce the forecast', () => {
  assert.equal(forecast({ enrollment_start_date: '2026-12-15' }).expectedCents, 5000)
  assert.equal(forecast({ cancel_effective_date: '2026-12-14' }).expectedCents, 2500)
  assert.equal(forecast({ pause_effective_date: '2026-12-21' }).expectedCents, 5000)
  assert.equal(forecast({ cancel_effective_date: '2026-12-01' }).expectedCents, 0)
  assert.equal(forecast({ enrollment_start_date: '2027-01-01' }).expectedCents, 0)
  assert.equal(forecast({}, { class_is_active: false }).expectedCents, 0)
  assert.equal(forecast({}, { active_end: '2026-11-30' }).expectedCents, 0)
})

test('a selected slot ignores cancellations on other slots and does not inflate tuition in a five-session month', () => {
  assert.equal(forecast().expectedCents, 10000)
  const result = buildNextMonthForecast({ key: '2026-12', enrollments: [enrollment, enrollment],
    pricingLines: [{ signupId: 1, netCents: 9999 }, { signupId: 1, netCents: 9999 }],
    calendarRows: [slot, { ...slot, id: 101, cancelled_dates: ['2026-12-07'] }] })
  assert.equal(result.expectedCents, 9999)
  assert.equal(result.enrollmentCount, 1)
  assert.equal(forecast({}, { day_of_week: 2 }).expectedCents, 10000)
  assert.equal(forecast({}, { day_of_week: 2, cancelled_dates: ['2026-12-01'] }).expectedCents, 8000)
})

test('undated schedules disclose the full-tuition assumption; empty facilities return a real zero', () => {
  const result = forecast({}, { dates_tbd: true })
  assert.equal(result.expectedCents, 10000)
  assert.equal(result.unscheduledEnrollmentCount, 1)
  assert.equal(forecast({}, { dates_tbd: true, is_active: false }).expectedCents, 0)
  assert.equal(buildNextMonthForecast({ key: '2027-01' }).expectedCents, 0)
})

test('forecast uses next-month canonical family pricing without creating bills or making processor calls', async () => {
  const calls = [], priced = []
  const db = { query: async (sql, params) => {
    calls.push({ sql, params })
    return { rows: [enrollment, { ...enrollment, id: 2, class_name: 'Tumbling' }] }
  } }
  const result = await loadNextMonthForecast(db, 7, '2026-11-30', {
    calendarLoader: async (_db, options) => { assert.deepEqual(options, { facilityId: 7, slotGroupIds: [10] }); return [slot] },
    pricingResolver: async (_db, options) => {
      priced.push(options)
      // The canonical resolver excludes canceled, paused, ended, waitlisted and
      // one-time enrollments; only the eligible monthly lines are projected.
      return { lines: [{ signupId: 1, netCents: 8000 }] }
    },
  })
  assert.equal(result.expectedCents, 8000)
  assert.deepEqual(priced, [{ familyId: 1, periodKey: '2026-12', strictPricing: true }])
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].params, [7])
  assert.match(calls[0].sql, /member.facility_id=\$1/)
  assert.match(calls[0].sql, /signup.status='confirmed'/)
  assert.match(calls[0].sql, /signup.archived_at IS NULL/)
})
