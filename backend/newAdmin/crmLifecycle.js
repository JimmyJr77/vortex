import { inquiryMemberMatchJoin } from './inquiryMemberMatch.js'
import { currentEnrollmentSql } from './memberActivity.js'
import { currentHouseholdLinkSql } from './householdStatus.js'
import { relatedAthletes } from './leadParticipation.js'
import { id, inputError } from './common.js'
import { loadDropInDateOccurrences } from '../scheduling/dropInOccurrences.js'
import { lockSchedulingDay } from '../scheduling/dayCancellation.js'

export const CRM_LIFECYCLE_STAGES = [
  'inquiry', 'trial_booked', 'trial_attended', 'signed_up', 'active', 'paused',
  'cancelled', 'reactivated', 'ended',
]

const explicitContact = `COALESCE(r.converted_member_id, NULLIF(to_jsonb(r)->>'trial_contact_member_id','')::bigint,r.member_id)`
const trialSource = `lower(btrim(COALESCE(r.inquiry_source,''),' /')) IN ('free_trial','free-trial','free trial','trial')`

// Each call receives trusted SQL identifiers. Request parameters stay bound in
// the caller. A family gets the enrollments held by that account and no classes
// billed to a different household after one of its children moves.
function lifecycleCtes(kind, record) {
  const currentClass = currentEnrollmentSql('loc.today')
  return `location AS (
    SELECT COALESCE(NULLIF(timezone,''),'America/New_York') AS timezone,
      (now() AT TIME ZONE COALESCE(NULLIF(timezone,''),'America/New_York'))::date AS today
    FROM facility WHERE id=$1
  ), selected_lead AS MATERIALIZED (
    SELECT r.* FROM registrations r
    WHERE ${kind}='lead' AND r.facility_id=$1 AND r.id=${record}
  ), lead_subjects AS MATERIALIZED (
    SELECT athlete.id FROM selected_lead r
    CROSS JOIN LATERAL (SELECT NULL::bigint AS member_id) inquiry_contact
    CROSS JOIN LATERAL (${relatedAthletes} SELECT id FROM athletes) athlete
  ), subjects AS MATERIALIZED (
    SELECT m.id, (to_jsonb(u)->>'created_at')::timestamptz AS account_created_at, u.id AS app_user_id,
      NULLIF(lower(btrim(m.email)),'') AS member_email, NULLIF(lower(btrim(u.email)),'') AS login_email,
      NULLIF(btrim(concat_ws(' ',m.first_name,m.last_name)), '') AS name
    FROM member m LEFT JOIN app_user u ON u.id=m.app_user_id AND u.facility_id=$1
    WHERE m.facility_id=$1 AND (
      (${kind}='member' AND m.id=${record})
      OR (${kind}='family' AND ${currentHouseholdLinkSql('m', record)})
      OR (${kind}='lead' AND m.id IN (SELECT id FROM lead_subjects))
    )
  ), inquiry_candidates AS MATERIALIZED (
    SELECT r.id, r.created_at AT TIME ZONE 'UTC' AS created_at, r.archived,
      NOT (${trialSource}) AS is_inquiry, r.facility_id, r.email, ${explicitContact} AS contact_id
    FROM registrations r WHERE r.facility_id=$1 AND ((${kind}='lead' AND r.id=${record})
      OR ${explicitContact} IN (SELECT id FROM subjects)
      OR (${explicitContact} IS NULL AND lower(btrim(r.email)) IN (
        SELECT member_email FROM subjects UNION SELECT login_email FROM subjects
      )))
  ), inquiries AS MATERIALIZED (
    SELECT r.id,r.created_at,r.archived,r.is_inquiry
    FROM inquiry_candidates r ${inquiryMemberMatchJoin('r.facility_id', 'r.email')}
    WHERE (${kind}='lead' AND r.id=${record}) OR COALESCE(r.contact_id,inquiry_contact.member_id) IN (SELECT id FROM subjects)
  ), trials AS MATERIALIZED (
    SELECT d.id, d.member_id, athlete.name, d.status, d.created_at, d.class_date,
      (to_jsonb(d)->>'attended_recorded_at')::timestamptz AS recorded_at,
      COALESCE(NULLIF(p.display_name,''),p.name,sf.title,'Trial class') AS class_name
    FROM subjects athlete JOIN drop_in_registration d ON d.member_id=athlete.id
    JOIN scheduling_form sf ON sf.id=d.form_id
    LEFT JOIN program p ON p.id=sf.program_id AND p.facility_id=$1
    WHERE d.benefit_type='free_trial' AND d.status IN ('confirmed','attended','cancelled')
      AND (sf.program_id IS NULL OR p.id IS NOT NULL)
  ), source_enrollments AS MATERIALIZED (
    SELECT s.*, athlete.name AS athlete_name, COALESCE(NULLIF(s.record_class_name,''),sf.title,'Class') AS class_name,
      ${currentClass} AS active_now,
      dates.starts_on, dates.ends_on, loc.today, loc.timezone
    FROM account_enrollment_current s CROSS JOIN location loc
    LEFT JOIN member m ON m.id=s.record_member_id AND m.facility_id=$1
    CROSS JOIN LATERAL (SELECT NULLIF(btrim(concat_ws(' ',COALESCE(m.first_name,s.first_name),
      COALESCE(m.last_name,s.last_name))), '') AS name) athlete
    LEFT JOIN scheduling_form sf ON sf.id=s.form_id
    LEFT JOIN scheduling_slot_group g ON g.id=s.slot_group_id AND g.form_id=sf.id
    LEFT JOIN scheduling_offering o ON o.id=g.offering_id AND o.form_id=sf.id
    CROSS JOIN LATERAL (SELECT
      CASE WHEN o.id IS NOT NULL AND (g.inherits_offering_dates OR (g.active_start IS NULL AND g.active_end IS NULL))
        THEN o.start_date ELSE COALESCE(g.active_start,sf.start_date) END AS starts_on,
      COALESCE(CASE WHEN o.id IS NOT NULL AND (g.inherits_offering_dates OR (g.active_start IS NULL AND g.active_end IS NULL))
        THEN o.end_date ELSE COALESCE(g.active_end,sf.end_date) END,s.record_program_end) AS ends_on
    ) dates
    WHERE s.record_facility_id=$1 AND (
      (${kind}='family' AND s.record_family_id=${record})
      OR ((${kind}<>'family' OR s.record_family_id IS NULL) AND s.record_member_id IN (SELECT id FROM subjects))
    ) AND s.status IN ('confirmed','completed','cancelled','paused','historical')
      AND COALESCE(s.record_enrollment_kind,'') !~* 'trial|waitlist|request'
  ), activity AS MATERIALIZED (
    SELECT a.id, a.signup_id, a.occurred_at, a.event_type, a.before_value->>'status' AS before_status,
      a.after_value->>'status' AS after_status,
      COALESCE(account_source_date(a.after_value->>'cancelEffectiveDate'),
        account_source_date(a.details->>'effectiveDate'),
        account_source_date(a.details->'preview'->>'effectiveDate')) AS effective_date
    FROM source_enrollments s JOIN billing_account_activity a ON a.signup_id=s.id
    JOIN family_billing_account b ON b.id=a.family_billing_account_id
    JOIN family f ON f.id=b.family_id AND f.facility_id=$1
    WHERE NOT s.historical_only AND a.event_type IN ('enrollment_status_changed',
      'enrollment_class_swapped','enrollment_cancelled_immediately','enrollment_cancellation_scheduled',
      'canceled_enrollment_error_suppressed')
  ), enrollments AS MATERIALIZED (
    SELECT s.*, CASE WHEN s.historical_only THEN s.enrollment_start_date
      ELSE GREATEST(COALESCE(s.enrollment_start_date,(s.created_at AT TIME ZONE s.timezone)::date),s.starts_on) END AS start_on,
      CASE WHEN s.historical_only OR s.status='cancelled' OR s.cancel_effective_date <= s.today THEN
        COALESCE(s.cancel_effective_date, (SELECT max(COALESCE(a.effective_date,
          CASE WHEN a.event_type='enrollment_cancelled_immediately' THEN (a.occurred_at AT TIME ZONE s.timezone)::date END))
          FROM activity a WHERE a.signup_id=s.id AND (a.after_status='cancelled'
            OR a.event_type IN ('enrollment_cancelled_immediately','enrollment_cancellation_scheduled'))))
      END AS cancel_on,
      COALESCE(s.status='cancelled' AND NOT EXISTS (SELECT 1 FROM activity a WHERE a.signup_id=s.id
        AND a.event_type='enrollment_class_swapped'),FALSE) AS cancelled_record
    FROM source_enrollments s
    WHERE NOT EXISTS (SELECT 1 FROM activity a WHERE a.signup_id=s.id AND a.event_type='canceled_enrollment_error_suppressed')
  ), qualified_enrollments AS MATERIALIZED (
    SELECT s.*,
      (s.cancelled_record OR (s.cancel_on <= s.today AND NOT EXISTS (
        SELECT 1 FROM activity a WHERE a.signup_id=s.id AND a.event_type='enrollment_class_swapped'))) AS was_cancelled,
      EXISTS (SELECT 1 FROM activity a WHERE a.signup_id=s.id AND a.event_type='enrollment_status_changed'
        AND a.before_status IN ('paused','cancelled','completed') AND a.after_status='confirmed'
        AND COALESCE(a.effective_date,(a.occurred_at AT TIME ZONE s.timezone)::date)<=s.today) AS resumed,
      (s.start_on<=s.today AND EXISTS (SELECT 1 FROM enrollments former WHERE former.record_member_id=s.record_member_id
        AND former.id<>s.id AND (former.re_enrolled_signup_id=s.id OR (
          former.cancel_on<s.start_on AND former.start_on<former.cancel_on
          AND NOT EXISTS (SELECT 1 FROM activity a WHERE a.signup_id=former.id AND a.event_type='enrollment_class_swapped')
          AND NOT EXISTS (SELECT 1 FROM enrollments overlap WHERE overlap.id<>s.id AND overlap.id<>former.id
            AND overlap.record_member_id=s.record_member_id AND overlap.start_on<former.cancel_on
            AND COALESCE(overlap.cancel_on,overlap.ends_on,(overlap.completed_at AT TIME ZONE overlap.timezone)::date,'infinity'::date)>former.cancel_on
            AND (overlap.status<>'cancelled' OR overlap.cancel_on IS NOT NULL)))
      ))) AS returned
    FROM enrollments s
  )`
}

export function crmLifecycleSql(alias) {
  return `(WITH ${lifecycleCtes(`${alias}.kind`, `${alias}.id`)}
    SELECT CASE
      WHEN EXISTS (SELECT 1 FROM qualified_enrollments WHERE active_now AND (resumed OR returned)) THEN 'reactivated'
      WHEN ${alias}.enrolled THEN 'active'
      WHEN EXISTS (SELECT 1 FROM qualified_enrollments WHERE active_now) THEN 'active'
      WHEN EXISTS (SELECT 1 FROM qualified_enrollments WHERE NOT historical_only AND NOT COALESCE(was_cancelled,FALSE)
        AND archived_at IS NULL AND orphaned_at IS NULL AND (ends_on IS NULL OR ends_on>=today)
        AND (status='paused' OR (status='confirmed' AND pause_effective_date<=today))) THEN 'paused'
      WHEN EXISTS (SELECT 1 FROM qualified_enrollments WHERE NOT historical_only AND NOT COALESCE(was_cancelled,FALSE)
        AND status='confirmed' AND (ends_on IS NULL OR ends_on>=today) AND archived_at IS NULL AND orphaned_at IS NULL) THEN 'signed_up'
      WHEN EXISTS (SELECT 1 FROM qualified_enrollments WHERE was_cancelled) THEN 'cancelled'
      WHEN EXISTS (SELECT 1 FROM qualified_enrollments WHERE status='completed' OR ends_on<today
        OR (historical_only AND start_on IS NOT NULL)) THEN 'ended'
      WHEN EXISTS (SELECT 1 FROM trials WHERE status='attended') THEN 'trial_attended'
      WHEN EXISTS (SELECT 1 FROM trials WHERE status='confirmed') THEN 'trial_booked'
      WHEN EXISTS (SELECT 1 FROM inquiries WHERE is_inquiry AND (archived IS NOT TRUE OR ${alias}.kind='lead')) THEN 'inquiry'
      WHEN EXISTS (SELECT 1 FROM subjects WHERE app_user_id IS NOT NULL) THEN 'signed_up'
    END)`
}

async function readTimeline(db, { facilityId, kind, recordId, paging, after = null }) {
  const result = (await db.query(`/* CRM lifecycle history */
    WITH ${lifecycleCtes('$2', '$3')}, timeline AS (
      SELECT 'inquiry:'||i.id AS key, 'inquiry' AS type, i.created_at::timestamptz AS occurred_at,
        NULL::date AS occurred_on, NULL::bigint AS member_id, NULL::text AS member_name, 'Inquiry received' AS label
      FROM inquiries i WHERE i.is_inquiry
      UNION ALL
      SELECT 'account:'||id,'account_created',account_created_at,NULL,id,name,'Vortex account created'
      FROM subjects WHERE app_user_id IS NOT NULL
      UNION ALL
      SELECT 'trial-booked:'||id,'trial_booked',created_at,NULL,member_id,name,class_name
      FROM trials WHERE status IN ('confirmed','attended')
      UNION ALL
      SELECT 'trial-attended:'||id,'trial_attended',NULL,class_date,member_id,name,class_name
      FROM trials WHERE status='attended'
      UNION ALL
      SELECT 'trial-cancelled:'||id,'trial_cancelled',NULL,NULL,member_id,name,class_name
      FROM trials WHERE status='cancelled'
      UNION ALL
      SELECT 'signed-up:'||id,'signed_up',CASE WHEN NOT historical_only THEN created_at END,
        CASE WHEN historical_only THEN start_on END,record_member_id,athlete_name,class_name
      FROM qualified_enrollments WHERE NOT historical_only OR start_on IS NOT NULL
      UNION ALL
      SELECT 'class-start:'||id,'active',NULL,start_on,record_member_id,athlete_name,class_name
      FROM qualified_enrollments WHERE start_on<=today AND (start_on<cancel_on OR (status<>'cancelled' AND cancel_on IS NULL))
        AND NOT historical_only
      UNION ALL
      SELECT 'class-pause:'||s.id,'paused',paused_at,pause_effective_date,record_member_id,athlete_name,class_name
      FROM qualified_enrollments s WHERE NOT historical_only AND (status='paused'
        OR (status='confirmed' AND pause_effective_date<=today))
        AND NOT EXISTS (SELECT 1 FROM activity a WHERE a.signup_id=s.id AND a.after_status='paused' AND a.effective_date=s.pause_effective_date)
      UNION ALL
      SELECT 'class-cancel:'||s.id,'cancelled',NULL,cancel_on,record_member_id,athlete_name,class_name
      FROM qualified_enrollments s WHERE was_cancelled
        AND NOT EXISTS (SELECT 1 FROM activity a WHERE a.signup_id=s.id AND a.after_status='cancelled'
          AND a.effective_date=s.cancel_on)
      UNION ALL
      SELECT 'class-end:'||id,'ended',completed_at,ends_on,record_member_id,athlete_name,class_name
      FROM qualified_enrollments WHERE NOT COALESCE(was_cancelled,FALSE) AND (status='completed' OR ends_on<today)
      UNION ALL
      SELECT 'transition:'||a.id, CASE a.after_status WHEN 'paused' THEN 'paused' WHEN 'cancelled' THEN 'cancelled'
        ELSE 'reactivated' END, CASE WHEN a.effective_date IS NULL THEN a.occurred_at END,
        a.effective_date,s.record_member_id,s.athlete_name,s.class_name
      FROM activity a JOIN qualified_enrollments s ON s.id=a.signup_id
      WHERE a.event_type='enrollment_status_changed' AND (a.after_status IN ('paused','cancelled')
        OR (a.after_status='confirmed' AND a.before_status IN ('paused','cancelled','completed')))
        AND COALESCE(a.effective_date,(a.occurred_at AT TIME ZONE s.timezone)::date)<=s.today
      UNION ALL
      SELECT 'class-return:'||id,'reactivated',NULL,start_on,record_member_id,athlete_name,class_name
      FROM qualified_enrollments WHERE returned AND NOT resumed
    ), ordered AS (
      SELECT t.*, COALESCE(t.occurred_at,t.occurred_on::timestamp AT TIME ZONE loc.timezone) AS sort_time,
        trial.id AS booking_id, trial.class_date,
        CASE WHEN t.type='trial_attended' THEN trial.recorded_at END AS recorded_at,
        COALESCE(t.type='trial_booked' AND trial.status='confirmed' AND trial.class_date<=loc.today,FALSE) AS can_mark_attended
      FROM timeline t CROSS JOIN location loc
      LEFT JOIN trials trial ON t.key IN ('trial-booked:'||trial.id,'trial-attended:'||trial.id,'trial-cancelled:'||trial.id)
      WHERE $6::timestamptz IS NULL OR (
        t.type IN ('trial_booked','trial_attended','signed_up')
        AND (t.occurred_at>$6 OR (t.occurred_at IS NULL AND t.occurred_on>($6 AT TIME ZONE loc.timezone)::date))
      )
    ), page AS (
      SELECT * FROM ordered ORDER BY sort_time DESC NULLS LAST,key LIMIT $4 OFFSET $5
    )
    SELECT (SELECT count(*)::int FROM ordered) AS total,
      (SELECT timezone FROM location) AS timezone,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',key,'type',type,'occurredAt',
        COALESCE(to_jsonb(occurred_at),to_jsonb(occurred_on)),'memberId',member_id,'memberName',member_name,'label',label,
        'bookingId',booking_id,'classDate',class_date,'recordedAt',recorded_at,'canMarkAttended',can_mark_attended)
        ORDER BY sort_time DESC NULLS LAST,key) FROM page),'[]'::jsonb) AS events`,
  [facilityId, kind, recordId, paging.pageSize, paging.offset, after])).rows[0]
  return {
    lifecyclePage: paging.page,
    lifecyclePageSize: paging.pageSize,
    lifecycleTotal: result?.total ?? 0,
    lifecycleEvents: result?.events ?? [],
    lifecycleTimeZone: result?.timezone ?? 'America/New_York',
  }
}

export function readCrmLifecycleTimeline(db, input) {
  return readTimeline(db, input)
}

export async function readCrmLifecycleOutcomes(db, { facilityId, kind, recordId, after }) {
  if (!after || !Number.isFinite(Date.parse(after))) throw inputError('A valid send time is required.')
  const result = await readTimeline(db, { facilityId, kind, recordId, after, paging: { page: 1, pageSize: 100, offset: 0 } })
  return result.lifecycleEvents
}

export async function saveCrmTrialAttendance(pool, { facilityId, bookingId, userId }) {
  const params = [id(bookingId, 'trial booking'), id(facilityId, 'facility')]
  const actor = id(userId, 'staff user')
  const db = await pool.connect()
  const trialQuery = `SELECT d.id,d.status,d.class_date::text AS class_date,d.slot_group_id,
      d.attended_recorded_at,
      (clock_timestamp() AT TIME ZONE COALESCE(NULLIF(f.timezone,''),'America/New_York'))::date::text AS today,
      (clock_timestamp() AT TIME ZONE COALESCE(NULLIF(f.timezone,''),'America/New_York'))::time::text AS local_time
    FROM drop_in_registration d
    JOIN member m ON m.id=d.member_id AND m.facility_id=$2
    JOIN scheduling_form sf ON sf.id=d.form_id
    JOIN program p ON p.id=sf.program_id AND p.facility_id=$2
    JOIN facility f ON f.id=$2
    WHERE d.id=$1 AND d.benefit_type='free_trial'`
  try {
    await db.query('BEGIN')
    const target = (await db.query(trialQuery, params)).rows[0]
    if (!target) throw inputError('Trial booking not found.', 404)
    await lockSchedulingDay(db, params[1], target.class_date, { shared: true })
    const booking = (await db.query(`${trialQuery} FOR UPDATE OF d`, params)).rows[0]
    if (!booking || booking.class_date !== target.class_date) throw inputError('The trial booking changed. Refresh the record.', 409)
    if (booking.status === 'attended') {
      await db.query('COMMIT')
      return { id: Number(booking.id), status: 'attended', recordedAt: booking.attended_recorded_at }
    }
    if (booking.status !== 'confirmed') throw inputError('Only confirmed trials can be marked attended.', 409)
    if (booking.class_date > booking.today) throw inputError('Attendance can be recorded after the trial class.', 409)
    const occurrences = await loadDropInDateOccurrences(db, booking.slot_group_id, booking.class_date)
    const held = occurrences.filter(event => !event.cancelled)
    if (!held.length) throw inputError('There is no held class occurrence for this trial.', 409)
    if (booking.class_date === booking.today && held.some(event => event.row.end_time > booking.local_time)) {
      throw inputError('Attendance can be recorded after the trial class.', 409)
    }
    const saved = (await db.query(`UPDATE drop_in_registration SET status='attended', updated_at=clock_timestamp(),
      attended_recorded_at=clock_timestamp(), attended_recorded_by=$2 WHERE id=$1 RETURNING id, attended_recorded_at`,
    [booking.id, actor])).rows[0]
    await db.query('COMMIT')
    return { id: Number(saved.id), status: 'attended', recordedAt: saved.attended_recorded_at }
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    db.release()
  }
}
