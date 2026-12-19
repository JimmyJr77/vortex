import { createHash } from 'node:crypto'
import { getPhoneDigits } from '../phoneNumbers.js'
import { inputError } from './common.js'

const origin = 'https://services.leadconnectorhq.com'
const providerId = /^[a-zA-Z0-9_-]{1,120}$/
export const validKinId = value => typeof value === 'string' && providerId.test(value)
const requestIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const smsTypes = ['TYPE_SMS', 'TYPE_SMS_REVIEW_REQUEST', 'TYPE_SMS_NO_SHOW_REQUEST', 'TYPE_CAMPAIGN_SMS']

export function kinConnection(facilityId, env = process.env) {
  const token = env.LEAD_KIN_PRIVATE_TOKEN?.trim()
  const locationId = env.LEAD_KIN_LOCATION_ID?.trim()
  if (!env.LEAD_KIN_FACILITY_ID || String(facilityId) !== env.LEAD_KIN_FACILITY_ID.trim()
    || !token || !locationId || !providerId.test(locationId)) return null
  return { token, locationId }
}

export async function kinRequest(connection, path, body, { version = 'v3' } = {}) {
  const response = await fetch(origin + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + connection.token, Version: version, Accept: 'application/json',
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10_000),
    redirect: 'error',
  }).catch(() => { throw inputError('KIN is temporarily unavailable. Check the KIN conversation before trying a send again.', 424) })
  if (!response.ok) {
    const message = [401, 403].includes(response.status)
      ? 'KIN did not authorize this request. Check the location and Private Integration scopes.'
      : 'KIN did not confirm this request. Check the KIN conversation before trying a send again.'
    throw Object.assign(inputError(message, 424), { providerStatus: response.status })
  }
  return response.json().catch(() => { throw inputError('KIN returned an unreadable response.', 424) })
}

function requireConnection(facilityId) {
  const connection = kinConnection(facilityId)
  if (!connection) throw inputError('Connect the KIN location and Private Integration to use texting.', 409)
  return connection
}

function matchesTarget(contact, connection, target) {
  return typeof contact.id === 'string' && providerId.test(contact.id)
    && contact.locationId === connection.locationId && getPhoneDigits(contact.phone) === getPhoneDigits(target.phone)
}

async function kinContact(connection, target) {
  const result = await kinRequest(connection, '/contacts/search', {
    locationId: connection.locationId, pageLimit: 10,
    filters: [{ field: 'phone', operator: 'eq', value: target.phone }],
  })
  if (result.contacts?.length !== 1 || result.total > 1 || !matchesTarget(result.contacts[0], connection, target)) {
    throw inputError('KIN needs one contact with the same primary phone number. Verify the contact in KIN.', 409)
  }
  return result.contacts[0]
}

function textBlocked(contact) {
  const channel = contact.dndSettings?.SMS?.status ?? contact.dndSettings?.sms?.status
  return contact.dnd === true || Boolean(channel && channel !== 'inactive')
}

export async function listKinTextReplies(facilityId) {
  const connection = kinConnection(facilityId)
  if (!connection) return []
  const params = new URLSearchParams({
    locationId: connection.locationId, lastMessageDirection: 'inbound', lastMessageType: 'TYPE_SMS',
    status: 'all', sortBy: 'last_message_date', sort: 'desc', limit: '100',
  })
  const replies = new Map()
  for (;;) {
    const { conversations, total } = await kinRequest(connection, '/conversations/search?' + params)
    if (!Array.isArray(conversations)) throw inputError('KIN did not return the pending text conversations.', 424)
    for (const thread of conversations) {
      const phone = getPhoneDigits(thread.phone)
      const messageAt = Number(thread.lastMessageDate)
      if (thread.locationId===connection.locationId && thread.type==='TYPE_PHONE' && !thread.deleted
        && thread.lastMessageType==='TYPE_SMS' && thread.lastMessageDirection==='inbound' && phone
        && providerId.test(thread.id || '') && providerId.test(thread.contactId || '')
        && Number.isSafeInteger(messageAt) && messageAt>0 && Number.isFinite(Number(thread.unreadCount))) {
        replies.set(thread.id,{conversationId:thread.id,contactId:thread.contactId,phone,messageAt,unread:Number(thread.unreadCount)>0})
      }
    }
    if (conversations.length<100 || replies.size>=total) break
    const sort = conversations.at(-1).sort
    if (sort?.length!==1 || !Number.isFinite(sort[0]) || params.get('startAfterDate')===String(sort[0])) break
    params.set('startAfterDate',String(sort[0]))
  }
  return [...replies.values()]
}

export async function markKinTextSeen(db, facilityId, key, {conversationId,messageAt}) {
  if (typeof conversationId !== 'string' || !providerId.test(conversationId)
    || !Number.isSafeInteger(messageAt) || messageAt <= 0 || messageAt > Date.now()) {
    throw inputError('Choose a valid text message.')
  }
  await db.query(`INSERT INTO lead_sales_text_seen(facility_id,subject_key,conversation_id,message_at_ms) VALUES($1,$2,$3,$4)
    ON CONFLICT(facility_id,subject_key,conversation_id) DO UPDATE
    SET message_at_ms=greatest(lead_sales_text_seen.message_at_ms,EXCLUDED.message_at_ms)`,[facilityId,key,conversationId,messageAt])
  return {seen:true}
}

export async function loadKinTextThread(facilityId, target, before) {
  const connection = requireConnection(facilityId)
  if (before && (typeof before !== 'string' || !providerId.test(before))) throw inputError('Invalid message cursor.')
  const contact = await kinContact(connection, target)
  const filters = new URLSearchParams({ locationId: connection.locationId, contactId: contact.id, limit: '20' })
  const { conversations } = await kinRequest(connection, '/conversations/search?' + filters)
  const threads = (conversations || []).filter(item => item.locationId === connection.locationId
    && item.contactId === contact.id && item.type === 'TYPE_PHONE' && typeof item.id === 'string' && providerId.test(item.id))
  const thread = threads[0]
  const base = { phone: target.phone, contactId: contact.id, contactName: contact.contactName
    || [contact.firstName, contact.lastName].filter(Boolean).join(' ') || target.name, blocked: textBlocked(contact) }
  if (!thread) return { ...base, items: [], next: null, unread: 0 }
  const query = new URLSearchParams({ type: smsTypes.join(','), limit: '30' })
  if (before) query.set('lastMessageId', before)
  const { messages } = await kinRequest(connection, '/conversations/' + thread.id + '/messages?' + query)
  const items = (messages?.messages || []).filter(item => item.contactId === contact.id && item.locationId === connection.locationId
    && item.conversationId === thread.id).map(item => ({
    id: item.id, body: item.body || '', date: item.dateAdded, direction: item.direction, status: item.status,
  }))
  const messageAt = Number(thread.lastMessageDate)
  const seenThrough = !before && thread.lastMessageDirection==='inbound' && thread.lastMessageType==='TYPE_SMS'
    && items.some(item=>item.direction==='inbound' && Date.parse(item.date)===messageAt)
    ? {conversationId:thread.id,messageAt} : null
  return { ...base, items, seenThrough, unread: Number(thread.unreadCount) || 0,
    next: messages?.nextPage ? messages.lastMessageId : null }
}

export async function sendKinText(db, access, target, body) {
  const { facilityId, userId } = access
  const connection = requireConnection(facilityId)
  const message = typeof body.message === 'string' ? body.message.trim() : ''
  if (!message || message.length > 1600 || message.includes('\0')) throw inputError('Enter a text message of up to 1,600 characters.')
  if (typeof body.requestId !== 'string' || !requestIdPattern.test(body.requestId)) throw inputError('Invalid text request.')
  if (body.phone !== target.phone) throw inputError('The primary phone changed. Reopen the text composer.', 409)

  const search = await kinContact(connection, target)
  if (body.contactId !== search.id) throw inputError('The KIN contact changed. Reopen the text composer.', 409)
  const { contact } = await kinRequest(connection, '/contacts/' + search.id)
  if (!contact || !matchesTarget(contact, connection, target) || contact.id !== search.id || textBlocked(contact)) {
    throw inputError('KIN has blocked SMS for this contact or the primary phone changed.', 409)
  }

  // Reserve before calling KIN. A timeout or lost response must not send the same request twice.
  const hash = createHash('sha256').update(JSON.stringify([target.key, contact.id, target.phone, message])).digest('hex')
  const reserved = await db.query(`INSERT INTO lead_sales_sms_request(facility_id,request_id,user_id,subject_key,request_hash)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT(facility_id,request_id) DO NOTHING`, [facilityId, body.requestId, userId, target.key, hash])
  if (!reserved.rowCount) {
    const { rows: [previous] } = await db.query(`SELECT result,request_hash FROM lead_sales_sms_request
      WHERE facility_id=$1 AND request_id=$2 AND user_id=$3`, [facilityId, body.requestId, userId])
    if (previous?.request_hash === hash && previous.result) return previous.result
    throw inputError('This send was already attempted. Check the KIN conversation for its status.', 409)
  }
  const result = await kinRequest(connection, '/conversations/messages', {
    type: 'SMS', contactId: contact.id, message, autoMarkAsRead: false,
  })
  if (!result.messageId) throw inputError('KIN did not return a message ID. Check the KIN conversation.', 424)
  const receipt = { messageId: result.messageId, status: result.status || 'pending' }
  await db.query(`UPDATE lead_sales_sms_request SET result=$3 WHERE facility_id=$1 AND request_id=$2`,
    [facilityId, body.requestId, JSON.stringify(receipt)])
  return receipt
}
