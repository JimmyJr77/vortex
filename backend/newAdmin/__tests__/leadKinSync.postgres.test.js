import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import pg from 'pg'
import { syncKinLeads } from '../leadKinSync.js'
import { validateRehearsalDatabaseUrl } from '../migrationAudit.js'

const connectionString = process.env.NEW_ADMIN_TEST_DATABASE_URL
if (connectionString) validateRehearsalDatabaseUrl(connectionString, { nodeEnv: 'development' })

test('KIN pulls only selected open leads and posts mail only to the exact existing KIN contact',
  { skip: !connectionString }, async () => {
    const db = new pg.Client({ connectionString })
    await db.connect()
    const query = (sql, params) => db.query({
      BEGIN: 'SAVEPOINT kin_fixture', ROLLBACK: 'ROLLBACK TO SAVEPOINT kin_fixture',
      COMMIT: 'RELEASE SAVEPOINT kin_fixture',
    }[sql] || sql, params)
    const pool = { connect: async () => ({ query, release() {} }) }
    try {
      await db.query('BEGIN')
      for (const file of ['882_lead_trial_contact_identity', '883_lead_last_contacted_date', '888_staff_reissued_free_trials',
        '890_family_enrollment_requests', '891_crm_follow_up', '892_crm_trial_attendance', '895_account_identity_consolidation',
        '898_family_lead_pipeline', '899_lead_mailbox', '903_lead_kin_sync']) {
        await db.query(await readFile(new URL('../../migrations/' + file + '.sql', import.meta.url), 'utf8'))
      }
      const facilityId = Number((await query('SELECT id FROM facility ORDER BY id LIMIT 1')).rows[0].id)
      const unique = randomUUID()
      const locationId = 'location-' + unique
      const pipelineId = 'sales'
      const env = {
        LEAD_KIN_FACILITY_ID: String(facilityId), LEAD_KIN_LOCATION_ID: locationId,
        LEAD_KIN_PIPELINE_ID: pipelineId, LEAD_KIN_PRIVATE_TOKEN: 'fixture',
        LEAD_KIN_MIRROR_EMAIL: 'true', LEAD_KIN_NOTE_USER_ID: 'fixture-author', LEAD_MAIL_ADDRESS: 'team@example.test',
      }
      const contacts = Object.fromEntries(['new', 'existing', 'ambiguous'].map(name => [name, {
        id: name, locationId, firstName: 'Fixture', lastName: name, email: name + '-' + unique + '@example.test',
      }]))
      const seed = async email => (await query(`INSERT INTO registrations(facility_id,first_name,last_name,email,archived)
        VALUES($1,'Vortex','Fixture',$2,false) RETURNING id`, [facilityId, email])).rows[0].id
      const existing = await seed(contacts.existing.email)
      const localEmail = 'vortex-only-' + unique + '@example.test'
      const vortexOnly = await seed(localEmail)
      await seed(contacts.ambiguous.email)
      await seed(contacts.ambiguous.email)
      const opportunity = (contactId, overrides) => ({ contactId, locationId, pipelineId, status: 'open', ...overrides })
      const notes = []
      const request = async (connection, path, body, headers) => {
        assert.equal(connection.locationId, locationId)
        if (path === '/opportunities/search') {
          assert.deepEqual(body.filters, [
            { field: 'pipeline_id', operator: 'eq', value: pipelineId },
            { field: 'status', operator: 'eq', value: 'open' },
          ])
          assert.equal(body.locationId, locationId)
          return { opportunities: [
            opportunity('new'), opportunity('new'), opportunity('existing'), opportunity('ambiguous'),
            opportunity('foreign', { locationId: 'other' }), opportunity('reactivation', { pipelineId: 'other' }),
            opportunity('closed', { status: 'lost' }),
          ] }
        }
        if (path === '/notes/?locationId=' + locationId) {
          assert.equal(headers.version, 'v3')
          assert.deepEqual(Object.keys(body).sort(), ['body', 'relations', 'userId'])
          assert.equal(body.userId, env.LEAD_KIN_NOTE_USER_ID)
          notes.push(body)
          return { note: { id: 'fixture-note' } }
        }
        const key = path.split('/').pop()
        assert.equal(path, '/contacts/' + key)
        assert.ok(contacts[key], 'Only existing contacts from the matched opportunity may be read')
        assert.equal(body, undefined)
        return { contact: contacts[key] }
      }
      const sync = () => syncKinLeads(pool, facilityId, { env, request })
      assert.deepEqual(await sync(), { imported: 1, linked: 1, skipped: 1, notes: 0 })
      const links = (await query(`SELECT contact_id,registration_id,imported FROM lead_kin_contact
        WHERE facility_id=$1 AND location_id=$2 ORDER BY contact_id`, [facilityId, locationId])).rows
      assert.deepEqual(links[0], { contact_id: 'existing', registration_id: String(existing), imported: false })
      assert.equal(links[1].contact_id, 'new')
      assert.equal(links[1].imported, true)
      const registrationId = links[1].registration_id
      const source = await query(`SELECT source FROM business_acquisition WHERE record_kind='inquiry' AND record_id=$1`, [registrationId])
      assert.equal(source.rows[0].source.toLowerCase(), 'kin')
      assert.equal((await query('SELECT first_name FROM registrations WHERE id=$1', [existing])).rows[0].first_name, 'Vortex')
      const mail = async (id, email, customerEmail = email) => {
        const threadId = (await query(`INSERT INTO lead_mail_thread
          (facility_id,registration_id,contact_email,subject,review_status,unread,needs_reply)
          VALUES($1,$2,$3,'Test','linked',true,true) RETURNING id`, [facilityId, id, email])).rows[0].id
        await query(`INSERT INTO lead_mail_message
          (facility_id,thread_id,provider_message_id,direction,status,from_email,to_email,subject,body,occurred_at)
          VALUES($1,$2,$3,'incoming','received',$4,$5,'Test','<b>Class details?</b>',clock_timestamp())`,
        [facilityId, threadId, randomUUID(), customerEmail, env.LEAD_MAIL_ADDRESS])
      }
      await mail(registrationId, contacts.new.email)
      await mail(vortexOnly, localEmail)
      await mail(existing, contacts.existing.email, localEmail)
      assert.deepEqual(await sync(), { imported: 0, linked: 0, skipped: 1, notes: 1 })
      assert.equal((await sync()).notes, 0)
      assert.equal(notes.length, 1)
      assert.deepEqual(notes[0].relations, [{ objectKey: 'contact', recordId: 'new' }])
      assert.match(notes[0].body, /&lt;b&gt;Class details\?&lt;\/b&gt;/)
      assert.ok(!notes[0].body.includes(localEmail))
    } finally {
      await db.query('ROLLBACK')
      await db.end()
    }
  })
