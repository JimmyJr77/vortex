import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import pg from 'pg'
import { kinSmsYes, kinSmsNo, syncKinSmsConsent } from '../leadKinSmsConsent.js'
import { smsPreferenceStatus, readSmsPreferences, changeSmsPreference } from '../leadSmsConsent.js'
import { validateRehearsalDatabaseUrl } from '../migrationAudit.js'
import { fixtureSubmission } from './leadKinSmsConsent.test.js'

const connectionString = process.env.NEW_ADMIN_TEST_DATABASE_URL
if (connectionString) validateRehearsalDatabaseUrl(connectionString, { nodeEnv: 'development' })
test('source consent is idempotent, phone-bound, facility-bound, and cannot clear opt-outs or create leads',
  { skip: !connectionString }, async () => {
    const db = new pg.Client({ connectionString })
    await db.connect()
    const schema = 'kin_consent_' + randomBytes(6).toString('hex')
    try {
      await db.query('BEGIN')
      await db.query(`CREATE SCHEMA ${schema}`)
      await db.query(`SET LOCAL search_path=${schema}`)
      await db.query(`CREATE TABLE facility(id bigint PRIMARY KEY);
        CREATE TABLE app_user(id bigint PRIMARY KEY);
        CREATE TABLE registrations(id bigint PRIMARY KEY,facility_id bigint,phone text,archived boolean DEFAULT false,
          merged_into_registration_id bigint);
        CREATE TABLE lead_kin_contact(facility_id bigint,location_id text,contact_id text,registration_id bigint,
          imported boolean DEFAULT true, sales_snapshot jsonb);
        INSERT INTO facility VALUES(1),(2);
        INSERT INTO registrations VALUES(148,1,'2025550127',false,null),(149,2,'2025550127',false,null),
          (150,1,'2025550128',false,null);
        INSERT INTO lead_kin_contact VALUES(1,'location','kin-parent',148),(2,'location','kin-parent',149);`)
      for (const migration of ['905_lead_sms_consent', '906_lead_kin_sms_consent']) {
        await db.query(await readFile(new URL('../../migrations/' + migration + '.sql', import.meta.url), 'utf8'))
      }
      const query = (sql, params) => db.query({ BEGIN: 'SAVEPOINT receipt', COMMIT: 'RELEASE SAVEPOINT receipt',
        ROLLBACK: 'ROLLBACK TO SAVEPOINT receipt' }[sql] || sql, params)
      let sources = [fixtureSubmission()]
      let providerPhone = '+12025550127'
      const request = async (_connection, path, body) => {
        assert.equal(body, undefined, 'Consent sync is read-only in KIN')
        if (path.startsWith('/forms/submissions?')) {
          assert.equal(new URLSearchParams(path.split('?')[1]).get('formId'), 'fb-location')
          return { submissions: sources, meta: { nextPage: null } }
        }
        assert.equal(path, '/contacts/kin-parent')
        return { contact: { id: 'kin-parent', locationId: 'location', phone: providerPhone } }
      }
      const sync = () => syncKinSmsConsent({ query }, 1, { locationId: 'location' }, request,
        { now: Date.parse('2026-12-23T00:00:00Z') })
      const consent = async () => (await query('SELECT sms_inquiry_consent_at,sms_inquiry_consent_phone FROM registrations WHERE id=148')).rows[0]
      const status = async () => smsPreferenceStatus((await readSmsPreferences({ query }, 1, [providerPhone])).get(providerPhone),
        Boolean((await consent()).sms_inquiry_consent_at))
      providerPhone = '+12025550128'
      assert.equal(await sync(), 0, 'A reassigned KIN phone cannot grant the original lead consent')
      providerPhone = '+12025550127'
      assert.equal(await sync(), 1)
      assert.equal(await sync(), 0)
      assert.equal((await consent()).sms_inquiry_consent_phone, providerPhone)
      assert.equal(await status(), 'opted_in')
      assert.equal((await query('SELECT sms_inquiry_consent_at FROM registrations WHERE id=149')).rows[0].sms_inquiry_consent_at, null)
      sources = [fixtureSubmission(kinSmsNo, 'declined')]
      sources[0].others.facebookLeadSubmissionDetails.created_time = '2026-12-22T19:00:00Z'
      assert.equal(await sync(), 1)
      assert.equal(await status(), 'opted_out')
      sources = [fixtureSubmission(kinSmsYes, 'later-yes')]
      sources[0].others.facebookLeadSubmissionDetails.created_time = '2026-12-22T20:00:00Z'
      assert.equal(await sync(), 1)
      assert.equal(await status(), 'opted_out', 'A later KIN Yes cannot clear the saved opt-out')
      await changeSmsPreference({ query }, { facilityId: 1, phone: providerPhone, optedIn: false,
        source: 'twilio', messageSid: 'SM' + '1'.repeat(32) })
      sources = [fixtureSubmission(kinSmsYes, 'carrier-blocked')]
      assert.equal(await sync(), 1)
      assert.equal(await status(), 'carrier_blocked')
      await query('UPDATE registrations SET phone=$1 WHERE id=148', ['2025550129'])
      sources = [fixtureSubmission(kinSmsYes, 'changed-vortex-phone')]
      assert.equal(await sync(), 0)
      assert.equal((await query('SELECT count(*)::int AS count FROM registrations')).rows[0].count, 3)
      assert.equal((await query('SELECT count(*)::int AS count FROM lead_kin_sms_consent')).rows[0].count, 4)
    } finally {
      await db.query('ROLLBACK')
      await db.end()
    }
  })
