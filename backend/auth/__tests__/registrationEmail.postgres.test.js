import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { registrationEmailExists, assertRegistrationEmailAvailable, checkGuardianInvitationStart } from '../registrationEmail.js'
import { validateRehearsalDatabaseUrl } from '../../newAdmin/migrationAudit.js'
import { createPortalFamilyMember } from '../../platform/familySignup.js'

const connectionString = process.env.NEW_ADMIN_TEST_DATABASE_URL
if (connectionString) validateRehearsalDatabaseUrl(connectionString, { nodeEnv: 'development' })

test('global email matching includes legacy, inactive and other-facility accounts and serializes concurrent registrations', { skip: !connectionString }, async () => {
  const db = new pg.Client({ connectionString }), second = new pg.Client({ connectionString })
  const schema = `registration_email_${randomUUID().replaceAll('-', '')}`
  await db.connect()
  await second.connect()
  try {
    await db.query(`CREATE SCHEMA ${schema}`)
    for (const client of [db, second]) await client.query(`SET search_path TO ${schema}`)
    await db.query('CREATE TABLE app_user (id bigint, facility_id bigint, email text, username text, is_active boolean)')
    await db.query('CREATE TABLE member (id bigint, facility_id bigint, email text, is_active boolean)')
    await db.query('CREATE TABLE account_invite (invite_type text, invitee_email text, pending_family_id bigint, used_at timestamptz, expires_at timestamptz)')
    await db.query(`INSERT INTO app_user VALUES (1, 99, ' Parent@Example.Test ', 'parent', false)`)
    await db.query(`INSERT INTO member VALUES (2, 99, ' Legacy@Example.Test ', false), (3, 1, NULL, true)`)
    assert.equal(await registrationEmailExists(db, ' PARENT@example.test '), true)
    assert.equal(await registrationEmailExists(db, 'legacy@example.test'), true)
    assert.equal(await registrationEmailExists(db, 'new@example.test'), false)

    await db.query('BEGIN')
    await assertRegistrationEmailAvailable(db, 'new@example.test')
    await db.query(`INSERT INTO member VALUES (4, 1, 'NEW@example.test', true)`)
    const firstPid = Number((await db.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
    const secondPid = Number((await second.query('SELECT pg_backend_pid() AS pid')).rows[0].pid)
    await second.query('BEGIN')
    let settled = false
    const rejected = assert.rejects(async () => {
      try { await assertRegistrationEmailAvailable(second, ' new@example.test ') }
      finally { settled = true }
    }, { code: 'EXISTING_ACCOUNT_LOGIN_REQUIRED', statusCode: 409 })
    // Ensure the second connection is actually waiting on the identity lock.
    let blocked = false
    for (let attempt = 0; attempt < 100 && !blocked; attempt++) {
      blocked = (await db.query('SELECT $1::int=ANY(pg_blocking_pids($2)) AS blocked', [firstPid, secondPid])).rows[0].blocked
    }
    assert.equal(blocked, true)
    assert.equal(settled, false)
    await db.query('COMMIT')
    await rejected
    await second.query('ROLLBACK')
    assert.equal(Number((await db.query('SELECT count(*) FROM member WHERE lower(btrim(email))=$1', ['new@example.test'])).rows[0].count), 1)
    await db.query(`INSERT INTO account_invite VALUES
      ('minor_guardian', 'grandparent@example.test', 1, now(), NULL),
      ('minor_guardian', 'grandparent@example.test', 2, NULL, now() - interval '1 hour'),
      ('lead', 'grandparent@example.test', 3, NULL, NULL)`)
    await db.query('BEGIN')
    assert.equal(await checkGuardianInvitationStart(db, 'Grandparent@example.test', 'grandparent@example.test'), null)
    await db.query(`INSERT INTO account_invite VALUES ('minor_guardian',' Grandparent@Example.TEST ',4,NULL,NULL)`)
    await second.query('BEGIN')
    const retry = assert.rejects(checkGuardianInvitationStart(second, 'grandparent@example.test'), {
      code: 'GUARDIAN_INVITE_PENDING', statusCode: 409,
    })
    await db.query('COMMIT')
    await retry
    await second.query('ROLLBACK')
    await db.query(`
      CREATE TABLE facility (id bigint, timezone text);
      INSERT INTO facility VALUES (1, 'America/New_York');
      CREATE TABLE family_member (family_id bigint, member_id bigint, is_active boolean);
      ALTER TABLE member ADD COLUMN family_id bigint, ADD COLUMN first_name text, ADD COLUMN last_name text, ADD COLUMN date_of_birth date;
      INSERT INTO member VALUES (5, 1, 'guardian@example.test', true, 17, 'Reach', 'Test', '1990-01-01'),
        (6, 1, NULL, true, 17, ' Alex  Jo ', ' Test ', CURRENT_DATE - interval '8 years');
      INSERT INTO family_member VALUES (17, 5, true), (17, 6, true);`)
    const birthDate = (await db.query('SELECT date_of_birth::text AS dob FROM member WHERE id=6')).rows[0].dob
    await db.query('BEGIN')
    await assert.rejects(createPortalFamilyMember(db, {
      facilityId: 1, familyId: 17, responsibleMember: {email:'guardian@example.test'}, legalGuardianMemberId:5,
      input:{ firstName:'alex jo', lastName:'TEST', dateOfBirth:birthDate, email:' GUARDIAN@EXAMPLE.TEST ' },
    }), {statusCode:409, message:/already exists in this family/})
    await db.query('ROLLBACK')
  } finally {
    await db.query('ROLLBACK')
    await second.query('ROLLBACK')
    await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await db.end()
    await second.end()
  }
})
