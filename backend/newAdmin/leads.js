import { sendContact } from './leadKinWrites.js'
import { appendStaffNote } from '../notes/handlers.js'
import { createPortalFamilyMember, initializeSignupBillingAccount, isAdultOnDate } from '../platform/familySignup.js'
import { id, inputError, pagination, pageResult } from './common.js'
import { inquiryAcquisition, inquiryAcquisitionJoin, inquiryInput } from './leadInquiry.js'
import { leadFilters } from './leadFilters.js'
import { loadAccountNotes } from './accountNotes.js'
import { inquiryMemberMatchJoin } from './inquiryMemberMatch.js'
import { normalizeUpdatedPhoneNumber } from '../phoneNumbers.js'
import { recordBusinessAcquisition } from '../analytics/businessAcquisition.js'
import { leadFreeTrialsJoin } from './trialLeads.js'
import { leadDirectoryCtes, loadCanonicalLeadGroup } from './leadDeduplication.js'
import { leadMetadataJoin, leadStatusMetadata } from './leadStatus.js'
import { leadOrderBy } from './leadSorting.js'
import { leadActionEligibilityJoin } from './leadActions.js'
import { isValidCalendarDate } from '../members/dateOnlyAge.js'
import { readLeadSources } from './leadPipelineSource.js'
import { buildLeadPipeline } from './leadPipelineModel.js'

export const LEAD_STATUSES = ['new', 'contacted', 'qualified', 'converted', 'closed']
export function leadRow(row) {
  const convertedMemberId = row.converted_member_id ?? (row.inquiry_source === 'free_trial' ? null : row.member_id)
  return { id: Number(row.id), archived: row.archived === true, firstName: row.first_name, lastName: row.last_name,
    email: row.email, phone: row.phone, status: convertedMemberId ? 'converted' : row.lead_status || 'new',
    contacted: Boolean(row.contacted), followUp: Boolean(row.follow_up), firstContactedAt: row.first_contacted_at ?? null,
    lastContactedAt: row.last_contacted_date_text ?? (row.last_contacted_date instanceof Date
      ? `${row.last_contacted_date.getFullYear()}-${String(row.last_contacted_date.getMonth()+1).padStart(2,'0')}-${String(row.last_contacted_date.getDate()).padStart(2,'0')}`
      : row.last_contacted_date ?? null),
    acquisition: inquiryAcquisition(row),
    inquiry: { athleteAge: row.athlete_age, interests: row.interests_array ?? row.interests, interest: row.interest, classTypes: row.class_types, childAges: row.child_ages, campers: row.campers, submitterRole: row.submitter_role, source: row.inquiry_source, newsletter: row.newsletter_opt_in ?? null, submittedBy: row.submitted_by_name ? { userId: row.submitted_by_user_id == null ? null : Number(row.submitted_by_user_id), name: row.submitted_by_name } : null },
    invitation: row.invitation ?? null,
    freeTrials: row.free_trials ?? [],
    hasFreeTrialUsed: row.has_free_trial_used === true,
    linkedMemberId: row.linked_member_id == null ? null : Number(row.linked_member_id),
    notes: row.admin_notes || '', message: row.message || '', createdAt: row.created_at,
    convertedMemberId: convertedMemberId == null ? null : Number(convertedMemberId),
    matchedMemberId: row.matched_member_id == null ? null : Number(row.matched_member_id),
    relatedRegistrationIds: row.related_registration_ids?.map(Number) ?? [Number(row.id)],
    ...leadStatusMetadata(row) }
}

export async function listLeads(db, facilityId, query = {}, outcomes = null) {
  const paging = pagination(query)
  const orderBy = leadOrderBy(query).replace('lead_metadata.converted_at',outcomes?'pipeline_status.converted_at':'lead_metadata.converted_at')
  const { where, values, join } = leadFilters(query, id(facilityId, 'facility'), LEAD_STATUSES, outcomes)
  const today="(CURRENT_TIMESTAMP AT TIME ZONE COALESCE((SELECT NULLIF(timezone,'') FROM facility WHERE id=$1),'America/New_York'))::date"
  const statusJoin = outcomes ? `LEFT JOIN LATERAL (SELECT (dates.value->>r.id::text)::date AS converted_at
    FROM (SELECT $${values.length+1}::jsonb AS value) dates) pipeline_status ON TRUE` : ''
  const rowValues = outcomes ? [...values, JSON.stringify(outcomes.dates)] : values
  const [rows, count] = await Promise.all([
    db.query(`WITH ${leadDirectoryCtes('$1')} SELECT r.*,to_jsonb(r)->>'last_contacted_date' AS last_contacted_date_text, inquiry_contact.member_id AS matched_member_id, to_jsonb(acquisition) AS acquisition_snapshot, trial_history.free_trials,
      lead_metadata.display_status,lead_metadata.participation_tags,lead_metadata.converted_at AS metadata_converted_at,
      lead_actions.has_free_trial_used,lead_actions.linked_member_id,
      (SELECT jsonb_build_object('id',ai.id,'username',ai.suggested_username,'expiresAt',ai.expires_at,
        'purpose',CASE WHEN ai.pending_payload->>'purpose'='trial' THEN 'trial' ELSE 'registration' END,
        'status',CASE WHEN ai.used_at IS NOT NULL THEN 'completed' WHEN ai.expires_at<=now() THEN 'expired' ELSE ai.delivery_status END)
        FROM account_invite ai WHERE ai.registration_id=ANY(r.related_registration_ids) AND ai.facility_id=r.facility_id
          AND ai.invite_type='lead_registration' ORDER BY ai.id DESC LIMIT 1) AS invitation
      FROM effective_leads r ${inquiryAcquisitionJoin} ${join} ${leadFreeTrialsJoin} ${leadMetadataJoin(today)} ${leadActionEligibilityJoin()} ${statusJoin}
      WHERE ${where} ORDER BY ${orderBy} LIMIT $${rowValues.length + 1} OFFSET $${rowValues.length + 2}`, [...rowValues, paging.pageSize, paging.offset]),
    db.query(`WITH ${leadDirectoryCtes('$1')} SELECT COUNT(*)::int AS total FROM effective_leads r ${join} WHERE ${where}`, values),
  ])
  return pageResult(rows.rows.map(leadRow), count.rows[0].total, paging)
}

function text(value, label, max, required = false) {
  const normalized = String(value ?? '').trim()
  if (required && !normalized) throw inputError(`${label} is required.`)
  if (normalized.length > max) throw inputError(`${label} must be at most ${max} characters.`)
  return normalized || null
}

export function leadInput(body, { partial = false, currentPhone } = {}) {
  const result = {}
  for (const [key, label, max, required] of [['firstName','First name',50,false],['lastName','Last name',50,false],['email','Email',255,false],['notes','Notes',10000,false],['message','Message',10000,false]]) {
    if (!partial || Object.hasOwn(body, key)) {
      result[key] = text(body[key], label, max, required)
      if (key === 'firstName' || key === 'lastName' || key === 'email') result[key] ??= ''
    }
  }
  if (!partial || Object.hasOwn(body, 'phone')) result.phone = normalizeUpdatedPhoneNumber(body.phone ?? null, currentPhone)
  if (result.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result.email)) throw inputError('A valid email is required.')
  if (Object.hasOwn(body, 'status')) {
    if (!LEAD_STATUSES.includes(body.status) || body.status === 'converted') throw inputError('Use conversion to mark a lead as converted.')
    result.status = body.status
  }
  for (const key of ['contacted', 'followUp']) {
    if (Object.hasOwn(body, key)) {
      if (typeof body[key] !== 'boolean') throw inputError(`${key} must be a boolean.`)
      result[key] = body[key]
    }
  }
  if (result.contacted === true && result.status === 'new') result.status = 'contacted'
  if (result.contacted === false && result.status === 'contacted') result.status = 'new'
  if (Object.hasOwn(body, 'lastContactedAt')) {
    const value = body.lastContactedAt
    if (value !== null && (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !isValidCalendarDate(value))) {
      throw inputError('Last contacted date must be a valid YYYY-MM-DD date or null.')
    }
    result.lastContactedAt = value
  }
  if (Object.hasOwn(body, 'inquiry')) result.inquiry = inquiryInput(body.inquiry)
  return result
}

const leadTodaySql = facility => `(CURRENT_TIMESTAMP AT TIME ZONE COALESCE((SELECT NULLIF(timezone,'') FROM facility WHERE id=${facility}),'America/New_York'))::date`

async function validateLastContactedDate(db, facilityId, value) {
  if (value == null) return
  const result = await db.query(`SELECT ${leadTodaySql('$1')}::text AS today`, [id(facilityId)])
  if (value > result.rows[0].today) throw inputError('Last contacted date cannot be in the future.')
}

export async function createLead(db, facilityId, body, { userId = null } = {}) {
  const input = leadInput(body)
  await validateLastContactedDate(db, facilityId, input.lastContactedAt)
  const acquisitionSource = text(body.acquisitionSource, 'Acquisition source', 100)
  if (acquisitionSource && !/^[a-z][a-z0-9 _.-]*$/i.test(acquisitionSource)) {
    throw inputError('Acquisition source must start with a letter and use only letters, numbers, spaces, dashes, underscores or periods.')
  }
  const facility = id(facilityId)
  let submittedBy = null
  if (userId != null) {
    submittedBy = (await db.query(`SELECT id, COALESCE(NULLIF(btrim(full_name),''),NULLIF(btrim(username),''),email,'Staff #' || id::text) AS name
      FROM app_user WHERE id=$1 AND facility_id=$2`, [id(userId, 'user'), facility])).rows[0]
    if (!submittedBy) throw inputError('The submitting staff account was not found in this facility.', 403)
  }
  const inquiry = input.inquiry || {}
  // One statement persists the full lead, attribution and explicit newsletter
  // opt-in together. Caller-supplied staff names/IDs are never used.
  const result = await db.query(`WITH saved AS (INSERT INTO registrations
    (facility_id,first_name,last_name,email,phone,admin_notes,message,lead_status,contacted,follow_up,first_contacted_at,
     interests_array,interests,class_types,campers,submitter_role,inquiry_source,interest,athlete_age,child_ages,
     submitted_by_user_id,submitted_by_name,newsletter_opt_in,last_contacted_date)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,CASE WHEN $9::boolean THEN now() ELSE NULL END,
      $11::text[],$12,$13::text[],$14::jsonb,$15,$16,$17,$18,$19::int[],$20,$21,$22,
      CASE WHEN $23::boolean THEN $24::date WHEN $9::boolean THEN ${leadTodaySql('$1')} ELSE NULL END) RETURNING *),
    subscribed AS (INSERT INTO newsletter_subscribers(email)
      SELECT email FROM saved WHERE newsletter_opt_in IS TRUE AND NULLIF(btrim(email),'') IS NOT NULL ON CONFLICT (email) DO NOTHING)
    SELECT r.*,to_jsonb(r)->>'last_contacted_date' AS last_contacted_date_text, inquiry_contact.member_id AS matched_member_id FROM saved r ${inquiryMemberMatchJoin('r.facility_id', 'r.email')}`,
  [facility,input.firstName,input.lastName,input.email,input.phone,input.notes,input.message,input.status || (input.contacted ? 'contacted' : 'new'),input.contacted ?? input.status === 'contacted',input.followUp ?? false,
    inquiry.interests ?? null,inquiry.interests?.join(', ') ?? null,inquiry.classTypes ?? null,JSON.stringify(inquiry.campers ?? []),
    inquiry.submitterRole ?? null,inquiry.source || 'admin_portal',inquiry.interest ?? null,inquiry.athleteAge ?? null,inquiry.childAges ?? null,
    submittedBy?.id ?? null,submittedBy?.name ?? null,inquiry.newsletter ?? false,Object.hasOwn(input,'lastContactedAt'),input.lastContactedAt ?? null])
  const row = result.rows[0]
  if (acquisitionSource && await recordBusinessAcquisition(db, 'inquiry', row.id, { source: acquisitionSource, medium: 'self_reported' })) {
    row.acquisition_snapshot = { source: acquisitionSource, medium: 'self_reported', campaign: null, referrer_host: null, landing_path: null }
  }
  return leadRow(row)
}

export async function updateLead(db, facilityId, leadId, body, currentPhone) {
  const input = leadInput(body, { partial: true, currentPhone })
  await validateLastContactedDate(db, facilityId, input.lastContactedAt)
  const inquiry = input.inquiry
  if (inquiry?.campers) {
    // Child IDs are assigned by signup, never by staff-entered contact data.
    // Preserve those trusted links when the lead form is edited.
    const previous = (await db.query(`WITH ${leadDirectoryCtes('$2')}
      SELECT campers FROM effective_leads WHERE id=$1 AND facility_id=$2`, [id(leadId), id(facilityId)])).rows[0]?.campers || []
    const linked = new Map(previous.filter(child => child.memberId).map(child => [Number(child.memberId), child]))
    inquiry.campers = inquiry.campers.map((child, index) => {
      const memberId = Number(body.inquiry.campers[index]?.memberId)
      if (linked.has(memberId)) return { ...child, memberId }
      const matches = previous.filter(stored => stored.memberId && ['firstName','lastName','dateOfBirth'].every(key => (stored[key] || '') === (child[key] || '')))
      return matches.length === 1 ? { ...child, memberId: Number(matches[0].memberId) } : child
    })
  }
  delete input.inquiry
  const columns = { firstName:'first_name',lastName:'last_name',email:'email',phone:'phone',notes:'admin_notes',message:'message',status:'lead_status',contacted:'contacted',followUp:'follow_up',lastContactedAt:'last_contacted_date' }
  const values = [id(leadId), id(facilityId)]
  const updates = Object.entries(input).map(([key,value]) => { values.push(value); return `${columns[key]} = $${values.length}` })
  const inquiryColumns = { interests: 'interests_array', classTypes: 'class_types', campers: 'campers', submitterRole: 'submitter_role', source: 'inquiry_source', interest: 'interest', athleteAge: 'athlete_age', childAges: 'child_ages', newsletter: 'newsletter_opt_in' }
  for (const [key, value] of Object.entries(inquiry || {})) {
    values.push(key === 'campers' ? JSON.stringify(value) : value)
    updates.push(`${inquiryColumns[key]} = $${values.length}${key === 'campers' ? '::jsonb' : ''}`)
    if (key === 'interests') { values.push(value.join(', ')); updates.push(`interests = $${values.length}`) }
  }
  if (!updates.length) throw inputError('No supported changes were supplied.')
  if (input.status && input.contacted === undefined) updates.push(`contacted = ('${input.status}' <> 'new')`)
  if (input.contacted === true || (input.status && input.status !== 'new')) updates.push('first_contacted_at = COALESCE(first_contacted_at, now())')
  if (!Object.hasOwn(input,'lastContactedAt') && (input.contacted === true || (input.contacted === undefined && input.status && input.status !== 'new'))) {
    updates.push(`last_contacted_date = CASE WHEN contacted IS NOT TRUE THEN ${leadTodaySql('$2')} ELSE last_contacted_date END`)
  }
  if (input.contacted !== undefined && !input.status) updates.push(`lead_status = CASE WHEN COALESCE(converted_member_id,CASE WHEN inquiry_source IS DISTINCT FROM 'free_trial' THEN member_id END) IS NOT NULL THEN 'converted' WHEN lead_status IN ('new','contacted') OR lead_status IS NULL THEN '${input.contacted ? 'contacted' : 'new'}' ELSE lead_status END`)
  const subscribeParameter = values.push(inquiry?.newsletter === true)
  const result = await db.query(`WITH saved AS (UPDATE registrations SET ${updates.join(',')},updated_at=now()
    WHERE id=$1 AND facility_id=$2 AND archived IS NOT TRUE RETURNING *),
    subscribed AS (INSERT INTO newsletter_subscribers(email)
      SELECT email FROM saved WHERE $${subscribeParameter}::boolean AND NULLIF(btrim(email),'') IS NOT NULL ON CONFLICT (email) DO NOTHING)
    SELECT r.*,to_jsonb(r)->>'last_contacted_date' AS last_contacted_date_text, inquiry_contact.member_id AS matched_member_id, to_jsonb(acquisition) AS acquisition_snapshot
    FROM saved r ${inquiryAcquisitionJoin} ${inquiryMemberMatchJoin('r.facility_id', 'r.email')}`, values)
  if (!result.rows[0]) throw inputError('Lead not found.',404)
  return leadRow(result.rows[0])
}

/** Save form edits and their dated staff note together; original note entries remain intact. */
export async function saveLead(pool, facilityId, leadId, body, req) {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    const group=await loadCanonicalLeadGroup(db,facilityId,leadId)
    leadId=group.canonicalId
    const sourceRows = await db.query('SELECT id,admin_notes,updated_at,phone,contacted,first_name AS "firstName",last_name AS "lastName",email FROM registrations WHERE id=ANY($1::bigint[]) AND facility_id=$2 ORDER BY id FOR UPDATE', [group.registrationIds, id(facilityId)])
    const before = { rows: sourceRows.rows.filter(row => Number(row.id) === Number(leadId)) }
    if (!before.rows[0]) throw inputError('Lead not found.', 404)
    const wasContacted = sourceRows.rows.some(row => row.contacted === true)
    const dateInput = Object.hasOwn(body,'lastContactedAt') ? leadInput({ lastContactedAt: body.lastContactedAt },{ partial: true }) : null
    if (dateInput) await validateLastContactedDate(db,facilityId,dateInput.lastContactedAt)
    if(group.registrationIds.length>1 && group.memberId!=null)await db.query(
      'UPDATE registrations SET trial_contact_member_id=$3 WHERE id=$1 AND facility_id=$2', [leadId,id(facilityId),group.memberId])
    const flags=[];const flagValues=[group.registrationIds,id(facilityId)]
    for(const [key,column] of [['contacted','contacted'],['followUp','follow_up']]){
      const value=Object.hasOwn(body,key)?body[key]:key==='contacted'&&body.status?body.status!=='new':undefined
      if(typeof value!=='boolean')continue
      flagValues.push(value);flags.push(`${column}=$${flagValues.length}`)
      if(key==='contacted'&&value)flags.push('first_contacted_at=COALESCE(first_contacted_at,now())')
    }
    const markingContacted = Object.hasOwn(body,'contacted') ? body.contacted === true : Boolean(body.status && body.status !== 'new')
    if (dateInput) {
      flagValues.push(dateInput.lastContactedAt);flags.push(`last_contacted_date=$${flagValues.length}::date`)
    } else if (markingContacted && !wasContacted) flags.push(`last_contacted_date=${leadTodaySql('$2')}`)
    if(flags.length)await db.query(`UPDATE registrations SET ${flags.join(',')},updated_at=now()
      WHERE id=ANY($1::bigint[]) AND facility_id=$2`,flagValues)
    if (Object.hasOwn(body, 'notes') && before.rows[0].admin_notes?.trim()) {
      await db.query(`INSERT INTO note(subject_type,subject_id,note_type,body,source,created_at)
        SELECT 'registration',$1,'staff_note',$2,'legacy_inquiry_note',$3
        WHERE NOT EXISTS (SELECT 1 FROM note WHERE subject_type='registration' AND subject_id=$1 AND is_deleted=FALSE AND TRIM(body)=TRIM($2))`,
      [id(leadId),before.rows[0].admin_notes,before.rows[0].updated_at])
    }
    const saved = await updateLead(db, facilityId, leadId, body, before.rows[0].phone)
    if (body.notes?.trim() && body.notes.trim() !== String(before.rows[0].admin_notes ?? '').trim()) {
      await appendStaffNote(db, req, 'registration', leadId, body.notes.trim(), 'inquiry_admin_notes')
    }
    await sendContact(db, facilityId, group.registrationIds, before.rows[0], saved, body)
    await db.query('COMMIT')
    return saved
  } catch (error) { await db.query('ROLLBACK'); throw error } finally { db.release() }
}

/** Account notes share the existing note table and explicit member/family links. */
export async function leadNotes(db, facilityId, leadId) {
  const group=await loadCanonicalLeadGroup(db,facilityId,leadId)
  if(!group)throw inputError('Lead not found.',404)
  return loadAccountNotes(db, { facilityId, memberId:group.memberId, leadId:group.canonicalId,leadIds:group.registrationIds })
}

/** Shared canonical member creation; never provisions remote billing or guesses identity. */
export async function createScopedMember(client, facilityId, body, { storedPhone = null } = {}) {
  const firstName = text(body.firstName,'First name',100,true)
  const lastName = text(body.lastName,'Last name',100,true)
  const dateOfBirth = text(body.dateOfBirth,'Date of birth',10,true)
  const timezone = await client.query(`SELECT (CURRENT_TIMESTAMP AT TIME ZONE COALESCE(NULLIF(timezone,''),'America/New_York'))::date::text AS today FROM facility WHERE id=$1`,[facilityId])
  if (!timezone.rows[0]) throw inputError('Facility not found.',404)
  if (dateOfBirth > timezone.rows[0].today) throw inputError('Date of birth cannot be in the future.')
  let familyId = body.familyId ? id(body.familyId,'family') : null
  let responsible = null
  const newFamily = !familyId
  if (familyId) {
    const family = await client.query(`SELECT f.id,m.email FROM family f
      LEFT JOIN family_billing_account b ON b.family_id=f.id AND b.is_active=TRUE
      LEFT JOIN member m ON m.id=b.payer_member_id AND m.facility_id=f.facility_id
      WHERE f.id=$1 AND f.facility_id=$2 AND f.archived=FALSE FOR UPDATE OF f`,[familyId,facilityId])
    if (!family.rows[0]) throw inputError('Family not found.',404)
    responsible = { email: family.rows[0].email }
  } else {
    if (!isAdultOnDate(dateOfBirth,timezone.rows[0].today)) throw inputError('A new household requires an adult payer. For a youth member choose an existing family and legal guardian.')
    const family = await client.query(`INSERT INTO family (facility_id,family_name) VALUES ($1,$2) RETURNING id`,[facilityId,text(body.familyName,'Family name',200) || `${lastName} family`])
    familyId = Number(family.rows[0].id)
  }
  let member
  try {
    member = await createPortalFamilyMember(client,{ facilityId,familyId,responsibleMember:responsible,storedPhone,
      legalGuardianMemberId:body.legalGuardianMemberId || null,
      input:{firstName,lastName,dateOfBirth,email:body.email || null,phone:body.phone} })
  } catch (error) {
    if (!error.code) error.statusCode = /already exists/.test(error.message) ? 409 : 400
    throw error
  }
  if (newFamily) await initializeSignupBillingAccount(client,{enabled:true,familyId,payerMemberId:member.id,billingEmail:member.email,billingPhone:member.phone})
  return { memberId:Number(member.id),familyId }
}

export async function convertLead(pool,{facilityId,leadId,userId,body={}}) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // Trial booking locks the guardian/household before its lead. Take any
    // requested existing target in that order so conversion cannot invert it.
    if (body.memberId) {
      const member = await client.query('SELECT id FROM member WHERE id=$1 AND facility_id=$2 AND is_active=TRUE FOR UPDATE',
        [id(body.memberId,'member'),id(facilityId)])
      if (!member.rows[0]) throw inputError('Member not found.',404)
    } else if (body.familyId) {
      const family = await client.query('SELECT id FROM family WHERE id=$1 AND facility_id=$2 AND archived=FALSE FOR UPDATE',
        [id(body.familyId,'family'),id(facilityId)])
      if (!family.rows[0]) throw inputError('Family not found.',404)
    }
    const locked = await client.query(`SELECT * FROM registrations WHERE id=$1 AND facility_id=$2 AND archived IS NOT TRUE FOR UPDATE`,[id(leadId),id(facilityId)])
    const lead = locked.rows[0]
    if (!lead) throw inputError('Lead not found.',404)
    const contacts=[lead.converted_member_id,lead.member_id,lead.trial_contact_member_id].filter(Boolean).map(Number)
    if(body.memberId && contacts.some(existing=>existing!==Number(body.memberId)))
      throw inputError('The inquiry already belongs to another member. Review the existing household.',409)
    const existingMemberId = lead.converted_member_id ?? lead.member_id ?? (body.memberId ? null : lead.trial_contact_member_id)
    if (existingMemberId) {
      const member = await client.query('SELECT id FROM member WHERE id=$1 AND facility_id=$2',[existingMemberId,facilityId])
      if (!member.rows[0]) throw inputError('Existing lead member is outside this facility.',409)
      const family = await client.query(`SELECT family_id FROM family_member WHERE member_id=$1 AND is_active=TRUE`,[existingMemberId])
      await client.query('COMMIT')
      return {memberId:Number(existingMemberId),familyId:family.rows[0]?.family_id == null ? null : Number(family.rows[0].family_id),alreadyConverted:true}
    }
    // A verified staff association, another guardian or an earlier trial may
    // already identify a household even when this particular inquiry is blank.
    if((await client.query("SELECT to_regclass('lead_pipeline_event') IS NOT NULL AS installed")).rows[0].installed){
      const snapshot=buildLeadPipeline(await readLeadSources(client,facilityId))
      const existing=snapshot.byKey.get(snapshot.sourceKeys.get('lead:'+lead.id))
      if(!existing || existing.row.review || existing.closed || existing.row.lostReason ||
        ((existing.group.members.length || existing.row.familyId) && (!body.memberId ||
          !existing.group.members.some(m=>m.id===Number(body.memberId)))))
        throw inputError('Review the existing family before linking or creating a member.',409)
    }
    let result
    if (body.memberId) {
      const member = await client.query(`SELECT m.id,fm.family_id FROM member m LEFT JOIN family_member fm ON fm.member_id=m.id AND fm.is_active=TRUE
        WHERE m.id=$1 AND m.facility_id=$2 AND m.is_active=TRUE FOR UPDATE OF m`,[id(body.memberId,'member'),facilityId])
      if (!member.rows[0]) throw inputError('Member not found.',404)
      result={memberId:Number(member.rows[0].id),familyId:member.rows[0].family_id == null ? null : Number(member.rows[0].family_id)}
    } else result=await createScopedMember(client,facilityId,{firstName:lead.first_name,lastName:lead.last_name,email:lead.email,...body},{storedPhone:lead.phone})
    const retired = await client.query(`UPDATE account_invite SET expires_at=LEAST(expires_at,now()),
      temporary_password_hash=NULL,pending_payload=pending_payload-'passwordCiphertext'
      WHERE registration_id=$1 AND facility_id=$2 AND invite_type='lead_registration' AND used_at IS NULL
      RETURNING id`, [lead.id,facilityId])
    if (retired.rows.length > 0) {
      await client.query(`UPDATE scheduling_signup SET status='cancelled'
        WHERE account_invite_id=ANY($1::bigint[]) AND status='pending_setup'`, [retired.rows.map(invite => invite.id)])
    }
    await client.query(`UPDATE registrations SET converted_member_id=$3,converted_at=now(),converted_by_user_id=$4,
      lead_status='converted',contacted=TRUE,first_contacted_at=COALESCE(first_contacted_at,now()),updated_at=now()
      WHERE id=$1 AND facility_id=$2`,[lead.id,facilityId,result.memberId,userId])
    await client.query('COMMIT')
    return {...result,alreadyConverted:false}
  } catch(error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
}
