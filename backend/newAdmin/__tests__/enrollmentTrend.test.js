import assert from 'node:assert/strict'
import test from 'node:test'
import { buildEnrollmentTrend, loadEnrollmentTrend } from '../enrollmentTrend.js'
const at = date => new Date(`${date}T17:00:00Z`)
const historical = (family_id, start_date, end_date = null) => ({ family_id, start_date, end_date })
const live = (id, family_id, start_date, cancel_date = null) => ({ id, family_id, start_date, cancel_date, status: cancel_date ? 'cancelled' : 'confirmed' })
const build = (data, date = '2026-04-15') => buildEnrollmentTrend(data, at(date))

test('custom month ranges span years and retain full opening cohorts and current dashboard metrics', () => {
  const source = { live: [
    { ...live(1, 1, '2025-11-01', '2026-01-01'), member_id: 10 },
    { ...live(2, 2, '2025-12-01'), member_id: 20 },
    { ...live(3, 2, '2026-01-15'), member_id: 21 },
    { ...live(4, 3, '2026-04-01'), member_id: 30 },
  ], spending: [{ month: '2026-04', amount_cents: 10000, version: 1 }] }
  const baseline = build(source)
  const data = build({ ...source, start: '2025-12', end: '2026-01' })
  assert.deepEqual(data.months.map(row => row.key), ['2025-12', '2026-01'])
  assert.deepEqual(data.months.map(row => row.openingFamilies), [1, 2])
  assert.deepEqual(data.months.map(row => row.totalFamilies), [2, 1])
  assert.deepEqual(data.studentMonths.map(row => row.totalStudents), [2, 2])
  assert.equal(data.studentMonths[1].lossRate, 50)
  assert.equal(data.studentMonths[1].newStudents, 1)
  assert.ok(data.months.every(row => !row.partial))
  for (const key of ['asOf', 'current', 'quarters', 'studentQuarters', 'summary', 'studentSummary', 'rollingMonths', 'acquisition']) {
    assert.deepEqual(data[key], baseline[key], `${key} remains anchored to today`)
  }
})

test('custom ranges support a single partial month and unavailable historical months', () => {
  const source = { live: [{ ...live(1, 1, '2026-04-01'), member_id: 10 }] }
  const data = build({ ...source, start: '2026-04', end: '2026-04' })
  assert.equal(data.months.length, 1)
  assert.equal(data.studentMonths[0].partial, true)
  assert.equal(data.studentMonths[0].totalStudents, 1)
  const unavailable = build({ ...source, start: '2024-11', end: '2024-12' })
  assert.ok(unavailable.studentMonths.every(row => row.totalStudents === null && row.newStudents === null))
})

test('custom ranges reject invalid, reversed, future and excessive month selections', () => {
  for (const range of [
    { start: '2026-13' }, { start: ['2026-01'] }, { end: '2026-04-15' },
    { start: '2026-03', end: '2026-02' }, { end: '2026-05' },
    { start: '2016-04', end: '2026-04' },
  ]) assert.throws(() => build(range), error => error.statusCode === 400)
})

test('loader forwards selected months while using the facility local date as the cutoff', async () => {
  const client = { query: async sql => ({ rows: sql.includes('new-admin:enrollment-trend') ? [{ today: '2026-03-31' }] : [] }), release() {} }
  const data = await loadEnrollmentTrend({ connect: async () => client }, 7, at('2026-04-01'), { start: '2025-12', end: '2026-03' })
  assert.deepEqual(data.studentMonths.map(row => row.key), ['2025-12', '2026-01', '2026-02', '2026-03'])
  assert.equal(data.asOf, '2026-03-31')
  await assert.rejects(loadEnrollmentTrend({ connect: async () => client }, 7, at('2026-04-01'), { end: '2026-04' }), error => error.statusCode === 400)
})

test('enrollment HTTP handler applies query months and returns validation errors', async () => {
  const { registerNewAdminRoutes } = await import('../registerRoutes.js')
  let chain
  const app = { use() {}, post() {}, patch() {}, delete() {}, put() {}, get(path, ...handlers) {
    if (path === '/api/admin/new-admin/enrollment-trend') chain = handlers
  } }
  const client = { query: async (sql, params) => {
    if (!sql.includes('new-admin:enrollment-trend')) return { rows: [] }
    assert.equal(params[0], 7)
    return { rows: [{ today: '2026-04-15', enrollments: [
      { ...live(1, 1, '2025-12-01'), member_id: 10 },
    ] }] }
  }, release() {} }
  registerNewAdminRoutes(app, { connect: async () => client }, { jwtSecret: 'unit-only' })
  const req = { canonicalAccess: { portalAccess: { admin: true }, facilityId: 7 },
    newAdminPermissions: new Map([['members.view', Promise.resolve(true)]]), query: { start: '2025-12', end: '2026-01' } }
  const res = { status(code) { this.statusCode = code; return this }, json(body) { this.body = body } }
  let allowed = false
  await chain[0](req, res, () => { allowed = true })
  assert.equal(allowed, true)
  await chain[1](req, res)
  assert.equal(res.body.success, true)
  assert.deepEqual(res.body.data.studentMonths.map(row => row.key), ['2025-12', '2026-01'])
  req.query.end = '2025-11'
  await chain[1](req, res)
  assert.equal(res.statusCode, 400)
  assert.equal(res.body.success, false)
})

test('monthly totals count unique active students and families, including returns and partial months', () => {
  const enrollment = (id, family, member, start, end) => ({ ...live(id, family, start, end), member_id: member })
  const data = build({ live: [
    enrollment(1, 1, 10, '2025-12-01', '2026-02-01'),
    enrollment(2, 1, 10, '2026-03-01'), // Returning student, not a new enrollment.
    enrollment(3, 1, 10, '2026-03-01'), // A second class must not inflate totals.
    { ...enrollment(4, 1, 11, '2026-01-01'), status: 'paused' },
    enrollment(5, 2, 20, '2026-02-01', '2026-03-31'),
    enrollment(6, 3, 30, '2026-04-16'), // Starts after the as-of date.
    enrollment(7, 4, 40, '2026-04-15', '2026-04-20'),
    { ...enrollment(8, 5, 50, '2026-01-01'), status: 'waitlisted' },
  ] })
  assert.deepEqual(data.months.map(row => row.totalFamilies), [1, 2, 1, 2])
  assert.deepEqual(data.studentMonths.map(row => row.totalStudents), [2, 2, 2, 3])
  assert.equal(data.studentMonths[2].newStudents, 0)
  assert.equal(data.months.at(-1).partial, true)
  assert.equal(data.months.at(-1).totalFamilies, data.current.families)
  assert.equal(data.studentMonths.at(-1).totalStudents, data.current.students)
})

test('totals distinguish unavailable history from an observed zero after the last cancellation', () => {
  const data = build({ live: [{ ...live(1, 1, '2026-02-01', '2026-03-01'), member_id: 10 }] })
  assert.deepEqual(data.months.map(row => row.totalFamilies), [null, 1, 0, 0])
  assert.deepEqual(data.studentMonths.map(row => row.totalStudents), [null, 1, 0, 0])
  assert.ok(build({}).months.every(row => row.totalFamilies === null))
})

test('siblings, duplicate source rows and touching class transfers count once', () => {
  const data = build({ historical: [historical(1, '2025-12-01', '2026-02-02'), historical(1, '2026-02-02', '2026-06-01'), historical(1, '2026-02-02', '2026-06-01')], live: [live(1, 1, '2026-02-02'), live(2, 2, '2026-02-10')] })
  assert.equal(data.months[1].openingFamilies, 1)
  assert.equal(data.months[1].newFamilies, 1)
  assert.equal(data.months[1].canceledFamilies, 0)
  assert.equal(data.months[1].lossRate, 0)
})
test('only the final enrollment ending cancels a family', () => {
  const data = build({ live: [live(1, 1, '2025-12-01', '2026-02-01'), live(2, 1, '2025-12-01', '2026-03-02')] })
  assert.equal(data.months[1].canceledFamilies, 0)
  assert.equal(data.months[2].canceledFamilies, 1)
  assert.equal(data.months[2].lossRate, 100)
})
test('new-and-canceled families are included in cancellations but outside opening-cohort loss rate', () => {
  const data = build({ live: [live(1, 1, '2025-12-01', '2026-02-01'), live(2, 2, '2026-02-10', '2026-02-12'), live(3, 3, '2025-12-01')] })
  assert.deepEqual([data.months[1].openingFamilies, data.months[1].newFamilies, data.months[1].canceledFamilies, data.months[1].lostFamilies, data.months[1].lossRate], [2, 1, 2, 1, 50])
})
test('same-month return is retained; a later return is not new', () => {
  const data = build({ live: [live(1, 1, '2025-12-01', '2026-02-05'), live(2, 1, '2026-03-10'), live(3, 2, '2025-12-01', '2026-02-01'), live(4, 2, '2026-02-20')] })
  assert.equal(data.months[1].canceledFamilies, 1)
  assert.equal(data.months[1].lossRate, 50)
  assert.equal(data.months[2].newFamilies, 0)
})
test('January opening cohort includes prior-year enrollment; missing/zero denominators are unavailable', () => {
  assert.equal(build({ live: [live(1, 1, '2025-12-01', '2026-01-01')] }).months[0].lossRate, 100)
  const data = build({ live: [live(1, 1, '2026-01-19', '2026-01-22')] })
  assert.equal(data.months[0].openingFamilies, null)
  assert.equal(data.months[0].newFamilies, 1)
  assert.equal(data.months[0].canceledFamilies, 1)
  assert.equal(data.months[1].openingFamilies, 0)
  assert.equal(data.months[1].lossRate, null)
})
test('Jackrabbit handoff does not create a new family or mask subsequent cancellation', () => {
  const data = build({ historical: [historical(1, '2026-01-19')], live: [live(10, 1, '2026-09-01', '2026-10-04')] }, '2026-11-08')
  assert.equal(data.months[8].newFamilies, 0)
  assert.equal(data.months[8].canceledFamilies, 0)
  assert.equal(data.months[9].lossRate, 100)
  assert.equal(data.months[9].provisional, true)
})
test('unmatched open Jackrabbit snapshots are neither perpetual active families nor invented cancellations', () => {
  const data = build({ historical: [historical(1, '2026-01-19'), historical(2, '2026-02-02', '2026-03-15')] })
  assert.equal(data.months[2].openingFamilies, 2)
  assert.equal(data.months[2].canceledFamilies, 1)
  assert.equal(data.months[3].openingFamilies, 0)
  assert.equal(data.months[3].canceledFamilies, 0)
  assert.equal(data.months[3].provisional, true)
})
test('test/error enrollments, waitlists, pending and future starts do not inflate new families', () => {
  const data = build({ live: [live(1, 1, '2026-01-01'), live(2, 2, '2026-01-01'), live(3, 3, '2026-12-01'), { ...live(4, 4, '2026-01-01'), status: 'waitlisted' }, { ...live(5, 5, '2026-01-01'), status: 'requested' }], events: [{ signup_id: 1, details: { reason: 'test' } }, { signup_id: 2, event_type: 'canceled_enrollment_error_suppressed' }] })
  assert.equal(data.excludedRecords, 2)
  assert.equal(data.months[0].newFamilies, null)
})
test('undated cancellations retain the first start without inventing the end or a later new family', () => {
  const data = build({ live: [{ ...live(1, 1, '2026-01-01'), status: 'cancelled' }, live(2, 1, '2026-03-01')] })
  assert.equal(data.months[0].newFamilies, 1)
  assert.equal(data.months[0].canceledFamilies, 0)
  assert.equal(data.months[2].newFamilies, 0)
  assert.equal(data.undatedCancellations, 1)
  assert.equal(data.months[1].provisional, true)
})
test('effective cancellation date wins over action date; canceled swap is resolved from its audit event', () => {
  const data = build({ live: [{ ...live(1, 1, '2025-12-01'), status: 'cancelled' }, { ...live(2, 2, '2025-12-01'), status: 'cancelled' }, live(3, 2, '2026-02-01')], events: [
    { signup_id: 1, event_type: 'enrollment_cancelled_immediately', after_value: { cancelEffectiveDate: '2026-02-01' }, occurred_on: '2026-01-31' },
    { signup_id: 2, event_type: 'enrollment_class_swapped', details: { effectiveDate: '2026-02-01' } },
  ] })
  assert.equal(data.months[0].canceledFamilies, 0)
  assert.equal(data.months[1].canceledFamilies, 1)
  assert.equal(data.undatedCancellations, 0)
})
test('rescinded scheduled cancellations cannot terminate confirmed enrollments', () => {
  const data = build({ live: [live(1, 1, '2025-12-01')], events: [{ signup_id: 1, event_type: 'enrollment_cancellation_scheduled', after_value: { cancelEffectiveDate: '2026-02-01' } }] })
  assert.equal(data.months[1].lossRate, 0)
})
test('current month excludes future cancellations; pauses remain enrolled and completion ends service', () => {
  const data = build({ live: [live(1, 1, '2025-12-01', '2026-04-20'), { ...live(2, 2, '2025-12-01'), status: 'paused', pause_date: '2026-02-01' }, { ...live(3, 3, '2025-12-01'), status: 'completed', program_end: '2026-03-31' }] })
  assert.equal(data.months[3].canceledFamilies, 1)
  assert.equal(data.months[3].lossRate, 33.33)
  assert.equal(data.months[3].partial, true)
})
test('invalid dates and unresolved owners are reported; calendar uses local date and resets in January', () => {
  const data = build({ historical: [historical(null, '2026-01-01'), historical(1, '2026-02-30')] })
  assert.equal(data.unresolvedRecords, 2)
  assert.ok(data.months.every(row => row.provisional && row.lossRate === null))
  assert.equal(buildEnrollmentTrend({}, new Date('2026-11-01T02:00:00Z')).months.length, 10)
  assert.equal(buildEnrollmentTrend({}, new Date('2027-01-01T05:00:00Z')).months.length, 1)
})
test('single bulk read is facility scoped and read-only; database failures propagate with rollback', async () => {
  const calls = [], client = { query: async (sql, params) => { calls.push({ sql, params }); return { rows: [] } }, release: () => calls.push({ sql: 'release' }) }
  await loadEnrollmentTrend({ connect: async () => client }, 7, at('2026-04-15'))
  assert.match(calls[0].sql, /REPEATABLE READ READ ONLY/)
  assert.equal(calls.filter(c => c.sql.includes('new-admin:enrollment-trend')).length, 1)
  assert.equal(calls.find(c => c.params)?.params[0], 7)
  const failure = { ...client, query: async sql => { calls.push({ sql }); if (sql.includes('new-admin:enrollment-trend')) throw new Error('offline'); return { rows: [] } } }
  await assert.rejects(loadEnrollmentTrend({ connect: async () => failure }, 7), /offline/)
  assert.equal(calls.at(-2).sql, 'ROLLBACK')
  assert.equal(calls.at(-1).sql, 'release')
})

test('an uncertain final imported spell cannot turn an earlier cancellation into a confirmed monthly loss', () => {
  const data = build({ historical: [historical(1, '2025-12-01', '2026-02-01'), historical(1, '2026-02-03')] })
  assert.equal(data.months[1].canceledFamilies, 0)
  assert.equal(data.months[1].provisional, true)
})
test('historical trials do not create families or extend enrollment coverage', () => {
  const data = build({ historical: [{ ...historical(1, '2026-01-01'), enrollment_type: 'Trial' }] })
  assert.equal(data.historyThrough, null)
  assert.equal(data.months[0].newFamilies, null)
})
