import assert from 'node:assert/strict'
import test from 'node:test'
import { registrationEmailExists, assertRegistrationEmailAvailable, checkGuardianInvitationStart, registerRegistrationEmailRoute } from '../registrationEmail.js'
import { processFamilySignup } from '../../platform/familySignup.js'
import { createMemberStub } from '../../members/createMemberStub.js'

test('existing-email lookup normalizes input and rejects invalid input before accessing data', async () => {
  const db = { async query(sql, values) {
    assert.deepEqual(values, ['parent@example.test'])
    return { rows: [{ '?column?': 1 }] }
  } }
  assert.equal(await registrationEmailExists(db, ' Parent@Example.Test '), true)
  await assert.rejects(() => registrationEmailExists({ query: () => assert.fail('invalid email') }, 'invalid'), { statusCode: 400 })
})

test('account checks return only availability without revealing profile or account counts', async () => {
  let handler
  registerRegistrationEmailRoute({ post(path, fn) { assert.equal(path, '/api/signup/check-email'); handler = fn } }, {
    async query() { return { rows: [{ id: 42, email: 'private@example.test', first_name: 'Private' }] } },
  })
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this }, json(body) { this.body = body; return this } }
  await handler({ body: { email: 'parent@example.test' } }, res)
  assert.deepEqual(res.body, { success: true, data: { exists: true, loginRequired: true } })
  await handler({ body: {} }, res)
  assert.equal(res.statusCode, 400)
})

test('creation refuses an existing account before writing profiles, households or passwords', async () => {
  const queries = []
  const db = { async query(sql) {
    queries.push(sql)
    if (sql.includes('AS facility_date')) return { rows: [{ facility_date: '2026-12-15' }] }
    if (sql.includes('pg_advisory_xact_lock')) return { rows: [] }
    if (sql.includes('FROM app_user')) return { rows: [{ '?column?': 1 }] }
    throw new Error(`Unexpected query: ${sql}`)
  } }
  const conflict = { statusCode: 409, code: 'EXISTING_ACCOUNT_LOGIN_REQUIRED' }
  await assert.rejects(() => processFamilySignup(db, {
    primaryAdult: { firstName: 'Test', lastName: 'Parent', email: ' Parent@Example.Test ' },
  }, { facilityId: 1 }), conflict)
  await assert.rejects(() => createMemberStub(db, { facilityId: 1, email: 'parent@example.test', password: 'NewPassword123' }), conflict)
  assert.equal(queries.some(sql => /^\s*(INSERT|UPDATE|DELETE)/i.test(sql)), false)
})

test('availability checks serialize identity creation before checking the email', async () => {
  const order = []
  await assertRegistrationEmailAvailable({ async query(sql) {
    order.push(sql.includes('pg_advisory_xact_lock') ? 'lock' : 'lookup')
    return { rows: [] }
  } }, 'new@example.test')
  assert.deepEqual(order, ['lock', 'lookup'])
})

function identityFixture({ registered = [], pending = [] } = {}) {
  const checked = []
  let locked = false
  return { checked, async query(sql, args) {
    if (sql.includes('AS facility_date')) return { rows: [{ facility_date: '2026-12-15' }] }
    if (sql.includes('pg_advisory_xact_lock')) { locked = true; return { rows: [] } }
    assert.equal(locked, true)
    if (sql.includes('FROM app_user') || sql.includes('FROM account_invite')) {
      const source = sql.includes('FROM app_user') ? registered : pending
      checked.push(args[0])
      return { rows: source.includes(args[0]) ? [{}] : [] }
    }
    assert.fail('Unexpected query before identity checks finished: ' + sql)
  } }
}

test('minor registration blocks existing guardians, repeated invitations and youth identities before a household is written', async () => {
  const guardian = ' Parent@example.TEST '
  const youth = ' Youth@example.TEST '
  const conflict = { statusCode: 409, code: 'EXISTING_ACCOUNT_LOGIN_REQUIRED' }
  await assert.rejects(checkGuardianInvitationStart(identityFixture({registered: ['parent@example.test']}), guardian, youth), conflict)
  await assert.rejects(checkGuardianInvitationStart(identityFixture({pending: ['parent@example.test']}), guardian, youth), {
    statusCode: 409, code: 'GUARDIAN_INVITE_PENDING',
  })
  await assert.rejects(checkGuardianInvitationStart(identityFixture({registered: ['youth@example.test']}), guardian, youth), {
    ...conflict, additionalMemberIndex: 0,
  })
  await assert.rejects(checkGuardianInvitationStart(identityFixture(), 'not-an-address', null), {statusCode: 400})
  assert.equal(await checkGuardianInvitationStart(identityFixture(), guardian, 'parent@example.test'), null)
  assert.equal(await checkGuardianInvitationStart(identityFixture(), guardian, youth), 'youth@example.test')
})

const primaryAdult = {
  firstName: 'Test', lastName: 'Guardian', email: 'fresh@example.test', phone: '4105550101', username: 'freshguardian',
  addressStreet: '1 Way', addressCity: 'Queenstown', addressState: 'MD', addressZip: '21658',
  dateOfBirth: '1990-01-01', password: 'Sample-Password', confirmPassword: 'Sample-Password',
}
const child = { firstName: 'Avery', lastName: 'Guardian', emailSource: 'parent', dateOfBirth: '2015-03-01' }
test('a personal email collision identifies the correct family member before writing the payer or household', async () => {
  const db = identityFixture({ registered: ['casey@example.test'] })
  await assert.rejects(processFamilySignup(db, { primaryAdult, additionalMembers: [
    child, { ...child, firstName: 'Casey', emailSource: 'youth', email: ' Casey@Example.Test ' },
  ] }, {facilityId: 1}), { statusCode: 409, code: 'EXISTING_ACCOUNT_LOGIN_REQUIRED', additionalMemberIndex: 1 })
  assert.deepEqual(db.checked, ['fresh@example.test', 'casey@example.test'])
})

test('repeated profiles or personal email addresses in one submission cannot create extra records', async () => {
  const other = { ...child, firstName: 'Casey', emailSource: 'youth', email: ' FRESH@example.test ' }
  const signup = additionalMembers => processFamilySignup(identityFixture(), { primaryAdult, additionalMembers }, {facilityId: 1})
  await assert.rejects(signup([child, { ...child, firstName: ' AVERY ' }]), {statusCode: 409, additionalMemberIndex: 1})
  await assert.rejects(signup([child, other]), {statusCode: 400, additionalMemberIndex: 1})
  await assert.rejects(signup([{...other, email: 'casey@example.test'}, {...child, emailSource:'youth', email:'CASEY@example.test'}]), {
    statusCode: 400, additionalMemberIndex: 1,
  })
})
