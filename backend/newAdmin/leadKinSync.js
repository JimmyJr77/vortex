import { getPhoneDigits, normalizePhoneNumber } from '../phoneNumbers.js'
import { transactionOnClient } from './leadMailboxContent.js'
import { addressKey, validAddress } from './leadMailboxContacts.js'
import { lockRecipient } from './crmFollowUp.js'
import { createLead } from './leads.js'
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

async function salesContacts(connection, pipelineId, request) {
  const contacts = new Set()
  const filters = [
    { field: 'pipeline_id', operator: 'eq', value: pipelineId },
    { field: 'status', operator: 'eq', value: 'open' },
  ]
  const limit = 100
  let searchAfter
  for (;;) {
    const result = await request(connection, '/opportunities/search', {
      locationId: connection.locationId, limit, filters,
      sort: [{ field: 'date_added', direction: 'asc' }],
      ...(searchAfter && { searchAfter }),
    })
    if (!Array.isArray(result.opportunities)) throw new Error('KIN did not return opportunities.')
    for (const item of result.opportunities) {
      if (item.locationId === connection.locationId && item.pipelineId === pipelineId
        && item.status === 'open' && validKinId(item.contactId)) contacts.add(item.contactId)
    }
    if (result.opportunities.length < limit) return contacts
    const cursor = result.opportunities.at(-1).sort
    if (!Array.isArray(cursor) || !cursor.length || JSON.stringify(cursor) === JSON.stringify(searchAfter)) {
      throw new Error('KIN did not return a new opportunities cursor.')
    }
    searchAfter = cursor
  }
}

async function linkContact(client, facilityId, connection, contact) {
  const email = addressKey(contact.email)
  const usableEmail = email.length <= 255 && validAddress(email) ? email : null
  const phone = normalizePhoneNumber(contact.phone)
  if (!usableEmail && !phone) return 'skipped'
  return transactionOnClient(client, async db => {
    if (usableEmail) await lockRecipient(db, facilityId, usableEmail)
    const { rows } = await db.query(`WITH contacts AS (
      SELECT 'lead' AS kind, id, email, phone, archived OR merged_into_registration_id IS NOT NULL AS inactive
        FROM registrations WHERE facility_id=$1
      UNION ALL
      SELECT 'member', id, email, phone, true FROM member WHERE facility_id=$1
        AND signup_source IS DISTINCT FROM 'identity_merged'
    ) SELECT kind,id,email,phone,inactive FROM contacts WHERE
      lower(btrim(email))=$2 OR ${matchesPhone('phone')} LIMIT 2`, [facilityId, usableEmail, getPhoneDigits(phone)])
    if (rows.length > 1) return 'skipped'
    const match = rows[0]
    if (match) {
      if (match.inactive || (usableEmail && match.email && addressKey(match.email) !== usableEmail)
        || (phone && match.phone && getPhoneDigits(match.phone) !== getPhoneDigits(phone))) return 'skipped'
      const result = await db.query(`INSERT INTO lead_kin_contact(facility_id,location_id,contact_id,registration_id,imported)
        VALUES($1,$2,$3,$4,false) ON CONFLICT DO NOTHING`, [facilityId, connection.locationId, contact.id, match.id])
      return result.rowCount ? 'linked' : 'skipped'
    }
    const name = value => typeof value === 'string' ? value.replaceAll('\0', '').trim().slice(0, 50) : ''
    const lead = await createLead(db, facilityId, {
      firstName: name(contact.firstName) || name(contact.name),
      lastName: name(contact.lastName),
      email: usableEmail,
      phone,
      acquisitionSource: 'KIN',
    })
    await db.query(`INSERT INTO lead_kin_contact(facility_id,location_id,contact_id,registration_id,imported)
      VALUES($1,$2,$3,$4,true)`, [facilityId, connection.locationId, contact.id, lead.id])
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
    WHERE k.facility_id=$1 AND k.location_id=$2 AND r.archived IS NOT TRUE AND r.merged_into_registration_id IS NULL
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
    WHERE t.facility_id=$1 AND k.location_id=$2 AND t.provider_sid IS NOT NULL AND t.status=ANY($3::text[])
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
    const results = { imported: 0, linked: 0, skipped: 0, notes: 0 }
    const ids = await salesContacts(connection, pipelineId, request)
    const { rows } = await db.query(`SELECT contact_id FROM lead_kin_contact
      WHERE facility_id=$1 AND location_id=$2`, [facilityId, connection.locationId])
    for (const link of rows) ids.delete(link.contact_id)
    for (const contactId of ids) {
      const contact = await getContact(connection, contactId, request)
      const action = contactKey(contact, connection) && contact.id === contactId
        ? await linkContact(db, facilityId, connection, contact) : 'skipped'
      results[action]++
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
      if (result && (result.imported || result.linked || result.skipped || result.notes || result.consent)) {
        console.info('[lead-kin] sync totals', result)
      }
    })
    .catch(() => console.warn('[lead-kin] sync failed, check the Sales Pipeline configuration and integration scopes'))
  setInterval(run, 300000).unref()
  run()
}
