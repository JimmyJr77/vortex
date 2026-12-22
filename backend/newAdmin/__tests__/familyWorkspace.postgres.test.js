import { installSharedAccountRecords } from './sharedAccountFixture.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import crypto from 'node:crypto'
import pg from 'pg'
import { loadFamilyWorkspace, listFamilies, withFamilyRead } from '../familyWorkspace.js'
import { validateRehearsalDatabaseUrl } from '../migrationAudit.js'

const connectionString = process.env.NEW_ADMIN_TEST_DATABASE_URL
if (connectionString) validateRehearsalDatabaseUrl(connectionString, { nodeEnv: 'development' })

test('family workspace preserves ledger/history, scopes families, paginates without gaps and batches people', { skip: !connectionString }, async t => {
  const schema = `family_workspace_${crypto.randomBytes(6).toString('hex')}`
  const admin = new pg.Pool({ connectionString })
  await admin.query(`CREATE SCHEMA "${schema}"`)
  const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}`, max: 2 })
  const queries = []
  const tracked = { connect: async () => {
    const client = await pool.connect()
    return { query: (sql, values) => { queries.push(sql); return client.query(sql, values) }, release: () => client.release() }
  } }
  try {
    const fixture = await fs.readFile(new URL('../../billing/__tests__/fixtures/turnover-schema.sql', import.meta.url), 'utf8')
    await pool.query(fixture.replaceAll('public.', `"${schema}".`))
    await installSharedAccountRecords(pool)
    await pool.query(`
      ALTER TABLE app_user ADD COLUMN facility_id bigint, ADD COLUMN email text, ADD COLUMN is_active boolean;
      CREATE TABLE parent_guardian_authority(parent_member_id bigint,child_member_id bigint,has_legal_authority boolean);
      CREATE TABLE registrations(id int PRIMARY KEY,first_name text,last_name text,member_id bigint,lead_status text,created_at timestamp,
        first_contacted_at timestamptz,follow_up boolean,archived boolean,message text,admin_notes text);
      CREATE TABLE note(id bigint PRIMARY KEY,subject_type text,subject_id bigint,author_name text,body text,is_deleted boolean,created_at timestamptz);
      INSERT INTO facility(id,name) VALUES(1,'Workspace fixture'),(2,'Other facility');
      INSERT INTO family(id,facility_id,family_name) VALUES(1,1,'Fixture Family'),(2,2,'Other Family'),(3,1,'No Billing Family');
      INSERT INTO member(id,facility_id,family_id,first_name,last_name) VALUES
        (1,1,1,'Parent','Fixture'),(2,1,1,'Child','Fixture'),(3,1,1,'Former','Fixture'),(4,2,2,'Foreign','Fixture');
      INSERT INTO family_member(family_id,member_id,is_active) VALUES(1,1,TRUE),(1,2,TRUE),(1,3,FALSE),(2,4,TRUE);
      INSERT INTO parent_guardian_authority VALUES(1,2,TRUE);
      INSERT INTO family_billing_account(id,family_id,payer_member_id,stripe_customer_id) VALUES(1,1,1,'cus_fixture');
      INSERT INTO scheduling_form(id,title) VALUES(1,'Fixture Gymnastics');
      INSERT INTO scheduling_slot_group(id,form_id,max_participants) VALUES(1,1,12);
      INSERT INTO scheduling_time_slot(id,form_id,slot_group_id,day_of_week,start_time,end_time) VALUES(1,1,1,1,'16:00','17:00');
      INSERT INTO scheduling_signup(id,form_id,slot_group_id,member_id,status,enrollment_start_date) VALUES
        (1,1,1,2,'confirmed','2020-01-01'),(2,1,1,3,'confirmed','2020-01-01'),(3,1,1,2,'cancelled','2020-01-01');
      INSERT INTO billing_charge(id,family_billing_account_id,description,amount_cents) VALUES(1,1,'Fixture tuition',15000);
      INSERT INTO billing_payment(id,family_billing_account_id,amount_cents,method) VALUES(1,1,5000,'cash');
      INSERT INTO billing_payment_application(billing_payment_id,billing_charge_id,amount_cents) VALUES(1,1,5000);
      INSERT INTO registrations VALUES(1,'Parent','Fixture',1,'qualified','2020-01-01',NULL,TRUE,FALSE,'Original inquiry','Original follow-up');
      INSERT INTO note VALUES(1,'member',2,'Staff','Original note',FALSE,'2020-01-01'),
        (2,'family',1,'Staff','Household correspondence',FALSE,'2020-01-01'),
        (3,'family',2,'Staff','Other household correspondence',FALSE,'2020-01-01');
      INSERT INTO jackrabbit_history_record(facility_id,organization_id,record_kind,source_id,family_id,member_id,occurred_on,source_data)
        SELECT 1,'fixture','enrollment',i::text,1,2,'2019-01-01','{"Class":"Imported class"}'::jsonb FROM generate_series(1,30) i;
      INSERT INTO jackrabbit_history_record(facility_id,organization_id,record_kind,source_id,family_id,member_id,amount_cents,source_data)
        VALUES(1,'fixture','transaction','payment',1,2,-3000,'{"Type":"Payment"}');
      INSERT INTO billing_account_activity(family_billing_account_id,event_type,summary) VALUES
        (1,'jackrabbit_transaction','Duplicate display copy'),(1,'payment_recorded','Cash payment');
    `)
    await pool.query(await fs.readFile(new URL('../../migrations/905_lead_sms_consent.sql', import.meta.url), 'utf8'))
    await pool.query(`
      UPDATE member SET phone='202-555-0112' WHERE id=1;
      UPDATE member SET phone='202-555-0199' WHERE id=2;
      INSERT INTO lead_sms_phone_preference(facility_id,phone,opted_in) VALUES
        (1,'+12025550112',FALSE), (2,'+12025550199',FALSE);
    `)
    const fingerprint = async () => (await pool.query(`SELECT md5(string_agg(value::text,'|' ORDER BY value::text)) AS hash FROM (
      SELECT to_jsonb(t) AS value FROM billing_charge t UNION ALL SELECT to_jsonb(t) FROM billing_payment t
      UNION ALL SELECT to_jsonb(t) FROM billing_payment_application t UNION ALL SELECT to_jsonb(t) FROM billing_subscription t
      UNION ALL SELECT to_jsonb(t) FROM jackrabbit_history_record t UNION ALL SELECT to_jsonb(t) FROM scheduling_signup t
      UNION ALL SELECT to_jsonb(t) FROM billing_account_activity t UNION ALL SELECT to_jsonb(t) FROM family_billing_account t) facts`)).rows[0].hash
    const before = await fingerprint()
    let first
    await t.test('read-only protection and family/member scope', async () => {
      await assert.rejects(withFamilyRead(pool, db => db.query("UPDATE family SET family_name='forbidden'")), error => error.code === '25006')
      await assert.rejects(loadFamilyWorkspace(pool, { facilityId: 2, familyId: 1 }), error => error.statusCode === 404)
      await assert.rejects(loadFamilyWorkspace(pool, { facilityId: 1, memberId: 4 }), error => error.statusCode === 404)
      await assert.rejects(loadFamilyWorkspace(pool, { facilityId: 1, memberId: 3 }), error => error.statusCode === 409)
      const directory = await listFamilies(pool, 1)
      assert.deepEqual(directory.rows.map(r => r.id), [1, 3])
      assert.equal(directory.rows[0].peopleCount, 2)
    })
    await t.test('one snapshot includes canonical balances and history without creating missing accounts', async () => {
      first = await loadFamilyWorkspace(tracked, { facilityId: 1, memberId: 2, canViewBilling: true })
      assert.equal(first.family.id, 1)
      assert.deepEqual(first.people.find(p => p.id === 1).guardianFor, [2])
      assert.equal(first.people.find(p => p.id === 1).smsOptedOut, true)
      assert.equal(first.people.find(p => p.id === 2).smsOptedOut, false)
      assert.equal(first.people.find(p => p.id === 3).currentHousehold, false)
      assert.deepEqual(first.participation.map(r => r.id), [1])
      assert.equal(first.financial.balanceCents, 10000)
      assert.equal(first.financial.outstandingBalanceCents, 10000)
      assert.equal(first.financial.paymentMethod.syncStatus, 'pending')
      assert.equal(first.leads.rows[0].linkType, 'contact_match')
      assert.equal((await loadFamilyWorkspace(pool, { facilityId: 1, familyId: 3, canViewBilling: true })).financial, null)
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM family_billing_account')).rows[0].n, 1)
    })
    await t.test('tied and unknown dates paginate every source event exactly once, hiding financial rows without permission', async () => {
      const all = [...first.history.rows]
      let cursor = first.history.nextCursor
      while (cursor) {
        const page = await loadFamilyWorkspace(pool, { facilityId: 1, familyId: 1, canViewBilling: true, historyCursor: cursor })
        all.push(...page.rows); cursor = page.nextCursor
      }
      assert.equal(new Set(all.map(r => r.key)).size, all.length)
      assert.equal(all.filter(r => r.source === 'Jackrabbit').length, 31)
      assert.equal(all.filter(r => r.kind === 'account_activity').length, 1)
      assert.ok(all.some(r => r.summary.includes('Original note')))
      assert.deepEqual(all.filter(r => r.key === 'note:2').map(r => [r.memberId, r.summary]), [[null, 'Household correspondence']])
      assert.ok(all.every(r => r.key !== 'note:3'))
      assert.ok(all.some(r => r.summary.includes('Original inquiry')))
      assert.equal(all.at(-1).date, null)
      const restricted = await loadFamilyWorkspace(pool, { facilityId: 1, familyId: 1 })
      assert.equal(restricted.financial, null)
      const history = [...restricted.history.rows]
      cursor = restricted.history.nextCursor
      while (cursor) {
        const page = await loadFamilyWorkspace(pool, { facilityId: 1, familyId: 1, historyCursor: cursor })
        history.push(...page.rows); cursor = page.nextCursor
      }
      assert.ok(history.every(r => r.amountCents === null && !['transaction','account_activity'].includes(r.kind)))
      assert.equal(history.filter(r => r.source === 'Jackrabbit').length, 30)
    })
    await t.test('reads preserve ledger and history byte-for-byte and query count does not grow per person', async () => {
      assert.equal(await fingerprint(), before)
      queries.length = 0
      await loadFamilyWorkspace(tracked, { facilityId: 1, familyId: 1, canViewBilling: true })
      const count = queries.length
      await pool.query(`INSERT INTO member(id,facility_id,family_id,first_name,last_name) SELECT i,1,1,'Extra',i::text FROM generate_series(100,149) i;
        INSERT INTO family_member(family_id,member_id,is_active) SELECT 1,i,TRUE FROM generate_series(100,149) i`)
      queries.length = 0
      const larger = await loadFamilyWorkspace(tracked, { facilityId: 1, familyId: 1, canViewBilling: true })
      assert.equal(larger.people.length, 53)
      assert.equal(queries.length, count)
      assert.equal(queries.filter(sql => sql.includes('family-workspace:participation')).length, 1)
    })
    await t.test('explicit lead conversion metadata is honored when available', async () => {
      await pool.query('ALTER TABLE registrations ADD COLUMN facility_id bigint, ADD COLUMN converted_member_id bigint')
      await pool.query('UPDATE registrations SET facility_id=1,converted_member_id=2 WHERE id=1')
      const result = await loadFamilyWorkspace(pool, { facilityId: 1, familyId: 1 })
      assert.equal(result.leads.rows[0].linkType, 'explicit_conversion')
    })
    await t.test('same-facility contact matches appear in staff inquiries without adding an account link', async () => {
      await pool.query(`ALTER TABLE registrations ADD COLUMN email text;
        UPDATE member SET email='parent@example.test' WHERE id=1;
        INSERT INTO registrations(id,first_name,last_name,lead_status,created_at,facility_id,email) VALUES
          (2,'Returning','Parent','new',now(),1,'PARENT@example.test'),
          (3,'Foreign','Inquiry','new',now(),2,'parent@example.test')`)
      const result = await loadFamilyWorkspace(pool, { facilityId: 1, familyId: 1 })
      assert.deepEqual(result.leads.rows.map(row => [row.id,row.linkType]), [[2,'contact_match'],[1,'explicit_conversion']])
      assert.equal(result.history.rows.find(row => row.key === 'inquiry:2').memberId, 1)
    })
    await t.test('family directories and workspace tags distinguish child activity from current enrollment', async () => {
      await pool.query(`
        INSERT INTO family(id,facility_id,family_name) VALUES
          (40,1,'Status active only'),(50,1,'Status enrolled only'),(60,1,'Status both'),
          (70,1,'Status neither'),(80,1,'Status adult student'),(90,1,'Status recent drop-in'),(1000,1,'Status former child');
        INSERT INTO member(id,facility_id,family_id,first_name,last_name,date_of_birth)
          SELECT id,1,id,'Status',id::text,(CURRENT_DATE - INTERVAL '10 years')::date
          FROM unnest(ARRAY[40,50,60,70,80,90,1000]) id;
        UPDATE member SET date_of_birth=(CURRENT_DATE - INTERVAL '30 years')::date WHERE id=80;
        INSERT INTO family_member(family_id,member_id,is_active)
          SELECT id,id,id<>1000 FROM unnest(ARRAY[40,50,60,70,80,90,1000]) id;
        INSERT INTO additional_fee(id,facility_id,name,amount_cents,apply_basis,trigger_type)
          VALUES(40,1,'Annual membership',8500,'per_year','once_per_year');
        INSERT INTO additional_fee_redemption(fee_id,member_id,period_key,amount_cents,satisfied_at)
          SELECT 40,id,(CURRENT_DATE+365)::text,8500,now()-INTERVAL '1 day' FROM unnest(ARRAY[40,60,80,1000]) id;
        INSERT INTO scheduling_signup(id,form_id,slot_group_id,member_id,status,enrollment_start_date)
          SELECT id,1,1,id,'confirmed',CURRENT_DATE-1 FROM unnest(ARRAY[50,60,80,1000]) id;
        INSERT INTO drop_in_registration(id,member_id,form_id,slot_group_id,class_date,first_name,last_name,email,status,benefit_type)
          VALUES (90,90,1,1,CURRENT_DATE-1,'Status','90','status90@example.test','attended','paid'),
            (70,70,1,1,CURRENT_DATE-1,'Status','70','status70@example.test','attended','free_trial');
      `)
      const query = { search: 'Status', pageSize: 100 }
      const ids = async filters => (await listFamilies(pool,1,{...query,...filters})).rows.map(row=>row.id).sort((a,b)=>a-b)
      assert.deepEqual(await ids({active:'true',enrolled:'false'}),[40,90])
      assert.deepEqual(await ids({active:'false',enrolled:'true'}),[50,80])
      assert.deepEqual(await ids({active:'true',enrolled:'true'}),[60])
      assert.deepEqual(await ids({active:'false',enrolled:'false'}),[70,1000])
      const paged = await listFamilies(pool,1,{...query,active:'true',pageSize:1,page:2})
      assert.equal(paged.total,3)
      assert.equal(paged.totalPages,3)
      const both = await loadFamilyWorkspace(pool,{facilityId:1,familyId:60})
      assert.deepEqual([both.family.active,both.family.enrolled],[true,true])
      assert.deepEqual(both.people.map(person=>[person.active,person.enrolled,person.archived]),[[true,true,false]])
      const adult = await loadFamilyWorkspace(pool,{facilityId:1,familyId:80})
      assert.deepEqual([adult.family.active,adult.family.enrolled],[false,true])
      assert.deepEqual([adult.people[0].active,adult.people[0].enrolled],[true,true])
      await assert.rejects(listFamilies(pool,1,{active:'yes'}),{statusCode:400})
      await assert.rejects(listFamilies(pool,1,{enrolled:'maybe'}),{statusCode:400})
    })
    await t.test('unfiltered directory participation reads are limited to the selected page', async () => {
      let statement
      const directory = await listFamilies({ query: (sql, values) => {
        statement = { sql, values }
        return pool.query(sql, values)
      } }, 1, { search: 'Status', pageSize: 1 })
      assert.equal(directory.total, 7)
      assert.equal(directory.rows.length, 1)
      assert.deepEqual([directory.rows[0].active,directory.rows[0].enrolled],[true,false])
      const result = await pool.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${statement.sql}`, statement.values)
      const nodes = []
      const visit = node => {
        nodes.push(node)
        for (const child of node.Plans ?? []) visit(child)
      }
      visit(result.rows[0]['QUERY PLAN'][0].Plan)
      const statusReads = nodes.filter(node => node.Alias === 'status_member')
      assert.ok(statusReads.length > 0)
      assert.ok(statusReads.every(node => node['Actual Loops'] <= 1),
        'activity and enrollment must be evaluated for the one displayed family, not all seven matches')
      const next = await listFamilies(pool, 1, { search: 'Status', pageSize: 1, page: 2 })
      assert.equal(next.total, directory.total)
      assert.notEqual(next.rows[0].id, directory.rows[0].id)
    })
    await t.test('trial contact retains original inquiries and staff history after its contact email changes', async () => {
      await pool.query(`ALTER TABLE registrations ADD COLUMN trial_contact_member_id bigint;
        INSERT INTO registrations(id,first_name,last_name,lead_status,created_at,facility_id,email,trial_contact_member_id,message) VALUES
          (999,'Trial','Original','qualified',now(),1,'old-parent@example.test',1,'Preserved original trial inquiry'),
          (998,'Foreign','Original','qualified',now(),2,'old-parent@example.test',4,'Private foreign trial inquiry');
        INSERT INTO note VALUES(999,'registration',999,'Staff','Preserved trial inquiry note',FALSE,now());`)
      const result = await loadFamilyWorkspace(pool, { facilityId: 1, familyId: 1 })
      const original = result.leads.rows.find(row => row.id === 999)
      assert.equal(original.message, 'Preserved original trial inquiry')
      assert.equal(original.status, 'qualified', 'trial contact is not a conversion marker')
      assert.equal(original.linkType, 'contact_match')
      assert.equal(result.history.rows.find(row => row.key === 'inquiry:999').memberId, 1)
      assert.equal(result.history.rows.find(row => row.key === 'note:999').summary, 'Preserved trial inquiry note')
      assert.ok(!result.leads.rows.some(row => row.id === 998))
      assert.ok(!result.history.rows.some(row => row.key === 'inquiry:998'))
    })
    await t.test('member since uses the first annual purchase, retaining expired memberships and original billing ownership', async () => {
      await pool.query(`
        UPDATE facility SET timezone='America/New_York' WHERE id=1;
        INSERT INTO family(id,facility_id,family_name) VALUES
          (1100,1,'Member since original'),(1101,1,'Member since unknown'),(1102,1,'Member since new household'),(1103,2,'Member since foreign');
        INSERT INTO member(id,facility_id,family_id,first_name,last_name) VALUES
          (2100,1,1102,'Moved','Member'),(2101,1,1100,'Former','Member'),(2102,2,1103,'Foreign','Member');
        INSERT INTO family_member(family_id,member_id,is_active) VALUES
          (1100,2100,FALSE),(1102,2100,TRUE),(1100,2101,FALSE),(1103,2102,TRUE);
        INSERT INTO family_billing_account(id,family_id,payer_member_id) VALUES(1100,1100,2100),(1103,1103,2102);
        INSERT INTO additional_fee(id,facility_id,name,trigger_type,apply_basis) VALUES
          (1100,1,'Annual membership','once_per_year','per_year'),(1101,1,'One-time equipment','each_enrollment','per_order'),
          (1102,2,'Annual membership','once_per_year','per_year');
        INSERT INTO billing_charge(id,family_billing_account_id,member_id,description,source_type,source_id,amount_cents,collection_status,created_at) VALUES
          (1100,1100,2100,'Membership fixture','additional_fee','1100:2100:2020-03-04',8500,'paid','2000-01-01'),
          (1101,1100,2100,'Membership fixture','additional_fee','1100:2100:2019-03-04',8500,'paid','2000-01-01'),
          (1102,1100,2100,'Membership fixture','additional_fee','1100:2100:2002-01-01',8500,'unpaid','2001-01-01'),
          (1103,1100,2100,'Membership fixture','additional_fee','1101:2100:2001-01-01',8500,'paid','1999-01-01'),
          (1104,1100,2100,'Membership fixture','additional_fee','not-a-fee-key',8500,'paid','1998-01-01');
        INSERT INTO additional_fee_redemption(fee_id,member_id,period_key,amount_cents,billing_charge_id,satisfied_at,ended_at,created_at) VALUES
          (1100,2100,'2020-03-04',8500,1100,'2019-03-04T02:00:00Z','2020-03-04','2000-01-01'),
          (1100,2100,'2027-03-04',8500,NULL,'2026-03-04T02:00:00Z',NULL,'2026-03-04'),
          (1100,2100,'2002-01-01',8500,1102,NULL,NULL,'2001-01-01'),
          (1100,2100,'2100-01-01',8500,NULL,'2099-01-01',NULL,'2099-01-01'),
          (1102,2102,'2001-01-01',8500,NULL,'2000-01-01',NULL,'2000-01-01');
        INSERT INTO billing_payment(id,family_billing_account_id,amount_cents,paid_at) VALUES(1101,1100,8500,'2018-03-04T02:00:00Z');
        INSERT INTO billing_payment_application(billing_payment_id,billing_charge_id,amount_cents) VALUES(1101,1101,8500);
      `)
      const directory = await listFamilies(pool,1,{search:'Member since'})
      assert.deepEqual(directory.rows.map(row=>[row.id,row.memberSince]).sort((a,b)=>a[0]-b[0]),
        [[1100,'2018-03-03'],[1101,null],[1102,null]])
      assert.equal((await loadFamilyWorkspace(pool,{facilityId:1,familyId:1100})).family.memberSince,'2018-03-03')
      await pool.query(`
        UPDATE member SET is_active=FALSE WHERE id=2101;
        INSERT INTO additional_fee_redemption(fee_id,member_id,period_key,amount_cents,satisfied_at,ended_at)
          VALUES(1100,2101,'2018-05-20',8500,'2017-05-20T14:00:00Z','2018-05-20');
      `)
      assert.equal((await listFamilies(pool,1,{search:'Member since original'})).rows[0].memberSince,'2017-05-20')
      assert.equal((await listFamilies(pool,1,{search:'No Billing Family'})).rows[0].memberSince,null)
    })
  } finally {
    await pool.end()
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`)
    await admin.end()
  }
})
