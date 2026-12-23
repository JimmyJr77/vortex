// Bowie only. Keep the December identities for unchanged times. Never call the
// legacy orphan/delete handlers, which cancel both the signup and subscription.
export const effectiveDate = '2027-01-01'
const weekdays = [1, 2, 3, 4, 5]
const mwf = [1, 3, 5]
const tt = [2, 4]
const fitDays = [2, 3, 4, 5]
const times = (days, start, end) => days.map(day => ({ day, start, end }))
export const classes = [
  { form: 11, program: 26, title: 'Dirt Devils (Mommy & Me)', capacity: 4,
    times: [...times(weekdays,'15:00','16:00'), ...times([6],'09:00','10:00')] },
  { form: 38, program: 49, title: 'Little Twisters (Preschool)', capacity: 4,
    times: [...times(weekdays,'15:00','16:00'), ...times(weekdays,'16:00','17:00'), ...times(weekdays,'17:30','18:30'),
      ...times([6],'10:00','11:00'), ...times([6],'11:00','12:00')] },
  { form: 9, program: 3, title: 'Tornadoes (Beginners)', capacity: 8,
    times: [...times(mwf,'16:00','17:30'), ...times(tt,'17:30','19:00'), ...times([6],'09:00','10:30')] },
  { form: 22, program: 33, title: 'Cyclones (Intermediate)', capacity: 8,
    times: [...times(mwf,'17:30','19:00'), ...times(tt,'16:00','17:30'), ...times([6],'10:30','12:00')] },
  { form: 29, program: 40, title: 'Vortex Gymnastics Team', capacity: 10, times: times(mwf,'17:30','19:00') },
  { form: 14, program: 5, title: 'Vortex A4 Elite', capacity: 8, times: [] },
  { form: 'twisters', title: 'Twisters (7-9)', min: 7, max: 9 },
  { form: 30, program: 41, title: 'Tornadoes (10-12)', min: 10, max: 12 },
  { form: 31, program: 42, title: 'Cyclones (13-15)', min: 13, max: 15 },
].map(c => c.min ? { ...c, capacity: 12, times: times(fitDays,'19:00','20:30') } : c)

export const forms = classes.filter(c => c.program).map(c => c.form)
export const schedule = classes.flatMap(c => c.times.map(time => ({
  form: c.form, title: c.title, capacity: c.capacity, ...time,
})))
export const key = slot => [slot.form, slot.day, slot.start, slot.end].join('/')
const byTime = new Map(schedule.map(slot => [key(slot), slot]))

export function matchJanuary(row) {
  if (row.form === 11) return schedule.find(s => s.form === 11 && s.day === 6)
  if (row.form === 30 || row.form === 31) {
    const band = classes.find(c => c.min && row.age >= c.min && row.age <= c.max)
    return band && schedule.find(s => s.form === band.form && s.day === row.day)
  }
  return byTime.get(key(row))
}

export function placements(enrollments) {
  const used = new Set()
  const counts = new Map()
  // Give existing exact matches priority over incoming transfers.
  const ordered = enrollments.map(row => ({ ...row, target: matchJanuary(row) }))
    .sort((a,b) => Number(byTime.has(key(b))) - Number(byTime.has(key(a))) || a.id - b.id)
  return ordered.map(row => {
    const target = row.target
    let reason
    if (!target) {
      if (row.form === 14) reason = 'A4 Elite has no January times'
      else if (row.form === 30 || row.form === 31) reason = row.age == null ? 'Missing date of birth'
        : row.age < 7 || row.age > 15 ? 'Age ' + row.age + ' outside ages 7–15' : 'Day unavailable'
      else reason = 'No exact match for level, day and time'
    } else {
      const slot = key(target)
      const memberSlot = [row.member,slot].join('/')
      const count = counts.get(slot) ?? 0
      if (used.has(memberSlot)) reason = 'Another weekly enrollment already uses this time'
      else if (row.status === 'confirmed' && count >= target.capacity) reason = 'Class at capacity'
      else {
        used.add(memberSlot)
        if (row.status === 'confirmed') counts.set(slot, count + 1)
      }
    }
    return { ...row, target: reason ? null : target, reason: reason ?? null }
  })
}

export async function readJanuaryRoster(db, facilityId, includePending = false) {
  const result = await db.query(`SELECT s.id::int, s.member_id::int AS member, m.family_id::int AS family,
      trim(m.first_name)||' '||trim(m.last_name) AS name,
      EXTRACT(YEAR FROM age($2::date,m.date_of_birth))::int AS age,
      s.form_id::int AS form,s.slot_group_id::int AS "groupId",s.time_slot_id::int AS "slotId",
      p.display_name AS title, pr.display_name AS program, s.status,
      s.enrollment_start_date::text AS since, t.day_of_week AS day,
      to_char(t.start_time,'HH24:MI') AS start,to_char(t.end_time,'HH24:MI') AS "end"
    FROM scheduling_signup s LEFT JOIN member m ON m.id=s.member_id
    JOIN scheduling_form f ON f.id=s.form_id
    JOIN program p ON p.id=f.program_id JOIN programs pr ON pr.id=p.programs_id
    LEFT JOIN scheduling_time_slot t ON t.id=s.time_slot_id AND t.slot_group_id=s.slot_group_id AND t.form_id=s.form_id
    WHERE (m.facility_id=$1 OR (s.member_id IS NULL AND s.status='pending_setup')) AND p.facility_id=$1 AND pr.facility_id=$1 AND s.form_id=ANY($3::bigint[])
      AND s.archived_at IS NULL AND s.orphaned_at IS NULL AND (s.status IN ('confirmed','paused','waitlisted') OR ($4 AND s.status='pending_setup' AND s.reserved_until>now()))
      AND (s.cancel_effective_date IS NULL OR s.cancel_effective_date>$2::date)
    ORDER BY s.id`, [facilityId,effectiveDate,forms,includePending])
  const roster = placements(result.rows.filter(r=>r.status!=='pending_setup'))
  // Unfinished registrations may have no member record yet. They must
  // count toward capacity without ever becoming movable enrollments.
  const holds = result.rows.filter(r=>r.status==='pending_setup').flatMap(row => {
    const target = matchJanuary(row)
    if (!target && row.age==null && [30,31].includes(row.form)) {
      return schedule.filter(s=>s.day===row.day && [30,31,'twisters'].includes(s.form)).map(s=>({...row,target:s}))
    }
    return [{ ...row, target }]
  })
  return [...roster,...holds]
}
