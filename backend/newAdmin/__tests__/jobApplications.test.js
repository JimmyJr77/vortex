import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import express from 'express'
import pg from 'pg'
import { normalizePhoneNumber } from '../../phoneNumbers.js'
import { jobApplicationInput, registerPublicJobApplicationRoutes } from '../jobApplications.js'
import { jobApplicationResume, MAX_RESUME_BYTES } from '../jobApplicationResume.js'
import { validateRehearsalDatabaseUrl } from '../migrationAudit.js'
import { registerNewAdminRoutes } from '../registerRoutes.js'

const connectionString = process.env.NEW_ADMIN_TEST_DATABASE_URL
if (connectionString) validateRehearsalDatabaseUrl(connectionString, { nodeEnv: 'development' })

const sharedRatings = {
  plyometrics: 1, strengthTraining: 2, speedAgility: 2, hiit: 1, tumbling: 5, trampoline: 4, acro: 1, dance: 1,
}

const legacyRatings = { ...sharedRatings, womensArtisticGymnastics: 3, mensArtisticGymnastics: 2 }
const currentRatings = {
  ...sharedRatings, beam: 4, bar: 3, parallelBars: 2, unevenBars: 4, vault: 4,
  rings: 2, pommelHorse: 1, floor: 5, parkour: 3, ninja: 2,
}

function application(ratings = currentRatings) {
  return {
    requestId: randomUUID(), firstName: 'Taylor', lastName: 'Morgan', email: 'taylor@example.com',
    phone: '+1 (202) 555-0101', role: 'both', availability: 'Saturday mornings', coachedChildren: true,
    ageGroups: ['8_11', '5_7'], youthCoachingDetails: 'Taught beginner tumbling and youth strength classes.',
    ratings,
    certificationKeys: ['first_aid', 'cpr_aed'], certifications: 'Local coaching course',
    employmentType: 'part_time', earliestStartDate: '2030-08-15', resumeUrl: 'https://example.com/resume',
  }
}

const resumeBytes = Buffer.from('%PDF-1.4\nSynthetic coaching resume\n%%EOF')
const resumeFile = { name: 'Coaching résumé.pdf', contentBase64: resumeBytes.toString('base64') }

test('résumé validation checks document contents, size, filenames, and input fields', () => {
  const parsed = jobApplicationResume(resumeFile)
  assert.deepEqual(parsed.bytes, resumeBytes)
  assert.equal(parsed.metadata.name, resumeFile.name)
  assert.equal(parsed.metadata.type, 'application/pdf')
  assert.equal(parsed.metadata.size, resumeBytes.length)
  assert.match(parsed.metadata.sha256, /^[a-f0-9]{64}$/)
  assert.deepEqual(jobApplicationResume(null), { metadata: null, bytes: null })
  assert.equal(jobApplicationResume({ ...resumeFile, name: '../../private/resume.pdf' }).metadata.name, 'resume.pdf')
  for (const file of [
    { ...resumeFile, name: 'resume.html' },
    { ...resumeFile, contentBase64: Buffer.from('<script>bad()</script>').toString('base64') },
    { ...resumeFile, contentBase64: 'not-base64' },
    { ...resumeFile, contentBase64: '' },
    { ...resumeFile, name: 'resume.docx' },
  ]) assert.throws(() => jobApplicationResume(file))
  assert.throws(() => jobApplicationResume({ ...resumeFile,
    contentBase64: Buffer.alloc(MAX_RESUME_BYTES + 1).toString('base64') }), { statusCode: 413 })
  assert.throws(() => jobApplicationInput({ ...application(), resumeFile: { ...resumeFile, downloadUrl: '/public' } }), { statusCode: 400 })
  assert.equal(jobApplicationInput({ ...application(), role: 'gymnastics_director', resumeFile }).role, 'gymnastics_director')
})

test('job applications keep US formatting and accept international contacts only with a country code', () => {
  const body = application()
  for (const [phone, expected] of [
    ['2025550101', '202-555-0101'],
    ['+1 (202) 555-0101', '202-555-0101'],
    [' +852 5123 4567 ', '+85251234567'],
    ['+852-5123-4567', '+85251234567'],
    ['+44 (20) 7946-0958', '+442079460958'],
    ['+33 1 23 45 67 89', '+33123456789'],
  ]) {
    assert.equal(jobApplicationInput({ ...body, phone }).phone, expected)
    assert.equal(jobApplicationInput({ ...body, phone: expected }).phone, expected)
  }
  assert.equal(normalizePhoneNumber('+852 5123 4567'), null)
  for (const phone of [
    '5123 4567', '852 5123 4567', '+852 5123 456', '+852 5123 45678', '+1 202 555 010',
    '+0 123 456 7890', '++852 5123 4567', 'call +852 5123 4567', '+852 5123 4567 ext 9', '+4412345678901234',
  ]) assert.throws(() => jobApplicationInput({ ...body, phone }), { statusCode: 400, message: /country code/ })
})

test('job application validation requires the youth coaching details that apply and integer ratings for every discipline', () => {
  const body = application()
  const input = jobApplicationInput(body)
  assert.equal(input.phone, '202-555-0101')
  assert.deepEqual(input.ageGroups, ['5_7', '8_11'])
  assert.deepEqual(input.certificationKeys, ['cpr_aed', 'first_aid'])

  for (const invalid of [
    { ageGroups: [] },
    { youthCoachingDetails: '  ' },
    { coachedChildren: 'true' },
    { ratings: { ...body.ratings, acro: undefined } },
    { ratings: { ...body.ratings, acro: 6 } },
    { ratings: { ...body.ratings, acro: '3' } },
    { certificationKeys: ['unknown'] },
    { earliestStartDate: '2030-02-30' },
    { resumeUrl: 'https://user:password@example.com/resume' },
    { availability: 'a'.repeat(1001) },
    { facilityId: 2 },
  ]) assert.throws(() => jobApplicationInput({ ...body, ...invalid }), { statusCode: 400 })

  const newCoach = jobApplicationInput({ ...body, coachedChildren: false, ageGroups: undefined,
    youthCoachingDetails: undefined, certificationKeys: undefined, certifications: undefined })
  assert.deepEqual(newCoach.ageGroups, [])
  assert.equal(newCoach.youthCoachingDetails, null)
  assert.deepEqual(newCoach.certificationKeys, [])
})

test('job applications require a complete current or previous ratings catalog', () => {
  assert.throws(() => jobApplicationInput({ ...application(), ratings: undefined }), { statusCode: 400 })
  assert.throws(() => jobApplicationInput({ ...application(), source: 'email' }), { statusCode: 400 })
  assert.deepEqual(jobApplicationInput(application(currentRatings)).ratings, currentRatings)
  assert.deepEqual(jobApplicationInput(application(legacyRatings)).ratings, legacyRatings)

  for (const ratings of [
    sharedRatings,
    { ...currentRatings, unevenBars: undefined },
    { ...currentRatings, ninja: 2.5 },
    { ...currentRatings, rings: 0 },
    { ...currentRatings, womensArtisticGymnastics: 3 },
    { ...legacyRatings, mensArtisticGymnastics: undefined },
    { ...legacyRatings, mensArtisticGymnastics: '2' },
    { ...legacyRatings, parkour: 3 },
  ]) assert.throws(() => jobApplicationInput(application(ratings)), { statusCode: 400 })
})

test('job applications are replay-safe and staff can read/update only their own facility', { skip: !connectionString }, async (t) => {
  const schema = `job_applications_${randomBytes(6).toString('hex')}`
  const adminDb = new pg.Client({ connectionString })
  await adminDb.connect()
  t.after(async () => {
    await adminDb.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await adminDb.end()
  })
  await adminDb.query(`CREATE SCHEMA ${schema}`)
  const db = new pg.Pool({ connectionString, options: `-c search_path=${schema}` })
  t.after(() => db.end())
  await db.query(`
    CREATE TABLE facility (id BIGINT PRIMARY KEY);
    INSERT INTO facility VALUES (1), (2);
    CREATE TABLE new_admin_public_lead_facility (
      singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton = TRUE),
      facility_id BIGINT NOT NULL REFERENCES facility(id)
    );
  `)
  await db.query(await readFile(new URL('../../migrations/876_job_applications.sql', import.meta.url), 'utf8'))
  const resumeMigration = await readFile(new URL('../../migrations/889_job_application_resumes.sql', import.meta.url), 'utf8')
  await db.query(resumeMigration)
  await db.query(resumeMigration)

  const app = express()
  registerPublicJobApplicationRoutes(app, db)
  app.use(express.json({ limit: '10mb' }))
  // Provide canonical identities at the authorization boundary, as server.js does after sign-in.
  app.use('/api/admin/new-admin', (req, _res, next) => {
    req.canonicalAccess = { userId: 17, facilityId: req.get('x-test-facility') === '2' ? 2 : 1, portalAccess: { admin: true } }
    req.newAdminPermissions = new Map([['admin_access.manage', req.get('x-test-role') === 'manager']])
    next()
  })
  registerNewAdminRoutes(app, db, { jwtSecret: 'job-application-test-secret' })
  const server = await new Promise((resolve, reject) => {
    const handle = app.listen(0, '127.0.0.1', () => resolve(handle))
    handle.on('error', reject)
  })
  t.after(() => new Promise(resolve => server.close(resolve)))

  const origin = `http://127.0.0.1:${server.address().port}`
  const headers = { 'Content-Type': 'application/json' }
  const submit = body => fetch(`${origin}/api/public/job-applications`, { method: 'POST', headers, body: JSON.stringify(body) })
  const staff = (path, options = {}) => fetch(`${origin}/api/admin/new-admin/job-applications${path}`, {
    ...options,
    headers: { ...headers, 'x-test-role': 'manager', ...options.headers },
  })

  const body = { ...application(), phone: '+852 5123 4567', role: 'gymnastics_director', resumeFile }
  assert.equal((await submit(body)).status, 503)
  await db.query('INSERT INTO new_admin_public_lead_facility(facility_id) VALUES(1)')
  assert.equal((await submit({ ...body, availability: 'a'.repeat(9 * 1024 * 1024) })).status, 413)
  assert.equal((await submit({ ...body, phone: '+852 5123' })).status, 400)
  const responses = await Promise.all([submit(body), submit({ ...body, phone: '+85251234567' })])
  assert.deepEqual(responses.map(response => response.status), [200, 200])
  const receipts = await Promise.all(responses.map(response => response.json()))
  const { id } = receipts[0].data
  assert.deepEqual(receipts, [{ success: true, data: { id } }, { success: true, data: { id } }])
  assert.equal((await submit({ ...body, availability: 'Sunday' })).status, 409)
  assert.equal((await submit({ ...body, resumeFile: { ...resumeFile,
    contentBase64: Buffer.from('%PDF-1.4\nDifferent resume\n%%EOF').toString('base64') } })).status, 409)

  const olderFormResponse = await submit(application(legacyRatings))
  assert.equal(olderFormResponse.status, 200)
  const { data: { id: olderFormId } } = await olderFormResponse.json()
  assert.deepEqual((await (await staff(`/${olderFormId}`)).json()).data.ratings, legacyRatings)
  assert.equal((await staff(`/${olderFormId}/resume`)).status, 404)
  assert.equal((await staff(`/${id}/resume`, { headers: { 'x-test-role': 'viewer' } })).status, 403)
  assert.equal((await staff(`/${id}/resume`, { headers: { 'x-test-facility': '2' } })).status, 404)
  const downloaded = await staff(`/${id}/resume`)
  assert.equal(downloaded.status, 200)
  assert.equal(downloaded.headers.get('Content-Type'), 'application/pdf')
  assert.equal(downloaded.headers.get('Cache-Control'), 'private, no-store')
  assert.equal(downloaded.headers.get('X-Content-Type-Options'), 'nosniff')
  assert.match(downloaded.headers.get('Content-Disposition'), /^attachment;/)
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), resumeBytes)
  assert.equal((await fetch(`${origin}/api/public/job-applications/${id}/resume`)).status, 404)

  assert.equal((await staff('', { headers: { 'x-test-role': 'viewer' } })).status, 403)
  const list = await staff('?pageSize=1')
  assert.equal(list.headers.get('Cache-Control'), 'private, no-store')
  const { data: page } = await list.json()
  assert.equal(page.total, 2)
  assert.equal(page.rows[0].status, 'new')
  assert.equal(page.rows[0].source, 'online')
  assert.equal(Object.hasOwn(page.rows[0], 'ratings'), false)
  assert.equal((await staff(`/${id}`, { headers: { 'x-test-facility': '2' } })).status, 404)
  assert.deepEqual((await (await staff('', { headers: { 'x-test-facility': '2' } })).json()).data.rows, [])

  const edit = { method: 'PATCH', body: JSON.stringify({ status: 'interview' }) }
  assert.equal((await staff(`/${id}`, { ...edit, headers: { 'x-test-facility': '2' } })).status, 404)
  assert.equal((await staff(`/${id}`, { ...edit, headers: { 'x-test-role': 'viewer' } })).status, 403)
  const updated = await staff(`/${id}`, edit)
  assert.equal(updated.headers.get('Cache-Control'), 'private, no-store')
  const { data: detail } = await updated.json()
  assert.equal(detail.status, 'interview')
  assert.equal(detail.phone, '+85251234567')
  assert.deepEqual(detail.ratings, body.ratings)
  assert.deepEqual(detail.certificationKeys, ['cpr_aed', 'first_aid'])
  assert.equal(detail.certifications, body.certifications)
  assert.equal(detail.resumeFile.name, resumeFile.name)
  assert.equal(detail.resumeFile.size, resumeBytes.length)
  assert.equal(Object.hasOwn(detail.resumeFile, 'contentBase64'), false)
  assert.equal(Object.hasOwn(detail, 'resume_data'), false)
  assert.equal(Object.hasOwn(detail, 'requestId'), false)
  assert.equal((await (await staff(`/${id}`)).json()).data.status, 'interview')

  await t.test('staff record an emailed CV without self ratings for their own facility only', async () => {
    const emailed = {
      requestId: randomUUID(), firstName: 'Alex', lastName: 'Lee', email: 'alex@example.com',
      phone: '+852 5123 4567', role: 'gymnastics_director', directorOpening: 'experienced',
      receivedDate: '2026-12-23', resumeFile, additionalInfo: 'Available for an interview.',
    }
    const facilityTwo = { 'x-test-facility': '2' }
    const record = (changes = {}, headers = {}) => staff('', {
      method: 'POST', body: JSON.stringify({ ...emailed, ...changes }), headers: { ...facilityTwo, ...headers },
    })
    assert.equal((await record({}, { 'x-test-role': 'viewer' })).status, 403)
    for (const change of [
      { facilityId: 1 }, { recordedByUserId: 5 }, { status: 'interview' }, { ratings: currentRatings },
      { phone: 'invalid' }, { receivedDate: '2026-02-29' }, { role: 'both' },
      { resumeFile: { ...resumeFile, contentBase64: Buffer.from('invalid').toString('base64') } },
    ]) assert.equal((await record(change)).status, 400)
    const saved = await record()
    assert.equal(saved.status, 200)
    assert.equal(saved.headers.get('Cache-Control'), 'private, no-store')
    const { data: receipt } = await saved.json()
    assert.deepEqual((await (await record()).json()).data, receipt)
    assert.equal((await record({ additionalInfo: 'Changed' })).status, 409)
    const path = `/${receipt.id}`
    assert.equal((await staff(path)).status, 404)
    assert.equal((await staff(path + '/resume')).status, 404)
    const { data: list } = await (await staff('', { headers: facilityTwo })).json()
    assert.equal(list.total, 1)
    assert.equal(list.rows[0].source, 'email')
    const { data: savedDetail } = await (await staff(path, { headers: facilityTwo })).json()
    assert.equal(savedDetail.source, 'email')
    assert.equal(savedDetail.status, 'new')
    assert.equal(savedDetail.phone, '+85251234567')
    assert.equal(savedDetail.recordedByUserId, 17)
    assert.equal(savedDetail.directorOpening, 'experienced')
    assert.equal(savedDetail.coachedChildren, null)
    assert.equal(savedDetail.availability, null)
    assert.deepEqual(savedDetail.ratings, {})
    assert.equal(savedDetail.resumeFile.contentBase64, undefined)
    const file = await staff(path + '/resume', { headers: facilityTwo })
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), resumeBytes)
  })
})
