import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { loadLeadConversionTrend } from '../leadConversionTrend.js'
import { validateRehearsalDatabaseUrl } from '../migrationAudit.js'

const connectionString = process.env.NEW_ADMIN_TEST_DATABASE_URL
if (connectionString) validateRehearsalDatabaseUrl(connectionString, { nodeEnv: 'development' })

test('lead timeline counts first family purchases, direct signups and scoped confirmed bookings in local time', { skip: !connectionString }, async () => {
  const schema = `lead_trend_${randomBytes(6).toString('hex')}`
  const admin = new pg.Pool({ connectionString })
  await admin.query(`CREATE SCHEMA ${schema}`)
  const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema} -c timezone=UTC` })
  try {
    await pool.query((await readFile(new URL('../../billing/__tests__/fixtures/turnover-schema.sql', import.meta.url), 'utf8')).replaceAll('public.', `${schema}.`))
    await pool.query(`CREATE TABLE registrations(id bigint PRIMARY KEY,facility_id bigint,first_name text,last_name text,email text,phone text,
      inquiry_source text,member_id bigint,converted_member_id bigint,trial_contact_member_id bigint,campers jsonb DEFAULT '[]',
      archived boolean DEFAULT FALSE,created_at timestamp,converted_at timestamptz,lead_status text,contacted boolean,
      follow_up boolean,first_contacted_at timestamptz,last_contacted_date date);
      CREATE TABLE account_invite(registration_id bigint,facility_id bigint,invite_type text);
      CREATE FUNCTION account_source_date(value text) RETURNS date LANGUAGE sql IMMUTABLE AS 'SELECT value::date';
      INSERT INTO facility(id,name,timezone) VALUES(1,'Local','America/New_York'),(2,'Foreign','America/New_York');
      INSERT INTO family(id,facility_id,family_name) VALUES(1,1,'Lead household'),(2,1,'Direct household'),(3,1,'Old member'),(4,2,'Foreign'),(5,1,'Unpaid'),(6,1,'Moved household');
      INSERT INTO member(id,facility_id,family_id,first_name,last_name) VALUES(1,1,1,'Lead','Parent'),(2,1,1,'Lead','Child'),
        (3,1,2,'Direct','Person'),(4,1,3,'Old','Member'),(5,2,4,'Foreign','Person'),(6,1,5,'Unpaid','Person');
      INSERT INTO family_member(family_id,member_id,is_active) VALUES(1,1,TRUE),(1,2,FALSE),(2,3,TRUE),(3,4,TRUE),(4,5,TRUE),(5,6,TRUE);
      INSERT INTO family_billing_account(id,family_id) VALUES(1,1),(2,2),(3,3),(4,4),(5,5);
      INSERT INTO additional_fee(id,facility_id,name,trigger_type,apply_basis) VALUES(1,1,'Annual membership','once_per_year','per_year');
      INSERT INTO additional_fee_redemption(fee_id,member_id,period_key,amount_cents,satisfied_at,ended_at) VALUES
        (1,2,'2027-11-03',8500,'2026-11-04T02:00:00Z',NULL),
        (1,1,'2027-11-05',8500,'2026-11-05T12:00:00Z',NULL),
        (1,3,'2027-11-04',8500,'2026-11-04T15:00:00Z',NULL),
        (1,4,'2021-11-03',8500,'2020-11-03T12:00:00Z','2021-11-03'),
        (1,4,'2027-11-04',8500,'2026-11-04T12:00:00Z',NULL),
        (1,5,'2027-11-04',8500,'2026-11-04T12:00:00Z',NULL),
        (1,6,'2027-11-04',8500,NULL,NULL);
      INSERT INTO registrations(id,facility_id,first_name,last_name,email,inquiry_source,member_id,created_at) VALUES
        (1,1,'Lead','Parent','parent@example.test','/',1,'2026-11-02 02:00:00'),
        (2,1,'Lead','Parent','parent@example.test','free_trial',1,'2026-11-02 12:00:00'),
        (3,1,'Lead','Parent','parent@example.test','/',1,'2026-11-02 16:00:00'),
        (4,2,'Foreign','Person','foreign@example.test','/',5,'2026-11-02 12:00:00'),
        (5,1,'Direct','Person','direct@example.test','/',3,'2026-11-10 12:00:00');
      INSERT INTO program(id,facility_id,category,name,display_name) VALUES
        (1,1,(enum_range(NULL::program_category))[1],'Local','Local'),(2,2,(enum_range(NULL::program_category))[1],'Foreign','Foreign');
      INSERT INTO scheduling_form(id,title,program_id) VALUES(1,'Local',1),(2,'Foreign',2);
      INSERT INTO scheduling_slot_group(id,form_id) VALUES(1,1),(2,2);
      INSERT INTO drop_in_registration(id,member_id,form_id,slot_group_id,class_date,first_name,last_name,email,benefit_type,status,created_at) VALUES
        (1,2,1,1,'2026-11-02','Lead','Child','parent@example.test','free_trial','attended','2026-11-02T13:00:00Z'),
        (2,2,1,1,'2026-11-03','Lead','Child','parent@example.test','paid','confirmed','2026-11-03T13:00:00Z'),
        (3,4,1,1,'2026-11-04','Old','Member','old@example.test','paid','confirmed','2026-11-03T13:00:00Z'),
        (4,3,1,1,'2026-11-08','Direct','Person','direct@example.test','free_trial','cancelled','2026-11-02T13:00:00Z'),
        (5,3,1,1,'2026-11-09','Direct','Person','direct@example.test','paid','payment_pending','2026-11-02T13:00:00Z'),
        (6,5,2,2,'2026-11-04','Foreign','Person','foreign@example.test','free_trial','confirmed','2026-11-03T13:00:00Z');
    `)
    const now = new Date('2026-11-27T02:00:00Z'), range = { start: '2026-11-01', end: '2026-11-26', interval: 'day' }
    const tracked = { connect: async () => {
      const db = await pool.connect()
      return { query: async (sql, values) => {
        if (sql.includes('new-admin:lead-conversion-trend')) assert.equal((await db.query('SHOW transaction_read_only')).rows[0].transaction_read_only, 'on')
        return db.query(sql, values)
      }, release: () => db.release() }
    } }
    const data = await loadLeadConversionTrend(tracked, 1, range, now)
    assert.equal(data.today, '2026-11-26')
    assert.deepEqual(data.totals, { inquiries: 2, freeTrials: 1, dropIns: 1, directSignups: 0, conversions: 2, totalLeads: 2, convertedLeads: 2, conversionRate: 100 })
    assert.equal(data.buckets[0].inquiries, 1, 'legacy UTC inquiry timestamp becomes November 1 locally')
    assert.equal(data.buckets[0].totalLeads, 1)
    assert.equal(data.buckets[0].convertedLeads, 1)
    assert.equal(data.buckets[0].conversionRate, 100, 'inquiry, sibling trial and purchase are one lead and one converted lead')
    assert.equal(data.buckets[0].conversions, 1, 'the conversion belongs to the first inquiry in the facility timezone')
    assert.equal(data.buckets[2].conversions, 0, 'the purchase day does not receive a second conversion')
    const narrowed = await loadLeadConversionTrend(pool, 1, { ...range, start: '2026-11-04', end: '2026-11-04' }, now)
    assert.equal(narrowed.totals.directSignups, 0, 'earlier canceled trial and pending drop-in requests exclude a direct signup')
    assert.equal(narrowed.totals.conversions, 0, 'purchases from an earlier lead period are excluded')
    assert.equal(narrowed.totals.totalLeads, 0, 'the prior booking request supplies the lead before the selected range')
    assert.equal(narrowed.totals.conversionRate, null)
    const carried = await loadLeadConversionTrend(pool, 1, { ...range, start: '2026-11-03', end: '2026-11-03' }, now)
    assert.equal(carried.totals.conversions, 0)
    assert.equal(carried.totals.totalLeads, 0, 'a conversion does not create another lead when its inquiry was earlier')
    assert.equal(carried.totals.convertedLeads, 0)
    assert.equal(carried.totals.conversionRate, null, 'purchases from earlier leads cannot produce an infinite rate')
    const retrospective = await loadLeadConversionTrend(pool, 1, { ...range, end: '2026-11-02' }, now)
    assert.equal(retrospective.totals.conversions, 2, 'later signups update the original lead period even when the range ends earlier')
    assert.equal(retrospective.totals.conversionRate, 100)
    const beforeSignup = await loadLeadConversionTrend(pool, 1, { ...range, end: '2026-11-02' }, new Date('2026-11-02T23:00:00Z'))
    assert.equal(beforeSignup.totals.conversionRate, 0, 'purchases after the as-of date are not counted yet')
    await pool.query(`INSERT INTO drop_in_registration(id,member_id,form_id,slot_group_id,class_date,first_name,last_name,email,benefit_type,status,created_at)
      VALUES(7,2,1,1,'2026-11-01','Lead','Child','parent@example.test','paid','attended','2026-11-01T13:00:00Z')`)
    const repeated = await loadLeadConversionTrend(pool, 1, range, now)
    assert.equal(repeated.totals.dropIns, 1, 'repeat bookings for the same family count once')
    assert.equal(repeated.totals.totalLeads, 2, 'repeat inquiries, trials, drop-ins and sibling purchases share a single household lead')
    await pool.query(`INSERT INTO registrations(id,facility_id,first_name,last_name,email,inquiry_source,created_at)
      VALUES(6,1,'Unlinked','Prospect','unknown@example.test','/','2026-11-15 15:00:00'),
        (7,1,'Unlinked','Prospect',' UNKNOWN@example.test ','/','2026-11-16 15:00:00')`)
    assert.equal((await loadLeadConversionTrend(pool, 1, range, now)).totals.totalLeads, 3, 'unconverted and unlinked inquiries count as leads')
    const foreign = await loadLeadConversionTrend(pool, 2, range, now)
    assert.deepEqual(foreign.totals, { inquiries: 1, freeTrials: 1, dropIns: 0, directSignups: 0, conversions: 1, totalLeads: 1, convertedLeads: 1, conversionRate: 100 })
    await pool.query(`INSERT INTO family(id,facility_id,family_name) VALUES
      (7,1,'Trial only'),(8,1,'Drop-in only'),(9,1,'Earlier inquiry'),(10,1,'Inquiry and drop-in');
      INSERT INTO member(id,facility_id,family_id,first_name,last_name) VALUES
        (7,1,7,'Trial','Only'),(8,1,8,'Drop-in','Only'),(9,1,9,'Earlier','Inquiry'),(10,1,10,'Inquiry','Drop-in'),(11,1,7,'Trial','Sibling');
      INSERT INTO family_member(family_id,member_id,is_active) VALUES(7,7,TRUE),(8,8,TRUE),(9,9,TRUE),(10,10,TRUE),(7,11,TRUE);
      INSERT INTO registrations(id,facility_id,first_name,last_name,email,inquiry_source,member_id,created_at) VALUES
        (8,1,'Earlier','Parent',' EARLIER@example.test ','/',NULL,'2026-10-20 15:00:00'),
        (9,1,'Inquiry','Drop-in','dropin@example.test','/',10,'2026-11-15 15:00:00'),
        (10,1,'Inquiry','Drop-in',' DROPIN@example.test ','/',NULL,'2026-11-16 15:00:00');
      INSERT INTO drop_in_registration(id,member_id,form_id,slot_group_id,class_date,first_name,last_name,email,benefit_type,status,created_at) VALUES
        (8,7,1,1,'2026-11-12','Trial','Only','trial@example.test','free_trial','confirmed','2026-11-12T13:00:00Z'),
        (9,11,1,1,'2026-11-13','Trial','Sibling','trial@example.test','free_trial','attended','2026-11-13T13:00:00Z'),
        (10,8,1,1,'2026-11-14','Drop-in','Only','only-dropin@example.test','paid','attended','2026-11-14T13:00:00Z'),
        (11,8,1,1,'2026-11-15','Drop-in','Only','only-dropin@example.test','paid','confirmed','2026-11-15T13:00:00Z'),
        (12,9,1,1,'2026-11-02','Earlier','Inquiry','earlier@example.test','free_trial','attended','2026-11-02T13:00:00Z'),
        (13,10,1,1,'2026-11-16','Inquiry','Drop-in','dropin@example.test','paid','attended','2026-11-16T13:00:00Z');
      INSERT INTO additional_fee_redemption(fee_id,member_id,period_key,amount_cents,satisfied_at) VALUES
        (1,9,'2027-11-15',8500,'2026-11-15T13:00:00Z'),(1,10,'2027-11-18',8500,'2026-11-18T13:00:00Z');`)
    const journeys = await loadLeadConversionTrend(pool, 1, range, now)
    assert.equal(journeys.totals.totalLeads, 6, 'trial-only, drop-in-only and inquiry-plus-drop-in families each add one lead')
    assert.equal(journeys.totals.inquiries, 6, 'all non-direct acquired leads count as inquiries once')
    assert.equal(journeys.totals.freeTrials, 3)
    assert.equal(journeys.totals.dropIns, 3)
    assert.equal(journeys.totals.conversions, 3, 'conversions are credited only to the selected lead cohort')
    assert.equal(journeys.totals.convertedLeads, 3, 'rate counts only converted members of the acquired cohort')
    assert.equal(journeys.totals.conversionRate, 50)
    assert.equal(journeys.buckets[11].inquiries, 1, 'a trial-only family supplies an inquiry')
    assert.equal(journeys.buckets[11].conversionRate, 0)
    assert.equal(journeys.buckets[13].inquiries, 1, 'a drop-in-only family supplies an inquiry')
    assert.equal(journeys.buckets[13].conversionRate, 0)
    const crossMonth = await loadLeadConversionTrend(pool, 1, { ...range, start: '2026-10-20', interval: 'month' }, now)
    assert.deepEqual(crossMonth.buckets.map(row => [row.totalLeads, row.convertedLeads, row.conversionRate]), [[1, 1, 100], [6, 3, 50]])
    assert.deepEqual(crossMonth.buckets.map(row => row.conversions), [1, 3])
    assert.equal(crossMonth.totals.conversionRate, 4 / 7 * 100)
    assert.ok(journeys.buckets.every(row => row.conversionRate == null || row.conversionRate >= 0 && row.conversionRate <= 100))
    await pool.query(`INSERT INTO billing_charge(id,family_billing_account_id,member_id,description,source_type,source_id,amount_cents,collection_status,created_at)
      VALUES(1,1,2,'Original household membership','additional_fee','1:2:2027-11-03',8500,'paid','2026-11-04T02:00:00Z');
      UPDATE additional_fee_redemption SET billing_charge_id=1 WHERE member_id=2;
      UPDATE member SET family_id=6 WHERE id=2;
      INSERT INTO family_member(family_id,member_id,is_active) VALUES(6,2,TRUE);`)
    const moved = await loadLeadConversionTrend(pool, 1, range, now)
    assert.equal(moved.totals.conversions, 3, 'moving households preserves original billing ownership without creating a second conversion')
    assert.equal(moved.buckets[0].conversions, 1)
    await assert.rejects(loadLeadConversionTrend(pool, 1, { end: '2026-11-27' }, now), { statusCode: 400 })
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM family_billing_account')).rows[0].count, 5)

    const cases = [
      { id: 12, kind: 'inquiry', at: '2025-01-01T12:00:00Z' },
      { id: 13, kind: 'trial', at: '2026-11-23T12:00:00Z' },
      { id: 14, kind: 'dropIn', at: '2026-11-23T12:00:00Z' },
      { id: 15 },
      { id: 16, kind: 'inquiry', at: '2026-11-24T14:00:00Z' },
      { id: 17, kind: 'inquiry', at: '2026-11-24T16:00:00Z' },
      { id: 18, kind: 'siblingInquiry', at: '2026-11-22T12:00:00Z' },
      { id: 19, kind: 'accountRequired', at: '2026-11-23T12:00:00Z' },
      { id: 20, kind: 'canceledTrial', at: '2026-11-23T12:00:00Z' },
      { id: 21, kind: 'pendingDropIn', at: '2026-11-23T12:00:00Z' },
      { id: 22, kind: 'foreignTrial', at: '2026-11-23T12:00:00Z' },
      { id: 23, kind: 'archivedInquiry', at: '2026-07-01T12:00:00Z' },
    ]
    for (const fixture of cases) {
      const { id, kind, at } = fixture, email = `case-${id}@example.test`
      await pool.query(`INSERT INTO family(id,facility_id,family_name) VALUES($1,1,$2)`, [id, `Direct classification ${id}`])
      await pool.query(`INSERT INTO member(id,facility_id,family_id,first_name,last_name,email) VALUES($1,1,$1,'Direct','Fixture',$2)`, [id, email])
      await pool.query(`INSERT INTO family_member(family_id,member_id,is_active) VALUES($1,$1,TRUE)`, [id])
      await pool.query(`INSERT INTO additional_fee_redemption(fee_id,member_id,period_key,amount_cents,satisfied_at)
        VALUES(1,$1,'2027-11-24',8500,'2026-11-24T15:00:00Z')`, [id])
      if (!kind) continue
      if (['inquiry', 'siblingInquiry', 'archivedInquiry'].includes(kind)) {
        const contactId = kind === 'siblingInquiry' ? id + 100 : id
        if (kind === 'siblingInquiry') {
          await pool.query(`INSERT INTO member(id,facility_id,family_id,first_name,last_name) VALUES($1,1,$2,'Other','Sibling')`, [contactId, id])
          await pool.query(`INSERT INTO family_member(family_id,member_id,is_active) VALUES($1,$2,TRUE)`, [id, contactId])
        }
        await pool.query(`INSERT INTO registrations(id,facility_id,first_name,last_name,email,inquiry_source,member_id,archived,created_at)
          VALUES($1,1,'Prior','Contact',$2,'/',$3,$4,$5)`,
        [id + 100, ` ${email.toUpperCase()} `, kind === 'archivedInquiry' ? null : contactId, kind === 'archivedInquiry', at])
      } else {
        const foreign = kind === 'foreignTrial'
        await pool.query(`INSERT INTO drop_in_registration(id,member_id,form_id,slot_group_id,class_date,first_name,last_name,email,benefit_type,status,created_at)
          VALUES($1,$2,$3,$3,'2026-11-23','Prior','Contact',$4,$5,$6,$7)`,
        [id + 200, kind === 'accountRequired' ? null : foreign ? 5 : id, foreign ? 2 : 1, email,
          /trial/i.test(kind) ? 'free_trial' : 'paid', kind === 'accountRequired' ? 'account_required'
            : kind === 'pendingDropIn' ? 'payment_pending' : kind === 'canceledTrial' || foreign ? 'cancelled' : 'attended', at])
      }
    }
    const directRange = { start: '2026-11-24', end: '2026-11-24', interval: 'day' }
    const directCases = await loadLeadConversionTrend(pool, 1, directRange, now)
    assert.equal(directCases.totals.conversions, 4)
    assert.equal(directCases.totals.directSignups, 3, 'only no contact, same-day later contact and foreign-only contact are direct')
    assert.equal(directCases.totals.totalLeads, 4, 'prior contacts outside the range do not become new leads again')
    assert.equal(directCases.totals.inquiries, 1, 'only the same-day earlier inquiry is a new non-direct lead')
    // Check each purchase in isolation so a false positive cannot cancel out a false negative.
    for (const fixture of cases) {
      await pool.query(`UPDATE additional_fee_redemption SET satisfied_at='2026-11-25T15:00:00Z'
        WHERE member_id BETWEEN 12 AND 23 AND member_id<>$1`, [fixture.id])
      await pool.query(`UPDATE additional_fee_redemption SET satisfied_at='2026-11-24T15:00:00Z' WHERE member_id=$1`, [fixture.id])
      const isolated = await loadLeadConversionTrend(pool, 1, directRange, now)
      assert.equal(isolated.totals.directSignups, [15, 17, 22].includes(fixture.id) ? 1 : 0, `direct classification for ${fixture.kind ?? 'no contact'}`)
    }

    const decemberClock = new Date('2026-12-10T17:00:00Z')
    const leadMonths = { start: '2026-11-01', end: '2026-12-10', interval: 'month' }
    const baseline = await loadLeadConversionTrend(pool, 1, leadMonths, decemberClock)
    await pool.query(`INSERT INTO family(id,facility_id,family_name) VALUES
      (24,1,'November inquiry December signup'),(25,1,'December direct signup'),(26,1,'Future signup');
      INSERT INTO member(id,facility_id,family_id,first_name,last_name) VALUES
        (24,1,24,'November','Lead'),(124,1,24,'November','Sibling'),(25,1,25,'December','Direct'),(26,1,26,'Future','Signup');
      INSERT INTO family_member(family_id,member_id,is_active) VALUES(24,24,TRUE),(24,124,TRUE),(25,25,TRUE),(26,26,TRUE);
      INSERT INTO registrations(id,facility_id,first_name,last_name,email,inquiry_source,member_id,created_at) VALUES
        (324,1,'November','Lead','november@example.test','/',24,'2026-11-05 15:00:00'),
        (424,1,'November','Sibling','november@example.test','/',124,'2026-12-01 15:00:00'),
        (326,1,'Future','Signup','future@example.test','/',26,'2026-11-06 15:00:00');
      INSERT INTO drop_in_registration(id,member_id,form_id,slot_group_id,class_date,first_name,last_name,email,benefit_type,status,created_at)
        VALUES(324,24,1,1,'2026-11-10','November','Lead','november@example.test','free_trial','attended','2026-11-10T15:00:00Z');
      INSERT INTO additional_fee_redemption(fee_id,member_id,period_key,amount_cents,satisfied_at) VALUES
        (1,24,'2027-12-04',8500,'2026-12-04T15:00:00Z'),(1,124,'2027-12-06',8500,'2026-12-06T15:00:00Z'),
        (1,25,'2027-12-08',8500,'2026-12-08T15:00:00Z'),(1,26,'2027-12-11',8500,'2026-12-11T15:00:00Z');`)
    const credited = await loadLeadConversionTrend(pool, 1, leadMonths, decemberClock)
    assert.equal(credited.buckets[0].conversions, baseline.buckets[0].conversions + 1, 'December signup is credited to the original November inquiry once across siblings')
    assert.equal(credited.buckets[0].totalLeads, baseline.buckets[0].totalLeads + 2)
    assert.equal(credited.buckets[1].conversions, 1, 'December contains only its own newly acquired direct signup')
    assert.equal(credited.buckets[1].directSignups, 1)
    assert.equal(credited.buckets[1].totalLeads, 1)
    assert.equal(credited.buckets[1].conversionRate, 100)
    assert.ok(credited.buckets.every(row => row.conversions === row.convertedLeads && row.conversions <= row.totalLeads))
    const novemberOnly = await loadLeadConversionTrend(pool, 1, { ...leadMonths, end: '2026-11-30' }, decemberClock)
    assert.equal(novemberOnly.totals.conversions, credited.buckets[0].conversions, 'November-only filters retain December outcomes known as of today')
    assert.equal(novemberOnly.totals.conversionRate, credited.buckets[0].conversionRate)
    const inquiryDay = await loadLeadConversionTrend(pool, 1, { start: '2026-11-05', end: '2026-11-05', interval: 'day' }, decemberClock)
    assert.equal(inquiryDay.totals.conversions, 1)
    assert.equal(inquiryDay.totals.directSignups, 0)
    assert.equal(inquiryDay.totals.conversionRate, 100)
    const inquiryWeek = await loadLeadConversionTrend(pool, 1, { start: '2026-11-05', end: '2026-11-06', interval: 'week' }, decemberClock)
    assert.equal(inquiryWeek.buckets[0].conversions, 1)
    assert.equal(inquiryWeek.buckets[0].totalLeads, 2)
    assert.equal(inquiryWeek.buckets[0].conversionRate, 50)
    const afterFutureSignup = await loadLeadConversionTrend(pool, 1, { start: '2026-11-06', end: '2026-11-06', interval: 'day' }, new Date('2026-12-12T17:00:00Z'))
    assert.equal(afterFutureSignup.totals.conversions, 1, 'a later signup updates its original November inquiry day')

    await pool.query(`INSERT INTO family(id,facility_id,family_name) VALUES
      (1000,1,'Legacy household'),(1001,1,'Ambiguous first'),(1002,1,'Ambiguous second'),
      (1003,1,'Cross-facility ambiguity'),(1004,1,'Former household'),(1006,2,'Foreign link');
      INSERT INTO member(id,facility_id,family_id,first_name,last_name) VALUES
        (1000,1,1000,'Legacy','Person'),(1001,1,1001,'Ambiguous','Person'),
        (1002,1,1003,'Cross-facility','Person'),(1004,1,1004,'Former','Person');
      INSERT INTO family_member(family_id,member_id,is_active) VALUES
        (1001,1001,TRUE),(1002,1001,FALSE),(1003,1002,TRUE),(1006,1002,FALSE),(1004,1004,FALSE);
      INSERT INTO additional_fee_redemption(fee_id,member_id,period_key,amount_cents,satisfied_at) VALUES
        (1,1000,'2027-12-09',8500,'2026-12-09T15:00:00Z'),(1,1001,'2027-12-09',8500,'2026-12-09T15:00:00Z'),
        (1,1002,'2027-12-09',8500,'2026-12-09T15:00:00Z'),(1,1004,'2027-12-09',0,'2026-12-09T15:00:00Z');`)
    const ownership = await loadLeadConversionTrend(pool, 1, { start: '2026-12-09', end: '2026-12-09', interval: 'day' }, decemberClock)
    assert.equal(ownership.totals.totalLeads, 2, 'legacy fallback and unambiguous inactive links retain purchase history')
    assert.equal(ownership.totals.conversions, 2, 'ambiguous household links, including foreign links, cannot claim an unbilled purchase')
    assert.equal(ownership.totals.directSignups, 2)
    assert.equal(ownership.totals.conversionRate, 100)
  } finally {
    await pool.end()
    await admin.query(`DROP SCHEMA ${schema} CASCADE`)
    await admin.end()
  }
})
