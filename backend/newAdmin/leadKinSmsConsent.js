import { kinFirstSql } from './leadKinOrigin.js'
import { smsPhone } from './leadSmsConsent.js'
import { transactionOnClient } from './leadMailboxContent.js'
import { validKinId } from './leadSalesSms.js'

// Published Meta form version. Earlier forms contain no recorded SMS permission.
export const kinSmsFormId = '1575160181337043'
export const kinSmsQuestion = 'May Vortex Athletics text you about your inquiry, trial scheduling and appointment reminders via KIN or Vortex? Frequency varies. Msg & data rates may apply. Reply HELP for help or CANCEL/STOP to opt out. Texting is optional. Not a condition of purchase.'
export const kinSmsYes = 'Yes - I am 18+ and agree to Vortex Athletics inquiry and trial texts through KIN or Vortex to my own mobile number.'
export const kinSmsNo = 'No texts, please.'
const questionKey = value => typeof value === 'string' ? value.toLowerCase().replace(/[^a-z0-9]/g, '') : ''

export function kinSmsReceipt(submission, locationId, now = Date.now()) {
  const source = submission?.others
  const raw = source?.facebookLeadSubmissionDetails
  if (!validKinId(submission?.id) || !validKinId(submission?.contactId)
    || source?.locationId !== locationId || source?.facebookFormId !== kinSmsFormId
    || submission.formId !== 'fb-' + locationId || source.source !== 'Facebook'
    || !/^\d{5,40}$/.test(source.facebookLeadId) || raw?.id !== source.facebookLeadId
    || !Array.isArray(raw.field_data)) return null
  const answers = raw.field_data.filter(field => questionKey(field.name) === questionKey(kinSmsQuestion))
  const phones = raw.field_data.filter(field => field.name === 'phone_number')
  if (answers.length !== 1 || answers[0].values?.length !== 1
    || phones.length !== 1 || phones[0].values?.length !== 1) return null
  const answer = answers[0].values[0]
  if (answer !== kinSmsYes && answer !== kinSmsNo) return null
  const phone = smsPhone(phones[0].values[0])
  const occurredAt = Date.parse(raw.created_time)
  // Fail closed for missing/implausible source times and conflicting saved phones.
  if (!phone || phone !== smsPhone(source.phone) || !Number.isFinite(occurredAt)
    || occurredAt < Date.parse('2026-12-22T00:00:00Z') || occurredAt > now + 300_000) return null
  return { submissionId: submission.id, contactId: submission.contactId, facebookLeadId: raw.id,
    phone, optedIn: answer === kinSmsYes, answer, occurredAt: new Date(occurredAt).toISOString() }
}

export async function syncKinSmsConsent(db, facilityId, connection, request, { now = Date.now() } = {}) {
  const receipts = new Map()
  for (let page = 1; page <= 100; page++) {
    const query = new URLSearchParams({ locationId: connection.locationId, formId: 'fb-' + connection.locationId,
      startAt: '2026-12-22', endAt: new Date(now).toISOString().slice(0, 10), page: String(page), limit: '100' })
    const result = await request(connection, '/forms/submissions?' + query)
    if (!Array.isArray(result.submissions) || !result.meta) throw new Error('KIN did not return saved submissions.')
    for (const submission of result.submissions) {
      const receipt = kinSmsReceipt(submission, connection.locationId, now)
      if (receipt) receipts.set(receipt.submissionId, receipt)
    }
    if (result.meta.nextPage == null) break
    if (Number(result.meta.nextPage) !== page + 1 || page === 100) throw new Error('KIN submission pagination is incomplete.')
  }
  let saved = 0
  const contacts = new Map()
  for (const receipt of [...receipts.values()].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt))) {
    // Consent never creates or links a lead, and never sends a Vortex lead to KIN.
    const { rows } = await db.query(`SELECT k.registration_id,r.phone FROM lead_kin_contact k
      JOIN registrations r ON r.facility_id=k.facility_id AND r.id=k.registration_id
      WHERE k.facility_id=$1 AND k.location_id=$2 AND k.contact_id=$3 AND ${kinFirstSql}
        AND r.archived IS NOT TRUE AND r.merged_into_registration_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM lead_kin_sms_consent c WHERE c.facility_id=$1 AND c.location_id=$2
          AND c.submission_id=$4)`, [facilityId, connection.locationId, receipt.contactId, receipt.submissionId])
    if (rows.length !== 1 || smsPhone(rows[0].phone) !== receipt.phone) continue
    if (!contacts.has(receipt.contactId)) {
      const result = await request(connection, '/contacts/' + receipt.contactId)
      contacts.set(receipt.contactId, result.contact)
    }
    const contact = contacts.get(receipt.contactId)
    if (contact?.id !== receipt.contactId || contact.locationId !== connection.locationId
      || smsPhone(contact.phone) !== receipt.phone) continue
    saved += await transactionOnClient(db, async client => {
      // Lock the current lead and recheck its link/phone before applying the source receipt.
      const { rows: current } = await client.query(`SELECT r.phone FROM registrations r
        JOIN lead_kin_contact k ON k.registration_id=r.id AND k.facility_id=r.facility_id
        WHERE r.facility_id=$1 AND r.id=$2 AND k.location_id=$3 AND k.contact_id=$4 AND ${kinFirstSql}
          AND r.archived IS NOT TRUE AND r.merged_into_registration_id IS NULL FOR UPDATE OF r`,
      [facilityId, rows[0].registration_id, connection.locationId, receipt.contactId])
      if (current.length !== 1 || smsPhone(current[0].phone) !== receipt.phone) return 0
      const inserted = await client.query(`INSERT INTO lead_kin_sms_consent
        (facility_id,location_id,submission_id,contact_id,registration_id,form_id,facebook_lead_id,
          phone,opted_in,question,answer,occurred_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING`,
      [facilityId, connection.locationId, receipt.submissionId, receipt.contactId, rows[0].registration_id,
        kinSmsFormId, receipt.facebookLeadId, receipt.phone, receipt.optedIn, kinSmsQuestion, receipt.answer, receipt.occurredAt])
      if (!inserted.rowCount) return 0
      if (receipt.optedIn) {
        // Reuse the inquiry-only send gate. This does not clear any local or carrier opt-out.
        await client.query(`UPDATE registrations SET sms_inquiry_consent_at=$3,sms_inquiry_consent_phone=$4
          WHERE facility_id=$1 AND id=$2
            AND (sms_inquiry_consent_at IS NULL OR sms_inquiry_consent_at<$3)`,
        [facilityId, rows[0].registration_id, receipt.occurredAt, receipt.phone])
      } else {
        await client.query(`INSERT INTO lead_sms_phone_preference(facility_id,phone,opted_in,updated_at)
          VALUES($1,$2,false,$3) ON CONFLICT(facility_id,phone) DO UPDATE SET opted_in=false,updated_at=EXCLUDED.updated_at
          WHERE lead_sms_phone_preference.updated_at<=EXCLUDED.updated_at`, [facilityId, receipt.phone, receipt.occurredAt])
      }
      return 1
    })
  }
  return saved
}
