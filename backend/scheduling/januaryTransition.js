import { classes, forms, schedule, effectiveDate, key } from './january2027.js'
import { activeJanuary, projectedJanuary } from './januaryAvailability.js'
import { id, inputError } from '../newAdmin/common.js'

// A one-time, explicitly armed transition. No deployment or database restore
// should enable this on its own. Only the Bowie database gets an armed row.
const facilityId = 1
async function planState(db, lock = false) {
  if (!(await db.query("SELECT to_regclass('public.bowie_january_2027') AS plan")).rows[0].plan) return null
  return (await db.query(`SELECT applied_at, worker_seen_at, assignments, history,
      (CURRENT_TIMESTAMP AT TIME ZONE 'America/New_York')::date >= effective_date AS due
    FROM public.bowie_january_2027 WHERE facility_id=$1 AND effective_date=$2::date
    ${lock ? 'FOR UPDATE' : ''}`, [facilityId,effectiveDate])).rows[0]
}

async function readPlan(db, state) {
  if (state.applied_at) {
    return { effectiveDate, applied:true, total:state.assignments.length, ...await activeJanuary(db,facilityId,state) }
  }
  const { roster, review } = await projectedJanuary(db,facilityId,state.history?.choices)
  return { effectiveDate, applied:false, total:roster.length, ...review }
}

export async function januaryReview(db, facility) {
  if (Number(facility) !== facilityId) return null
  const state = await planState(db)
  if (!state) return null
  const review = await readPlan(db,state)
  if (!state.applied_at) return review
  // Do not include contact details, payment data or the swap's athlete snapshot.
  // Use the actual attendance date, even when the original date is in the past.
  const slotIds = review.schedule.map(s => s.slot)
  const formIds = [...new Set([...forms, ...review.schedule.map(s => s.form)])]
  const visits = await db.query(`SELECT d.id::int, m.id::int AS member,
      coalesce(nullif(trim(concat_ws(' ',m.first_name,m.last_name)),''),
        nullif(trim(concat_ws(' ',d.first_name,d.last_name)),''),'Unnamed athlete') AS name,
      coalesce(sw.target_date,d.class_date)::text AS date,
      d.benefit_type='free_trial' AS trial, sw.id IS NOT NULL AS swapped,
      NOT coalesce(t.id=ANY($3::bigint[]),false) AS exception,
      p.display_name AS title, p.programs_id=9 AS fit,
      to_char(t.start_time,'HH24:MI') AS start, to_char(t.end_time,'HH24:MI') AS "end"
    FROM drop_in_registration d
    JOIN scheduling_form f ON f.id=d.form_id
    JOIN program original ON original.id=f.program_id AND original.facility_id=$1
    LEFT JOIN member m ON m.id=d.member_id AND m.facility_id=$1
    LEFT JOIN scheduling_class_swap sw ON sw.facility_id=$1 AND sw.source_type='drop_in'
      AND sw.source_id=d.id AND sw.source_date=d.class_date AND sw.source_form_id=d.form_id
      AND sw.source_slot_group_id=d.slot_group_id
    JOIN scheduling_form dest ON dest.id=coalesce(sw.target_form_id,d.form_id)
    JOIN program p ON p.id=dest.program_id AND p.facility_id=$1
    LEFT JOIN LATERAL (
      SELECT ts.id,ts.start_time,ts.end_time FROM scheduling_time_slot ts
      WHERE ts.slot_group_id=coalesce(sw.target_slot_group_id,d.slot_group_id)
        AND ts.form_id=dest.id AND ts.is_active
        AND (sw.id IS NULL OR ts.id=sw.target_time_slot_id)
        AND (ts.specific_date=coalesce(sw.target_date,d.class_date)
          OR (ts.schedule_mode='day' AND ts.day_of_week=extract(dow FROM coalesce(sw.target_date,d.class_date))))
      ORDER BY ts.start_time,ts.id LIMIT 1
    ) t ON true
    WHERE d.status='confirmed' AND d.form_id=ANY($2::bigint[])
      AND coalesce(sw.target_date,d.class_date)>=(now() AT TIME ZONE 'America/New_York')::date
    ORDER BY coalesce(sw.target_date,d.class_date),t.start_time,d.id`,[facilityId,formIds,slotIds])
  return { ...review, appliedAt:state.applied_at, oneTime:visits.rows }
}

async function lockSchedule(db) {
  await db.query(`LOCK TABLE scheduling_signup,drop_in_registration,scheduling_class_swap,
    scheduling_slot_group,scheduling_time_slot,scheduling_form,scheduling_offering,program IN SHARE ROW EXCLUSIVE MODE`)
}

export async function moveJanuary(pool, access, signupId, body = {}) {
  if (Number(access.facilityId) !== facilityId) throw inputError('January schedule not found.',404)
  const enrollment = id(signupId,'enrollment')
  const actor = id(access.userId,'staff user')
  if (typeof body?.code !== 'string' || !body.code) throw inputError('Choose a January class.')
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    await db.query("SET LOCAL lock_timeout='2s'")
    await db.query("SET LOCAL statement_timeout='10s'")
    const state = await planState(db,true)
    if (!state || body.applied !== Boolean(state.applied_at) || (state.due && !state.applied_at)) {
      throw inputError('The January schedule is changing. Refresh and try again.',409)
    }
    // Serialize with cutover and with standard enrollment/booking writes.
    await lockSchedule(db)
    const review = await readPlan(db,state)
    const row = [...review.waiting,...review.placed].find(r=>r.id===enrollment)
    if (!row || row.member!==body.member || row.groupId!==body.groupId || row.slotId!==body.slotId ||
        (row.manual ?? null)!==(body.previous ?? null)) {
      throw inputError('This enrollment has changed. Review the refreshed schedule.',409)
    }
    const target = review.schedule.find(s=>s.code===body.code)
    const overrideAge = body.overrideAge === true && row.ageOverrideCodes.includes(body.code)
    if (!target || (row.blocked[body.code] && !overrideAge) || row.manual===body.code) {
      throw inputError('Choose another class. ' + (row.blocked[body.code] || 'This time is unavailable.'),409)
    }
    const choice = { member:row.member, groupId:row.groupId, slotId:row.slotId,
      code:target.code, overrideAge, actor, savedAt:new Date().toISOString() }
    if (review.applied) {
      const changed = await db.query(`UPDATE scheduling_signup SET form_id=$1,slot_group_id=$2,time_slot_id=$3
        WHERE id=$4 AND member_id=$5 AND slot_group_id=$6 AND form_id=$7 AND status=$8
          AND archived_at IS NULL AND orphaned_at IS NULL RETURNING id`,
        [target.form,target.group,target.slot,row.id,row.member,row.hold,row.form,row.status])
      if (changed.rows.length!==1) throw inputError('This enrollment has changed. Refresh the schedule.',409)
    }
    // Store the destination separately from the original enrollment snapshot.
    const history = state.history ?? {}
    history.choices = { ...history.choices, [enrollment]:choice }
    await db.query('UPDATE public.bowie_january_2027 SET history=$1::jsonb WHERE facility_id=$2',
      [JSON.stringify(history),facilityId])
    await db.query('COMMIT')
    return { enrollment, code:target.code, applied:review.applied }
  } catch (error) {
    await db.query('ROLLBACK')
    if (['55P03','40P01'].includes(error.code)) throw inputError('Another booking is in progress. Try again.',409)
    throw error
  } finally { db.release() }
}

async function createTwisters(db) {
  const title = classes.find(c=>c.form==='twisters').title
  const program = (await db.query(`INSERT INTO program(facility_id,category,name,display_name,skill_level,age_min,age_max,
    description,skill_requirements,is_active,archived,programs_id,level_id,category_id,scheduling_category_id,
    abridged_name,enrollment_sort_order,is_trial_assessment,exclude_from_drop_ins)
    SELECT facility_id,category,'FIT_FLIP_TWISTERS_7_9',$1,skill_level,7,9,description,skill_requirements,true,false,
      programs_id,level_id,category_id,scheduling_category_id,$1,0,false,exclude_from_drop_ins
    FROM program WHERE id=41 AND facility_id=$2 AND programs_id=9 RETURNING id`,[title,facilityId])).rows[0]
  const form = (await db.query(`INSERT INTO scheduling_form(title,description,start_date,signup_fields,is_active,mandate_waiver,
      max_slots_per_user,slot_cost_monthly_cents,free_slots_per_user,programs_id,program_id,pricing_overrides_program,
      enroll_sites,max_free_slots_total,cost_amount_cents,cost_unit,max_discount_redemptions,class_program_pricing,class_monthly_price_cents)
    SELECT $1,description,$2,signup_fields,true,mandate_waiver,max_slots_per_user,slot_cost_monthly_cents,free_slots_per_user,
      programs_id,$3,pricing_overrides_program,enroll_sites,max_free_slots_total,cost_amount_cents,cost_unit,
      max_discount_redemptions,class_program_pricing,class_monthly_price_cents FROM scheduling_form WHERE id=30
    RETURNING id::int`,[title,effectiveDate,program.id])).rows[0].id
  const offering = (await db.query(`INSERT INTO scheduling_offering(form_id,start_date,is_selected)
    VALUES ($1,$2,true) RETURNING id::int`,[form,effectiveDate])).rows[0].id
  return {form,offering}
}

async function makeGroup(db,form,offering,slot) {
  // An inactive group with no occurrences keeps the original signup visible
  // to billing/admin joins, without offering a time or consuming a seat.
  const group = (await db.query(`INSERT INTO scheduling_slot_group
    (form_id,offering_id,schedule_mode,max_participants,active_start,dates_tbd,is_active,inherits_offering_dates)
    VALUES ($1,$2,'day',$3,$4,$5,$6,false) RETURNING id::int`,
    [form,offering,slot?.capacity ?? 1, effectiveDate,!slot,Boolean(slot)])).rows[0].id
  if (!slot) return { form,group,slot:null }
  const fit = slot.form==='twisters' || [30,31].includes(form)
  const drop = fit ? [3,5].includes(slot.day) : form===38 || (form===11 && slot.day===2)
  const trial = fit ? drop : [9,11,38].includes(form)
  const time = (await db.query(`INSERT INTO scheduling_time_slot
    (form_id,slot_group_id,schedule_mode,day_of_week,start_time,end_time,max_participants,active_start,dates_tbd,is_active,
     exclude_from_drop_ins,allow_free_trials)
    VALUES ($1,$2,'day',$3,$4,$5,$6,$7,false,true,$8,$9) RETURNING id::int`,
    [form,group,slot.day,slot.start,slot.end,slot.capacity,effectiveDate,!drop,trial])).rows[0].id
  return {form,group,slot:time}
}

async function applySchedule(db, choices) {
  await lockSchedule(db)
  const catalog = (await db.query(`SELECT f.id::int AS form,p.id::int AS program,o.id::int AS offering,p.display_name AS title,
      p.age_min,p.age_max,p.abridged_name,p.enrollment_sort_order,f.title AS "formTitle"
    FROM scheduling_form f JOIN program p ON p.id=f.program_id JOIN programs pr ON pr.id=p.programs_id
    JOIN facility fac ON fac.id=p.facility_id JOIN scheduling_offering o ON o.form_id=f.id AND o.is_selected
    WHERE f.id=ANY($1::bigint[]) AND p.facility_id=$2 AND pr.facility_id=$2 AND fac.timezone='America/New_York'
      AND fac.name='Vortex Athletics' AND f.deleted_at IS NULL AND f.is_active AND p.is_active
      AND o.end_date IS NULL AND f.end_date IS NULL`,[forms,facilityId])).rows
  if (catalog.length!==forms.length || classes.some(c=>c.program && !catalog.some(f=>f.form===c.form && f.program===c.program)))
    throw new Error('Bowie class identities or offerings changed')
  const old = (await db.query(`SELECT g.form_id::int AS form,g.id::int AS "group",t.id::int AS slot,t.day_of_week AS day,
      to_char(t.start_time,'HH24:MI') AS start,to_char(t.end_time,'HH24:MI') AS "end",g.max_participants AS capacity
    FROM scheduling_slot_group g LEFT JOIN scheduling_time_slot t ON t.slot_group_id=g.id AND t.is_active AND t.form_id=g.form_id
    WHERE g.is_active AND g.form_id=ANY($1::bigint[]) ORDER BY g.id`,[forms])).rows
  if (old.length!==40 || new Set(old.map(r=>r.group)).size!==old.length || old.some(r=>!r.slot || !r.day))
    throw new Error('Bowie recurring schedule changed since review')
  const { roster, visits } = await projectedJanuary(db,facilityId,choices)
  const active = (await db.query(`SELECT id::int,status FROM scheduling_signup WHERE form_id=ANY($1::bigint[])
    AND archived_at IS NULL AND orphaned_at IS NULL AND (cancel_effective_date IS NULL OR cancel_effective_date>$2)
    AND (status IN ('confirmed','paused','waitlisted') OR (status='pending_setup' AND reserved_until>now()))`,[forms,effectiveDate])).rows
  if (!roster.length || active.length!==roster.length || roster.some(r=>!old.some(s=>s.group===r.groupId && s.slot===r.slotId)))
    throw new Error('Check pending reservations or unexpected enrollment links')
  const swaps = await db.query(`SELECT id FROM scheduling_class_swap WHERE
    (source_form_id=ANY($1::bigint[]) AND source_date>=$2) OR (target_form_id=ANY($1::bigint[]) AND target_date>=$2) LIMIT 1`,[forms,effectiveDate])
  if (swaps.rows.length) throw new Error('Review future class swaps')
  const targets=new Map()
  for(const visit of visits){
    const source=old.find(s=>s.group===visit.groupId && s.form===visit.form)
    const target=source && visit.target
    if(!target || target.day!==source.day || visit.status!=='confirmed')
      throw new Error('Review future one-time bookings')
    const visitKey=key(target)+'/'+visit.date
    const occupied=targets.get(visitKey) ?? roster.filter(r=>r.target && key(r.target)===key(target) && r.status==='confirmed').length
    if(occupied>=target.capacity) throw new Error('Check one-time booking capacity')
    targets.set(visitKey,occupied+1)
    visit.target=target
  }
  const twisters=await createTwisters(db)
  for (const c of classes.filter(c=>[30,31,38].includes(c.form))) {
    await db.query(`UPDATE program SET display_name=$1,abridged_name=$1,age_min=COALESCE($2,age_min),
      age_max=COALESCE($3,age_max),enrollment_sort_order=COALESCE($4,enrollment_sort_order),updated_at=now()
      WHERE id=$5 AND facility_id=$6`,[c.title,c.min,c.max,c.form===31?2:null,c.program,facilityId])
    await db.query('UPDATE scheduling_form SET title=$1,updated_at=now() WHERE id=$2',[c.title,c.form])
  }
  const offering=form=>catalog.find(c=>c.form===form).offering
  const assignments = new Map()
  const retained = new Set()
  for(const target of schedule){
    const existing=old.find(s=>key(s)===key(target))
    if(existing) {
      if (existing.capacity!==target.capacity) throw new Error('Check changed capacity')
      retained.add(existing.group)
      assignments.set(key(target),existing)
    } else {
      const ids=target.form==='twisters'?twisters:{form:target.form,offering:offering(target.form)}
      assignments.set(key(target),await makeGroup(db,ids.form,ids.offering,target))
    }
  }
  for (const row of roster) {
    const destination = row.target ? assignments.get(key(row.target)) : await makeGroup(db,row.form,offering(row.form),null)
    if(!row.target) row.hold=destination.group
    if (destination.group===row.groupId) continue
    const changed=await db.query(`UPDATE scheduling_signup SET form_id=$1,slot_group_id=$2,time_slot_id=$3
      WHERE id=$4 AND member_id=$5 AND slot_group_id=$6 AND status=$7 RETURNING id`,
      [destination.form,destination.group,destination.slot,row.id,row.member,row.groupId,row.status])
    if (changed.rows.length!==1) throw new Error('Enrollment changed while scheduling')
  }
  for (const visit of visits) {
    const destination=assignments.get(key(visit.target))
    if (destination.group!==visit.groupId) await db.query('UPDATE drop_in_registration SET form_id=$1,slot_group_id=$2 WHERE id=$3',
      [destination.form,destination.group,visit.id])
  }
  const retire=old.filter(r=>!retained.has(r.group)).map(r=>r.group)
  await db.query('UPDATE scheduling_time_slot SET is_active=false,updated_at=now() WHERE slot_group_id=ANY($1::bigint[]) AND is_active',[retire])
  await db.query('UPDATE scheduling_slot_group SET is_active=false,updated_at=now() WHERE id=ANY($1::bigint[])',[retire])
  const saved=roster.map(({name,family,...row})=>row)
  await db.query(`UPDATE public.bowie_january_2027 SET applied_at=now(),assignments=$1::jsonb,history=$2::jsonb
    WHERE facility_id=$3 AND applied_at IS NULL`,[JSON.stringify(saved),JSON.stringify({choices,catalog,old,visits,slots:[...assignments.values()]}),facilityId])
}

export async function checkJanuaryTransition(pool) {
  const db=await pool.connect()
  try {
    await db.query('BEGIN')
    await db.query("SET LOCAL lock_timeout='2s'")
    await db.query("SET LOCAL statement_timeout='10s'")
    const state=await planState(db,true)
    if (!state) { await db.query('COMMIT'); return true }
    if (state && !state.applied_at) {
      if (state.due) await applySchedule(db,state.history?.choices)
      else if (!state.worker_seen_at) await db.query(
        'UPDATE public.bowie_january_2027 SET worker_seen_at=now() WHERE facility_id=$1', [facilityId])
    }
    await db.query('COMMIT')
    return Boolean(state?.applied_at || state?.due)
  } catch(error) {
    await db.query('ROLLBACK')
    throw error
  } finally { db.release() }
}

// Only the deployed HTTP server calls this. RENDER_GIT_COMMIT is also the
// release marker exposed by /api/health. The service display name can change.
export function startJanuaryTransition(pool, { environment = process.env, scheduleNext = setTimeout } = {}) {
  if (!/^[0-9a-f]{12,40}$/i.test(environment.RENDER_GIT_COMMIT ?? '')) return
  const tick = async () => {
    let delay
    try {
      if (await checkJanuaryTransition(pool)) return
      const remaining = Date.parse('2027-01-01T05:00:00Z') - Date.now()
      delay = remaining > 0 ? Math.min(remaining, 3600000) : 60000
    } catch (err) {
      // Other startup jobs briefly compete for the same small connection pool.
      console.error('[january-schedule] retrying:', err.message)
      delay = 60000
    }
    scheduleNext(tick, delay).unref()
  }
  return tick()
}
