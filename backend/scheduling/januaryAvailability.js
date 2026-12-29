import { classSwapCapacityDeltas } from './classSwapsRoster.js'
import { effectiveDate, forms, key, matchJanuary, readJanuaryRoster, schedule } from './january2027.js'

// These are the January bands, including the new Fit & Flip classes. The
// gymnastics levels use the Bowie catalog minimums and have no upper limit.
const ageRanges = new Map([
  [11,[2,3]], [38,[4,5]], [9,[6]], [22,[6]], [14,[6]], [29,[6]],
  ['twisters',[7,9]], [30,[10,12]], [31,[13,15]],
])

function ageRestriction(row, slot) {
  if (row.age < slot.min || (slot.max != null && row.age > slot.max)) {
    return slot.max == null ? 'Ages ' + slot.min + '+' : 'Ages ' + slot.min + '–' + slot.max
  }
  return null
}

// Check every non-overridable condition first. A time may be both a conflict
// and outside the age band, in which case staff cannot select it.
export function blockedReason(row, slot, occupied, overrideAge = false) {
  if (slot.remaining <= 0) return 'Full'
  if (row.age == null) return 'Check birthdate'
  if (occupied.some(other => other.member === row.member && row.member != null && other !== row &&
      other.target?.day === slot.day && other.target.start < slot.end && slot.start < other.target.end)) {
    return 'Time conflict'
  }
  return overrideAge === true ? null : ageRestriction(row,slot)
}

// A recurring seat must be available on every date, including the busiest
// already-booked trial/drop-in date. Different dates do not stack.
export function availability(slots, recurring, visits, swaps = new Map()) {
  return slots.map(slot => {
    const code = key(slot)
    const weekly = recurring.filter(r => r.target && key(r.target) === code &&
      ['confirmed','pending_setup'].includes(r.status)).length
    const dates = new Map()
    for (const visit of visits) {
      if (visit.target && key(visit.target) === code) dates.set(visit.date,(dates.get(visit.date) ?? 0)+1)
    }
    for (const [change,delta] of swaps) {
      const [group,date] = change.split(':')
      if (Number(group) === slot.group) dates.set(date,(dates.get(date) ?? 0)+delta)
    }
    const reserved = Math.max(0,...dates.values())
    return { ...slot, code, remaining: Math.max(0,slot.capacity - weekly - reserved), reserved }
  })
}

export function reviewRows(roster, slots, occupied) {
  const waiting = [], placed = []
  for (const row of roster) {
    if (!row.reason && !row.manual) continue
    const blocked = {}
    const ageOverrideCodes = []
    for (const slot of slots) {
      const hardBlock = blockedReason(row,slot,occupied,true)
      const reason = hardBlock || ageRestriction(row,slot)
      if (reason) blocked[slot.code] = reason
      if (reason && !hardBlock) ageOverrideCodes.push(slot.code)
    }
    const result = { ...row, blocked, ageOverrideCodes }
    if (row.manual) placed.push(result)
    else waiting.push(result)
  }
  return { waiting, placed, schedule: slots }
}

export function applyChoices(roster, choices, slots, visits, pending = []) {
  const occupied = [...roster,...pending,...visits]
  for (const row of roster) {
    const choice = choices?.[row.id]
    if (!choice || !row.reason || choice.member !== row.member ||
        choice.groupId !== row.groupId || choice.slotId !== row.slotId) continue
    const slot = slots.find(s => s.code === choice.code)
    const blocked = slot ? blockedReason(row,slot,occupied,choice.overrideAge) : 'Time no longer offered'
    if (blocked) {
      row.reason = 'Saved January time needs review · ' + blocked
      continue
    }
    row.originalReason = row.reason
    row.reason = null
    row.manual = choice.code
    row.overrideAge = choice.overrideAge === true
    row.target = schedule.find(s => key(s) === choice.code)
    if (row.status === 'confirmed') slot.remaining--
  }
  return reviewRows(roster,slots,occupied)
}

async function upcomingVisits(db, facility, formIds, applied) {
  return (await db.query(`SELECT d.id::int,d.member_id::int AS member,d.form_id::int AS form,
      d.slot_group_id::int AS "groupId",d.class_date::text AS date, d.status,
      extract(year from age($2::date,m.date_of_birth))::int AS age,
      t.day_of_week AS day,to_char(t.start_time,'HH24:MI') AS start,to_char(t.end_time,'HH24:MI') AS "end"
    FROM drop_in_registration d LEFT JOIN member m ON m.id=d.member_id AND m.facility_id=$3
    LEFT JOIN scheduling_time_slot t ON t.form_id=d.form_id AND t.slot_group_id=d.slot_group_id AND t.is_active
    WHERE d.form_id=ANY($1::bigint[]) AND d.class_date>=CASE WHEN $4 THEN
      (now() AT TIME ZONE 'America/New_York')::date ELSE $2::date END
      AND d.status IN ('confirmed','account_required','payment_pending')
      AND (d.status='confirmed' OR d.expires_at IS NULL OR d.expires_at>now())`,[formIds,effectiveDate,facility,applied])).rows
}

export async function projectedJanuary(db, facility, choices) {
  const all = await readJanuaryRoster(db,facility,true)
  const roster = all.filter(row => row.status !== 'pending_setup')
  const pending = all.filter(row => row.status === 'pending_setup')
  const visits = await upcomingVisits(db,facility,forms,false)
  for (const visit of visits) visit.target = visit.day && matchJanuary(visit)
  const slots = availability(schedule.map(slot => {
    const [min,max] = ageRanges.get(slot.form)
    return { ...slot, min, max, fit: [30,31,'twisters'].includes(slot.form) }
  }),all,visits)
  const review = applyChoices(roster,choices,slots,visits,pending)
  return { review, roster, visits }
}

export async function activeJanuary(db,facility,state) {
  // Only offer the actual groups activated by the transition. The new
  // Twisters form ID is allocated at cutover, so read it from the live slots.
  const slots = (await db.query(`SELECT t.id::int AS slot,g.id::int AS "group",f.id::int AS form,
      t.day_of_week AS day,to_char(t.start_time,'HH24:MI') AS start,to_char(t.end_time,'HH24:MI') AS "end",
      least(g.max_participants,t.max_participants)::int AS capacity, p.display_name AS title,
      p.age_min AS min,p.age_max AS max, p.programs_id=9 AS fit
    FROM scheduling_time_slot t JOIN scheduling_slot_group g ON g.id=t.slot_group_id AND g.form_id=t.form_id
    JOIN scheduling_form f ON f.id=g.form_id JOIN program p ON p.id=f.program_id
    JOIN scheduling_offering o ON o.id=g.offering_id AND o.form_id=f.id AND o.is_selected
    WHERE t.id=ANY($1::bigint[]) AND p.facility_id=$2 AND p.is_active AND NOT p.archived
      AND f.is_active AND f.deleted_at IS NULL AND g.is_active AND t.is_active
      AND t.schedule_mode='day' AND t.day_of_week IS NOT NULL
      AND least(g.active_end,t.active_end,f.end_date,o.end_date) IS NULL
    ORDER BY f.id,t.day_of_week,t.start_time`,[state.history.slots.map(s=>s.slot),facility])).rows
  const byGroup = new Map(slots.map(s=>[s.group,s]))
  const open = state.assignments.filter(row=>row.hold)
  const current = (await db.query(`SELECT s.id::int,s.member_id::int AS member,m.family_id::int AS family,
      s.slot_group_id::int AS "groupId",s.form_id::int AS form,s.status,
      trim(m.first_name)||' '||trim(m.last_name) AS name,extract(year from age($3::date,m.date_of_birth))::int AS age
    FROM scheduling_signup s LEFT JOIN member m ON m.id=s.member_id AND m.facility_id=$2
    WHERE s.slot_group_id=ANY($1::bigint[]) AND s.orphaned_at IS NULL AND s.archived_at IS NULL
      AND (s.cancel_effective_date IS NULL OR s.cancel_effective_date>(now() AT TIME ZONE 'America/New_York')::date)
      AND (s.status IN ('confirmed','paused','waitlisted') OR (s.status='pending_setup' AND s.reserved_until>now()))`,
    [[...byGroup.keys(),...open.map(row=>row.hold)],facility,effectiveDate])).rows
  for (const row of current) row.target = byGroup.get(row.groupId)
  const waiting = open.flatMap(row => {
    const live = current.find(r=>r.id===row.id && r.member===row.member && r.form===row.form && r.groupId===row.hold)
    return live?.name && live.status !== 'pending_setup'
      ? [{ ...row, name:live.name, family:live.family, age:live.age, status:live.status }] : []
  })
  const visits = await upcomingVisits(db,facility,[...new Set(slots.map(s=>s.form))],true)
  for (const visit of visits) visit.target = byGroup.get(visit.groupId)
  const today = (await db.query("SELECT (now() AT TIME ZONE 'America/New_York')::date::text AS date")).rows[0].date
  const swaps = await classSwapCapacityDeltas(db,{facilityId:facility,groupIds:[...byGroup.keys()],startDate:today})
  return reviewRows(waiting,availability(slots,current,visits,swaps),[...current,...visits])
}
