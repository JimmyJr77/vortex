import { kinFirstSql } from './leadKinOrigin.js'
import { memberHasActiveMembershipSql } from './memberActivity.js'
import { id, inputError } from './common.js'
import { currentHouseholdLinkSql } from './householdStatus.js'
import { activeLedgerChargePredicate } from '../billing/billingLedgerSql.js'

// Only money applied to the signup's tuition counts. A payment can cover
// multiple athletes, and payment applications can be partially reversed.
const tuitionCharges = `
  FROM billing_charge c
  LEFT JOIN billing_subscription subscription ON subscription.id=c.subscription_id
    AND subscription.source_type='scheduling_signup' AND subscription.member_id=c.member_id
    AND subscription.family_billing_account_id=c.family_billing_account_id`
const tuitionSignupId = `CASE
  WHEN c.source_type='scheduling_signup' AND c.source_id ~ '^[0-9]+(:[0-9]{4}-[0-9]{2}-[0-9]{2})?$'
    THEN split_part(c.source_id,':',1)
  WHEN c.source_type='billing_subscription' THEN subscription.source_id END`
const enrollmentPayments = `LEFT JOIN (
  SELECT ${tuitionSignupId} AS signup_id,
    c.member_id, account.family_id, min(payment.paid_at) AS first_paid_at
  ${tuitionCharges}
  JOIN family_billing_account account ON account.id=c.family_billing_account_id
  JOIN family home ON home.id=account.family_id AND home.facility_id=$1
  JOIN billing_payment_application a ON a.billing_charge_id=c.id AND a.application_kind='application'
  JOIN billing_payment payment ON payment.id=a.billing_payment_id AND payment.family_billing_account_id=account.id
  WHERE c.source_type IN ('scheduling_signup','billing_subscription')
    AND c.amount_cents>0 AND ${activeLedgerChargePredicate('c')}
    AND payment.external_status IN ('settled','succeeded') AND payment.amount_cents>0 AND payment.paid_at<=$2
    AND a.amount_cents>COALESCE((SELECT sum(r.amount_cents) FROM billing_payment_application r
      WHERE r.reverses_application_id=a.id AND r.application_kind='reversal'),0)
  GROUP BY 1,2,3
) paid ON paid.signup_id=e.id::text AND paid.member_id=e.record_member_id AND paid.family_id=e.record_family_id`

// Read every source in one statement at one facility-local instant. The projection
// never provisions a member, a login, a family, an invoice or another inquiry.
export async function readLeadSources(db, facilityId, { now = new Date(), financial = false, includeMail = true, sales = false, env = process.env } = {}) {
  const facility = id(facilityId, 'facility')
  const { rows: [schema] } = await db.query(`SELECT to_regclass('lead_pipeline_event') IS NOT NULL AS journal,
    to_regclass('lead_mail_thread') IS NOT NULL AS mail, to_regclass('lead_kin_contact') IS NOT NULL AS kin`)
  const locationId = env.LEAD_KIN_FACILITY_ID?.trim() === String(facility) && env.LEAD_KIN_LOCATION_ID?.trim()
  const pipelineId = env.LEAD_KIN_PIPELINE_ID?.trim()
  const withSales = schema.kin && locationId && pipelineId
  const sets = {
    families: `SELECT f.id,f.family_name AS name,f.archived,f.created_at,
      (SELECT b.payer_member_id FROM family_billing_account b WHERE b.family_id=f.id AND b.is_active ORDER BY b.id DESC LIMIT 1) AS payer_id
      FROM family f WHERE f.facility_id=$1`,
    members: `SELECT m.id,concat_ws(' ',m.first_name,m.last_name) AS name,m.email,m.phone,m.is_active,
      m.date_of_birth::text AS dob,m.signup_source,m.created_at,m.app_user_id IS NOT NULL AS login,
      EXISTS (SELECT 1 FROM parent_guardian_authority a JOIN member child ON child.id=a.child_member_id
        WHERE a.parent_member_id=m.id AND a.has_legal_authority IS TRUE AND child.facility_id=$1) AS guardian,
      EXISTS (SELECT 1 FROM v_app_user_access_context u WHERE u.user_id=m.app_user_id AND u.facility_id=$1
        AND (u.can_access_admin_portal OR u.can_access_coach_portal)) AS staff,
      ARRAY(SELECT f.id FROM family f WHERE f.facility_id=$1 AND ${currentHouseholdLinkSql('m','f.id')}) families
      FROM member m WHERE m.facility_id=$1 AND m.signup_source IS DISTINCT FROM 'identity_merged'`,
    aliases: `SELECT x.retired_member_id,x.canonical_member_id FROM member_identity_merge x
      JOIN member m ON m.id=x.canonical_member_id AND m.facility_id=$1
      JOIN member old ON old.id=x.retired_member_id AND old.facility_id=$1`,
    leads: `SELECT r.id,r.first_name,r.last_name,r.email,r.phone,r.archived,r.campers,r.athlete_age,r.child_ages,
      r.member_id,r.converted_member_id,r.trial_contact_member_id,r.merged_into_registration_id,
      r.lead_status,r.contacted,r.first_contacted_at,r.last_contacted_date::text,r.follow_up,r.inquiry_source,
      r.created_at AT TIME ZONE 'UTC' AS created_at,r.updated_at AT TIME ZONE 'UTC' AS updated_at,
      r.newsletter_consent_at,r.newsletter_consent_email,
      to_jsonb(r)->>'sms_inquiry_consent_at' AS sms_inquiry_consent_at,
      to_jsonb(r)->>'sms_inquiry_consent_phone' AS sms_inquiry_consent_phone,r.submitter_role,r.class_types,r.interests_array,r.interest,
      COALESCE(NULLIF(a.source,''),NULLIF(r.utm_source,''),NULLIF(r.inquiry_source,''),'Website') AS source,
      ${schema.kin ? 'coalesce(kin.imported,false)' : 'false'} AS kin_imported,
      ${schema.kin ? 'coalesce(kin.linked,false)' : 'false'} AS kin_linked,
      ${withSales ? 'kin.sale' : 'NULL::jsonb'} AS kin_sale,
      ${withSales ? 'kin.incoming' : 'NULL::jsonb'} AS kin_match,
      r.submitted_by_name FROM registrations r LEFT JOIN business_acquisition a ON a.record_kind='inquiry' AND a.record_id=r.id
      ${schema.kin ? `LEFT JOIN LATERAL (SELECT bool_or(k.imported) AS imported,count(*)>0 AS linked
        ${withSales ? `,(jsonb_agg(k.sales_snapshot) FILTER (WHERE ${kinFirstSql}))->0 AS sale,
          (jsonb_agg(k.sales_snapshot) FILTER (WHERE ${kinFirstSql} IS NOT TRUE))->0 AS incoming` : ''}
        FROM lead_kin_contact k WHERE k.facility_id=r.facility_id AND k.registration_id=r.id
          ${withSales ? "AND k.location_id=$3 AND k.sales_snapshot->>'pipelineId'=$4" : ''}) kin ON true` : ''}
      WHERE r.facility_id=$1 ORDER BY r.id`,
    invites: `SELECT id,registration_id,created_at,used_at,expires_at,pending_payload->>'purpose' AS purpose,
      delivery_status FROM account_invite WHERE facility_id=$1 AND invite_type='lead_registration' AND registration_id IS NOT NULL`,
    requests: `SELECT id,family_id,status,created_at,sent_at,reviewed_at FROM family_enrollment_request WHERE facility_id=$1`,
    bookings: `SELECT d.id,d.member_id,d.first_name,d.last_name,d.email,d.phone,d.created_at,d.class_date::text AS day,
      d.status,CASE WHEN d.member_id IS NULL OR d.benefit_type='free_trial' THEN FALSE ELSE ${memberHasActiveMembershipSql('d.member_id','d.class_date')} END AS has_membership,d.benefit_type='free_trial' AS trial,d.attended_recorded_at,d.staff_reissued_trial,
      COALESCE(NULLIF(p.display_name,''),p.name,sf.title) AS program FROM drop_in_registration d
      JOIN scheduling_form sf ON sf.id=d.form_id JOIN program p ON p.id=sf.program_id AND p.facility_id=$1`,
    enrollments: `SELECT e.id,${sales ? 'paid.first_paid_at,' : ''}e.record_member_id AS member_id,e.record_family_id AS family_id,
      CASE WHEN e.record_member_id IS NULL THEN e.email END AS email,
      e.status,e.historical_only AS historical,e.record_date_issue AS date_issue,
      e.record_enrollment_kind AS kind,e.created_at,COALESCE(p.is_trial_assessment,FALSE) AS assessment,
      COALESCE(NULLIF(e.record_class_name,''),p.display_name,p.name,sf.title) AS program,
      CASE WHEN e.historical_only THEN e.enrollment_start_date ELSE
        GREATEST(COALESCE(e.enrollment_start_date,(e.created_at AT TIME ZONE loc.tz)::date),
          CASE WHEN o.id IS NOT NULL AND (g.inherits_offering_dates OR (g.active_start IS NULL AND g.active_end IS NULL))
            THEN o.start_date ELSE COALESCE(g.active_start,sf.start_date) END) END::text AS start,
      COALESCE(CASE WHEN o.id IS NOT NULL AND (g.inherits_offering_dates OR (g.active_start IS NULL AND g.active_end IS NULL))
        THEN o.end_date ELSE COALESCE(g.active_end,sf.end_date) END,e.record_program_end)::text AS program_end,
      e.cancel_effective_date::text AS cancel_on,e.pause_effective_date::text AS pause_on,
      (e.paused_at AT TIME ZONE loc.tz)::date::text AS paused_on,
      (e.completed_at AT TIME ZONE loc.tz)::date::text AS completed_on,
      (e.archived_at AT TIME ZONE loc.tz)::date::text AS archived_on,
      (e.orphaned_at AT TIME ZONE loc.tz)::date::text AS orphaned_on,
      ${schema.journal ? 'conf.confirmed_at' : 'NULL::timestamptz AS confirmed_at'}
      FROM account_enrollment_current e
      ${sales ? enrollmentPayments : ''}
      LEFT JOIN scheduling_form sf ON sf.id=e.form_id
      LEFT JOIN program p ON p.id=sf.program_id AND p.facility_id=$1
      LEFT JOIN scheduling_slot_group g ON g.id=e.slot_group_id AND g.form_id=sf.id
      LEFT JOIN scheduling_offering o ON o.id=g.offering_id AND o.form_id=sf.id
      ${schema.journal ? 'LEFT JOIN lead_enrollment_confirmation conf ON conf.signup_id=e.id AND NOT e.historical_only' : ''}
      WHERE e.record_facility_id=$1 OR (e.record_facility_id IS NULL AND p.facility_id=$1 AND e.record_member_id IS NULL
        AND e.status IN ('pending_setup','waitlisted') AND e.orphaned_at IS NULL)`,
    transitions: `SELECT a.id,a.signup_id AS signup_id,a.event_type AS type,a.occurred_at,a.before_value->>'status' AS prior,
      a.after_value->>'status' AS status,COALESCE(account_source_date(a.after_value->>'cancelEffectiveDate'),
      account_source_date(a.details->>'effectiveDate'),account_source_date(a.details->'preview'->>'effectiveDate'),
      CASE WHEN a.event_type IN ('enrollment_status_changed','enrollment_cancelled_immediately') THEN (a.occurred_at AT TIME ZONE loc.tz)::date END)::text AS effective,
      COALESCE(a.details->>'reason','') ~* '^(test|erroneous sign[ -]?up)[.![:space:]]*$' AS erroneous
      FROM billing_account_activity a JOIN family_billing_account b ON b.id=a.family_billing_account_id
      JOIN family f ON f.id=b.family_id AND f.facility_id=$1
      WHERE a.event_type IN ('enrollment_status_changed','enrollment_class_swapped','enrollment_cancelled_immediately',
        'enrollment_cancellation_scheduled','canceled_enrollment_error_suppressed')`,
    owners: `SELECT user_id AS id,COALESCE(NULLIF(full_name,''),username,'Staff #'||user_id) AS name
      FROM v_app_user_access_context WHERE facility_id=$1 AND is_active AND can_access_admin_portal ORDER BY 2,1`,
    preferences: `SELECT DISTINCT ON(recipient_email) recipient_email AS email,status FROM crm_email_preference
      WHERE facility_id=$1 ORDER BY recipient_email,id DESC`,
    suppressed: `SELECT lower(btrim(s.email)) AS email,CASE WHEN bool_and(s.scope='marketing' AND s.reason='unsubscribe')
      THEN 'opted_out' ELSE 'suppressed' END AS status FROM email_suppression s
      WHERE s.released_at IS NULL AND s.scope IN ('global','marketing') AND (
        EXISTS(SELECT 1 FROM registrations r WHERE r.facility_id=$1 AND lower(btrim(r.email))=lower(btrim(s.email)))
        OR EXISTS(SELECT 1 FROM member m WHERE m.facility_id=$1 AND lower(btrim(m.email))=lower(btrim(s.email)))
        OR EXISTS(SELECT 1 FROM drop_in_registration d JOIN scheduling_form sf ON sf.id=d.form_id
          JOIN program p ON p.id=sf.program_id WHERE p.facility_id=$1 AND lower(btrim(d.email))=lower(btrim(s.email)))
        OR EXISTS(SELECT 1 FROM scheduling_signup h JOIN scheduling_form sf ON sf.id=h.form_id
          JOIN program p ON p.id=sf.program_id WHERE p.facility_id=$1 AND h.member_id IS NULL
          AND h.status IN ('pending_setup','waitlisted') AND lower(btrim(h.email))=lower(btrim(s.email))))
      GROUP BY 1`,
    sends: `SELECT id,family_id,registration_id,member_id,sent_at AS occurred_at,actor_name,variant,subject
      FROM crm_follow_up_send WHERE facility_id=$1 AND status='accepted' AND sent_at IS NOT NULL`,
  }
  if (schema.journal) sets.actions = `SELECT id,subject_key,action,actor_name,occurred_on::text,created_at,owner_id,
    next_action,due_on::text,stage,reason,link_family_id,booking_id FROM lead_pipeline_event WHERE facility_id=$1 ORDER BY id`
  if (schema.mail && includeMail) sets.mail = `SELECT m.id,t.id AS thread_id,t.family_id,t.registration_id,t.member_id,
    m.direction,m.occurred_at,m.actor_name,t.needs_reply,t.unread FROM lead_mail_thread t
    JOIN lead_mail_message m ON m.thread_id=t.id AND m.facility_id=t.facility_id
    WHERE t.facility_id=$1 AND t.review_status='linked' AND m.status IN ('sent','received')`
  if (financial) sets.revenue = `SELECT family_id,sum(cents) AS cents FROM (
    SELECT record_family_id AS family_id, -record_ledger_amount_cents AS cents FROM account_payment_current
      WHERE record_facility_id=$1 AND external_status='settled'
    UNION ALL SELECT record_family_id,-record_ledger_amount_cents FROM account_refund_current
      WHERE record_facility_id=$1 AND external_status='succeeded') ledger WHERE family_id IS NOT NULL GROUP BY 1`
  const query = Object.entries(sets).map(([name, sql]) =>
    `COALESCE((SELECT jsonb_agg(to_jsonb(src)) FROM (${sql}) src),'[]'::jsonb) AS "${name}"`).join(',\n')
  const { rows: [row] } = await db.query(`/* lead-pipeline:facility */ WITH loc AS
    (SELECT COALESCE(NULLIF(timezone,''),'America/New_York') AS tz FROM facility WHERE id=$1)
    SELECT tz AS timezone,($2::timestamptz AT TIME ZONE tz)::date::text AS today,${query} FROM loc`, withSales ? [facility, now, locationId, pipelineId] : [facility, now])
  if (!row) throw inputError('Facility not found.', 404)
  return { ...row, now, journal: schema.journal, actions: row.actions || [], mail: row.mail || [] }
}
