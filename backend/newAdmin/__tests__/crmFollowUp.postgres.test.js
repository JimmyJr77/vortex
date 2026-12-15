import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import pg from 'pg'
import { loadCrmCommunications, recordCrmFollowUpLink, reviewCrmFollowUp,
  saveCrmEmailPreference, sendCrmFollowUp, unsubscribeCrmFollowUp } from '../crmFollowUp.js'
import { validateRehearsalDatabaseUrl } from '../migrationAudit.js'

const connectionString = process.env.NEW_ADMIN_TEST_DATABASE_URL
if (connectionString) validateRehearsalDatabaseUrl(connectionString, { nodeEnv: 'development' })

test('CRM consent, review, send receipt, and tracked links keep scope and handle stale or duplicate sends',
  { skip: !connectionString }, async t => {
    const schema = `follow_up_${randomBytes(6).toString('hex')}`
    const admin = new pg.Pool({ connectionString })
    await admin.query(`CREATE SCHEMA "${schema}"`)
    const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}` })
    t.after(async () => { await pool.end(); await admin.query(`DROP SCHEMA "${schema}" CASCADE`); await admin.end() })
    await pool.query(`CREATE TABLE facility(id bigint PRIMARY KEY,timezone text);
      CREATE TABLE app_user(id bigint PRIMARY KEY,facility_id bigint,full_name text,email text);
      CREATE TABLE family(id bigint PRIMARY KEY,facility_id bigint);
      CREATE TABLE family_member(member_id bigint,family_id bigint,is_active boolean);
      CREATE TABLE family_billing_account(family_id bigint,payer_member_id bigint,is_active boolean);
      CREATE TABLE member(id bigint PRIMARY KEY,facility_id bigint,family_id bigint,date_of_birth date,
        first_name text,last_name text,email text,is_active boolean);
      CREATE TABLE registrations(id bigint PRIMARY KEY,facility_id bigint,email text,submitter_role text,
        athlete_age integer,converted_member_id bigint,member_id bigint,newsletter_opt_in boolean,archived boolean,
        first_contacted_at timestamptz,last_contacted_date date,contacted boolean,lead_status text DEFAULT 'new',
        created_at timestamptz DEFAULT '2020-02-01',updated_at timestamptz);
      CREATE TABLE account_invite(id bigint PRIMARY KEY,facility_id bigint,registration_id bigint);
      INSERT INTO facility VALUES (1,'America/New_York'),(2,'America/New_York');
      INSERT INTO app_user VALUES(11,1,'Staff One','staff@example.test'),(12,1,'Staff Two','staff2@example.test');
      INSERT INTO family VALUES(20,1);
      INSERT INTO member VALUES(90,1,20,'1980-01-01','Parent','Example','parent@example.test',TRUE);
      INSERT INTO family_member VALUES(90,20,TRUE);
      INSERT INTO family_billing_account VALUES(20,90,TRUE);
      INSERT INTO registrations(id,facility_id,email,submitter_role,newsletter_opt_in,member_id) VALUES
      (1,1,'parent@example.test','Parent/Guardian',TRUE,90),
      (2,1,'other@example.test','Parent/Guardian',TRUE,NULL),
      (3,2,'foreign@example.test','Parent/Guardian',TRUE,NULL),
      (4,1,'booked@example.test','Parent/Guardian',TRUE,NULL)`)
    for (const filename of ['044_email_deliverability.sql', '891_crm_follow_up.sql']) {
      await pool.query(await readFile(new URL(`../../migrations/${filename}`, import.meta.url), 'utf8'))
    }
    await pool.query("UPDATE registrations SET newsletter_consent_at=now(),newsletter_consent_email=email WHERE id=4")
    const loadLifecycle = async (db, facility, kind, contactId) => {
      const table = { member: 'member', lead: 'registrations', family: 'family' }[kind]
      const { rowCount } = await db.query(`SELECT id FROM ${table} WHERE facility_id=$1 AND id=$2`, [facility, contactId])
      if (!rowCount) throw Object.assign(new Error('Not found'), { statusCode: 404 })
      return { name: 'Example Parent', lifecycle: contactId === 4 ? 'trial_booked' : 'inquiry' }
    }
    const disabled = { loadLifecycle, isSendingEnabled: () => false }
    const enabled = { loadLifecycle, isSendingEnabled: () => true }
    const contact = { facilityId: 1, userId: 11, kind: 'lead', id: 1 }
    const subject = { facilityId: 1, userId: 11, variant: 'inquiry', leadIds: [1] }
    const saved = await loadCrmCommunications(pool, contact, disabled)
    assert.equal(saved.preference.status, 'unknown', 'prechecked legacy values never grant sending permission')
    assert.equal(saved.preference.source, 'legacy_inquiry_form')
    assert.equal((await reviewCrmFollowUp(pool, subject, disabled)).reviewId, null)
    assert.equal((await reviewCrmFollowUp(pool, { ...subject, variant: 'trial', leadIds: [4] }, disabled)).reviewId, null)
    assert.equal((await reviewCrmFollowUp(pool, { ...subject, leadIds: [4] }, disabled)).reviewId, null)
    await assert.rejects(reviewCrmFollowUp(pool, { ...subject, leadIds: [3] }, disabled), { statusCode: 404 })
    await assert.rejects(saveCrmEmailPreference(pool, { ...contact, email: 'incorrect@example.test',
      status: 'opted_in', evidence: 'Parent asked by phone.' }, disabled), { statusCode: 409 })
    await saveCrmEmailPreference(pool, { ...contact, email: 'parent@example.test',
      status: 'opted_in', evidence: 'Parent asked by phone.' }, disabled)

    const reviewed = await reviewCrmFollowUp(pool, { ...subject,
      targets: [{ kind: 'lead', id: 1 }, { kind: 'family', id: 20 }, { kind: 'lead', id: 2 }] }, enabled)
    assert.deepEqual(reviewed.recipients.map(row => row.eligible), [true, false, false])
    assert.match(reviewed.html, /email-assets\.vortexathletics\.com/)
    assert.doesNotMatch(reviewed.html, /\/click\/|\/unsubscribe\//)
    await assert.rejects(sendCrmFollowUp(pool, { ...subject, reviewId: reviewed.reviewId },
      { ...disabled, deliver: async () => assert.fail('Disabled workflows cannot send') }), { statusCode: 409 })
    await assert.rejects(sendCrmFollowUp(pool, { ...subject, userId: 12, reviewId: reviewed.reviewId }, enabled), { statusCode: 404 })

    const secondContact = { ...contact, id: 2, email: 'other@example.test' }
    const secondSubject = { ...subject, leadIds: [2] }
    await saveCrmEmailPreference(pool, { ...secondContact, status: 'opted_in', evidence: 'Requested in person.' }, enabled)
    const revokedReview = await reviewCrmFollowUp(pool, secondSubject, enabled)
    await saveCrmEmailPreference(pool, { ...secondContact, status: 'opted_out', evidence: 'Asked not to receive these.' }, enabled)
    const noSend = async () => assert.fail('Revoked consent and changed addresses cannot send')
    const revoked = await sendCrmFollowUp(pool, { ...secondSubject, reviewId: revokedReview.reviewId }, { ...enabled, deliver: noSend })
    assert.match(revoked.recipients[0].error, /opted out/)
    await saveCrmEmailPreference(pool, { ...secondContact, status: 'opted_in', evidence: 'Confirmed opt-in by phone.' }, enabled)
    const staleReview = await reviewCrmFollowUp(pool, secondSubject, enabled)
    await pool.query("UPDATE registrations SET email='updated@example.test' WHERE id=2")
    const stale = await sendCrmFollowUp(pool, { ...secondSubject, reviewId: staleReview.reviewId }, { ...enabled, deliver: noSend })
    assert.match(stale.recipients[0].error, /recipient changed/i)
    assert.equal((await loadCrmCommunications(pool, secondContact, enabled)).preference.status, 'unknown')

    let outbound
    const deliver = async message => { outbound = message; return { sent: true, messageId: 'mocked-provider-id' } }
    const separateReview = await reviewCrmFollowUp(pool, subject, enabled)
    const results = await Promise.all([reviewed, separateReview].map(draft =>
      sendCrmFollowUp(pool, { ...subject, reviewId: draft.reviewId }, { ...enabled, deliver })))
    assert.deepEqual(results.map(result => result.recipients[0].status).sort(), ['accepted', 'skipped'])
    assert.equal(outbound.to, 'parent@example.test')
    const send = results[0].recipients[0].status === 'accepted' ? reviewed : separateReview
    const repeated = await sendCrmFollowUp(pool, { ...subject, reviewId: send.reviewId },
      { ...enabled, deliver: async () => assert.fail('Review retry cannot send again') })
    assert.equal(repeated.recipients[0].status, 'accepted')
    assert.equal((await pool.query('SELECT contacted FROM registrations WHERE id=1')).rows[0].contacted, true)
    const token = outbound.listUnsubscribeUrl.split('/').at(-1)
    assert.equal(await recordCrmFollowUpLink(pool, token, 'free_trial_02'),
      'https://vortexathletics.com/?utm_source=vortex_follow_up&utm_medium=email&utm_campaign=post_inquiry_follow_up&utm_content=link_02#open-free-trial-from-navigation')
    assert.equal(await recordCrmFollowUpLink(pool, token, 'https://example.test/another-site'), null)
    await recordCrmFollowUpLink(pool, token, 'free_trial_02')
    assert.equal(await unsubscribeCrmFollowUp(pool, token), true)
    assert.equal(await unsubscribeCrmFollowUp(pool, token), true)
    await pool.query("UPDATE registrations SET newsletter_consent_at=now(),newsletter_consent_email=email WHERE id=1")
    const family = await loadCrmCommunications(pool, { ...contact, kind: 'family', id: 20 }, enabled)
    assert.equal(family.preference.status, 'opted_out')
    assert.equal(family.preferences.filter(row => row.source === 'unsubscribe').length, 1)
    assert.equal(family.history.find(row => row.status === 'accepted').clicks.length, 1)
    assert.equal(family.history.find(row => row.status === 'accepted').messageId, 'mocked-provider-id')
  })
