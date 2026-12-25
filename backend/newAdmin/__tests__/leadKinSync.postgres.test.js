import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import pg from 'pg'
import { readLeadSources } from '../leadPipelineSource.js'
import { buildLeadPipeline } from '../leadPipelineModel.js'
import { saveLead } from '../leads.js'
import { projectSalesCard, updateCard } from '../leadSalesBoard.js'
import { syncKinLeads } from '../leadKinSync.js'
import { validateRehearsalDatabaseUrl } from '../migrationAudit.js'

const connectionString = process.env.NEW_ADMIN_TEST_DATABASE_URL
if (connectionString) validateRehearsalDatabaseUrl(connectionString, { nodeEnv: 'development' })

test('KIN pulls only selected open leads and posts mail only to the exact existing KIN contact',
  { skip: !connectionString }, async t => {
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
        '898_family_lead_pipeline', '899_lead_mailbox', '901_lead_sales_board', '903_lead_kin_sync', '907_lead_kin_updates', '907_lead_kin_updates']) {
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
      contacts.existing.dateAdded = '2090-01-01T00:00:00Z'
      const localEmail = 'vortex-only-' + unique + '@example.test'
      const vortexOnly = await seed(localEmail)
      await seed(contacts.ambiguous.email)
      await seed(contacts.ambiguous.email)
      const opportunity = (contactId, overrides) => ({ id:'deal-'+contactId, contactId, locationId, pipelineId,
        pipelineStageId:'initial', status:'open', calendarEvents:[], ...overrides })
      const deal = opportunity('new')
      const notes = [], changes = []
      const request = async (connection, path, body, headers) => {
        assert.equal(connection.locationId, locationId)
        if (path === '/opportunities/pipelines?locationId=' + locationId) {
          return { pipelines: [{ id:pipelineId, locationId, stages:[
            {id:'initial',name:'New Leads'}, {id:'appointment',name:'Appointment Booked'},
            {id:'signup',name:'Pending Sign-Up'}, {id:'student',name:'New Student'}, {id:'failed',name:'Lost'},
          ] }] }
        }
        if (path === '/calendars/?locationId=' + locationId) return { calendars: [] }
        if (path.endsWith('/appointments')) return {events:path==='/contacts/new/appointments' ? deal.calendarEvents : []}
        if (path === '/contacts/search') {
          const ids = body.filters[0].filters.map(condition => condition.value)
          assert.deepEqual(ids, ['new','existing','ambiguous'])
          assert.equal(body.locationId, locationId)
          return { contacts:ids.map(id=>contacts[id]) }
        }
        if (path === '/opportunities/deal-new') {
          if (headers.method === 'PUT') {
            assert.equal(headers.version,'v4')
            changes.push(body)
            Object.assign(deal,body)
          }
          return {opportunity:{...deal}}
        }
        if (path === '/opportunities/search') {
          assert.equal(body.additionalDetails.calendarEvents, true)
          assert.deepEqual(body.filters, [
            { field: 'pipeline_id', operator: 'eq', value: pipelineId },
          ])
          assert.equal(body.locationId, locationId)
          return { opportunities: [
            deal, opportunity('new',{id:'old'}), opportunity('existing'), opportunity('ambiguous'),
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
      assert.deepEqual(await sync(), { imported: 1, linked: 1, skipped: 1, updated: 0, notes: 0 })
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
      assert.deepEqual(await sync(), { imported: 0, linked: 0, skipped: 1, updated: 0, notes: 1 })
      assert.equal((await sync()).notes, 0)
      assert.equal(notes.length, 1)
      assert.deepEqual(notes[0].relations, [{ objectKey: 'contact', recordId: 'new' }])
      assert.match(notes[0].body, /&lt;b&gt;Class details\?&lt;\/b&gt;/)
      assert.ok(!notes[0].body.includes(localEmail))

      const card = async (scope = env) => {
        const data = await readLeadSources(db, facilityId, {env:scope, sales:true, now:new Date('2026-12-26T12:00:00Z')})
        const entry = buildLeadPipeline(data).byKey.get('lead:' + registrationId)
        return projectSalesCard(entry, null, data.today)
      }
      await db.query("UPDATE facility SET timezone='America/New_York' WHERE id=$1",[facilityId])
      // Simulate a link from before the snapshot migration.
      await query('UPDATE lead_kin_contact SET sales_snapshot=NULL,contact_snapshot=NULL WHERE registration_id=$1',[registrationId])
      Object.assign(deal,{status:'lost',pipelineStageId:'signup',name:'Trial opportunity'})
      Object.assign(contacts.new,{firstName:'Updated',phone:'+12025550176',email:'updated-'+unique+'@example.test',tags:['Trial']})
      assert.equal((await sync()).updated,1)
      const lost = await card()
      assert.equal(lost.status,'lost')
      assert.equal(lost.stage,'lost')
      assert.deepEqual(changes,[{pipelineStageId:'failed',status:'lost'}])
      assert.equal(lost.row.segment,'lost')
      assert.equal(lost.title,'Trial opportunity')
      assert.equal(lost.row.phone,'202-555-0176')
      assert.equal(lost.row.email,contacts.new.email)
      assert.equal(lost.primaryContact,'Updated new')
      assert.deepEqual(lost.tags,['Trial'])
      assert.equal((await card({...env,LEAD_KIN_LOCATION_ID:'other'})).status,'open')
      assert.equal((await sync()).updated,0)
      assert.equal((await card()).version,lost.version)
      await query('UPDATE lead_mail_thread SET needs_reply=false WHERE registration_id=$1',[registrationId])

      deal.status='open'
      await sync()
      assert.equal((await card()).status,'lost')
      assert.equal(deal.status,'lost')
      Object.assign(deal,{status:'open',pipelineStageId:'student'})
      await sync()
      assert.equal((await card()).status,'won')
      assert.equal(deal.status,'won')
      Object.assign(deal,{status:'won',pipelineStageId:'signup'})
      await sync()
      assert.equal(deal.pipelineStageId,'student')
      await sync()
      assert.equal(changes.length,4)
      const trial = { id:'trial-1',locationId,contactId:'new',calendarId:'trials',title:'Free class',
        appointmentStatus:'confirmed',startTime:'2026-12-29T00:30:00Z' }
      Object.assign(deal,{status:'open',pipelineStageId:'appointment',calendarEvents:[trial]})
      await sync()
      const booked = await card()
      assert.equal(booked.stage,'booked')
      assert.equal(booked.status,'open')
      assert.equal(booked.row.trialDate,'2026-12-28')
      assert.equal(booked.appointment.time,'19:30')
      assert.equal(booked.row.nextAction,'Confirm upcoming trial')
      trial.startTime='2026-12-30 18:00:00'
      trial.appointmentStatus='booked'
      trial.title='Private assessment'
      await sync()
      const moved = await card()
      assert.equal(moved.appointment.day,'2026-12-30')
      assert.equal(moved.appointment.time,'18:00')
      assert.notEqual(moved.version,booked.version)
      trial.appointmentStatus='cancelled'
      Object.assign(deal,{status:'won',pipelineStageId:'student'})
      await sync()
      const won = await card()
      assert.equal(won.appointment,null)
      assert.equal(won.row.trialDate,null)
      assert.equal(won.status,'won')
      assert.equal(won.stage,'student')
      assert.equal(won.row.convertedOn,null)
      assert.equal(won.startDate,null)
      assert.equal(won.row.nextAction,null)
      // Exercise the actual staff mutation paths against a fake KIN API.
      const original = { ...process.env }
      Object.assign(process.env,env,{LEAD_KIN_TRIAL_CALENDAR_IDS:'trials'})
      t.after(() => {
        for (const key of [...Object.keys(env),'LEAD_KIN_TRIAL_CALENDAR_IDS']) {
          if (original[key] === undefined) delete process.env[key]
          else process.env[key] = original[key]
        }
      })
      const userId = (await query('SELECT id FROM app_user LIMIT 1')).rows[0].id
      const access = {facilityId,userId}
      const key = 'lead:'+registrationId
      const writes = []
      t.mock.method(globalThis,'fetch',async (url, options) => {
        const path = url.replace('https://services.leadconnectorhq.com','')
        const body = options.body && JSON.parse(options.body)
        if (options.method === 'PUT') writes.push([path,body])
        if (path === '/contacts/new') {
          if (body) Object.assign(contacts.new,body)
          return Response.json({contact:contacts.new})
        }
        if (path === '/calendars/events/appointments/trial-1') {
          if (body) return Response.json(Object.assign(trial,body))
          return Response.json({event:trial})
        }
        return Response.json(await request({locationId},path,body,{method:options.method,version:options.headers.Version}))
      })
      // Vortex-only edits stay local even with a fully configured provider.
      const calls = globalThis.fetch.mock.calls.length
      await saveLead(pool,facilityId,vortexOnly,{firstName:'Private',phone:'202-555-0190'}, {})
      const local = buildLeadPipeline(await readLeadSources(db,facilityId,{sales:true}))
      const localKey = 'lead:'+vortexOnly
      const localCard = projectSalesCard(local.byKey.get(localKey),null,local.data.today)
      assert.equal(localCard.kinOrigin,null)
      const privateLost = await updateCard(pool,access,localKey,{version:localCard.version,status:'lost'})
      assert.equal(privateLost.stage,'lost')
      const privateWon = await updateCard(pool,access,localKey,{version:privateLost.version,stage:'student'})
      assert.equal(privateWon.status,'won')
      await assert.rejects(updateCard(pool,access,localKey,{version:privateWon.version,appointment:{id:'trial-1',cancel:true}}),{statusCode:409})
      assert.equal(globalThis.fetch.mock.calls.length,calls)
      assert.equal((await query('SELECT 1 FROM lead_kin_contact WHERE registration_id=$1',[vortexOnly])).rowCount,0)

      // The Vortex-first match stays visible, but is not an outbound link.
      const existingKey = 'lead:'+existing
      const match = projectSalesCard(local.byKey.get(existingKey),null,local.data.today)
      assert.equal(match.kinOrigin,null)
      assert.equal(match.kinMatch.vortexFirst,true)
      assert.equal(match.kinMatch.matchedBy,'email')
      await saveLead(pool,facilityId,existing,{lastName:'Local'}, {})
      const latest = buildLeadPipeline(await readLeadSources(db,facilityId,{sales:true}))
      const latestCard = projectSalesCard(latest.byKey.get(existingKey),null,latest.data.today)
      assert.equal((await updateCard(pool,access,existingKey,{version:latestCard.version,status:'won'})).stage,'student')
      assert.equal(globalThis.fetch.mock.calls.length,calls)
      const liveCard = async () => {
        const data=await readLeadSources(db,facilityId,{sales:true})
        const saved=(await query('SELECT * FROM lead_sales_card WHERE facility_id=$1 AND subject_key=$2',[facilityId,key])).rows[0]
        return projectSalesCard(buildLeadPipeline(data).byKey.get(key),saved,data.today)
      }
      const edit = async patch => updateCard(pool,access,key,{version:(await liveCard()).version,...patch})
      assert.equal((await edit({status:'lost',lostReason:'Price'})).stage,'lost')
      assert.equal((await liveCard()).lostReason,'Price')
      assert.deepEqual(writes.at(-1),['/opportunities/deal-new',{pipelineStageId:'failed',status:'lost'}])
      assert.equal((await edit({stage:'student',status:'open'})).status,'won')
      assert.equal(deal.pipelineStageId,'student')
      assert.equal((await edit({stage:'booked'})).status,'open')
      assert.equal(deal.pipelineStageId,'appointment')
      deal.pipelineStageId='signup'
      await assert.rejects(edit({stage:'new',status:'open'}),{statusCode:409})
      assert.equal(writes.length,3)
      deal.pipelineStageId='appointment'
      await saveLead(pool,facilityId,registrationId,{firstName:'Revised',phone:'202-555-0133'}, {})
      assert.deepEqual(writes.at(-1),['/contacts/new',{firstName:'Revised',phone:'+12025550133'}])
      contacts.new.firstName='Someone else edited'
      await assert.rejects(saveLead(pool,facilityId,registrationId,{firstName:'Stale'},{}),{statusCode:409})
      assert.equal((await liveCard()).primaryContact,'Revised new')
      Object.assign(trial,{appointmentStatus:'confirmed',startTime:'2090-01-20T17:30:00Z',endTime:'2090-01-20T18:15:00Z'})
      await sync()
      assert.equal((await liveCard()).appointment.time,'12:30')
      await assert.rejects(edit({appointment:{id:'wrong',cancel:true}}),{statusCode:409})
      trial.contactId='unrelated'
      await assert.rejects(edit({appointment:{id:'trial-1',cancel:true}}),{statusCode:409})
      trial.contactId='new'
      await edit({appointment:{id:'trial-1',start:'2090-07-20T12:15'}})
      assert.deepEqual(writes.at(-1),['/calendars/events/appointments/trial-1',{
        appointmentStatus:'confirmed',startTime:'2090-07-20T16:15:00.000Z',endTime:'2090-07-20T17:00:00.000Z',
        toNotify:false,ignoreFreeSlotValidation:false,ignoreDateRange:false,
      }])
      assert.equal((await liveCard()).appointment.time,'12:15')
      await edit({appointment:{id:'trial-1',cancel:true}})
      assert.equal((await liveCard()).appointment,null)
      assert.equal(trial.appointmentStatus,'cancelled')
      await sync()
      assert.equal(writes.length,6)
      contacts.new.email=localEmail
      assert.equal(won.paymentRecorded,false)
      Object.assign(deal,{status:'abandoned',pipelineStageId:'initial'})
      await sync()
      const conflict=await card()
      assert.equal(conflict.row.email,lost.row.email)
      assert.equal(conflict.status,'abandoned')
      assert.equal(notes.length,1)
      assert.equal((await query('SELECT count(*) FROM lead_kin_contact WHERE location_id=$1',[locationId])).rows[0].count,'2')
    } finally {
      await db.query('ROLLBACK')
      await db.end()
    }
  })
