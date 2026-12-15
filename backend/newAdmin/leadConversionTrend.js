import { readLeadSources } from './leadPipelineSource.js'
import { buildLeadPipeline } from './leadPipelineModel.js'
import { id, inputError } from './common.js'
import { annualMembershipPurchaseHistorySql } from '../scheduling/annualMembership.js'
import { leadDirectoryCtes } from './leadDeduplication.js'
import { memberHasActiveMembershipSql } from './memberActivity.js'

const measures = ['inquiries', 'freeTrials', 'dropIns', 'directSignups', 'conversions', 'totalLeads', 'convertedLeads']
const withRate = counts => ({ ...counts, conversionRate: counts.totalLeads > 0 ? counts.convertedLeads / counts.totalLeads * 100 : null })
const shift = (day, amount) => new Date(Date.parse(`${day}T12:00:00Z`) + amount * 86400000).toISOString().slice(0, 10)
function validDay(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(`${value}T12:00:00Z`))
    && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value
}
export function conversionRange(query, today) {
  const end = query.end ?? today
  if (!validDay(end)) throw inputError('Choose a valid end date.')
  const start = query.start ?? shift(end, -364)
  const interval = query.interval ?? 'month'
  if (!validDay(start) || !validDay(end) || start > end || end > today
    || (Date.parse(end) - Date.parse(start)) / 86400000 > 1095
    || !['day', 'week', 'month'].includes(interval)) throw inputError('Choose valid dates through today, up to three years, and a daily, weekly or monthly interval.')
  return { start, end, interval }
}
const bucket = (day, interval) => interval === 'month' ? `${day.slice(0, 7)}-01`
  : interval === 'week' ? shift(day, -((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7)) : day

export function buildLeadConversionTrend(events, { start, end, interval }, today, timezone) {
  const buckets = new Map()
  for (let day = start; day <= end; day = shift(day, 1)) {
    const key = bucket(day, interval)
    if (!buckets.has(key)) buckets.set(key, { key, start: day, end: day, ...Object.fromEntries(measures.map(key => [key, 0])) })
    buckets.get(key).end = day
  }
  const totals = Object.fromEntries(measures.map(key => [key, 0]))
  for (const event of events) {
    if (!measures.includes(event.measure) || event.day < start || event.day > end) continue
    const count = Number(event.count)
    buckets.get(bucket(event.day, interval))[event.measure] += count
    totals[event.measure] += count
  }
  return { start, end, interval, today, timezone, totals: withRate(totals), buckets: [...buckets.values()].map(withRate) }
}

export function familyTrendEvents(snapshot) {
  const events=[]
  const add=(measure,day)=>{if(day && day<=snapshot.data.today)events.push({measure,day,count:1})}
  for(const {counted,row,group,direct,firstInterest} of snapshot.entries) {
    if(!counted)continue
    add('totalLeads',row.firstContactOn)
    if(!direct && firstInterest)add('inquiries',row.firstContactOn)
    if(row.convertedOn && row.convertedOn<=snapshot.data.today) {
      add('conversions',row.firstContactOn)
      add('convertedLeads',row.firstContactOn)
      if(direct)add('directSignups',row.firstContactOn)
    }
    const bookings=group.bookings.filter(b=>['confirmed','attended'].includes(b.status)).sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at))
    add('freeTrials',snapshot.day(bookings.find(b=>b.trial)?.created_at))
    add('dropIns',snapshot.day(bookings.find(b=>!b.trial && !b.has_membership)?.created_at))
  }
  return events
}

export async function loadLeadConversionTrend(pool, facilityId, query = {}, now = new Date()) {
  const facility = id(facilityId, 'facility')
  const db = await pool.connect()
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    await db.query("SET LOCAL statement_timeout = '8s'")
    const { rows: [clock] } = await db.query(`SELECT COALESCE(NULLIF(timezone,''),'America/New_York') AS timezone,
      ($2::timestamptz AT TIME ZONE COALESCE(NULLIF(timezone,''),'America/New_York'))::date::text AS today
      FROM facility WHERE id=$1`, [facility, now])
    if (!clock) throw inputError('Facility not found.', 404)
    const range = conversionRange(query, clock.today)
    if((await db.query("SELECT to_regclass('account_enrollment_current') IS NOT NULL AS shared")).rows[0].shared) {
      const snapshot=buildLeadPipeline(await readLeadSources(db,facility,{now}))
      const result=buildLeadConversionTrend(familyTrendEvents(snapshot),range,clock.today,clock.timezone)
      await db.query('COMMIT')
      return result
    }
    // Compatibility for standalone annual-membership reports on old schemas
    // that predate the shared enrollment records.
    const localDay = value => `(${value} AT TIME ZONE $4)::date`
    const rows = await db.query(`/* new-admin:lead-conversion-trend */ WITH ${leadDirectoryCtes('$1')},
      member_families AS MATERIALIZED (
        SELECT m.id AS member_id,link.family_id FROM member m JOIN family_member link ON link.member_id=m.id
          JOIN family f ON f.id=link.family_id AND f.facility_id=$1 WHERE m.facility_id=$1
        UNION SELECT m.id,m.family_id FROM member m JOIN family f ON f.id=m.family_id AND f.facility_id=$1
          WHERE m.facility_id=$1 AND NOT EXISTS(SELECT 1 FROM family_member link WHERE link.member_id=m.id)
      ), prospect_events AS MATERIALIZED (
        SELECT assignment.canonical_id AS id,min(source.created_at AT TIME ZONE 'UTC') AS occurred_at
        FROM lead_assignments assignment JOIN lead_base source ON source.id=assignment.id GROUP BY assignment.canonical_id
      ), lead_members AS MATERIALIZED (
        SELECT r.id,linked.member_id FROM effective_leads r CROSS JOIN LATERAL (
          SELECT r.member_id UNION SELECT r.converted_member_id
          UNION SELECT NULLIF(to_jsonb(r)->>'dedup_trial_contact_member_id','')::bigint
          UNION SELECT CASE WHEN COALESCE(child->>'memberId',child->>'member_id','') ~ '^[0-9]{1,18}$'
            THEN COALESCE(child->>'memberId',child->>'member_id')::bigint END
          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.campers)='array' THEN r.campers ELSE '[]'::jsonb END) child
        ) linked(member_id)
      -- A booking request is outreach even if it is pending, canceled or predates account creation.
      ), booking_contacts AS MATERIALIZED (
        SELECT booking.id,booking.member_id,booking.email,booking.created_at AS occurred_at,booking.status,booking.class_date,
          CASE WHEN booking.benefit_type='free_trial' THEN 'freeTrials' ELSE 'dropIns' END AS measure
        FROM drop_in_registration booking JOIN scheduling_form form ON form.id=booking.form_id
          JOIN program class ON class.id=form.program_id AND class.facility_id=$1
          LEFT JOIN member athlete ON athlete.id=booking.member_id AND athlete.facility_id=$1
        WHERE booking.member_id IS NULL OR athlete.id IS NOT NULL
      -- Read membership history once, then resolve its household ownership in
      -- bulk. Billed purchases stay with their original household after moves;
      -- unbilled purchases require exactly one household, including old links.
      ), membership_history AS MATERIALIZED (
        SELECT purchase.* FROM (${annualMembershipPurchaseHistorySql()}) purchase
        WHERE EXISTS(SELECT 1 FROM family_billing_account account JOIN family owner ON owner.id=account.family_id
          WHERE account.id=purchase.family_billing_account_id AND owner.facility_id=$1)
          OR (purchase.family_billing_account_id IS NULL AND EXISTS(SELECT 1 FROM member athlete
            WHERE athlete.id=purchase.member_id AND athlete.facility_id=$1))
      ), owned_purchases AS (
        SELECT account.family_id,purchase.purchased_at
        FROM membership_history purchase
          JOIN family_billing_account account ON account.id=purchase.family_billing_account_id
          JOIN family owner ON owner.id=account.family_id AND owner.facility_id=$1
        UNION ALL
        SELECT household.family_id,purchase.purchased_at
        FROM membership_history purchase JOIN member athlete ON athlete.id=purchase.member_id AND athlete.facility_id=$1
          CROSS JOIN LATERAL (
            SELECT min(link.family_id) AS family_id FROM family_member link WHERE link.member_id=athlete.id
              HAVING count(DISTINCT link.family_id)=1
            UNION ALL SELECT athlete.family_id WHERE NOT EXISTS(SELECT 1 FROM family_member link WHERE link.member_id=athlete.id)
          ) household
          JOIN family owner ON owner.id=household.family_id AND owner.facility_id=$1
        WHERE purchase.family_billing_account_id IS NULL
      ), first_purchases AS MATERIALIZED (
        SELECT family_id,min(purchased_at) AS purchased_at,${localDay('min(purchased_at)')} AS day
        FROM owned_purchases WHERE ${localDay('purchased_at')}<=$5::date GROUP BY family_id
      ), lead_families AS (
        SELECT prospect.id,count(DISTINCT household.family_id) AS family_count,min(household.family_id) AS family_id
        FROM prospect_events prospect LEFT JOIN lead_members linked ON linked.id=prospect.id
          LEFT JOIN member_families household ON household.member_id=linked.member_id GROUP BY prospect.id
      ), email_families AS (
        SELECT lower(btrim(email)) AS email,count(DISTINCT family_id) AS family_count,min(family_id) AS family_id FROM (
          SELECT member.email,household.family_id FROM member_families household JOIN member ON member.id=household.member_id
          UNION ALL SELECT lead.email,household.family_id FROM effective_leads lead JOIN lead_families household ON household.id=lead.id
            WHERE household.family_count=1
          UNION ALL SELECT booking.email,household.family_id FROM booking_contacts booking
            JOIN member_families household ON household.member_id=booking.member_id
        ) contacts WHERE NULLIF(btrim(email),'') IS NOT NULL GROUP BY lower(btrim(email))
      ), lead_identities AS (
        SELECT lead.id,CASE WHEN household.family_count=1 THEN 'family:'||household.family_id::text
          WHEN household.family_count>1 OR email.family_count>1 THEN 'lead:'||lead.id::text
          WHEN email.family_count=1 THEN 'family:'||email.family_id::text
          WHEN NULLIF(btrim(lead.email),'') IS NOT NULL THEN 'email:'||lower(btrim(lead.email))
          ELSE 'lead:'||lead.id::text END AS identity
        FROM effective_leads lead JOIN lead_families household ON household.id=lead.id
          LEFT JOIN email_families email ON email.email=lower(btrim(lead.email))
      ), booking_identities AS (
        SELECT member_id,CASE WHEN count(DISTINCT family_id)=1 THEN 'family:'||min(family_id)::text
          ELSE 'member:'||member_id::text END AS identity FROM member_families GROUP BY member_id
      ), identified_bookings AS (
        SELECT COALESCE(identity.identity,CASE WHEN email.family_count=1 THEN 'family:'||email.family_id::text
          WHEN email.family_count>1 THEN COALESCE('member:'||booking.member_id::text,'booking:'||booking.id::text)
          WHEN NULLIF(btrim(booking.email),'') IS NOT NULL THEN 'email:'||lower(btrim(booking.email))
          ELSE COALESCE('member:'||booking.member_id::text,'booking:'||booking.id::text) END) AS identity,
          booking.*
        FROM booking_contacts booking LEFT JOIN booking_identities identity ON identity.member_id=booking.member_id
          LEFT JOIN email_families email ON email.email=lower(btrim(booking.email))
      ), booking_touches AS (
        SELECT identity,${localDay('booking.occurred_at')} AS day,measure FROM identified_bookings booking
        WHERE member_id IS NOT NULL AND status IN ('confirmed','attended') AND (measure='freeTrials'
          OR NOT ${memberHasActiveMembershipSql('booking.member_id', 'booking.class_date')})
      ), inquiry_touches AS (
        SELECT identity.identity,prospect.occurred_at
          FROM prospect_events prospect JOIN lead_identities identity ON identity.id=prospect.id
        UNION ALL SELECT identity,occurred_at FROM identified_bookings
      ), first_inquiries AS (
        SELECT identity,min(occurred_at) AS occurred_at,${localDay('min(occurred_at)')} AS day FROM inquiry_touches GROUP BY identity
      ), family_contacts AS (
        SELECT family_id,min(occurred_at) AS occurred_at FROM (
          SELECT purchase.family_id,inquiry.occurred_at FROM first_inquiries inquiry
            JOIN first_purchases purchase ON inquiry.identity='family:'||purchase.family_id::text
          UNION ALL SELECT household.family_id,prospect.occurred_at FROM prospect_events prospect
            JOIN lead_members linked ON linked.id=prospect.id JOIN member_families household ON household.member_id=linked.member_id
          UNION ALL SELECT household.family_id,booking.occurred_at FROM booking_contacts booking
            JOIN member_families household ON household.member_id=booking.member_id
        ) contacts GROUP BY family_id
      ), first_leads AS (
        SELECT identity,min(day) AS day FROM (
          SELECT identity,day FROM first_inquiries
          UNION ALL SELECT 'family:'||family_id::text,day FROM first_purchases WHERE day IS NOT NULL
        ) touches GROUP BY identity
      ), lead_outcomes AS (
        SELECT lead.*,purchase.day AS converted_on,purchase.purchased_at,inquiry.day AS inquiry_on,inquiry.occurred_at AS inquiry_at
        FROM first_leads lead LEFT JOIN first_purchases purchase ON lead.identity='family:'||purchase.family_id::text
          LEFT JOIN first_inquiries inquiry ON inquiry.identity=lead.identity
      ), first_bookings AS (
        SELECT identity,measure,min(day) AS day FROM booking_touches GROUP BY identity,measure
      -- Credit conversions to the original lead date, including purchases after the displayed range.
      -- Compare instants so later contact on the purchase day does not erase a direct signup.
      ), converted_leads AS (
        SELECT lead.day,(contact.occurred_at IS NULL OR contact.occurred_at>lead.purchased_at) AS direct
        FROM lead_outcomes lead LEFT JOIN family_contacts contact ON lead.identity='family:'||contact.family_id::text
        WHERE lead.converted_on<=$5::date
      ), events AS (
        SELECT 'inquiries' AS measure,day FROM lead_outcomes WHERE inquiry_on=day AND (purchased_at IS NULL OR inquiry_at<=purchased_at)
        UNION ALL SELECT measure,day FROM first_bookings
        UNION ALL SELECT 'conversions',day FROM converted_leads
        UNION ALL SELECT 'directSignups',day FROM converted_leads WHERE direct
        UNION ALL SELECT 'totalLeads',day FROM first_leads
        UNION ALL SELECT 'convertedLeads',day FROM converted_leads
      ) SELECT measure,day::text,count(*)::int AS count FROM events
        WHERE day BETWEEN $2::date AND $3::date GROUP BY measure,day ORDER BY day`,
    [facility, range.start, range.end, clock.timezone, clock.today])
    const data = buildLeadConversionTrend(rows.rows, range, clock.today, clock.timezone)
    await db.query('COMMIT')
    return data
  } catch (error) { await db.query('ROLLBACK'); throw error }
  finally { db.release() }
}
