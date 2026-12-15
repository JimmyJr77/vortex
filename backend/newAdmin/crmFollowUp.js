import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { id, inputError } from './common.js'
import { loadCrmLifecycle } from './crm.js'
import { currentHouseholdLinkSql } from './householdStatus.js'
import { isValidEmail } from '../email/emailAddress.js'
import { hashEmail } from '../email/emailDeliveryStore.js'
import { categoryDisabled } from '../email/emailPolicy.js'
import { isEmailConfigured, sendEmail } from '../email/sendEmail.js'
import { escapeHtml } from '../email/emailHtml.js'
import { followUpApiOrigin, followUpCategory, followUpTemplates, renderFollowUp } from './crmFollowUpTemplates.js'

const targetKinds = ['lead', 'member', 'family']
const blockingStatuses = ['sending', 'accepted', 'uncertain']
const previousCrmMailCategories = ['account_welcome','registration_confirmation','registration_alert','schedule_change','gymnastics_evaluation']
const addressKey = email => String(email || '').trim().toLowerCase()
const validRecipient = email => isValidEmail(email) && !/[<>,;"\\()[\]]/.test(email)
const digest = token => createHash('sha256').update(token).digest('hex')
const sendKey = sendId => `crm-lead-follow-up:${sendId}`
const today = "(now() AT TIME ZONE COALESCE(NULLIF(f.timezone,''),'America/New_York'))::date"
const sendingEnabled = () => process.env.CRM_FOLLOW_UP_ENABLED === 'true'
  && isEmailConfigured() && !categoryDisabled(followUpCategory)
export { sendingEnabled as crmFollowUpSendingEnabled }

async function transaction(pool, fn) {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    const result = await fn(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    db.release()
  }
}

function parseTarget(target) {
  if (!targetKinds.includes(target?.kind)) throw inputError('Choose a lead, member, or family.')
  return { kind: target.kind, id: id(target.id, 'contact') }
}

async function contactFor(db, facilityId, target, loadLifecycle) {
  const person = await loadLifecycle(db, facilityId, target.kind, target.id)
  const base = { ...target, name: person.name, email: person.email?.trim() || null,
    archived: person.archived, lifecycle: person.lifecycle, familyId: person.familyId ?? null,
    memberId: target.kind === 'member' ? target.id : null,
    registrationId: target.kind === 'lead' ? target.id : null }
  if (target.kind === 'lead') {
    const lead = (await db.query(`SELECT r.email,r.submitter_role,r.athlete_age,
        (m.is_active AND lower(btrim(m.email))=lower(btrim(r.email))
          AND m.date_of_birth <= (${today} - INTERVAL '18 years')::date) AS verified_adult,
        COALESCE(r.converted_member_id, NULLIF(to_jsonb(r)->>'trial_contact_member_id','')::bigint, r.member_id) AS member_id,
        family_link.id AS family_id
      FROM registrations r
      JOIN facility f ON f.id=r.facility_id
      LEFT JOIN member m ON m.facility_id=r.facility_id
        AND m.id=COALESCE(r.converted_member_id, NULLIF(to_jsonb(r)->>'trial_contact_member_id','')::bigint,r.member_id)
      LEFT JOIN LATERAL (
        SELECT household.id FROM family household
        WHERE household.facility_id=r.facility_id AND ${currentHouseholdLinkSql('m', 'household.id')}
        ORDER BY (household.id=m.family_id) DESC NULLS LAST, household.id LIMIT 1
      ) family_link ON TRUE
      WHERE r.facility_id=$1 AND r.id=$2`, [facilityId, target.id])).rows[0]
    if (!lead) throw inputError('Lead not found.', 404)
    const role = String(lead.submitter_role || '').trim().toLowerCase()
    return { ...base, email: lead.email?.trim() || null,
      memberId: lead.member_id == null ? null : Number(lead.member_id),
      familyId: lead.family_id == null ? base.familyId : Number(lead.family_id),
      minor: !lead.verified_adult && !['parent/guardian','verified adult'].includes(role)
        && !(role === 'athlete' && Number(lead.athlete_age) >= 18) }
  }
  if (target.kind === 'member') {
    const member = (await db.query(`SELECT m.date_of_birth <= (${today} - INTERVAL '18 years')::date AS adult
      FROM member m JOIN facility f ON f.id=m.facility_id
      WHERE m.facility_id=$1 AND m.id=$2`, [facilityId, target.id])).rows[0]
    return { ...base, minor: member?.adult !== true }
  }
  const adult = (await db.query(`SELECT m.id,m.email,concat_ws(' ',m.first_name,m.last_name) AS name
    FROM member m JOIN facility f ON f.id=m.facility_id
    LEFT JOIN family_billing_account billing ON billing.family_id=$2 AND billing.is_active=TRUE
    WHERE m.facility_id=$1 AND m.is_active=TRUE AND ${currentHouseholdLinkSql('m', '$2')}
      AND m.date_of_birth <= (${today} - INTERVAL '18 years')::date AND NULLIF(btrim(m.email),'') IS NOT NULL
    ORDER BY (m.id=billing.payer_member_id) DESC NULLS LAST,m.id LIMIT 1`, [facilityId, target.id])).rows[0]
  return { ...base, familyId: target.id, memberId: adult ? Number(adult.id) : null,
    name: adult ? adult.name : base.name, email: adult?.email?.trim() || null, minor: false }
}

export async function emailPreference(db, facilityId, email) {
  const key = addressKey(email)
  const unknown = { status: 'unknown', source: null, at: null, evidence: null, recordedBy: null }
  if (!validRecipient(key)) return { preference: unknown, preferences: [] }
  const { rows } = await db.query(`SELECT status,source,at,evidence,"recordedBy" FROM (
    SELECT pref.status,pref.source,pref.created_at AS at,pref.evidence,u.full_name AS "recordedBy",
      CASE WHEN pref.status='opted_out' THEN 2 ELSE 1 END AS priority,pref.id
    FROM crm_email_preference pref
    LEFT JOIN app_user u ON u.id=pref.recorded_by_user_id AND u.facility_id=pref.facility_id
    WHERE pref.facility_id=$1 AND pref.recipient_email=$2
    UNION ALL
    SELECT 'opted_in','inquiry_form',r.newsletter_consent_at,'Requested follow-up emails on the inquiry form.',NULL,0,r.id
    FROM registrations r WHERE r.facility_id=$1 AND r.newsletter_consent_email=$2 AND r.newsletter_consent_at IS NOT NULL
    UNION ALL
    SELECT 'unknown','legacy_inquiry_form',r.created_at,'An older inquiry form marked newsletter interest.',NULL,-1,r.id
    FROM registrations r WHERE r.facility_id=$1 AND lower(btrim(r.email))=$2 AND r.newsletter_opt_in IS TRUE
      AND r.newsletter_consent_at IS NULL
    UNION ALL
    SELECT CASE WHEN s.scope='marketing' AND s.reason='unsubscribe' THEN 'opted_out' ELSE 'suppressed' END,
      'suppression',s.created_at,CASE WHEN s.reason='unsubscribe' THEN 'Unsubscribed from marketing emails.'
        ELSE 'Email delivery is suppressed for this address.' END,NULL,3,s.id
    FROM email_suppression s WHERE lower(s.email)=$2 AND s.scope IN ('global','marketing') AND s.released_at IS NULL
  ) history ORDER BY (source='suppression') DESC,(source IN ('staff','unsubscribe')) DESC,
    (source='inquiry_form') DESC,at DESC NULLS LAST,id DESC,priority DESC LIMIT 50`, [facilityId, key])
  const preference = rows.find(row => row.status === 'suppressed')
    || rows.find(row => row.source === 'suppression')
    || rows.find(row => ['staff','unsubscribe'].includes(row.source))
    || rows.find(row => row.source === 'inquiry_form') || rows[0] || unknown
  return { preference, preferences: rows.sort((a,b) => new Date(b.at) - new Date(a.at)) }
}

// Serialize preference changes and final eligibility per recipient address.
export const lockRecipient = (db, facilityId, key) => db.query(
  'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key.includes('@') ? `marketing:${key}` : `crm-follow-up:${facilityId}:${key}`])

// Keep the subscription list as historical evidence and suppress all optional
// correspondence immediately. Staff consent never lifts a bounce or complaint.
async function syncSuppression(db, facilityId, key, status) {
  if (status === 'opted_out') {
    await db.query(`INSERT INTO email_suppression(email,scope,reason,source) VALUES($1,'marketing','unsubscribe',$2)
      ON CONFLICT (lower(email),scope) WHERE released_at IS NULL DO NOTHING`, [key, `crm:${facilityId}`])
  } else {
    await db.query(`UPDATE email_suppression SET released_at=now(),released_by='documented CRM consent'
      WHERE lower(email)=$1 AND released_at IS NULL AND scope='marketing' AND reason='unsubscribe'
      AND source IN ('one_click','crm',$2) AND NOT EXISTS (
        SELECT 1 FROM (SELECT DISTINCT ON (facility_id) status FROM crm_email_preference
          WHERE recipient_email=$1 ORDER BY facility_id,created_at DESC,id DESC) p WHERE p.status='opted_out')`,
    [key, `crm:${facilityId}`])
  }
}

async function eligibility(db, facilityId, contact, variant) {
  if (contact.archived) return 'This contact is archived.'
  if (contact.minor) return 'Select the parent or adult contact.'
  if (!validRecipient(contact.email)) return 'No valid recipient email.'
  if (variant === 'inquiry' && contact.lifecycle !== 'inquiry') return 'This contact is past the inquiry stage.'
  if (variant === 'trial' && contact.lifecycle !== 'trial_attended') return 'An attended trial with no current or later enrollment is required.'
  const { preference } = await emailPreference(db, facilityId, contact.email)
  if (preference.status === 'opted_out') return 'This email address has opted out.'
  if (preference.status === 'suppressed') return 'Delivery is suppressed for this email address.'
  if (preference.status !== 'opted_in') return 'No confirmed opt-in for this address.'
  if ((await db.query("SELECT to_regclass('lead_mail_thread') IS NOT NULL AS installed")).rows[0]?.installed) {
    const { assertPipelineOutreachAllowed } = await import('./leadPipeline.js')
    try { await assertPipelineOutreachAllowed(db, facilityId, contact) }
    catch (error) { if (error.statusCode && error.statusCode < 500) return error.message; throw error }
    if ((await db.query(`SELECT 1 FROM lead_mail_thread WHERE facility_id=$1 AND contact_email=$2
      AND review_status='linked' AND needs_reply LIMIT 1`, [facilityId, addressKey(contact.email)])).rowCount) {
      return 'A reply is waiting in the team inbox.'
    }
  }
  const prior = await db.query(`SELECT 1 FROM crm_follow_up_send s WHERE s.facility_id=$1 AND s.variant=$3
    AND s.status=ANY($4::text[]) AND (s.recipient_key=$2 OR
      ($5::bigint IS NOT NULL AND s.family_id=$5) OR
      ($6::bigint IS NOT NULL AND s.registration_id=$6) OR
      ($7::bigint IS NOT NULL AND s.member_id=$7)) LIMIT 1`,
  [facilityId, addressKey(contact.email), variant, blockingStatuses, contact.familyId, contact.registrationId, contact.memberId])
  return prior.rowCount ? 'This follow-up was already sent or is awaiting verification.' : null
}

export async function reviewCrmFollowUp(pool, { facilityId, userId, targets, leadIds, variant },
  { loadLifecycle = loadCrmLifecycle, isSendingEnabled = sendingEnabled } = {}) {
  facilityId = id(facilityId, 'facility')
  userId = id(userId, 'staff user')
  if (!Object.hasOwn(followUpTemplates, variant)) throw inputError('Choose a follow-up email.')
  const selection = targets ?? (Array.isArray(leadIds) ? leadIds.map(leadId => ({ kind: 'lead', id: leadId })) : [])
  if (!Array.isArray(selection) || selection.length < 1 || selection.length > 10) throw inputError('Select between 1 and 10 contacts.')
  const parsed = selection.map(parseTarget)
  const distinctTargets = [...new Map(parsed.map(target => [`${target.kind}:${target.id}`, target])).values()]
  const contacts = await Promise.all(distinctTargets.map(target => contactFor(pool, facilityId, target, loadLifecycle)))
  const reasons = await Promise.all(contacts.map(contact => eligibility(pool, facilityId, contact, variant)))
  const seen = new Set()
  const eligible = []
  const recipients = contacts.map((contact, index) => {
    const keys = [`address:${addressKey(contact.email)}`, ...(contact.familyId == null ? [] : [`family:${contact.familyId}`])]
    const reason = reasons[index] || (keys.some(key => seen.has(key)) ? 'This family or address is already selected.' : null)
    if (!reason) {
      keys.forEach(key => seen.add(key))
      eligible.push(contact)
    }
    return { kind: contact.kind, id: contact.id, name: contact.name, email: contact.email, eligible: !reason, reason }
  })
  const { subject, templateVersion, html } = renderFollowUp(variant)
  const reviewId = eligible.length ? randomUUID() : null
  let expiresAt = null
  if (reviewId) {
    const { rows } = await pool.query(`WITH expired AS (
      DELETE FROM crm_follow_up_review WHERE facility_id=$2 AND started_at IS NULL AND expires_at < now()
    ) INSERT INTO crm_follow_up_review
      (id,facility_id,actor_user_id,variant,template_version,recipients)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING expires_at`,
    [reviewId, facilityId, userId, variant, templateVersion, JSON.stringify(eligible)])
    expiresAt = rows[0].expires_at
  }
  return { reviewId, variant, subject, html, recipients, expiresAt, sendingEnabled: isSendingEnabled() }
}

function receiptRow(row) {
  return { kind: row.target_kind, id: Number(row.target_id), email: row.recipient_email,
    status: row.status === 'sending' && Date.now() - new Date(row.created_at).getTime() > 900_000 ? 'uncertain' : row.status,
    error: row.error }
}

async function reviewReceipt(db, reviewId) {
  const { rows } = await db.query('SELECT * FROM crm_follow_up_send WHERE review_id=$1 ORDER BY id', [reviewId])
  return { recipients: rows.map(receiptRow) }
}

export async function sendCrmFollowUp(pool, { facilityId, userId, reviewId },
  { loadLifecycle = loadCrmLifecycle, deliver = sendEmail, isSendingEnabled = sendingEnabled } = {}) {
  facilityId = id(facilityId, 'facility')
  userId = id(userId, 'staff user')
  if (typeof reviewId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(reviewId)) {
    throw inputError('Invalid email review.')
  }
  const review = await transaction(pool, async db => {
    const { rows: [draft] } = await db.query(`SELECT r.*,COALESCE(NULLIF(u.full_name,''),u.email) AS actor_name
      FROM crm_follow_up_review r JOIN app_user u ON u.id=r.actor_user_id AND u.facility_id=r.facility_id
      WHERE r.id=$1 AND r.facility_id=$2 AND r.actor_user_id=$3 FOR UPDATE OF r`, [reviewId, facilityId, userId])
    if (!draft) throw inputError('Email review not found.', 404)
    if (draft.completed_at) return null
    if (draft.started_at) throw inputError('This review has already started. Check each recipient’s email history before retrying.', 409)
    if (Date.now() >= new Date(draft.expires_at).getTime() || draft.template_version !== followUpTemplates[draft.variant].version) {
      throw inputError('This email review has expired. Review the recipients again.', 409)
    }
    if (!isSendingEnabled()) throw inputError('Follow-up sending is disabled.', 409)
    await db.query('UPDATE crm_follow_up_review SET started_at=now() WHERE id=$1', [reviewId])
    return draft
  })
  if (!review) return reviewReceipt(pool, reviewId)

  for (const snapshot of review.recipients) {
    const token = randomBytes(32).toString('base64url')
    const message = renderFollowUp(review.variant, token)
    const send = await transaction(pool, async db => {
      const recipientKey = addressKey(snapshot.email)
      await lockRecipient(db, facilityId, recipientKey)
      if (snapshot.familyId != null) await lockRecipient(db, facilityId, `family:${snapshot.familyId}`)
      if (snapshot.registrationId != null) await lockRecipient(db, facilityId, `lead:${snapshot.registrationId}`)
      if (snapshot.memberId != null) await lockRecipient(db, facilityId, `member:${snapshot.memberId}`)
      let current
      try { current = await contactFor(db, facilityId, snapshot, loadLifecycle) }
      catch (error) { if (error.statusCode !== 404) throw error }
      const reason = !isSendingEnabled() ? 'Follow-up sending was disabled.'
        : !current || current.email !== snapshot.email || current.familyId !== snapshot.familyId
          || current.memberId !== snapshot.memberId ? 'The recipient changed after review.'
          : await eligibility(db, facilityId, current, review.variant)
      const { rows: [row] } = await db.query(`INSERT INTO crm_follow_up_send
        (review_id,facility_id,target_kind,target_id,registration_id,member_id,family_id,recipient_email,recipient_key,
          variant,template_version,subject,status,actor_user_id,actor_name,token_hash,error,link_destinations)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
      [reviewId, facilityId, snapshot.kind, snapshot.id, current?.registrationId ?? null, current?.memberId ?? null,
        current?.familyId ?? null, snapshot.email, recipientKey, review.variant, review.template_version, message.subject,
        reason ? 'skipped' : 'sending', userId, review.actor_name, reason ? null : digest(token), reason,
        JSON.stringify(reason ? {} : followUpTemplates[review.variant].links)])
      return row
    })
    if (send.status !== 'sending') continue
    let status, messageId = null, error = null
    try {
      const result = await deliver({ to: snapshot.email, subject: message.subject, text: message.text, html: message.html,
        category: followUpCategory, templateVersion: review.template_version, facilityId, memberId: send.member_id,
        idempotencyKey: sendKey(send.id), listUnsubscribeUrl: message.unsubscribeUrl })
      status = result.sent ? 'accepted' : 'skipped'
      messageId = result.messageId ?? null
      error = result.sent ? null : 'The sender declined the request because of its delivery or suppression rules.'
    } catch (failure) {
      const code = Number(failure.cause?.responseCode)
      const rejected = code >= 400 && code <= 599 || failure.cause?.code === 'EENVELOPE'
      status = rejected ? 'failed' : 'uncertain'
      error = rejected ? 'The email provider rejected this send.' : 'The email provider did not confirm the send. Check its activity before retrying.'
    }
    await pool.query(`WITH receipt AS (
      UPDATE crm_follow_up_send SET status=$2,provider_message_id=$3,error=$4,
        sent_at=CASE WHEN $2='accepted' THEN now() END,updated_at=now() WHERE id=$1
      RETURNING facility_id,registration_id,member_id,recipient_key,sent_at)
    UPDATE registrations registration SET contacted=TRUE,
      first_contacted_at=COALESCE(registration.first_contacted_at,receipt.sent_at),
      last_contacted_date=GREATEST(registration.last_contacted_date,
        (receipt.sent_at AT TIME ZONE COALESCE(NULLIF(f.timezone,''),'America/New_York'))::date),
      lead_status=CASE WHEN registration.lead_status='new' THEN 'contacted' ELSE registration.lead_status END,
      updated_at=now()
    FROM receipt JOIN facility f ON f.id=receipt.facility_id
    WHERE receipt.sent_at IS NOT NULL AND registration.facility_id=receipt.facility_id
      AND registration.archived IS NOT TRUE AND (registration.id=receipt.registration_id
        OR lower(btrim(registration.email))=receipt.recipient_key
        OR COALESCE(registration.converted_member_id,NULLIF(to_jsonb(registration)->>'trial_contact_member_id','')::bigint,registration.member_id)=receipt.member_id)`,
    [send.id, status, messageId, error])
  }
  await pool.query("UPDATE crm_follow_up_review SET completed_at=now(),recipients='[]'::jsonb WHERE id=$1", [reviewId])
  return reviewReceipt(pool, reviewId)
}

export async function loadCrmCommunications(pool, { facilityId, kind, id: recordId },
  { loadLifecycle = loadCrmLifecycle } = {}) {
  facilityId = id(facilityId, 'facility')
  const contact = await contactFor(pool, facilityId, parseTarget({ kind, id: recordId }), loadLifecycle)
  const preference = emailPreference(pool, facilityId, contact.email)
  const history = pool.query(`SELECT s.*,COALESCE(delivery.status,'') AS transport_status,
      delivery.accepted_at AS transport_accepted_at,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('key',link.link_key,'at',link.first_requested_at)
        ORDER BY link.first_requested_at)
        FROM crm_follow_up_link_request link WHERE link.send_id=s.id),'[]') AS clicks
    FROM crm_follow_up_send s LEFT JOIN email_delivery delivery ON delivery.idempotency_key='crm-lead-follow-up:'||s.id
      AND delivery.facility_id=s.facility_id
    LEFT JOIN registrations registration ON registration.id=s.registration_id AND registration.facility_id=s.facility_id
    LEFT JOIN member linked_contact ON linked_contact.facility_id=s.facility_id AND
      linked_contact.id=COALESCE(registration.converted_member_id,
        NULLIF(to_jsonb(registration)->>'trial_contact_member_id','')::bigint,registration.member_id)
    WHERE s.facility_id=$1 AND (s.recipient_key=$2 OR
      ($3::bigint IS NOT NULL AND s.registration_id=$3) OR
      ($4::bigint IS NOT NULL AND (s.member_id=$4 OR linked_contact.id=$4)) OR
      ($5::bigint IS NOT NULL AND (s.family_id=$5 OR ${currentHouseholdLinkSql('linked_contact', '$5')})))
    ORDER BY s.id DESC LIMIT 100`,
  [facilityId, addressKey(contact.email), contact.registrationId, contact.memberId, kind === 'family' ? contact.familyId : null])
  const existing = pool.query(`SELECT id,category,recipient_hash,status,created_at,updated_at,accepted_at,bounced_at,provider_message_id
    FROM email_delivery WHERE facility_id=$1 AND category=ANY($5::text[]) AND
      (recipient_hash=ANY($2::text[]) OR
        ($3::bigint IS NOT NULL AND member_id=$3) OR
        ($4::bigint IS NOT NULL AND invitation_id IN (
          SELECT ai.id FROM account_invite ai WHERE ai.facility_id=$1 AND ai.registration_id=$4)))
    ORDER BY created_at DESC,id DESC LIMIT 50`,
  [facilityId, contact.email ? [hashEmail(contact.email), hashEmail(addressKey(contact.email))] : [],
    contact.memberId, contact.registrationId, previousCrmMailCategories])
  const [prefs, { rows }, legacy] = await Promise.all([preference, history, existing])
  const campaignHistory = rows.map(row => ({ id: Number(row.id), variant: row.variant, subject: row.subject,
    email: row.recipient_email, status: row.transport_status === 'accepted' || row.transport_status === 'bounced'
      ? row.transport_status : receiptRow(row).status, sentAt: row.sent_at || row.transport_accepted_at,
    createdAt: row.created_at, updatedAt: row.updated_at, sentBy: row.actor_name,
    clicks: row.clicks, messageId: row.provider_message_id, error: row.error, templateVersion: row.template_version }))
  const previousHistory = legacy.rows.map(row => ({ id: -Number(row.id), variant: null, subject: row.category.replaceAll('_',' '),
    email: contact.email && [hashEmail(contact.email), hashEmail(addressKey(contact.email))].includes(row.recipient_hash)
      ? contact.email : null, status: row.status,
    sentAt: row.accepted_at, createdAt: row.created_at, updatedAt: row.updated_at, sentBy: null,
    clicks: [], messageId: row.provider_message_id, error: null, templateVersion: null }))
  return { email: contact.email, familyId: contact.familyId, ...prefs, sendingEnabled: sendingEnabled(),
    history: [...campaignHistory, ...previousHistory].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 100) }
}

export async function saveCrmEmailPreference(pool, { facilityId, userId, kind, id: recordId, status, evidence, email },
  { loadLifecycle = loadCrmLifecycle } = {}) {
  facilityId = id(facilityId, 'facility')
  userId = id(userId, 'staff user')
  const target = parseTarget({ kind, id: recordId })
  if (!['opted_in', 'opted_out'].includes(status)) throw inputError('Choose opt in or opt out.')
  const note = typeof evidence === 'string' ? evidence.trim() : ''
  if (!note || note.length > 300) throw inputError('Record the source of the contact’s choice in 300 characters or fewer.')
  await transaction(pool, async db => {
    const contact = await contactFor(db, facilityId, target, loadLifecycle)
    if (!validRecipient(contact.email)) throw inputError('This contact needs a valid email address.')
    if (contact.archived || (status === 'opted_in' && contact.minor)) throw inputError('Choose an active adult contact to record permission.')
    if (contact.email !== email) throw inputError('The recipient address changed. Refresh and review the current address.', 409)
    await lockRecipient(db, facilityId, addressKey(contact.email))
    await db.query(`INSERT INTO crm_email_preference
      (facility_id,recipient_email,status,source,evidence,recorded_by_user_id) VALUES($1,$2,$3,'staff',$4,$5)`,
    [facilityId, addressKey(contact.email), status, note, userId])
    await syncSuppression(db, facilityId, addressKey(contact.email), status)
  })
  return loadCrmCommunications(pool, { facilityId, kind, id: recordId }, { loadLifecycle })
}

async function sendForToken(db, token) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null
  const { rows: [send] } = await db.query(`SELECT id,facility_id,recipient_key,link_destinations
    FROM crm_follow_up_send WHERE token_hash=$1 AND status IN ('sending','accepted','uncertain')`, [digest(token)])
  return send ?? null
}

export async function recordCrmFollowUpLink(db, token, key) {
  const send = await sendForToken(db, token)
  if (!send || !Object.hasOwn(send.link_destinations, key)) return null
  const destination = send.link_destinations[key]
  await db.query(`INSERT INTO crm_follow_up_link_request(send_id,link_key) VALUES($1,$2)
    ON CONFLICT (send_id,link_key) DO NOTHING`, [send.id, key])
  return destination
}

export async function unsubscribeCrmFollowUp(pool, token) {
  return transaction(pool, async db => {
    const send = await sendForToken(db, token)
    if (!send) return false
    await lockRecipient(db, send.facility_id, send.recipient_key)
    const { preference } = await emailPreference(db, send.facility_id, send.recipient_key)
    if (preference.status !== 'opted_out') {
      await db.query(`INSERT INTO crm_email_preference(facility_id,recipient_email,status,source,evidence)
        VALUES($1,$2,'opted_out','unsubscribe','Unsubscribed using a follow-up email.')`, [send.facility_id, send.recipient_key])
    }
    await syncSuppression(db, send.facility_id, send.recipient_key, 'opted_out')
    return true
  })
}

export function registerCrmFollowUpPublicRoutes(app, pool) {
  const base = '/api/crm-follow-up'
  const privateLink = (req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', 'Referrer-Policy': req.path.includes('/unsubscribe/') ? 'same-origin' : 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' })
    if (req.method === 'HEAD') return res.sendStatus(204)
    next()
  }
  const run = fn => async (req, res) => {
    try { await fn(req, res) }
    catch (error) {
      console.error('[crm-follow-up] public link failed', error.code || error.name)
      res.status(503).send('This action is temporarily unavailable. Please try again.')
    }
  }
  app.get(`${base}/click/:token/:key`, privateLink, run(async (req, res) => {
    const target = await recordCrmFollowUpLink(pool, req.params.token, req.params.key)
    if (!target) return res.status(404).send('This link is unavailable.')
    return res.redirect(302, target)
  }))
  app.get(`${base}/unsubscribe/:token`, privateLink, run(async (req, res) => {
    if (!await sendForToken(pool, req.params.token)) return res.status(404).send('This unsubscribe link is unavailable.')
    const url = `${followUpApiOrigin()}${base}/unsubscribe/${req.params.token}`
    return res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1"><title>Vortex email preferences</title>
      <body><main><h1>Vortex email preferences</h1>
      <form method="post" action="${escapeHtml(url)}"><button type="submit">Unsubscribe from optional Vortex emails</button></form>
      <p>Account and service notices will continue.</p>
      </main></body></html>`)
  }))
  app.post(`${base}/unsubscribe/:token`, privateLink, run(async (req, res) => {
    if (!await unsubscribeCrmFollowUp(pool, req.params.token)) return res.status(404).send('This unsubscribe link is unavailable.')
    return res.type('text').send('You have unsubscribed from optional Vortex emails. Account and service notices continue.')
  }))
}
