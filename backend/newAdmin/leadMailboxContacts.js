import { id, inputError, searchValue } from './common.js'
import { currentHouseholdLinkSql } from './householdStatus.js'
import { emailPreference } from './crmFollowUp.js'
import { isValidEmail } from '../email/emailAddress.js'

export const addressKey = email => String(email || '').trim().toLowerCase()
export const validAddress = email => isValidEmail(email) && !/[<>,;"\\()[\]\x00-\x20]/.test(email)
export function parseTarget(target) {
  if (!['member','family','lead'].includes(target?.kind)) throw inputError('Choose a family, member, or inquiry.')
  return {kind:target.kind,id:id(target.id,'recipient')}
}

export const targetFor = row => row.member_id ? {kind:'member',id:Number(row.member_id)}
  : row.registration_id ? {kind:'lead',id:Number(row.registration_id)}
    : row.family_id ? {kind:'family',id:Number(row.family_id)} : null

// Resolve explicit ownership at read time. A thread predating signup remains
// visible on a later family record, while a stored family keeps its own history.
export async function conversationScope(db,facilityId,target) {
  if (!target) return {families:null,leads:null,members:null}
  const {kind,id:recordId}=parseTarget(target)
  const {rows:[scope]}=await db.query(`WITH member_owner AS (
    SELECT m.id,CASE WHEN count(f.id)=1 THEN min(f.id) END AS family_id,count(f.id)>1 AS conflict
    FROM member m LEFT JOIN family_member fm ON fm.member_id=m.id AND fm.is_active IS TRUE
    LEFT JOIN family f ON f.facility_id=m.facility_id AND f.id=coalesce(fm.family_id,
      CASE WHEN NOT EXISTS(SELECT 1 FROM family_member any_link WHERE any_link.member_id=m.id) THEN m.family_id END)
    WHERE m.facility_id=$1 GROUP BY m.id
  ), evidence AS (
    SELECT r.id,coalesce(canonical.id,r.id) AS canonical_id,e.link_family_id,
      count(DISTINCT o.family_id) AS owners,min(o.family_id) AS verified,bool_or(o.conflict) AS ambiguous
    FROM registrations r LEFT JOIN registrations canonical ON canonical.id=r.merged_into_registration_id
      AND canonical.facility_id=r.facility_id
    LEFT JOIN lead_pipeline_event e ON e.facility_id=r.facility_id AND e.action='link'
      AND e.subject_key='lead:'||coalesce(canonical.id,r.id)::text
    LEFT JOIN LATERAL (
      SELECT unnest(ARRAY[canonical.trial_contact_member_id,canonical.converted_member_id,
        canonical.member_id,r.trial_contact_member_id,r.converted_member_id,r.member_id]) AS member_id
      UNION SELECT CASE WHEN coalesce(c->>'memberId',c->>'member_id')~'^[0-9]{1,18}$'
        THEN coalesce(c->>'memberId',c->>'member_id')::bigint END
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(coalesce(canonical.campers,r.campers))='array'
          THEN coalesce(canonical.campers,r.campers) ELSE '[]'::jsonb END) c
    ) linked ON true
    LEFT JOIN member_identity_merge merged ON merged.retired_member_id=linked.member_id
    LEFT JOIN member_owner o ON o.id=coalesce(merged.canonical_member_id,linked.member_id)
    WHERE r.facility_id=$1
    GROUP BY r.id,canonical.id,e.link_family_id
  ), lead_owner AS (
    SELECT id,canonical_id,CASE WHEN owners<=1 AND ambiguous IS NOT TRUE
      THEN coalesce(verified,link_family_id) END AS family_id,
      owners>1 OR ambiguous IS TRUE OR (verified IS NOT NULL AND link_family_id IS NOT NULL AND verified<>link_family_id) AS conflict
    FROM evidence
  ), selected AS (
    SELECT id AS family_id FROM family WHERE $2='family' AND facility_id=$1 AND id=$3
    UNION SELECT family_id FROM member_owner WHERE $2='member' AND id=$3
    UNION SELECT family_id FROM lead_owner WHERE $2='lead' AND id=$3
  ) SELECT EXISTS(SELECT 1 FROM lead_owner WHERE conflict AND (($2='lead' AND id=$3)
        OR family_id IN (SELECT family_id FROM selected)))
        OR EXISTS(SELECT 1 FROM member_owner WHERE conflict AND $2='member' AND id=$3) AS conflict,
      ARRAY(SELECT family_id FROM selected WHERE family_id IS NOT NULL) AS families,
      ARRAY(SELECT id FROM lead_owner WHERE family_id IN (SELECT family_id FROM selected)
        OR ($2='lead' AND canonical_id=(SELECT canonical_id FROM lead_owner WHERE id=$3))) AS leads,
      ARRAY(SELECT id FROM member_owner WHERE family_id IN (SELECT family_id FROM selected)
        OR ($2='member' AND id=$3)) AS members`,[facilityId,kind,recordId])
  return scope
}

// Current household links resolve a family. Never assign ownership from a phone,
// name, or a matching email with competing household links.
const memberSql = `SELECT 'member' AS kind,m.id,m.email,concat_ws(' ',m.first_name,m.last_name) AS name,
    m.is_active IS TRUE AND m.date_of_birth<=(now() AT TIME ZONE coalesce(nullif(loc.timezone,''),'America/New_York'))::date - interval '18 years' AS adult,
    (SELECT CASE WHEN count(*)=1 THEN min(f.id) END FROM family f
      WHERE f.facility_id=$1 AND f.archived IS NOT TRUE AND ${currentHouseholdLinkSql('m','f.id')}) AS family_id,
    NULL::bigint AS registration_id,m.id AS member_id
  FROM member m JOIN facility loc ON loc.id=m.facility_id
  WHERE m.facility_id=$1 AND m.is_active IS TRUE`
const leadSql = `SELECT 'lead' AS kind,r.id,r.email,concat_ws(' ',r.first_name,r.last_name) AS name,
    (lower(btrim(r.submitter_role)) IN ('parent/guardian','verified adult') OR (lower(btrim(r.submitter_role))='athlete' AND r.athlete_age>=18)
      OR EXISTS (SELECT 1 FROM member adult JOIN facility loc ON loc.id=adult.facility_id
        WHERE adult.facility_id=$1 AND adult.is_active IS TRUE
          AND adult.id=coalesce(r.trial_contact_member_id,r.converted_member_id,r.member_id)
          AND lower(btrim(adult.email))=lower(btrim(r.email))
          AND adult.date_of_birth<=(now() AT TIME ZONE coalesce(nullif(loc.timezone,''),'America/New_York'))::date - interval '18 years')) AS adult,
    (SELECT CASE WHEN count(*)=1 THEN min(f.id) END FROM member linked JOIN family f
      ON f.facility_id=linked.facility_id AND f.archived IS NOT TRUE AND ${currentHouseholdLinkSql('linked','f.id')}
      WHERE linked.facility_id=$1 AND linked.id=coalesce(r.trial_contact_member_id,r.converted_member_id,r.member_id)
        AND lower(btrim(linked.email))=lower(btrim(r.email))) AS family_id,
    r.id AS registration_id,NULL::bigint AS member_id
  FROM registrations r WHERE r.facility_id=$1 AND r.archived IS NOT TRUE`

const allContacts = `SELECT * FROM (${memberSql} UNION ALL ${leadSql}) candidate
  WHERE nullif(btrim(candidate.email),'') IS NOT NULL`
export const publicContact = item => ({kind:item.kind,id:Number(item.id),name:item.name || item.email,email:item.email?.trim() || ''})

export async function findContacts(db, facilityId, search) {
  if (String(search ?? '').trim().length<2) return {rows:[]}
  const result=await db.query(`${allContacts} AND concat_ws(' ',name,email) ILIKE $2 ESCAPE '\\'
    ORDER BY lower(btrim(email))=lower(btrim($3)) DESC,name,id LIMIT 40`,[facilityId,searchValue(search),String(search)])
  return {rows:result.rows.map(publicContact)}
}

export async function matchContact(db,facilityId,email) {
  const {rows}=await db.query(`${allContacts} AND lower(btrim(email))=$2 ORDER BY kind DESC,id`,[facilityId,addressKey(email)])
  if (rows.length===1) return rows[0]
  if (rows.length && rows.every(row=>row.family_id && row.family_id===rows[0].family_id)) return rows[0]
  return null
}

export async function targetContacts(db,facilityId,input) {
  const {kind,id:recordId}=parseTarget(input)
  if (kind==='family') {
    return (await db.query(`${memberSql} AND ${currentHouseholdLinkSql('m','$2')}
      AND EXISTS (SELECT 1 FROM family f WHERE f.id=$2 AND f.facility_id=$1 AND f.archived IS NOT TRUE)
      AND m.date_of_birth<=(now() AT TIME ZONE coalesce(nullif(loc.timezone,''),'America/New_York'))::date - interval '18 years'
      AND nullif(btrim(m.email),'') IS NOT NULL ORDER BY m.id`,[facilityId,recordId])).rows
  }
  return (await db.query(kind==='lead' ? `${leadSql} AND r.id=$2` : `${memberSql} AND m.id=$2`,[facilityId,recordId])).rows
}

export async function verifiedContact(db,facilityId,target,email) {
  const contacts=await targetContacts(db,facilityId,target)
  const matches = contacts.filter(row=>addressKey(row.email)===addressKey(email))
  if (matches.length!==1 || !validAddress(addressKey(email))) throw inputError('Select a saved contact with this exact email address.',409)
  return matches[0]
}

export function directReply(thread) {
  return thread?.needs_reply && thread.review_status==='linked' && thread.last_direction==='incoming'
}

export async function recipientInfo(db,facilityId,contact,thread=null) {
  const {preference} = await emailPreference(db,facilityId,contact.email)
  const scope=await conversationScope(db,facilityId,contact)
  const reason = !validAddress(addressKey(contact.email)) ? 'This contact has no valid email address.'
    : scope.conflict ? 'Review conflicting household links before emailing this contact.'
    : !contact.adult ? 'Confirm the adult contact in the family or inquiry record first.'
      : preference.status==='suppressed' ? 'Email delivery is suppressed.'
        : preference.status==='opted_out' ? 'This address has opted out.'
          : directReply(thread) || preference.status==='opted_in' ? null : 'No confirmed permission for optional email.'
  return {...publicContact(contact),preference:preference.status,eligible:!reason,reason}
}

export async function recipientsFor(db,facilityId,target,thread=null) {
  if (!target) return []
  const contacts=await targetContacts(db,facilityId,target)
  return Promise.all(contacts.filter(c=>!thread || addressKey(c.email)===thread.contact_email)
    .map(c=>recipientInfo(db,facilityId,c,thread)))
}
