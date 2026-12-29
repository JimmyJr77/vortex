import { getPhoneDigits } from '../phoneNumbers.js'
import { inputError } from './common.js'

export const smsOptOutFooter = 'Reply CANCEL or STOP to opt out.'
const smsSender = 'Vortex Athletics: '
export const smsBodyLimit = 1600 - smsSender.length - smsOptOutFooter.length - 2

// Enrollment-history uncertainty is distinct from an ambiguous contact identity.
// Missing identity metadata fails closed for older clients/fixtures.
export function smsContactEligible(row) {
  return Boolean(smsPhone(row.phone) && !(row.identityReview ?? row.review)
    && row.segment !== 'archived' && row.stage !== 'Archived' && !row.flags?.includes('Archived account'))
}

export function smsPhone(value) {
  const digits = getPhoneDigits(value)
  return digits ? '+1' + digits : null
}

export function smsKeyword(value) {
  const key = typeof value === 'string' ? value.trim().toUpperCase() : ''
  if (['STOP', 'STOPALL', 'UNSUBSCRIBE', 'OPTOUT', 'QUIT', 'END', 'REVOKE', 'CANCEL'].includes(key)) return 'STOP'
  if (['START', 'UNSTOP'].includes(key)) return 'START'
  if (['HELP', 'INFO'].includes(key)) return 'HELP'
  return null
}

export function formatLeadSms(message) {
  return smsSender + message + '\n\n' + smsOptOutFooter
}

export async function readSmsPreferences(db, facilityId, phones) {
  const valid = [...new Set(phones.map(smsPhone).filter(Boolean))]
  if (!valid.length) return new Map()
  const { rows } = await db.query(`SELECT phone,opted_in,carrier_blocked FROM lead_sms_phone_preference
    WHERE facility_id=$1 AND phone=ANY($2::text[])`, [facilityId, valid])
  return new Map(rows.map(row => [row.phone, row]))
}

export function smsPreferenceStatus(preference, inquiryConsent = false) {
  if (preference?.carrier_blocked) return 'carrier_blocked'
  if (preference?.opted_in === false) return 'opted_out'
  if (preference?.opted_in === true || inquiryConsent) return 'opted_in'
  return 'unknown'
}

export async function changeSmsPreference(db, { facilityId, phone, optedIn, source, userId = null, messageSid = null }) {
  const canonical = smsPhone(phone)
  if (!canonical) throw inputError('A complete mobile number is required.', 400)
  const carrier = source === 'twilio'
  await db.query(`WITH recorded AS (
      INSERT INTO lead_sms_consent_event(facility_id,phone,opted_in,source,actor_user_id,twilio_message_sid)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(facility_id,twilio_message_sid) DO NOTHING RETURNING occurred_at
    )
    INSERT INTO lead_sms_phone_preference(facility_id,phone,opted_in,carrier_blocked,updated_at)
    SELECT $1,$2,$3,($7::boolean AND NOT $3::boolean),occurred_at FROM recorded
    ON CONFLICT(facility_id,phone) DO UPDATE SET opted_in=EXCLUDED.opted_in,
      carrier_blocked=CASE WHEN $7 THEN EXCLUDED.carrier_blocked ELSE lead_sms_phone_preference.carrier_blocked END,
      updated_at=EXCLUDED.updated_at
    WHERE lead_sms_phone_preference.updated_at <= EXCLUDED.updated_at`,
  [facilityId, canonical, optedIn, source, userId, messageSid, carrier])
}

export function latestSmsActivity(texts) {
  let latest = null
  for (const item of texts) {
    const eligible = item.direction === 'inbound' ? !smsKeyword(item.body)
      : ['accepted', 'queued', 'sending', 'sent', 'delivered'].includes(item.status)
    if (!eligible) continue
    const time = Date.parse(item.date)
    if (!latest || time > Date.parse(latest.date) || (time === Date.parse(latest.date) && item.direction === 'outbound')) latest = item
  }
  return latest
}

export function pendingInboundSms(texts, blocked = false) {
  const latest = blocked ? null : latestSmsActivity(texts)
  return latest?.direction === 'inbound' ? latest : null
}
