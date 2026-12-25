import { setTimeout as delay } from 'node:timers/promises'
import { validKinId } from './leadSalesSms.js'
import { salesStages, salesStatuses } from './leadSalesStages.js'
import { isValidCalendarDate } from '../members/dateOnlyAge.js'

const clean = (value, limit) => typeof value === 'string' ? value.replaceAll('\0', '').trim().slice(0, limit) : ''
const labelKey = name => clean(name, 200).toLowerCase().replace(/[^a-z0-9]/g, '')
const stages = new Map(salesStages.map(stage => [labelKey(stage.label), stage.id]))
for (const label of ['Won', 'New Student/Won', 'Won/New Student']) stages.set(labelKey(label), 'student')
const trialName = /\b(?:trials?|free(?:[ -]+[a-z]+){0,4}[ -]+class(?:es)?|assessments?)\b/i
export const trialCalendars = env => new Set((env.LEAD_KIN_TRIAL_CALENDAR_IDS || '').split(',').map(id => id.trim()).filter(Boolean))
export const instant = value => typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/i.test(value) && Number.isFinite(Date.parse(value))
  ? new Date(value).toISOString() : null

export function localStart(value) {
  if (typeof value !== 'string' || !/^20\d\d-\d\d-\d\d[ T](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value)
    || !isValidCalendarDate(value.slice(0, 10))) return null
  return value.replace(' ', 'T')
}

// Search returns events associated with the contact. Never treat an unrelated
// appointment (e.g. a staff call) as the family's free class.
function trialEvents(item, calendarIds) {
  if (!Array.isArray(item.calendarEvents)) return undefined
  const events = []
  for (const event of item.calendarEvents) {
    if (!event || event.deleted || !validKinId(event.id) || (event.contactId && event.contactId !== item.contactId)
      || (event.locationId && event.locationId !== item.locationId)) continue
    const program = clean(event.calendarName, 200) || clean(event.title, 200)
    if (calendarIds.size ? !calendarIds.has(event.calendarId)
      : !trialName.test([program, event.title].join(' '))) continue
    const status = event.appointmentStatus ?? event.status
    const start = instant(event.startTime) || localStart(event.startTime)
    if (start && ['confirmed', 'new', 'booked'].includes(status)) events.push({ id: event.id, start, program: program || 'Trial' })
  }
  return events.sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id))
}

// Calendar reads catch reschedules independently of the opportunity index,
// including trials whose title is just a contact name. Replace a whole window
// only after every selected calendar has been read successfully.
async function refreshCalendars(connection, request, calendarIds, opportunities, now) {
  const { locationId } = connection
  const calendars = new Map()
  if (calendarIds.size) {
    for (const id of calendarIds) calendars.set(id, '')
  } else {
    const result = await request(connection, '/calendars/?' + new URLSearchParams({ locationId }), undefined, {version:'v4'})
    for (const calendar of result.calendars) {
      if (calendar.locationId === locationId && validKinId(calendar.id) && trialName.test(calendar.name)) {
        calendars.set(calendar.id, calendar.name)
      }
    }
  }
  if (!calendars.size) return
  const end = now + 90 * 86400000
  const byContact = new Map()
  for (const [calendarId, name] of calendars) {
    const query = new URLSearchParams({ locationId, calendarId, startTime: String(now), endTime: String(end) })
    const { events } = await request(connection, '/calendars/events?' + query, undefined, {version:'v4'})
    if (!Array.isArray(events)) throw new Error('Missing KIN calendar events.')
    for (const event of events) {
      if (event.locationId !== locationId || event.calendarId !== calendarId || !opportunities.has(event.contactId)) continue
      if (!byContact.has(event.contactId)) byContact.set(event.contactId, [])
      byContact.get(event.contactId).push({ ...event, calendarName: name })
    }
  }
  for (const [contactId, sale] of opportunities) {
    const current = trialEvents({ contactId, locationId, calendarEvents: byContact.get(contactId) || [] }, calendars)
    const later = (sale.appointments || []).filter(event => Date.parse(event.start) > end && !current.some(e => e.id === event.id))
    sale.appointments = [...current.filter(event => Date.parse(event.start) <= end), ...later]
    sale.calendarRead = true
  }
}

export async function pipelineStages(connection, pipelineId, request) {
  const { locationId } = connection
  const { pipelines } = await request(connection, '/opportunities/pipelines?' + new URLSearchParams({ locationId }),
    undefined, { version: 'v4' })
  const pipeline = pipelines?.find(p => p.locationId === locationId && p.id === pipelineId)
  if (!pipeline?.stages?.length) throw new Error('Missing KIN sales pipeline.')
  return new Map(pipeline.stages.filter(s => validKinId(s.id)).map(s => [s.id, stages.get(labelKey(s.name))]))
}

export async function salesOpportunities(connection, pipelineId, request, env) {
  const { locationId } = connection
  const stageIds = await pipelineStages(connection, pipelineId, request)
  const calendarIds = trialCalendars(env)
  const opportunities = new Map()
  const cursors = new Set()
  const limit = 100
  let searchAfter
  for (;;) {
    const result = await request(connection, '/opportunities/search', {
      locationId, limit, filters: [{ field: 'pipeline_id', operator: 'eq', value: pipelineId }],
      additionalDetails: { calendarEvents: true },
      sort: [{ field: 'date_added', direction: 'desc' }],
      ...(searchAfter && { searchAfter }),
    }, { version: 'v4' })
    if (!Array.isArray(result.opportunities)) throw new Error('KIN did not return opportunities.')
    for (const item of result.opportunities) {
      // The board has one card per household. Use the newest opportunity
      // even after it closes, so an older open deal cannot reopen the card.
      if (item.locationId !== locationId || item.pipelineId !== pipelineId || !validKinId(item.id)
        || !validKinId(item.contactId) || !salesStatuses.includes(item.status) || item.deleted
        || opportunities.has(item.contactId)) continue
      const closeDate = clean(item.forecastExpectedCloseDate, 10)
      opportunities.set(item.contactId, {
        id: item.id, pipelineId, pipelineStageId:item.pipelineStageId, status: item.status, stage: stageIds.get(item.pipelineStageId) || 'needs_update',
        firstKinAt: instant(item.createdAt) || instant(item.dateAdded),
        title: clean(item.name, 200), source: clean(item.source, 160),
        closeDate: isValidCalendarDate(closeDate) ? closeDate : '',
        stageChangedAt: instant(item.lastStageChangeAt),
        updatedAt: instant(item.updatedAt), statusChangedAt: instant(item.lastStatusChangeAt),
        appointments: trialEvents(item, calendarIds),
      })
    }
    if (result.opportunities.length < limit) break
    searchAfter = result.opportunities.at(-1).sort
    const cursor = JSON.stringify(searchAfter)
    if (!Array.isArray(searchAfter) || !searchAfter.length || cursors.has(cursor)) {
      throw new Error('KIN did not return a new opportunities cursor.')
    }
    cursors.add(cursor)
  }
  try {
    await refreshCalendars(connection, request, calendarIds, opportunities, Date.now())
  } catch (error) {
    // The existing sales integration can read embedded events even without
    // standalone calendar scopes. Do not interrupt profile or status updates.
    console.warn('[lead-kin] Calendar list unavailable, using contact appointments.', { providerStatus: error.providerStatus })
  }
  return opportunities
}

// The contact endpoint uses contacts.readonly. Its timestamps can be local
// wall-clock values without offsets. Resolve them using the facility time zone
// in one database call, never the Node process's time zone.
export async function reconcileAppointments(db, facilityId, connection, opportunities, ids, env, request) {
  const selected = trialCalendars(env)
  const local = new Set()
  let nextRead = 0
  let failures = 0
  let stop = false
  for (const contactId of ids) {
    const sale = opportunities.get(contactId)
    if (!sale.calendarRead && !stop) {
      // Pace reads across the location. Do not retry a rate limit until the next cycle.
      const wait = nextRead - Date.now()
      if (wait > 0) await delay(wait)
      nextRead = Date.now() + 150
      try {
        const {events} = await request(connection, '/contacts/' + contactId + '/appointments', undefined, {version:'v4'})
        if (!Array.isArray(events)) throw new Error('Missing KIN contact appointments.')
        sale.appointments = trialEvents({ locationId:connection.locationId, contactId, calendarEvents:events }, selected)
        sale.contactCalendarRead = true
      } catch (error) {
        failures++
        stop = [401,403,429].includes(error.providerStatus) || failures >= 3
      }
    }
    if (!sale.calendarRead && !sale.contactCalendarRead && !sale.appointments?.length) delete sale.appointments
    for (const event of sale.appointments || []) if (!event.start.endsWith('Z')) local.add(event.start)
  }
  if (failures) console.warn('[lead-kin] Contact appointment reads incomplete', { failures })
  if (!local.size) return
  const { rows } = await db.query(`SELECT value, value::timestamp AT TIME ZONE
      COALESCE(NULLIF(f.timezone,''),'America/New_York') AS instant
    FROM facility f CROSS JOIN unnest($2::text[]) AS t(value) WHERE f.id=$1`, [facilityId, [...local]])
  const times = new Map(rows.map(row => [row.value, row.instant.toISOString()]))
  for (const id of ids) {
    const events = opportunities.get(id).appointments || []
    for (const event of events) if (local.has(event.start)) event.start = times.get(event.start)
    events.sort((a,b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id))
  }
}

// Contact edits need not touch the opportunity's updatedAt. Read the current
// profiles in batches, including linked leads whose deals have closed.
export async function* salesProfiles(connection, ids, request) {
  for (let offset = 0; offset < ids.length; offset += 50) {
    const batch = ids.slice(offset, offset + 50)
    const { contacts } = await request(connection, '/contacts/search', {
      locationId: connection.locationId, pageLimit: batch.length,
      filters: [{ group: 'OR', filters: batch.map(value => ({ field: 'id', operator: 'eq', value })) }],
    }, { version: 'v4' })
    if (!Array.isArray(contacts)) throw new Error('KIN did not return contacts.')
    const matched = new Map(contacts.filter(c => c.locationId === connection.locationId && !c.deleted).map(c => [c.id, c]))
    for (const id of batch) yield [id, matched.get(id)]
  }
}

export function salesSnapshot(opportunity, contact, previous) {
  const current = previous?.id === opportunity.id ? previous : null
  // Calendar results can be absent if the integration lacks access. An
  // explicit empty list, in contrast, means the appointment was removed.
  const latest = current?.updatedAt && opportunity.updatedAt && current.updatedAt > opportunity.updatedAt ? current : opportunity
  return {
    ...latest,
    firstKinAt: [previous?.firstKinAt, instant(contact.dateAdded), instant(contact.createdAt),
      opportunity.firstKinAt].filter(Boolean).sort()[0] || null,
    appointments: opportunity.appointments ?? current?.appointments ?? [],
    businessName: clean(contact.companyName || contact.businessName, 200),
    tags: Array.isArray(contact.tags) ? [...new Set(contact.tags.map(tag => clean(tag, 60)).filter(Boolean))].slice(0, 20) : [],
  }
}
