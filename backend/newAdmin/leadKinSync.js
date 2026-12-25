import { identifyOrigin, kinFirstSql } from './leadKinOrigin.js'
import { salesOutcome } from './leadSalesStages.js'
import { writeOutcome } from './leadKinWrites.js'
import { isDeepStrictEqual } from 'node:util'
import { getPhoneDigits, normalizePhoneNumber } from '../phoneNumbers.js'
import { transactionOnClient } from './leadMailboxContent.js'
import { addressKey, validAddress } from './leadMailboxContacts.js'
import { lockRecipient } from './crmFollowUp.js'
import { reconcileAppointments, salesOpportunities, salesProfiles, salesSnapshot } from './leadKinOpportunities.js'
import { createLead, updateLead } from './leads.js'
import { acceptedTwilioStatuses } from './leadSalesTwilio.js'
import { kinConnection, kinRequest, validKinId } from './leadSalesSms.js'
import { kinSmsFormId, syncKinSmsConsent } from './leadKinSmsConsent.js'

const contactKey = (contact, connection) => contact?.locationId === connection.locationId && validKinId(contact.id)
const matchesPhone = column => `(
  ${column} ~ '^[+0-9().[:space:]-]+$'
  AND (regexp_replace(${column}, '[^0-9]', '', 'g') = '1' || $3
    OR (left(btrim(${column}), 1) <> '+' AND regexp_replace(${column}, '[^0-9]', '', 'g') = $3)))`

async function getContact(connection, id, request) {
  try {
    return (await request(connection, '/contacts/' + id)).contact
  } catch (error) {
    if (error.providerStatus === 404) return null
    throw error
  }
}

function profileOf(contact, previous = {}) {
  const name = value => typeof value === 'string' ? value.replaceAll('\0', '').trim().slice(0, 50) : ''
  const email = addressKey(contact.email)
  const phone = normalizePhoneNumber(contact.phone)
  return {
    firstName: name(contact.firstName ?? contact.name),
    lastName: name(contact.lastName),
    email: email && (email.length > 255 || !validAddress(email)) ? previous.email || '' : email,
    phone: contact.phone && !phone ? previous.phone || null : phone,
  }
}

async function refreshContact(client, facilityId, connection, link, profile, sales, request) {
  const { locationId } = connection
  const target = salesOutcome(sales)
  const writable = sales.leadOrigin === 'kin'
  const repair = writable && (target.status !== sales.status || target.stage !== sales.stage)
  const previous = link.contact_snapshot || {}
  if (!repair && isDeepStrictEqual(profile, previous) && isDeepStrictEqual(sales, link.sales_snapshot)) return 'unchanged'
  return transactionOnClient(client, async db => {
    const params = [facilityId, locationId, link.contact_id, link.registration_id]
    if (writable && profile.email && profile.email !== previous.email) await lockRecipient(db, facilityId, profile.email)
    const { rows: [lead] } = await db.query(`SELECT r.first_name AS "firstName",r.last_name AS "lastName",
        r.email,r.phone,r.member_id,r.trial_contact_member_id,r.converted_member_id,k.sales_snapshot,k.contact_snapshot
      FROM registrations r JOIN lead_kin_contact k ON k.facility_id=r.facility_id AND k.registration_id=r.id
      WHERE k.facility_id=$1 AND k.location_id=$2 AND k.contact_id=$3 AND r.id=$4
        AND r.archived IS NOT TRUE AND r.merged_into_registration_id IS NULL FOR UPDATE OF r,k`, params)
    // A staff edit may have committed since this polling cycle began.
    if (!lead || !isDeepStrictEqual(lead.sales_snapshot, link.sales_snapshot)
      || !isDeepStrictEqual(lead.contact_snapshot, link.contact_snapshot)) return 'skipped'
    if (repair) {
      try {
        sales = await writeOutcome(connection, link.contact_id, sales, target, request)
        console.info('[lead-kin] aligned opportunity', target)
      } catch (error) {
        // Keep the raw snapshot for another pass. Project the outcome in
        // Vortex even if KIN is unavailable or a stage has been renamed.
        console.warn('[lead-kin] outcome sync pending', { providerStatus: error.providerStatus, status:error.statusCode })
      }
    }
    // Apply only changed provider fields. An unchanged sync must not undo
    // a staff correction. Never edit a member, login, consent or invitation.
    const patch = {}
    for (const [key, value] of Object.entries(profile)) {
      if (value !== previous[key] && value !== lead[key] && (value || Object.hasOwn(previous, key))) patch[key] = value
    }
    let conflict = false
    if (writable && Object.keys(patch).length && !lead.member_id && !lead.trial_contact_member_id && !lead.converted_member_id) {
      if (patch.email || patch.phone) {
        const { rowCount } = await db.query(`SELECT 1 FROM (
          SELECT email,phone FROM registrations WHERE facility_id=$1 AND id<>$4
          UNION ALL SELECT email,phone FROM member WHERE facility_id=$1 AND signup_source IS DISTINCT FROM 'identity_merged'
        ) others WHERE lower(btrim(email))=$2 OR ${matchesPhone('phone')} LIMIT 1`,
        [facilityId, patch.email || null, getPhoneDigits(patch.phone), link.registration_id])
        conflict = rowCount > 0
      }
      if (!conflict) await updateLead(db, facilityId, link.registration_id, patch, lead.phone)
    }
    // Leave a conflicting profile pending for retry, but keep the sales
    // outcome and appointment current on the original, verified link.
    await db.query(`UPDATE lead_kin_contact SET contact_snapshot=$5, sales_snapshot=$6
      WHERE facility_id=$1 AND location_id=$2 AND contact_id=$3 AND registration_id=$4
        AND (contact_snapshot IS DISTINCT FROM $5 OR sales_snapshot IS DISTINCT FROM $6)`,
    [...params, conflict ? link.contact_snapshot : profile, sales])
    return conflict ? 'skipped' : 'updated'
  })
}

async function linkContact(client, facilityId, connection, contact, profile, sales) {
  const usableEmail = profile.email || null
  const phone = profile.phone
  if (!usableEmail && !phone) return 'skipped'
  return transactionOnClient(client, async db => {
    if (usableEmail) await lockRecipient(db, facilityId, usableEmail)
    const { rows } = await db.query(`WITH contacts AS (
      SELECT 'lead' AS kind, id, email, phone, created_at AT TIME ZONE 'UTC' AS created_at, archived OR merged_into_registration_id IS NOT NULL AS inactive
        FROM registrations WHERE facility_id=$1
      UNION ALL
      SELECT 'member', id, email, phone, NULL::timestamptz, true FROM member WHERE facility_id=$1
        AND signup_source IS DISTINCT FROM 'identity_merged'
    ) SELECT kind,id,email,phone,inactive,created_at FROM contacts WHERE
      lower(btrim(email))=$2 OR ${matchesPhone('phone')} LIMIT 2`, [facilityId, usableEmail, getPhoneDigits(phone)])
    if (rows.length > 1) return 'skipped'
    const match = rows[0]
    if (match) {
      if (match.inactive) return 'skipped'
      sales = identifyOrigin(sales, profile, match)
      const result = await db.query(`INSERT INTO lead_kin_contact(facility_id,location_id,contact_id,registration_id,imported,contact_snapshot,sales_snapshot)
        VALUES($1,$2,$3,$4,false,$5,$6) ON CONFLICT DO NOTHING`, [facilityId, connection.locationId, contact.id, match.id, profile, sales])
      return result.rowCount ? 'linked' : 'skipped'
    }
    sales = identifyOrigin(sales, profile, {imported:true})
    const lead = await createLead(db, facilityId, { ...profile, acquisitionSource: 'KIN' })
    await db.query(`INSERT INTO lead_kin_contact(facility_id,location_id,contact_id,registration_id,imported,contact_snapshot,sales_snapshot)
      VALUES($1,$2,$3,$4,true,$5,$6)`, [facilityId, connection.locationId, contact.id, lead.id, profile, sales])
    return 'imported'
  })
}

function noteBody(message) {
  const body = [
    'Vortex team email · ' + new Date(message.occurred_at).toISOString(),
    'From: ' + message.from_email,
    'To: ' + message.to_email,
    'Subject: ' + message.subject,
    '',
    message.body,
  ].join('\n')
  const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;' }
  const formatted = body.replace(/[&<>]/g, character => escapes[character]).replace(/\r?\n/g, '<br>')
  if (formatted.length <= 64993) return '<p>' + formatted + '</p>'
  return '<p>' + formatted.slice(0, 64850) + '<br>[Read the full message in the team mailbox.]</p>'
}

async function mirrorEmail(db, facilityId, connection, team, noteUserId, request) {
  if (!validAddress(team)) return 0
  const { rows } = await db.query(`SELECT m.id,m.direction,m.occurred_at,m.from_email,m.to_email,m.subject,m.body,
      k.contact_id, t.contact_email FROM lead_kin_contact k
    JOIN registrations r ON r.id=k.registration_id AND r.facility_id=k.facility_id
    JOIN lead_mail_thread t ON t.registration_id=r.id AND t.facility_id=r.facility_id
    JOIN lead_mail_message m ON m.thread_id=t.id AND m.facility_id=t.facility_id
    WHERE k.facility_id=$1 AND k.location_id=$2 AND ${kinFirstSql} AND r.archived IS NOT TRUE AND r.merged_into_registration_id IS NULL
      AND t.review_status='linked' AND t.contact_email=lower(btrim(r.email)) AND t.contact_email<>$3
      AND m.occurred_at>=k.linked_at AND m.provider_message_id IS NOT NULL
      AND ((m.direction='incoming' AND m.status='received' AND m.from_email=t.contact_email AND m.to_email=$3)
        OR (m.direction='outgoing' AND m.status='sent' AND m.to_email=t.contact_email AND m.from_email=$3))
      AND NOT EXISTS (SELECT 1 FROM lead_kin_mail_note n WHERE n.facility_id=m.facility_id AND n.message_id=m.id)
    ORDER BY m.id LIMIT 50`, [facilityId, connection.locationId, team])
  let saved = 0
  const contacts = new Map()
  for (const message of rows) {
    if (!validKinId(message.contact_id)) continue
    if (!contacts.has(message.contact_id)) {
      contacts.set(message.contact_id, await getContact(connection, message.contact_id, request))
    }
    const contact = contacts.get(message.contact_id)
    if (!contactKey(contact, connection) || contact.id !== message.contact_id
      || addressKey(contact.email) !== message.contact_email) {
      await db.query(`INSERT INTO lead_kin_mail_note(facility_id,message_id,blocked)
        VALUES($1,$2,true) ON CONFLICT DO NOTHING`, [facilityId, message.id])
      continue
    }
    // The notes endpoint cannot deduplicate a retry after a lost response.
    const reserved = await db.query(`INSERT INTO lead_kin_mail_note(facility_id,message_id)
      VALUES($1,$2) ON CONFLICT DO NOTHING`, [facilityId, message.id])
    if (!reserved.rowCount) continue
    try {
      const params = new URLSearchParams({ locationId: connection.locationId })
      const { note } = await request(connection, '/notes/?' + params, {
        userId: noteUserId,
        body: noteBody(message),
        relations: [{ objectKey: 'contact', recordId: contact.id }],
      }, { version: 'v3' })
      if (!validKinId(note?.id)) throw new Error('Missing KIN note ID.')
      await db.query(`UPDATE lead_kin_mail_note SET provider_note_id=$3 WHERE facility_id=$1 AND message_id=$2`,
        [facilityId, message.id, note.id])
      saved++
    } catch (error) {
      if ([401, 403, 429].includes(error.providerStatus)) {
        await db.query('DELETE FROM lead_kin_mail_note WHERE facility_id=$1 AND message_id=$2',
          [facilityId, message.id])
        throw error
      }
      const providerStatus = error.providerStatus ?? 'unconfirmed'
      console.warn('[lead-kin] KIN email note not confirmed, check the contact before trying again', { providerStatus })
      break
    }
  }
  return saved
}

async function mirrorTwilio(db, facilityId, connection, userId, request) {
  const { rows } = await db.query(`SELECT t.request_id,t.provider_sid,t.phone,t.body,t.created_at,t.kin_contact_id
    FROM lead_sales_twilio_request t
    JOIN lead_kin_contact k ON k.facility_id=t.facility_id AND k.location_id=t.kin_location_id
      AND k.contact_id=t.kin_contact_id AND k.registration_id=t.kin_registration_id
    JOIN registrations r ON r.id=k.registration_id AND r.facility_id=k.facility_id
    WHERE t.facility_id=$1 AND k.location_id=$2 AND ${kinFirstSql} AND t.provider_sid IS NOT NULL AND t.status=ANY($3::text[])
      AND t.created_at>=k.linked_at AND t.note_attempted_at IS NULL
      AND r.archived IS NOT TRUE AND r.merged_into_registration_id IS NULL
    ORDER BY t.created_at LIMIT 50`, [facilityId, connection.locationId, acceptedTwilioStatuses])
  for (const item of rows) {
    if (!validKinId(item.kin_contact_id)) continue
    const contact = await getContact(connection, item.kin_contact_id, request)
    const phone = getPhoneDigits(item.phone)
    const eligible = phone && contactKey(contact, connection) && contact.id === item.kin_contact_id
      && getPhoneDigits(contact.phone) === phone
    const sent = await db.query(`UPDATE lead_sales_twilio_request SET note_attempted_at=clock_timestamp()
      WHERE facility_id=$1 AND request_id=$2 AND note_attempted_at IS NULL`, [facilityId, item.request_id])
    if (!sent.rowCount || !eligible) continue
    const params = new URLSearchParams({ locationId: connection.locationId })
    try {
      const { note } = await request(connection, '/notes/?' + params, {
        userId,
        body: 'Vortex text submitted via Twilio · ' + new Date(item.created_at).toISOString()
          + '\nReference: ' + item.provider_sid + '\n\n' + item.body.replace(/[&<>]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch]),
        relations: [{ objectKey: 'contact', recordId: contact.id }],
      })
      if (!validKinId(note?.id)) throw new Error('Missing KIN note ID')
      await db.query('UPDATE lead_sales_twilio_request SET kin_note_id=$3 WHERE facility_id=$1 AND request_id=$2',
        [facilityId, item.request_id, note.id])
    } catch (error) {
      if ([401, 403, 429].includes(error.providerStatus)) {
        await db.query('UPDATE lead_sales_twilio_request SET note_attempted_at=NULL WHERE facility_id=$1 AND request_id=$2',
          [facilityId, item.request_id])
      }
      console.warn('[lead-kin] Twilio note unconfirmed', { providerStatus: error.providerStatus ?? 'unconfirmed' })
      break
    }
  }
}

export async function syncKinLeads(pool, facilityId, { env = process.env, request = kinRequest } = {}) {
  const connection = kinConnection(facilityId, env)
  const pipelineId = env.LEAD_KIN_PIPELINE_ID?.trim()
  if (!connection || !validKinId(pipelineId)) return null
  const db = await pool.connect()
  let locked = false
  try {
    locked = (await db.query('SELECT pg_try_advisory_lock(846903,$1) AS ok', [facilityId])).rows[0].ok
    if (!locked) return null
    const results = { imported: 0, linked: 0, updated: 0, skipped: 0, notes: 0 }
    const { rows } = await db.query(`SELECT k.contact_id,k.registration_id,k.contact_snapshot,k.sales_snapshot,
        k.imported,r.email,r.phone,r.created_at AT TIME ZONE 'UTC' AS created_at
      FROM lead_kin_contact k JOIN registrations r ON r.id=k.registration_id AND r.facility_id=k.facility_id
      WHERE k.facility_id=$1 AND k.location_id=$2`, [facilityId, connection.locationId])
    const links = new Map(rows.map(link => [link.contact_id, link]))
    const opportunities = await salesOpportunities(connection, pipelineId, request, env)
    // Keep importing only open leads. Include closed outcomes for every
    // previously linked contact, including changes missed by older workers.
    const ids = [...opportunities.keys()].filter(id => links.has(id) || opportunities.get(id).status === 'open')
    await reconcileAppointments(db, facilityId, connection, opportunities, ids, env, request)
    for await (const [contactId, contact] of salesProfiles(connection, ids, request)) {
      if (!contact) { results.skipped++; continue }
      const link = links.get(contactId)
      const profile = profileOf(contact, link?.contact_snapshot || {})
      const sales = salesSnapshot(opportunities.get(contactId), contact, link?.sales_snapshot)
      const action = link ? await refreshContact(db, facilityId, connection, link, profile,
        identifyOrigin(sales, profile, link, link.sales_snapshot), request)
        : await linkContact(db, facilityId, connection, contact, profile, sales)
      if (action !== 'unchanged') results[action]++
    }
    if (env.LEAD_KIN_SMS_CONSENT_FORM_ID === kinSmsFormId) {
      results.consent = await syncKinSmsConsent(db, facilityId, connection, request)
    }
    if (env.LEAD_KIN_MIRROR_EMAIL === 'true') {
      const noteUserId = env.LEAD_KIN_NOTE_USER_ID?.trim()
      if (validKinId(noteUserId)) {
        const team = addressKey(env.LEAD_MAIL_ADDRESS || 'team@vortexathletics.com')
        results.notes = await mirrorEmail(db, facilityId, connection, team, noteUserId, request)
      } else {
        console.warn('[lead-kin] Set LEAD_KIN_NOTE_USER_ID to an existing KIN user in this location to copy email notes')
      }
    }
    if (env.LEAD_KIN_MIRROR_TWILIO === 'true' && validKinId(env.LEAD_KIN_NOTE_USER_ID?.trim())) {
      await mirrorTwilio(db, facilityId, connection, env.LEAD_KIN_NOTE_USER_ID.trim(), request)
    }
    return results
  } finally {
    try {
      if (locked) await db.query('SELECT pg_advisory_unlock(846903,$1)', [facilityId])
    } finally {
      db.release()
    }
  }
}

export function startKinLeadSync(pool) {
  const facilityId = Number(process.env.LEAD_KIN_FACILITY_ID)
  if (!Number.isSafeInteger(facilityId) || facilityId < 1 || !process.env.LEAD_KIN_PIPELINE_ID) return
  const run = () => syncKinLeads(pool, facilityId)
    .then(result => {
      if (result && (result.imported || result.linked || result.updated || result.skipped || result.notes || result.consent)) {
        console.info('[lead-kin] sync totals', result)
      }
    })
    .catch(error => console.warn('[lead-kin] sync failed, check the Sales Pipeline configuration and integration scopes',
      { providerStatus: error.providerStatus, code: error.code }))
  setInterval(run, 300000).unref()
  run()
}
