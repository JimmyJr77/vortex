import { kinFirstSql } from './leadKinOrigin.js'
import { sendAppointment, sendStage } from './leadKinWrites.js'
import { createHash } from 'node:crypto'
import { isValidCalendarDate } from '../members/dateOnlyAge.js'
import { getPhoneDigits } from '../phoneNumbers.js'
import { handler, id, inputError, pagination } from './common.js'
import { first } from './leadCoverage.js'
import { buildLeadPipeline, reasons, stages } from './leadPipelineModel.js'
import { readLeadSources } from './leadPipelineSource.js'
import { automaticSalesStage, legacySalesBasisStages, normalizeSalesStage, salesOutcome, salesStages, salesStatuses, statusForStage } from './leadSalesStages.js'
import { kinConnection, listKinTextReplies, loadKinContact, loadKinTextThread, markKinTextSeen } from './leadSalesSms.js'

import { leadTwilioConnection, listTwilioTexts, sendTwilioText } from './leadSalesTwilio.js'
import { mirrorKinStageOrder } from './leadKinLayout.js'
import { startKinLeadSync } from './leadKinSync.js'
import { changeSmsPreference, pendingInboundSms, readSmsPreferences, smsBodyLimit, smsKeyword, smsOptOutFooter,
  smsPhone, smsPreferenceStatus, smsContactEligible } from './leadSmsConsent.js'

const base = '/api/admin/new-admin/sales-pipeline'
const stageIds = salesStages.map(stage => stage.id)
const boardFields = ['smartTags', 'owner', 'business', 'source', 'lostReason', 'contact', 'email', 'phone', 'children', 'closeDate']
const boardActions = ['call', 'conversations', 'tags', 'notes', 'tasks', 'appointment']
const layouts = ['default', 'compact', 'unlabeled']
const colorModes = ['none', 'dot', 'tint']
const sortOptions = ['created_desc', 'created_asc', 'name_asc', 'name_desc', 'activity_desc', 'appointment_asc']
const defaultFields = boardFields.slice(0, 5)
const pageSize = 20

function choice(value, options, fallback) {
  return options.includes(value) ? value : fallback
}

function choices(values, options, fallback) {
  return Array.isArray(values) ? [...new Set(values.filter(value => options.includes(value)))] : fallback
}

function stageChoices(values) {
  return choices(Array.isArray(values) ? values.map(normalizeSalesStage) : values, stageIds, [])
}

export function salesPreferences(value = {}) {
  return {
    layout: choice(value.layout, layouts, 'default'),
    fields: choices(value.fields, boardFields, defaultFields).slice(0, 7),
    actions: choices(value.actions, boardActions, boardActions),
    color: choice(value.color, colorModes, 'none'),
    stageOrder: [...new Set([...stageChoices(value.stageOrder), ...stageIds])],
    collapsed: stageChoices(value.collapsed),
    hiddenStages: stageChoices(value.hiddenStages),
    sort: choice(value.sort, sortOptions, 'created_desc'),
    display: choice(value.display, ['board', 'list'], 'board'),
  }
}

function actor({ userId }) {
  return id(userId, 'staff')
}

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32)
const displayName = item => [item?.first_name, item?.last_name].filter(Boolean).join(' ')
const keyPattern = /^(family|member|lead|booking|signup):[1-9][0-9]*$/

async function loadBoard(db, facilityId) {
  return buildLeadPipeline(await readLeadSources(db, facilityId, { sales:true }))
}

export function projectSalesCard(entry, saved, today) {
  const { row, group, trial, firstInterest, closed, coverage } = entry
  const lifecycleStage = automaticSalesStage(entry)
  if (!lifecycleStage) return null
  const { kin, kinAppointment } = entry
  const incoming = group.leads.find(r => !r.archived && !r.merged_into_registration_id && r.kin_match)?.kin_match
  const sale = !closed && kin
  const autoStage = sale ? sale.stage : lifecycleStage
  const createdAt = firstInterest?.created_at || group.family?.created_at || group.members[0]?.created_at
    || group.enrollments[0]?.created_at || row.firstContactOn
  const stageBasis = stage => digest([stage, firstInterest?.created_at, trial?.id, trial?.status, coverage.lastConfirmedAt, row.lostReason,
    ...(sale ? [sale.id, sale.status, sale.statusChangedAt, sale.stageChangedAt] : [])])
  const basis = stageBasis(autoStage)
  const details = saved?.details || {}
  let savedStage = normalizeSalesStage(details.stage)
  if (details.stage === 'hot') savedStage = 'new'
  if (details.stage === 'follow_up') savedStage = autoStage === 'lost' ? 'new' : autoStage
  const manual = !closed && !sale && salesStages.some(stage => stage.id === savedStage && stage.manual) &&
    (details.basis === basis || legacySalesBasisStages(row, autoStage).some(stage => details.basis === stageBasis(stage)))
  const { stage:boardStage, status:boardStatus } = salesOutcome(manual
    ? { stage:savedStage, status:details.status || 'open' }
    : { stage:autoStage, status:sale ? sale.status : statusForStage(autoStage) })
  // A staff edit survives polling until that particular KIN field changes.
  const field = key => kin && details.kinBasis?.[key] !== digest(kin[key])
    ? kin[key] : details[key] ?? kin?.[key]
  let startDate = null
  if (boardStage === 'student') {
    startDate = coverage.current
      ? coverage.intervals.find(interval => !interval.end || interval.end > today)?.start ?? null
      : first(coverage.history.filter(enrollment => enrollment.start > today).map(enrollment => enrollment.start))
  }
  const followUpFlag = details.followUp ?? (details.stage === 'follow_up')
  const followUp = !closed && (followUpFlag || entry.scheduledFollowUp || row.flags.includes('Follow-up requested'))
  const awaitingReply = group.mail.filter(item => item.direction === 'incoming' && item.needs_reply)
  const emailReply = awaitingReply.some(item => item.unread) ? 'unread' : awaitingReply.length ? 'seen' : null
  const nextAppointment = group.bookings.filter(booking => booking.trial && booking.status === 'confirmed'
    && booking.day >= today && (booking.id !== trial?.id || row.stage !== 'Trial no-show'))
    .sort((a, b) => a.day.localeCompare(b.day) || a.id - b.id)[0]
  const localAppointment = nextAppointment
    ? { id: nextAppointment.id, day: nextAppointment.day, program: nextAppointment.program, time: null } : null
  const appointment = kinAppointment && (!localAppointment || kinAppointment.day <= localAppointment.day)
    ? kinAppointment : localAppointment
  return {
    row, title: field('title') || row.name, businessName: field('businessName') || '',
    source: field('source') || row.source, tags: field('tags') || [], closeDate: field('closeDate') || '', startDate,
    primaryContact: group.members.find(member => member.id === row.memberId)?.name || displayName(group.leads[0])
      || displayName(group.bookings[0]) || row.name,
    ...(boardStatus === 'won' && { paymentRecorded:!!coverage.paid }),
    stage: boardStage, autoStage, status: boardStatus, movable: !closed, manual,
    lostReason: boardStatus === 'lost' ? ((manual || (sale && details.kinLoss === digest([sale.id,sale.statusChangedAt])))
      && details.lostReason) || row.lostReason || '' : '',
    notes: group.actions.filter(action => action.action === 'note').length,
    followUp, followUpFlag, emailReply,
    kinOrigin: kin ? group.leads.some(lead => lead.kin_imported) ? 'imported' : 'linked' : null,
    ...(incoming && { kinMatch:{
      title:incoming.title, matchedBy:incoming.matchedBy, vortexFirst:incoming.leadOrigin === 'vortex',
      ...salesOutcome(incoming),
    } }),
    appointment,
    ...(kinAppointment && localAppointment && { otherAppointment: appointment === kinAppointment ? localAppointment : kinAppointment }),
    createdAt, basis, version: digest([row.version, saved?.updated_at]),
  }
}

function resolveCard(snapshot, key) {
  if (!keyPattern.test(key)) throw inputError('Choose a valid lead card.')
  const entry = snapshot.byKey.get(key)
  if (!entry) throw inputError('This family changed. Refresh the board.', 409)
  return entry
}

async function placements(db, facilityId, snapshot) {
  const { rows } = await db.query(`SELECT subject_key, details, updated_at FROM lead_sales_card
    WHERE facility_id=$1 ORDER BY updated_at, subject_key`, [facilityId])
  return new Map(rows.map(row => [snapshot.sourceKeys.get(row.subject_key) || row.subject_key, row]))
}

function compareCards(order) {
  const time = value => Date.parse(value || '') || 0
  return (a, b) => {
    let result
    if (order === 'created_asc') result = time(a.createdAt) - time(b.createdAt)
    else if (order === 'name_asc') result = a.title.localeCompare(b.title)
    else if (order === 'name_desc') result = b.title.localeCompare(a.title)
    else if (order === 'activity_desc') result = time(b.row.lastContactOn) - time(a.row.lastContactOn)
    else if (order === 'appointment_asc') result = (a.appointment?.day || '9999').localeCompare(b.appointment?.day || '9999')
    else result = time(b.createdAt) - time(a.createdAt)
    return result || a.title.localeCompare(b.title) || a.row.key.localeCompare(b.row.key)
  }
}

async function preferences(db, access) {
  const { rows } = await db.query('SELECT preferences FROM lead_sales_board_preferences WHERE facility_id=$1 AND user_id=$2',
    [access.facilityId, actor(access)])
  return salesPreferences(rows[0]?.preferences)
}

function inquirySmsConsent(entry, phone) {
  return Boolean(phone && entry.group.leads.some(lead => !lead.archived && !lead.merged_into_registration_id
    && lead.sms_inquiry_consent_at && lead.sms_inquiry_consent_phone === phone))
}

async function enrichCards(db, facilityId, snapshot, cards) {
  if (!cards.length) return
  const selected = cards.map(card => snapshot.byKey.get(card.row.key))
  const noteTargets = new Map()
  for (const entry of selected) {
    for (const kind of ['family', 'member', 'registration']) {
      const ids = kind === 'family' ? [entry.row.familyId] : kind === 'member'
        ? entry.group.members.map(member => member.id) : entry.group.leads.map(lead => lead.id)
      for (const key of ids.filter(Boolean)) noteTargets.set(kind + ':' + key, entry.row.key)
    }
  }
  const localAppointments = cards.flatMap(card => [card.appointment, card.otherAppointment])
    .filter(item => item && item.source !== 'kin')
  const bookings = localAppointments.map(item => item.id)
  const [{ rows: notes }, { rows: times }, smsPreferences] = await Promise.all([
    noteTargets.size ? db.query(`SELECT subject_type, subject_id, count(*)::int AS count FROM note
      JOIN unnest($1::text[], $2::bigint[]) AS targets(kind, id) ON kind=subject_type AND targets.id=subject_id
      WHERE is_deleted=FALSE GROUP BY subject_type, subject_id`, [
      [...noteTargets.keys()].map(key => key.split(':')[0]), [...noteTargets.keys()].map(key => key.split(':')[1]),
    ]) : { rows: [] },
    bookings.length ? db.query(`SELECT d.id, occurrence.start_time::text AS time
      FROM drop_in_registration d JOIN scheduling_form sf ON sf.id=d.form_id
      JOIN program p ON p.id=sf.program_id AND p.facility_id=$1
      LEFT JOIN LATERAL (
        SELECT min(ts.start_time) AS start_time FROM scheduling_time_slot ts
        WHERE ts.slot_group_id=d.slot_group_id AND ts.is_active
          AND (ts.specific_date=d.class_date OR (ts.specific_date IS NULL AND ts.day_of_week=EXTRACT(DOW FROM d.class_date)::int))
          AND (ts.active_start IS NULL OR ts.active_start<=d.class_date) AND (ts.active_end IS NULL OR ts.active_end>=d.class_date)
        HAVING count(DISTINCT ts.start_time)=1
      ) occurrence ON TRUE WHERE d.id=ANY($2::bigint[])`, [facilityId, bookings]) : { rows: [] },
    readSmsPreferences(db, facilityId, cards.map(card => card.row.phone)),
  ])
  const byKey = new Map(cards.map(card => [card.row.key, card]))
  for (const note of notes) byKey.get(noteTargets.get(note.subject_type + ':' + note.subject_id)).notes += note.count
  const byBooking = new Map(times.map(item => [Number(item.id), item.time]))
  for (const item of localAppointments) item.time = byBooking.get(item.id) || null
  for (const card of cards) {
    if (card.otherAppointment?.time && card.otherAppointment.day === card.appointment.day && card.otherAppointment.time < card.appointment.time) {
      const next = card.otherAppointment
      card.otherAppointment = card.appointment
      card.appointment = next
    }
    const phone = smsPhone(card.row.phone)
    if (phone) card.smsPreference = smsPreferenceStatus(smsPreferences.get(phone), inquirySmsConsent(snapshot.byKey.get(card.row.key), phone))
  }
}

async function listBoard(db, access, query) {
  const facilityId = access.facilityId
  const [snapshot, settings] = await Promise.all([loadBoard(db, facilityId), preferences(db, access)])
  const saved = await placements(db, facilityId, snapshot)
  const all = snapshot.entries.map(entry => projectSalesCard(entry, saved.get(entry.row.key), snapshot.data.today)).filter(Boolean)
  const search = String(query.search || '').trim().toLowerCase().slice(0, 200).split(/\s+/).filter(Boolean)
  const owner = query.owner === 'me' ? actor(access) : query.owner === 'unassigned' ? null : query.owner ? id(query.owner) : undefined
  const status = choice(query.status, [...salesStatuses, 'all'], 'open')
  const sort = choice(query.sort, sortOptions, settings.sort)
  const filtered = all.filter(card => {
    const { row } = card
    if ((status !== 'all' && status !== card.status) || (owner !== undefined && owner !== row.ownerId)
      || (query.stage && query.stage !== card.stage) || (query.source && query.source !== card.source)
      || (query.tag && !card.tags.includes(query.tag))) return false
    const fields = [card.title, card.primaryContact, card.source, card.businessName, row.name, row.email, row.phone,
      ...row.children, ...card.tags].filter(Boolean)
    return search.every(term => fields.some(field => field.toLowerCase().includes(term)
      || (/^\d{3,}$/.test(term) && field === row.phone && field.replace(/\D/g, '').includes(term))))
  }).sort(compareCards(sort))
  const paging = pagination({ page: query.page, pageSize })
  const list = choice(query.display, ['board', 'list'], settings.display) === 'list'
  const columns = salesStages.map(stage => {
    const matches = filtered.filter(card => card.stage === stage.id)
    const requested = Number(query['limit_' + stage.id]) || pageSize
    const count = Math.min(500, Math.max(pageSize, requested))
    return { ...stage, total: matches.length, cards: list ? [] : matches.slice(0, count) }
  })
  const table = list ? filtered.slice(paging.offset, paging.offset + pageSize) : []
  await enrichCards(db, facilityId, snapshot, list ? table : columns.flatMap(column => column.cards))
  return {
    columns, total: filtered.length, table, page: paging.page, totalPages: Math.ceil(filtered.length / pageSize),
    today: snapshot.data.today, timezone:snapshot.data.timezone, owners: snapshot.data.owners, settings, stages, reasons,
    sources: [...new Set(all.map(card => card.source))].sort(),
    tags: [...new Set(all.flatMap(card => card.tags))].sort(),
    smsConnected: Boolean(kinConnection(facilityId) || leadTwilioConnection(facilityId)),
  }
}

function shortText(value, label, limit) {
  if (typeof value !== 'string' || value.length > limit || value.includes('\0')) throw inputError('Check ' + label + '.')
  return value.trim()
}

export async function updateCard(pool, access, key, body) {
  const db = await pool.connect()
  const facilityId = access.facilityId
  try {
    await db.query('BEGIN')
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['lead-sales:' + facilityId + ':' + key])
    const snapshot = await loadBoard(db, facilityId)
    const entry = resolveCard(snapshot, key)
    const saved = (await placements(db, facilityId, snapshot)).get(key)
    const card = projectSalesCard(entry, saved, snapshot.data.today)
    if (!card) throw inputError('This record is outside the sales pipeline.', 409)
    if (body.version !== card.version) throw inputError('This card changed. Refresh the board before saving.', 409)

    if (Object.hasOwn(body,'appointment')) {
      await sendAppointment(db, facilityId, entry, snapshot.data.timezone, body.appointment)
      await db.query('COMMIT')
      return { updated:true }
    }
    const details = { ...saved?.details }
    if (details.stage === 'follow_up' && !Object.hasOwn(details, 'followUp')) details.followUp = true
    if (Object.hasOwn(body, 'followUp')) {
      if (typeof body.followUp !== 'boolean' || !card.movable) throw inputError('Choose a valid follow-up flag.')
      details.followUp = body.followUp
    }
    if (Object.hasOwn(body, 'status') && !Object.hasOwn(body, 'stage')) {
      const reopening = ['student','lost'].includes(card.stage) && ['open','abandoned'].includes(body.status)
      body = { ...body, stage:reopening ? 'new' : card.stage }
    }
    if (Object.hasOwn(body, 'stage')) {
      if (!card.movable) throw inputError('This stage is set by the family’s enrollment.', 409)
      if (body.stage === '') {
        for (const field of ['stage', 'status', 'basis', 'lostReason']) delete details[field]
      } else {
        if (!salesStages.some(stage => stage.id === body.stage && stage.manual)) throw inputError('Choose a board stage.')
        const status = Object.hasOwn(body,'status') ? body.status : statusForStage(body.stage)
        if (!salesStatuses.includes(status)) throw inputError('Choose an opportunity status.')
        Object.assign(details, salesOutcome({stage:body.stage, status}))
        details.basis = card.basis
        details.lostReason = details.status === 'lost' ? shortText(body.lostReason || '', 'the lost reason', 200) : ''
      }
    }
    for (const [field, label, limit] of [['title', 'the opportunity name', 200], ['businessName', 'the business name', 200], ['source', 'the source', 160]]) {
      if (Object.hasOwn(body, field)) details[field] = shortText(body[field], label, limit)
    }
    if (Object.hasOwn(body, 'tags')) {
      if (!Array.isArray(body.tags) || body.tags.length > 20) throw inputError('Use up to 20 tags.')
      details.tags = [...new Set(body.tags.map(tag => shortText(tag, 'each tag', 60)).filter(Boolean))]
    }
    if (Object.hasOwn(body, 'closeDate')) {
      if (body.closeDate !== '' && (typeof body.closeDate !== 'string' || !isValidCalendarDate(body.closeDate))) {
        throw inputError('Choose a valid expected close date.')
      }
      details.closeDate = body.closeDate
    }
    if (entry.kin) {
      details.kinBasis ??= {}
      for (const field of ['title', 'businessName', 'source', 'closeDate', 'tags']) {
        if (Object.hasOwn(body, field)) details.kinBasis[field] = digest(entry.kin[field])
      }
    }
    let current = entry
    if (body.stage && await sendStage(db, facilityId, entry, {stage:details.stage,status:details.status})) {
      current = resolveCard(await loadBoard(db, facilityId), key)
      if (details.status === 'lost' && current.kin) details.kinLoss = digest([current.kin.id,current.kin.statusChangedAt])
      else delete details.kinLoss
    }
    const { rows: [record] } = await db.query(`INSERT INTO lead_sales_card(facility_id,subject_key,details,updated_by)
      VALUES ($1,$2,$3,$4) ON CONFLICT(facility_id,subject_key) DO UPDATE
      SET details=EXCLUDED.details, updated_at=clock_timestamp(), updated_by=EXCLUDED.updated_by
      RETURNING details,updated_at`, [facilityId, key, JSON.stringify(details), actor(access)])
    await db.query('COMMIT')
    return projectSalesCard(current, record, snapshot.data.today)
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    db.release()
  }
}

async function textTarget(db, facilityId, key) {
  const snapshot = await loadBoard(db, facilityId)
  const entry = resolveCard(snapshot, key)
  const { row, group } = entry
  const phone = getPhoneDigits(row.phone)
  if (!smsContactEligible(row)) {
    throw inputError('Texting requires a verified family match and a primary phone number.', 409)
  }
  if (snapshot.entries.some(entry => entry.row.key !== row.key && getPhoneDigits(entry.row.phone) === phone)) {
    throw inputError('More than one Vortex lead uses this primary phone.', 409)
  }
  const kin = kinConnection(facilityId)
  const matches = kin && group.leads.length ? (await db.query(`SELECT location_id,contact_id,registration_id
    FROM lead_kin_contact k WHERE facility_id=$1 AND location_id=$2 AND ${kinFirstSql} AND registration_id=ANY($3::bigint[])`,
    [facilityId, kin.locationId, group.leads.map(lead => lead.id)])).rows : []
  if (matches.length > 1) throw inputError('This family has more than one linked KIN contact.', 409)
  const canonical = '+1' + phone
  return { ...row, phone: canonical, kinLink: matches[0] || null, inquirySmsConsent: inquirySmsConsent(entry, canonical) }
}

async function loadTextHistory(db, facilityId, target, before) {
  const kin = kinConnection(facilityId)
  const twilio = leadTwilioConnection(facilityId)
  if (before && !target.kinLink) throw inputError('This conversation has no older KIN page.', 409)
  const [history, twilioTexts, preferences] = await Promise.allSettled([
    kin && target.kinLink ? loadKinTextThread(facilityId, target, before) : null,
    !before ? listTwilioTexts(twilio, target.phone) : [],
    readSmsPreferences(db, facilityId, [target.phone]),
  ])
  const kinPage = history.status === 'fulfilled' ? history.value : null
  const texts = twilioTexts.status === 'fulfilled' ? twilioTexts.value : []
  const status = preferences.status === 'fulfilled'
    ? smsPreferenceStatus(preferences.value.get(target.phone), target.inquirySmsConsent) : 'unknown'
  const optedOut = status === 'carrier_blocked' || status === 'opted_out'
  const latest = pendingInboundSms(texts, optedOut)
  const seenThrough = [
    kinPage?.seenThrough,
    latest?.direction === 'inbound' && { conversationId: 'twilio-' + latest.phone, messageAt: Date.parse(latest.date) },
  ].filter(Boolean)
  return { phone: target.phone, contactName: target.name, contactId: target.kinLink?.contact_id || null,
    blocked: history.status === 'rejected' || kinPage?.blocked === true || optedOut,
    smsPreference: status, canReplyByText: Boolean(latest), smsBodyLimit, smsOptOutFooter,
    sendingEnabled: Boolean(twilio) && preferences.status === 'fulfilled', items: [...(kinPage?.items || []), ...texts],
    next: kinPage?.next || null, seenThrough: seenThrough[0] || null, seenMarkers: seenThrough,
    historyWarning: history.status === 'rejected' || twilioTexts.status === 'rejected' || preferences.status === 'rejected' ? 'Some text history is temporarily unavailable.' : null }
}

async function listTextReplies(db, facilityId) {
  const twilio = leadTwilioConnection(facilityId)
  if (!kinConnection(facilityId) && !twilio) return {}
  const [snapshot, kinReplies, texts, {rows: seen}] = await Promise.all([
    loadBoard(db,facilityId), listKinTextReplies(facilityId).catch(() => []), listTwilioTexts(twilio).catch(() => []),
    db.query('SELECT subject_key,conversation_id,message_at_ms FROM lead_sales_text_seen WHERE facility_id=$1',[facilityId]),
  ])
  const byPhone = new Map()
  for (const {row} of snapshot.entries) {
    const phone = getPhoneDigits(row.phone)
    if (phone) byPhone.set(phone,byPhone.has(phone) ? null : row)
  }
  const smsPreferences = await readSmsPreferences(db, facilityId, texts.map(item => item.phone))
  const latestTwilio = new Map()
  for (const item of texts) {
    if (item.direction === 'inbound' && smsKeyword(item.body)) continue
    const previous = latestTwilio.get(item.phone)
    if (!previous || Date.parse(item.date) > Date.parse(previous.date)) latestTwilio.set(item.phone, item)
  }
  const replies = [...kinReplies, ...Array.from(latestTwilio.values()).filter(x => x.direction === 'inbound'
    && !['opted_out', 'carrier_blocked'].includes(smsPreferenceStatus(smsPreferences.get(smsPhone(x.phone))))).map(x => ({
    phone: x.phone, conversationId: 'twilio-' + x.phone, messageAt: Date.parse(x.date), unread: true,
  }))]
  const contactIds = new Map()
  for (const reply of kinReplies) {
    if (!contactIds.has(reply.phone)) contactIds.set(reply.phone,new Set())
    contactIds.get(reply.phone).add(reply.contactId)
  }
  const seenByConversation = new Map()
  for (const record of seen) {
    const key = (snapshot.sourceKeys.get(record.subject_key) || record.subject_key) + ':' + record.conversation_id
    seenByConversation.set(key,Math.max(seenByConversation.get(key) || 0,Number(record.message_at_ms)))
  }
  const result = {}
  for (const reply of replies) {
    const row = byPhone.get(reply.phone)
    if (!row || !smsContactEligible(row) || (reply.contactId && contactIds.get(reply.phone)?.size !== 1)) continue
    const lastText = latestTwilio.get(reply.phone)
    if (lastText?.direction === 'outbound' && ['accepted','queued','sending','sent','delivered'].includes(lastText.status)
      && Date.parse(lastText.date) >= reply.messageAt) continue
    const seenAt = seenByConversation.get(row.key + ':' + reply.conversationId) ?? 0
    const read = !reply.unread || seenAt >= reply.messageAt
    if (result[row.key]!=='unread') result[row.key] = read ? 'seen' : 'unread'
  }
  return result
}

export function registerLeadSalesBoardRoutes(app, pool, { allow }) {
  startKinLeadSync(pool)
  app.use(base, allow('members.view'), (_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next() })
  app.get(base, handler(req => listBoard(pool, req.canonicalAccess, req.query)))
  app.put(base + '/settings', handler(async req => {
    const access = req.canonicalAccess
    const settings = salesPreferences(req.body || {})
    await mirrorKinStageOrder(access, settings)
    await pool.query(`INSERT INTO lead_sales_board_preferences(facility_id,user_id,preferences)
      VALUES ($1,$2,$3) ON CONFLICT(facility_id,user_id) DO UPDATE SET preferences=EXCLUDED.preferences`,
    [access.facilityId, actor(access), JSON.stringify(settings)])
    return settings
  }))
  app.patch(base + '/cards/:key', allow('members.edit'), handler(req => {
    if (Object.hasOwn(req.body || {},'appointment')) throw inputError('Use the appointment editor.')
    return updateCard(pool, req.canonicalAccess, req.params.key, req.body || {})
  }))
  app.patch(base + '/cards/:key/appointment', allow('members.edit'), allow('scheduling.manage'), handler(req =>
    updateCard(pool, req.canonicalAccess, req.params.key, { version:req.body?.version, appointment:req.body?.appointment })))
  app.get(base + '/text-replies', allow(['members.edit', 'marketing.manage']), handler(req =>
    listTextReplies(pool, req.canonicalAccess.facilityId)))
  app.get(base + '/text-connection', allow(['members.edit', 'marketing.manage']), handler(req => ({
    connected: Boolean(kinConnection(req.canonicalAccess.facilityId) || leadTwilioConnection(req.canonicalAccess.facilityId)),
  })))
  app.get(base + '/cards/:key/texts', allow(['members.edit', 'marketing.manage']), handler(async req => {
    const facilityId = req.canonicalAccess.facilityId
    return loadTextHistory(pool, facilityId, await textTarget(pool, facilityId, req.params.key), req.query.before)
  }))
  app.patch(base + '/cards/:key/texts', allow(['members.edit', 'marketing.manage']), handler(async req => {
    const facilityId = req.canonicalAccess.facilityId
    const target = await textTarget(pool, facilityId, req.params.key)
    return markKinTextSeen(pool, facilityId, target.key, req.body || {})
  }))
  app.patch(base + '/cards/:key/text-preference', allow(['members.edit', 'marketing.manage']), handler(async req => {
    const { facilityId, userId } = req.canonicalAccess
    const target = await textTarget(pool, facilityId, req.params.key)
    if (req.body?.phone !== target.phone || req.body?.optedIn !== false) {
      throw inputError('Reopen the current phone and confirm the opt-out.', 409)
    }
    await changeSmsPreference(pool, { facilityId, phone: target.phone, optedIn: false, source: 'staff', userId })
    return { smsPreference: 'opted_out' }
  }))
  app.post(base + '/cards/:key/texts', allow(['members.edit', 'marketing.manage']), handler(async req => {
    const access = req.canonicalAccess
    const target = await textTarget(pool, access.facilityId, req.params.key)
    const kin = kinConnection(access.facilityId)
    if (kin && target.kinLink) target.blocked = (await loadKinContact(kin, target))?.blocked
    return sendTwilioText(pool, access, target, req.body || {})
  }))
}
