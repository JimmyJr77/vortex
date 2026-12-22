import { createHash } from 'node:crypto'
import { getPhoneDigits } from '../phoneNumbers.js'
import { resolveTwilioCredentials } from '../platform/criticalAlerts.js'
import { inputError } from './common.js'
import { changeSmsPreference, formatLeadSms, pendingInboundSms, readSmsPreferences,
  smsBodyLimit, smsPreferenceStatus } from './leadSmsConsent.js'

const twilioOrigin = 'https://api.twilio.com'
const messageSid = /^(SM|MM)[a-f0-9]{32}$/i
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const accepted = ['accepted', 'queued', 'sending', 'sent', 'delivered']

export function leadTwilioConnection(facilityId, env = process.env) {
  if (String(facilityId) !== env.LEAD_TWILIO_FACILITY_ID?.trim()) return null
  const dedicated = env.LEAD_TWILIO_API_KEY_SID || env.LEAD_TWILIO_API_KEY_SECRET
  const creds = resolveTwilioCredentials({
    ...env, TWILIO_FROM_NUMBER: env.LEAD_TWILIO_FROM_NUMBER || env.TWILIO_FROM_NUMBER,
    ...(dedicated ? { TWILIO_API_KEY_SID: env.LEAD_TWILIO_API_KEY_SID,
      TWILIO_API_KEY_SECRET: env.LEAD_TWILIO_API_KEY_SECRET, TWILIO_AUTH_TOKEN: '' } : {}),
  })
  if (!creds.ok || !/^AC[a-f0-9]{32}$/i.test(creds.accountSid) || !/^\+1[0-9]{10}$/.test(creds.fromNumber)) return null
  return creds
}

async function twilioRequest(creds, options, params) {
  const url = new URL('/2010-04-01/Accounts/' + creds.accountSid + '/Messages.json', twilioOrigin)
  if (!params) url.search = new URLSearchParams(options).toString()
  const authorization = 'Basic ' + Buffer.from(creds.basicUser + ':' + creds.basicPass).toString('base64')
  const response = await fetch(url, {
    headers: { Authorization: authorization, ...(params && { 'Content-Type': 'application/x-www-form-urlencoded' }) },
    method: params ? 'POST' : 'GET', body: params, redirect: 'error', signal: AbortSignal.timeout(10000),
  }).catch(() => { throw inputError('Twilio did not confirm this request. Check the message history before retrying.', 424) })
  if (!response.ok) {
    const detail = await response.json().catch(() => null)
    if (detail?.code === 21610) {
      throw Object.assign(inputError('This number opted out of texts from your Twilio sender.', 409), { smsOptOut: true })
    }
    throw inputError('Twilio rejected this request. Check the Vortex sending number and Twilio messaging settings.', 424)
  }
  return response.json().catch(() => { throw inputError('Twilio returned an unconfirmed result.', 424) })
}

function twilioItem(creds, item) {
  if (item.account_sid !== creds.accountSid || !messageSid.test(item.sid || '')) return null
  const inbound = item.direction === 'inbound' && item.to === creds.fromNumber
  const outbound = item.direction === 'outbound-api' && item.from === creds.fromNumber
  const date = new Date(item.date_sent || item.date_created)
  const phone = getPhoneDigits(inbound ? item.from : item.to)
  if ((!inbound && !outbound) || !phone || !Number.isFinite(date.getTime())) return null
  return { id: item.sid, body: item.body || '', date: date.toISOString(), direction: inbound ? 'inbound' : 'outbound',
    status: item.status, source: 'Twilio', phone }
}

export async function listTwilioTexts(creds, phone) {
  if (!creds) return []
  const requests = [
    { To: creds.fromNumber, ...(phone && { From: phone }) },
    { From: creds.fromNumber, ...(phone && { To: phone }) },
  ]
  const pages = await Promise.all(requests.map(filters => twilioRequest(creds, { ...filters, PageSize: phone ? '40' : '100' })))
  return pages.flatMap(page => (page.messages || []).map(item => twilioItem(creds, item)).filter(Boolean))
}

export async function sendTwilioText(db, access, target, body) {
  const { facilityId, userId } = access
  const creds = leadTwilioConnection(facilityId)
  if (!creds) throw inputError('Connect the Vortex Twilio sender to send texts.', 409)
  const message = typeof body.message === 'string' ? body.message.trim() : ''
  if (!message || message.length > smsBodyLimit || message.includes('\0')) throw inputError('Enter a text message of up to ' + smsBodyLimit + ' characters.')
  if (typeof body.requestId !== 'string' || !uuid.test(body.requestId)) throw inputError('Invalid text request.')
  if (body.phone !== target.phone) throw inputError('The primary phone changed. Reopen the text composer.', 409)
  if (body.consentConfirmed !== true) throw inputError('Confirm this contact agreed to receive texts from Vortex.', 409)
  if (target.blocked) throw inputError('This contact has SMS blocked in KIN.', 409)

  const preferences = await readSmsPreferences(db, facilityId, [target.phone])
  const consent = smsPreferenceStatus(preferences.get(target.phone), target.inquirySmsConsent)
  if (consent === 'opted_out' || consent === 'carrier_blocked') throw inputError('This number opted out of Vortex texts.', 409)
  if (consent === 'unknown' && !pendingInboundSms(await listTwilioTexts(creds, target.phone))) {
    throw inputError('This number has no recorded SMS consent or incoming text awaiting a reply.', 409)
  }

  const outboundBody = formatLeadSms(message)
  const hash = createHash('sha256').update(JSON.stringify([target.key, target.phone, outboundBody])).digest('hex')
  const link = target.kinLink
  const reserved = await db.query(`INSERT INTO lead_sales_twilio_request
    (facility_id,request_id,user_id,subject_key,request_hash,phone,body,kin_location_id,kin_contact_id,kin_registration_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING`,
  [facilityId, body.requestId, userId, target.key, hash, target.phone, outboundBody, link?.location_id, link?.contact_id, link?.registration_id])
  if (!reserved.rowCount) {
    const { rows: [previous] } = await db.query(`SELECT request_hash,provider_sid,status FROM lead_sales_twilio_request
      WHERE facility_id=$1 AND request_id=$2 AND user_id=$3`, [facilityId, body.requestId, userId])
    if (previous?.request_hash === hash && previous.provider_sid) return { messageId: previous.provider_sid, status: previous.status }
    throw inputError('This send was already attempted. Check the Twilio history before sending again.', 409)
  }
  let result
  try {
    result = await twilioRequest(creds, null, new URLSearchParams({ From: creds.fromNumber, To: target.phone, Body: outboundBody }))
  } catch (error) {
    if (error.smsOptOut) await changeSmsPreference(db, { facilityId, phone: target.phone, optedIn: false, source: 'twilio' })
    throw error
  }
  if (!messageSid.test(result.sid || '')) throw inputError('Twilio did not confirm a message ID. Check Twilio before retrying.', 424)
  const status = result.status || 'accepted'
  await db.query('UPDATE lead_sales_twilio_request SET provider_sid=$3,status=$4 WHERE facility_id=$1 AND request_id=$2',
    [facilityId, body.requestId, result.sid, status])
  return { messageId: result.sid, status }
}

export { accepted as acceptedTwilioStatuses }
