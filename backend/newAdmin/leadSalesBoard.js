import { createHash } from 'node:crypto'
import { isValidCalendarDate } from '../members/dateOnlyAge.js'
import { getPhoneDigits } from '../phoneNumbers.js'
import { handler, id, inputError, pagination } from './common.js'
import { buildLeadPipeline, reasons, stages } from './leadPipelineModel.js'
import { readLeadSources } from './leadPipelineSource.js'
import { automaticSalesStage, salesStages, salesStatuses, statusForStage } from './leadSalesStages.js'
import { kinConnection, loadKinTextThread, sendKinText } from './leadSalesSms.js'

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

export function salesPreferences(value = {}) {
  const order = choices(value.stageOrder, stageIds, [])
  return {
    layout: choice(value.layout, layouts, 'default'),
    fields: choices(value.fields, boardFields, defaultFields).slice(0, 7),
    actions: choices(value.actions, boardActions, boardActions),
    color: choice(value.color, colorModes, 'none'),
    stageOrder: [...new Set([...order, ...stageIds])],
    collapsed: choices(value.collapsed, stageIds, []),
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
  return buildLeadPipeline(await readLeadSources(db, facilityId))
}

function projectCard(entry, saved) {
  const { row, group, trial, firstInterest, closed, coverage } = entry
  const autoStage = automaticSalesStage(entry)
  const movable = !closed && autoStage !== 'archived'
  const createdAt = firstInterest?.created_at || group.family?.created_at || group.members[0]?.created_at
    || group.enrollments[0]?.created_at || row.firstContactOn
  const basis = digest([autoStage, firstInterest?.created_at, trial?.id, trial?.status, coverage.lastConfirmedAt, row.lostReason])
  const details = saved?.details || {}
  const manual = movable && details.basis === basis
  const boardStage = manual && details.stage ? details.stage : autoStage
  const boardStatus = manual && details.status ? details.status : statusForStage(boardStage)
  const nextAppointment = group.bookings.filter(booking => booking.trial && booking.status === 'confirmed'
    && booking.day >= entry.today && (booking.id !== trial?.id || row.stage !== 'Trial no-show'))
    .sort((a, b) => a.day.localeCompare(b.day) || a.id - b.id)[0]
  return {
    row, title: details.title || row.name, businessName: details.businessName || '',
    source: details.source || row.source, tags: details.tags || [], closeDate: details.closeDate || '',
    primaryContact: group.members.find(member => member.id === row.memberId)?.name || displayName(group.leads[0])
      || displayName(group.bookings[0]) || row.name,
    stage: boardStage, autoStage, status: boardStatus, movable, manual: Boolean(manual && details.stage),
    lostReason: boardStatus === 'lost' ? details.lostReason || row.lostReason || '' : '',
    notes: group.actions.filter(action => action.action === 'note').length,
    unread: new Set(group.mail.filter(item => item.needs_reply).map(item => item.thread_id)).size,
    appointment: nextAppointment ? { id: nextAppointment.id, day: nextAppointment.day, program: nextAppointment.program, time: null } : null,
    createdAt, basis, version: digest([row.version, saved?.updated_at]),
  }
}

function project(snapshot, entry, saved) {
  return projectCard({ ...entry, today: snapshot.data.today }, saved)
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
  const bookings = cards.map(card => card.appointment?.id).filter(Boolean)
  const [{ rows: notes }, { rows: times }] = await Promise.all([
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
  ])
  const byKey = new Map(cards.map(card => [card.row.key, card]))
  for (const note of notes) byKey.get(noteTargets.get(note.subject_type + ':' + note.subject_id)).notes += note.count
  const byBooking = new Map(times.map(item => [Number(item.id), item.time]))
  for (const card of cards) if (card.appointment) card.appointment.time = byBooking.get(card.appointment.id) || null
}

async function listBoard(db, access, query) {
  const facilityId = access.facilityId
  const [snapshot, settings] = await Promise.all([loadBoard(db, facilityId), preferences(db, access)])
  const saved = await placements(db, facilityId, snapshot)
  const all = snapshot.entries.map(entry => project(snapshot, entry, saved.get(entry.row.key)))
  const search = String(query.search || '').trim().toLowerCase().slice(0, 200).split(/\s+/).filter(Boolean)
  const owner = query.owner === 'me' ? actor(access) : query.owner === 'unassigned' ? null : query.owner ? id(query.owner) : undefined
  const status = choice(query.status, [...salesStatuses, 'all', 'archived'], 'open')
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
    today: snapshot.data.today, owners: snapshot.data.owners, settings, stages, reasons,
    sources: [...new Set(all.map(card => card.source))].sort(),
    tags: [...new Set(all.flatMap(card => card.tags))].sort(),
    smsConnected: Boolean(kinConnection(facilityId)),
  }
}

function shortText(value, label, limit) {
  if (typeof value !== 'string' || value.length > limit || value.includes('\0')) throw inputError('Check ' + label + '.')
  return value.trim()
}

async function updateCard(pool, access, key, body) {
  const db = await pool.connect()
  const facilityId = access.facilityId
  try {
    await db.query('BEGIN')
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['lead-sales:' + facilityId + ':' + key])
    const snapshot = await loadBoard(db, facilityId)
    const entry = resolveCard(snapshot, key)
    const saved = (await placements(db, facilityId, snapshot)).get(key)
    const card = project(snapshot, entry, saved)
    if (body.version !== card.version) throw inputError('This card changed. Refresh the board before saving.', 409)
    if (card.status === 'archived') throw inputError('Restore the archived record first.', 409)

    const details = { ...saved?.details }
    if (Object.hasOwn(body, 'stage')) {
      if (!card.movable) throw inputError('This stage is set by the family’s enrollment.', 409)
      if (body.stage === '') {
        for (const field of ['stage', 'status', 'basis', 'lostReason']) delete details[field]
      } else {
        if (!salesStages.some(stage => stage.id === body.stage && stage.manual)) throw inputError('Choose a board stage.')
        if (!salesStatuses.includes(body.status)) throw inputError('Choose an opportunity status.')
        if (body.status === 'lost' && !body.stage.startsWith('lost_')) throw inputError('Choose one of the Lost stages.')
        if (body.stage.startsWith('lost_') && body.status !== 'lost') throw inputError('Use Lost status for this stage.')
        details.stage = body.stage
        details.status = body.status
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
    const { rows: [record] } = await db.query(`INSERT INTO lead_sales_card(facility_id,subject_key,details,updated_by)
      VALUES ($1,$2,$3,$4) ON CONFLICT(facility_id,subject_key) DO UPDATE
      SET details=EXCLUDED.details, updated_at=clock_timestamp(), updated_by=EXCLUDED.updated_by
      RETURNING details,updated_at`, [facilityId, key, JSON.stringify(details), actor(access)])
    await db.query('COMMIT')
    return project(snapshot, entry, record)
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    db.release()
  }
}

async function textTarget(db, facilityId, key) {
  const snapshot = await loadBoard(db, facilityId)
  const { row } = resolveCard(snapshot, key)
  const phone = getPhoneDigits(row.phone)
  if (!phone || row.review || row.segment === 'archived' || row.stage === 'Archived' || row.flags.includes('Archived account')) {
    throw inputError('Texting requires a verified family match and a primary phone number.', 409)
  }
  return { ...row, phone: '+1' + phone }
}

export function registerLeadSalesBoardRoutes(app, pool, { allow }) {
  app.use(base, allow('members.view'), (_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next() })
  app.get(base, handler(req => listBoard(pool, req.canonicalAccess, req.query)))
  app.put(base + '/settings', handler(async req => {
    const access = req.canonicalAccess
    const settings = salesPreferences(req.body || {})
    await pool.query(`INSERT INTO lead_sales_board_preferences(facility_id,user_id,preferences)
      VALUES ($1,$2,$3) ON CONFLICT(facility_id,user_id) DO UPDATE SET preferences=EXCLUDED.preferences`,
    [access.facilityId, actor(access), JSON.stringify(settings)])
    return settings
  }))
  app.patch(base + '/cards/:key', allow('members.edit'), handler(req =>
    updateCard(pool, req.canonicalAccess, req.params.key, req.body || {})))
  app.get(base + '/cards/:key/texts', allow(['members.edit', 'marketing.manage']), handler(async req => {
    const facilityId = req.canonicalAccess.facilityId
    return loadKinTextThread(facilityId, await textTarget(pool, facilityId, req.params.key), req.query.before)
  }))
  app.post(base + '/cards/:key/texts', allow(['members.edit', 'marketing.manage']), handler(async req => {
    const access = req.canonicalAccess
    const target = await textTarget(pool, access.facilityId, req.params.key)
    return sendKinText(pool, access, target, req.body || {})
  }))
}
