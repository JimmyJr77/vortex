// Counts only. There are deliberately no write, repair or export modes.
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import pg from 'pg'
import { readLeadSources } from '../newAdmin/leadPipelineSource.js'
import { buildLeadPipeline, inView } from '../newAdmin/leadPipelineModel.js'
import { currentEnrollmentSql } from '../newAdmin/memberActivity.js'

export async function auditLeadPipeline(db, facilityId) {
  const data = await readLeadSources(db, facilityId)
  const { entries, sourceKeys } = buildLeadPipeline(data)
  const {rows:[counts]} = await db.query(`SELECT
    (SELECT count(*) FROM registrations WHERE facility_id=$1)::int AS inquiries,
    (SELECT count(*) FROM family WHERE facility_id=$1)::int AS households,
    (SELECT count(*) FROM drop_in_registration d JOIN scheduling_form sf ON sf.id=d.form_id
      JOIN program p ON p.id=sf.program_id WHERE p.facility_id=$1)::int AS bookings,
    (SELECT count(*) FROM account_enrollment_current WHERE record_facility_id=$1)::int AS enrollments,
    (SELECT count(*) FROM account_enrollment_current WHERE record_facility_id=$1 AND historical_only)::int AS imported,
    (SELECT count(*) FROM account_enrollment_current e LEFT JOIN scheduling_form sf ON sf.id=e.form_id
      LEFT JOIN program p ON p.id=sf.program_id WHERE e.record_facility_id IS NULL AND p.facility_id IS NULL)::int AS unattributed,
    (SELECT count(*) FROM registrations WHERE facility_id IS NULL)::int AS unassigned,
    (SELECT count(*) FROM (SELECT lower(btrim(email)) FROM member
      WHERE NULLIF(btrim(email),'') IS NOT NULL GROUP BY 1 HAVING count(*)>1) d)::int AS duplicate_member_emails,
    (SELECT count(*) FROM (SELECT lower(btrim(email)) FROM app_user
      WHERE NULLIF(btrim(email),'') IS NOT NULL GROUP BY 1 HAVING count(*)>1) d)::int AS duplicate_login_emails`, [facilityId])
  const comparisons = {}
  const compare = (key, expected, rows) => {
    const ids = new Set(rows.map(row=>row.id))
    const sourceIds = new Set(expected.map(row=>row.id))
    comparisons[key] = { expected: expected.length, represented: ids.size,
      missing: expected.filter(row=>!ids.has(row.id)).length, extra: rows.filter(row=>!sourceIds.has(row.id)).length,
      repeated: rows.length - ids.size }
  }
  compare('families', data.families, entries.map(e=>e.group.family).filter(Boolean))
  for (const key of ['leads','bookings','enrollments','invites','requests','actions','mail','sends']) {
    compare(key, data[key], entries.flatMap(e=>e.group[key]))
  }
  const members = data.members.filter(m=>!m.staff || m.families.length || m.signup_source)
  compare('members', members, entries.flatMap(e=>e.group.members))
  const imported = data.enrollments.filter(e=>e.historical)
  const direct = data.enrollments.filter(e=>e.family_id || e.member_id)
  // Cross-check the pipeline against independently selected enrollment evidence,
  // including imported households that never submitted a Vortex inquiry.
  const evidence = (await db.query(`SELECT DISTINCT s.record_family_id AS family_id,
    (${currentEnrollmentSql('$2::date')}) AS active,
    (s.historical_only AND lower(s.record_enrollment_kind) IN ('enrolled','transfer')
      AND (s.enrollment_start_date IS NULL OR s.enrollment_start_date<=$2::date)
      AND (s.cancel_effective_date IS NULL OR s.enrollment_start_date<s.cancel_effective_date)) AS historical
    FROM account_enrollment_current s
    LEFT JOIN scheduling_form sf ON sf.id=s.form_id
    LEFT JOIN program p ON p.id=sf.program_id
    WHERE s.record_facility_id=$1 AND s.record_family_id IS NOT NULL AND p.is_trial_assessment IS NOT TRUE`,
    [facilityId,data.today])).rows
  const active = new Set(evidence.filter(r=>r.active).map(r=>Number(r.family_id)))
  const historical = new Set(evidence.filter(r=>r.historical).map(r=>Number(r.family_id)))
  const byFamily = new Map(entries.filter(e=>e.row.familyId).map(e=>[e.row.familyId,e]))
  const missingCurrent = [...active].filter(id=>!byFamily.get(id)?.coverage.current).length
  const missingFormer = [...historical].filter(id=>!active.has(id) && byFamily.get(id)?.row.segment!=='former').length
  const stillProspects = entries.filter(e=>e.closed && inView(e.row,'active')).length
  const missingAliases = data.aliases.filter(a=>!sourceKeys.has('member:'+a.retired_member_id)).length
  const inconsistent = Object.values(comparisons).some(r=>r.missing || r.extra || r.repeated) ||
    data.leads.length!==counts.inquiries || data.families.length!==counts.households ||
    data.bookings.length!==counts.bookings || imported.length!==counts.imported ||
    direct.length!==counts.enrollments || missingFormer || missingCurrent || stillProspects || missingAliases ||
    counts.duplicate_member_emails || counts.duplicate_login_emails
  return { ok: !inconsistent, asOf: data.today, counts, comparisons, missingFormer, missingCurrent, stillProspects,
    retiredAliases: data.aliases.length, missingAliases, excludedStaff: data.members.length-members.length,
    trialBookings: data.bookings.filter(b=>b.trial).length, importedHouseholds: entries.filter(e=>e.group.enrollments.some(r=>r.historical)).length,
    formerWithoutKnownLastDay: entries.filter(e=>e.row.segment==='former' && !e.row.lastActiveOn).length,
    views: Object.fromEntries(['active','former','converted','lost','archived','review','all'].map(view=>
      [view, entries.filter(e=>inView(e.row,view)).length])) }
}

if (process.argv[1]===fileURLToPath(import.meta.url)) {
  const facilityId = Number(process.argv[2])
  if (!Number.isSafeInteger(facilityId) || facilityId<=0) throw new Error('Provide the facility ID.')
  const production = process.argv.includes('--production')
  if (production) dotenv.config({path:fileURLToPath(new URL('../.env.local',import.meta.url)),quiet:true})
  const connectionString = production ? process.env.EXTERNAL_DB_URL : process.env.NEW_ADMIN_TEST_DATABASE_URL
  if (!connectionString) throw new Error('The selected database URL is not configured.')
  const db = new pg.Client({ connectionString, ...(production && {ssl:{rejectUnauthorized:false}}),
    options:'-c default_transaction_read_only=on -c jit=off -c statement_timeout=30000' })
  try {
    await db.connect()
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const audit = await auditLeadPipeline(db, facilityId)
    console.log(JSON.stringify(audit, null, 2))
    if (!audit.ok) process.exitCode=1
  } catch(error) {
    console.error('Unable to complete the read-only reconciliation.',error.code || 'Check database access and schema.')
    process.exitCode=1
  } finally {
    await db.query('ROLLBACK').catch(()=>{})
    await db.end()
  }
}
