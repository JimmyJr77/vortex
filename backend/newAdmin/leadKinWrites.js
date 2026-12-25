import { kinFirstSql } from './leadKinOrigin.js'
import { inputError } from './common.js'
import { kinConnection, kinRequest, validKinId } from './leadSalesSms.js'
import { instant, localStart, pipelineStages, trialCalendars } from './leadKinOpportunities.js'
import { getPhoneDigits, normalizePhoneNumber } from '../phoneNumbers.js'
import { salesOutcome } from './leadSalesStages.js'

const stale = () => inputError('This record changed in KIN. Refresh after the next sync before trying again.', 409)
const ambiguous = () => inputError('Review the KIN contact link before editing this lead.', 409)
const unconfirmed = () => inputError('KIN could not confirm the update. Check KIN before trying again.', 424)
const v4 = { version: 'v4' }

async function provider(...args) {
  try { return await kinRequest(...args) }
  catch (error) {
    if ([401,403].includes(error.providerStatus)) throw error
    if (error.providerStatus === 404) throw stale()
    if ([400,409,422].includes(error.providerStatus)) {
      throw inputError('KIN rejected the update. Check the entered details or appointment availability.', 409)
    }
    throw unconfirmed()
  }
}

// Only accept an exact existing link. No matching by email, name or phone
// when sending changes, and never use an ID supplied by the browser as a URL.
async function linkedRecord(db, facilityId, ids) {
  if (!ids.length) return null
  const connection = kinConnection(facilityId)
  const pipelineId = process.env.LEAD_KIN_PIPELINE_ID?.trim()
  if (!connection || !validKinId(pipelineId)) return null
  const { rows } = await db.query(`SELECT k.*,r.archived,r.merged_into_registration_id
    FROM lead_kin_contact k JOIN registrations r ON r.id=k.registration_id AND r.facility_id=k.facility_id
    WHERE k.facility_id=$1 AND k.location_id=$2 AND ${kinFirstSql}
      AND k.registration_id=ANY($3::bigint[]) FOR UPDATE OF k`,
  [facilityId, connection.locationId, ids])
  if (!rows.length) return null
  const [link] = rows
  if (rows.length !== 1 || !validKinId(link.contact_id) || link.archived || link.merged_into_registration_id
    || link.sales_snapshot?.pipelineId !== pipelineId || !validKinId(link.sales_snapshot.id)) throw ambiguous()
  return { connection, link }
}

async function saveSnapshot(db, link, sales) {
  await db.query(`UPDATE lead_kin_contact SET sales_snapshot=$4
    WHERE facility_id=$1 AND location_id=$2 AND contact_id=$3`,
  [link.facility_id, link.location_id, link.contact_id, sales])
}

// Change both fields in one request. The calendar and the opportunity search
// index can lag behind an edit, so re-read the exact deal first.
export async function writeOutcome(connection, contactId, sale, target, request = provider) {
  if (!validKinId(contactId) || !validKinId(sale.id) || !validKinId(sale.pipelineId)) throw ambiguous()
  const stages = await pipelineStages(connection, sale.pipelineId, request)
  const matches = [...stages].filter(([,stage]) => stage === target.stage)
  if (matches.length !== 1) throw inputError('Check the stage names in the KIN sales pipeline.', 409)
  const pipelineStageId = matches[0][0]
  const path = '/opportunities/' + sale.id
  const belongs = item => item?.id === sale.id && item.locationId === connection.locationId
    && item.pipelineId === sale.pipelineId && item.contactId === contactId && !item.deleted
  const { opportunity } = await request(connection, path, undefined, v4)
  if (!belongs(opportunity)) throw stale()
  const matchesTarget = item => item.pipelineStageId === pipelineStageId && item.status === target.status
  let saved = opportunity
  if (!matchesTarget(opportunity)) {
    if (opportunity.status !== sale.status || stages.get(opportunity.pipelineStageId) !== sale.stage
      || (sale.pipelineStageId && opportunity.pipelineStageId !== sale.pipelineStageId)) throw stale()
    const response = await request(connection, path, { pipelineStageId, status: target.status }, { ...v4, method:'PUT' })
    saved = response.opportunity
    if (!belongs(saved) || !matchesTarget(saved)) throw unconfirmed()
  }
  return { ...sale, stage:target.stage, status:target.status, pipelineStageId,
    updatedAt:instant(saved.updatedAt) || sale.updatedAt,
    stageChangedAt:instant(saved.lastStageChangeAt) || sale.stageChangedAt,
    statusChangedAt:instant(saved.lastStatusChangeAt) || sale.statusChangedAt }
}

export async function sendStage(db, facilityId, entry, target) {
  const record = await linkedRecord(db, facilityId, entry.group.leads.map(r => r.id))
  if (!record && !entry.kin) return false
  if (!record || !entry.kin || entry.closed || entry.group.review) throw ambiguous()
  const { connection, link } = record
  const sale = link.sales_snapshot
  const raw = entry.group.leads.find(r => String(r.id) === String(link.registration_id))?.kin_sale
  if (raw?.id !== sale.id || raw.status !== sale.status || raw.stage !== sale.stage) throw stale()
  const saved = await writeOutcome(connection, link.contact_id, sale, salesOutcome(target))
  await saveSnapshot(db, link, saved)
  return true
}

function comparable(key, value) {
  if (key === 'phone') return normalizePhoneNumber(value) || String(value || '').trim()
  const text = String(value || '').trim()
  return key === 'email' ? text.toLowerCase() : text
}

export async function sendContact(db, facilityId, ids, before, saved, body) {
  const keys = ['firstName','lastName','email','phone'].filter(key => Object.hasOwn(body,key)
    && comparable(key,before[key]) !== comparable(key,saved[key]))
  if (!keys.length) return
  const record = await linkedRecord(db, facilityId, ids)
  if (!record) return
  const { connection, link } = record
  if (String(link.registration_id) !== String(saved.id) || !link.contact_snapshot) throw ambiguous()
  const path = '/contacts/' + link.contact_id
  const { contact } = await provider(connection, path)
  const belongs = item => item?.id === link.contact_id && item.locationId === connection.locationId && !item.deleted
  if (!belongs(contact)) throw stale()
  const patch = {}
  const snapshot = { ...link.contact_snapshot }
  for (const key of keys) {
    const next = comparable(key,saved[key])
    const current = comparable(key,contact[key])
    if (current !== next) {
      if (current !== comparable(key,snapshot[key])) throw stale()
      patch[key] = key === 'phone' && next ? '+1' + getPhoneDigits(next) : next || null
    }
    snapshot[key] = key === 'phone' ? next || null : next
  }
  if (Object.keys(patch).length) {
    const result = await provider(connection, path, patch, { method:'PUT' })
    if (!belongs(result.contact) || keys.some(key => comparable(key,result.contact[key]) !== comparable(key,saved[key]))) throw unconfirmed()
  }
  await db.query(`UPDATE lead_kin_contact SET contact_snapshot=$4
    WHERE facility_id=$1 AND location_id=$2 AND contact_id=$3`, [facilityId, connection.locationId, link.contact_id, snapshot])
}

async function appointmentInstant(db, value, timezone) {
  if (instant(value)) return instant(value)
  if (!localStart(value)) throw inputError('Enter a valid trial date and time.')
  const { rows:[row] } = await db.query(`WITH t AS (SELECT $1::timestamp AT TIME ZONE $2 AS at_time)
    SELECT at_time FROM t WHERE at_time AT TIME ZONE $2=$1::timestamp
      AND (at_time-interval '1 hour') AT TIME ZONE $2<>$1::timestamp
      AND (at_time+interval '1 hour') AT TIME ZONE $2<>$1::timestamp`, [value,timezone])
  if (!row) throw inputError('Choose a time outside the daylight saving transition.')
  return row.at_time.toISOString()
}

export async function sendAppointment(db, facilityId, entry, timezone, change) {
  const next = entry.kinAppointment
  if (!entry.kin || entry.group.review || !next || !validKinId(next.id) || next.id !== change?.id) throw stale()
  const record = await linkedRecord(db, facilityId, entry.group.leads.map(r => r.id))
  if (!record) throw ambiguous()
  const { connection, link } = record
  const sale = link.sales_snapshot
  const previous = sale.appointments.find(item => item.id === next.id)
  if (!previous || sale.id !== entry.kin.id || previous.start !== entry.kin.appointments.find(item => item.id === next.id)?.start) throw stale()
  const path = '/calendars/events/appointments/' + next.id
  const { event } = await provider(connection, path, undefined, v4)
  if (event?.id !== next.id || event.locationId !== connection.locationId || event.contactId !== link.contact_id
    || !trialCalendars(process.env).has(event.calendarId) || event.deleted || event.isRecurring || event.masterEventId
    || !['confirmed','new','booked'].includes(event.appointmentStatus)
    || await appointmentInstant(db,event.startTime,timezone) !== previous.start || Date.parse(previous.start) <= Date.now()) throw stale()
  const patch = { toNotify:false, ignoreFreeSlotValidation:false, ignoreDateRange:false }
  if (change.cancel === true) patch.appointmentStatus = 'cancelled'
  else {
    if (typeof change.start !== 'string' || change.start.length !== 16 || !localStart(change.start)) throw inputError('Choose a trial date and time.')
    const start = await appointmentInstant(db,change.start,timezone)
    if (Date.parse(start) <= Date.now() || start === previous.start) throw inputError('Choose a different future time.')
    const duration = Date.parse(await appointmentInstant(db,event.endTime,timezone)) - Date.parse(previous.start)
    if (!(duration > 0 && duration <= 86400000)) throw stale()
    patch.startTime = start
    patch.endTime = new Date(Date.parse(start)+duration).toISOString()
    patch.appointmentStatus = event.appointmentStatus === 'booked' ? 'confirmed' : event.appointmentStatus
  }
  const result = await provider(connection, path, patch, { ...v4, method:'PUT' })
  const saved = result.event || result
  if (saved.id !== event.id || saved.locationId !== event.locationId || saved.calendarId !== event.calendarId
    || saved.contactId !== event.contactId || saved.appointmentStatus !== patch.appointmentStatus ||
    (patch.startTime && await appointmentInstant(db,saved.startTime,timezone) !== patch.startTime)) throw unconfirmed()
  sale.appointments = sale.appointments.filter(item => item.id !== next.id)
  if (patch.startTime) sale.appointments.push({ ...previous, start:patch.startTime })
  sale.appointments.sort((a,b) => a.start.localeCompare(b.start))
  await saveSnapshot(db, link, sale)
}
