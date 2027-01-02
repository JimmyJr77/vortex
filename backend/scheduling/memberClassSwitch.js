import { canEditHouseholdMember, loadHouseholdAccess } from '../members/householdAccess.js'
import { resolveCanonicalActiveMemberFamilyId } from '../billing/householdMembership.js'
import { recordBillingActivity } from '../billing/billingActivity.js'
import { id, inputError } from '../newAdmin/common.js'
import { availability, blockedReason } from './januaryAvailability.js'
import { classSwapCapacityDeltas } from './classSwapsRoster.js'

const stale = () => inputError('This enrollment or class time has changed. Refresh and choose again.', 409)

// Resolve management rights from the signed-in account, never from a client-supplied family.
async function memberScope(db, viewer) {
  const memberId = id(viewer.memberId, 'member')
  const facilityId = id(viewer.facilityId, 'facility')
  const familyId = await resolveCanonicalActiveMemberFamilyId(db, { memberId, facilityId })
  if (!familyId) return { facilityId, memberIds: [memberId] }
  const access = await loadHouseholdAccess(db, { familyId, facilityId, viewerMemberId: memberId })
  const members = await db.query(`SELECT member_id FROM family_member WHERE family_id=$1 AND is_active`, [familyId])
  return { facilityId, memberIds: members.rows.map(r => Number(r.member_id)).filter(m => canEditHouseholdMember(access, m)) }
}

async function loadSource(db, scope, signupId) {
  const result = await db.query(`SELECT s.id::int, s.member_id::int AS member, s.form_id::int AS form,
      g.id::int AS "group", s.time_slot_id::int AS slot, g.offering_id AS offering,
      p.display_name AS title, p.age_min AS min, p.age_max AS max, today.dt::text AS today,
      extract(year FROM age(today.dt,m.date_of_birth))::int AS age,
      least(g.active_end,t.active_end,f.end_date,o.end_date)::text AS ends,
      t.day_of_week AS day, to_char(t.start_time,'HH24:MI') AS start, to_char(t.end_time,'HH24:MI') AS "end",
      (SELECT b.family_billing_account_id FROM billing_subscription b WHERE b.source_type='scheduling_signup'
        AND b.source_id=s.id::text AND b.status='active' ORDER BY b.id DESC LIMIT 1) AS account,
      EXISTS (SELECT 1 FROM scheduling_class_swap sw WHERE sw.source_type='scheduling' AND sw.source_id=s.id
        AND sw.source_slot_group_id=g.id AND greatest(sw.source_date,sw.target_date)>=today.dt) AS swapped
    FROM scheduling_signup s
    JOIN member m ON m.id=s.member_id AND m.facility_id=$2 AND m.is_active
    JOIN facility loc ON loc.id=m.facility_id
    CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE coalesce(nullif(loc.timezone,''),'America/New_York'))::date AS dt) today
    JOIN scheduling_form f ON f.id=s.form_id AND f.deleted_at IS NULL AND f.is_active
    JOIN program p ON p.id=f.program_id AND p.facility_id=$2 AND p.is_active AND NOT p.archived AND p.is_trial_assessment IS NOT TRUE
    JOIN scheduling_slot_group g ON g.id=s.slot_group_id AND g.form_id=f.id AND g.schedule_mode='day'
    LEFT JOIN scheduling_offering o ON o.id=g.offering_id AND o.form_id=f.id
    LEFT JOIN scheduling_time_slot t ON t.slot_group_id=g.id AND t.form_id=f.id AND t.is_active
      AND (s.time_slot_id IS NULL OR s.time_slot_id=t.id)
    WHERE s.id=$1 AND s.member_id=ANY($3::bigint[]) AND s.status='confirmed'
      AND s.orphaned_at IS NULL AND s.archived_at IS NULL AND s.cancel_effective_date IS NULL
      AND s.pause_effective_date IS NULL AND s.completed_at IS NULL
      AND (g.offering_id IS NULL OR o.is_selected)
      AND NOT EXISTS (SELECT 1 FROM scheduling_time_slot sibling WHERE sibling.slot_group_id=g.id
        AND sibling.is_active AND sibling.id<>t.id)
      AND (least(g.active_end,t.active_end,f.end_date,o.end_date) IS NULL
        OR least(g.active_end,t.active_end,f.end_date,o.end_date)>=today.dt)
      AND ((g.is_active AND t.schedule_mode='day' AND t.day_of_week IS NOT NULL)
        OR (s.time_slot_id IS NULL AND g.dates_tbd AND t.id IS NULL))
      AND coalesce(s.pricing_breakdown->>'billingType',s.pricing_breakdown->>'billing_type',
        s.pricing_breakdown->'line'->>'billingType','recurring')='recurring'
      AND NOT EXISTS (SELECT 1 FROM billing_charge c WHERE c.source_type='scheduling_signup'
        AND c.source_id=s.id::text AND c.billing_interval='one_time')
      AND NOT EXISTS (SELECT 1 FROM enrollment_cancellation_request c WHERE c.signup_id=s.id AND c.status='pending')
      AND NOT EXISTS (SELECT 1 FROM enrollment_action a WHERE a.signup_id=s.id AND a.status='pending')`,
    [signupId, scope.facilityId, scope.memberIds])
  if (result.rows.length !== 1) throw inputError('This enrollment is unavailable for a switch.', 404)
  return result.rows[0]
}

async function weeklySlots(db, source) {
  // Same form and offering preserve class, level, tuition and duration of enrollment.
  return (await db.query(`SELECT g.id::int AS "group", t.id::int AS slot, t.day_of_week AS day,
      to_char(t.start_time,'HH24:MI') AS start,to_char(t.end_time,'HH24:MI') AS "end",
      least(g.max_participants,t.max_participants)::int AS capacity
    FROM scheduling_slot_group g JOIN scheduling_time_slot t ON t.slot_group_id=g.id AND t.form_id=g.form_id
    JOIN scheduling_form f ON f.id=g.form_id
    LEFT JOIN scheduling_offering o ON o.id=g.offering_id
    WHERE g.form_id=$1 AND g.offering_id IS NOT DISTINCT FROM $2::bigint AND g.id<>$3
      AND g.is_active AND t.is_active AND NOT g.dates_tbd AND NOT t.dates_tbd
      AND g.schedule_mode='day' AND t.schedule_mode='day' AND t.day_of_week BETWEEN 0 AND 6
      AND t.start_time<t.end_time AND coalesce(t.week_letter,'A')='A'
      AND NOT EXISTS (SELECT 1 FROM scheduling_time_slot other WHERE other.slot_group_id=g.id AND other.is_active AND other.id<>t.id)
      AND coalesce(greatest(g.active_start,t.active_start,f.start_date,o.start_date),$4::date)<=$4::date
      AND least(g.active_end,t.active_end,f.end_date,o.end_date) IS NOT DISTINCT FROM $5::date
    ORDER BY t.day_of_week,t.start_time,g.id`, [source.form,source.offering,source.group,source.today,source.ends])).rows
}

async function conflicts(db, source) {
  const result = await db.query(`WITH bookings AS (
      SELECT s.slot_group_id AS gid,s.time_slot_id AS tid FROM scheduling_signup s
      WHERE s.member_id=$1 AND s.id<>$2 AND s.archived_at IS NULL AND s.orphaned_at IS NULL
        AND (s.status='confirmed' OR (s.status='pending_setup' AND s.reserved_until>now())
          OR EXISTS(SELECT 1 FROM enrollment_action a WHERE a.signup_id=s.id AND a.status='pending' AND a.requested_status='confirmed'))
        AND (s.cancel_effective_date IS NULL OR s.cancel_effective_date>$3::date)
      UNION ALL SELECT d.slot_group_id,NULL FROM drop_in_registration d
      WHERE d.member_id=$1 AND d.class_date>=$3::date AND (d.status='confirmed'
        OR (d.status IN ('account_required','payment_pending') AND (d.expires_at IS NULL OR d.expires_at>now())))
      UNION ALL SELECT sw.target_slot_group_id,sw.target_time_slot_id FROM scheduling_class_swap sw
      LEFT JOIN scheduling_signup s ON sw.source_type='scheduling' AND s.id=sw.source_id
      LEFT JOIN drop_in_registration d ON sw.source_type='drop_in' AND d.id=sw.source_id
      WHERE coalesce(s.member_id,d.member_id)=$1 AND sw.target_date>=$3::date
    )
    SELECT coalesce(t.day_of_week,extract(dow FROM t.specific_date)::int) AS day,
      to_char(t.start_time,'HH24:MI') AS start,to_char(t.end_time,'HH24:MI') AS "end"
    FROM bookings b JOIN scheduling_slot_group g ON g.id=b.gid AND g.is_active
    JOIN scheduling_time_slot t ON t.slot_group_id=b.gid AND t.is_active AND (b.tid IS NULL OR b.tid=t.id)
    WHERE coalesce(least(t.specific_date,t.active_end,g.active_end),$3::date)>=$3::date`,
  [source.member,source.id,source.today])
  return result.rows.map(target => ({ member:source.member,target }))
}

export function validChoices(source, seats, occupied) {
  const choices = new Map()
  for (const seat of seats) {
    const { group,slot,day,start,end,remaining } = seat
    if (day===source.day && start===source.start && end===source.end) continue
    if (blockedReason(source,{ ...seat,min:source.min,max:source.max },occupied)) continue
    // Parallel sections represent one family-facing choice. Fill the first open section.
    const key = [day,start,end].join('/')
    if (!choices.has(key)) choices.set(key,{ group,slot,day,start,end,remaining })
  }
  return [...choices.values()]
}

async function options(db, source, facilityId) {
  if (source.swapped) return { choices:[], message:'A one-time class swap is scheduled. Contact the front desk to change your weekly time.' }
  if (source.age == null || source.age < source.min || (source.max != null && source.age > source.max)) {
    return { choices:[], message:'Please contact the front desk to review the age requirements for this class.' }
  }
  const slots = (await weeklySlots(db, source)).map(s=>({ ...s, form:source.form, section:1 }))
  const groups = slots.map(s=>s.group)
  const byGroup = new Map(slots.map(s=>[s.group,s]))
  const weekly = (await db.query(`SELECT slot_group_id::int AS gid,'confirmed' AS status FROM scheduling_signup s
    WHERE slot_group_id=ANY($1::bigint[]) AND archived_at IS NULL AND orphaned_at IS NULL
      AND (cancel_effective_date IS NULL OR cancel_effective_date>$2::date)
      AND (status='confirmed' OR (status='pending_setup' AND reserved_until>now())
        OR EXISTS(SELECT 1 FROM enrollment_action a WHERE a.signup_id=s.id AND a.status='pending' AND a.requested_status='confirmed'))`,
  [groups,source.today])).rows
  const visits = (await db.query(`SELECT slot_group_id::int AS gid,class_date::text AS date FROM drop_in_registration
    WHERE slot_group_id=ANY($1::bigint[]) AND class_date>=$2::date
      AND (status='confirmed' OR (status IN ('account_required','payment_pending') AND (expires_at IS NULL OR expires_at>now())))`,
  [groups,source.today])).rows
  for (const row of [...weekly,...visits]) row.target=byGroup.get(row.gid)
  const swaps = await classSwapCapacityDeltas(db,{facilityId,groupIds:groups,startDate:source.today})
  const choices = validChoices(source,availability(slots,weekly,visits,swaps),await conflicts(db,source))
  return { choices }
}

function current(source) {
  const { member,form,group,slot,day,start,end } = source
  return { member,form,group,slot,day,start,end }
}

export async function switchWeeklyTime(pool, viewer, signupId, request) {
  const signup = id(signupId, 'enrollment')
  const write = request !== undefined
  if (write && (!request?.from || !request?.to)) throw inputError('Select a replacement time.')
  const db = await pool.connect()
  try {
    await db.query(write ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    await db.query("SET LOCAL lock_timeout='2s'")
    await db.query("SET LOCAL statement_timeout='8s'")
    const scope = await memberScope(db,viewer)
    if (!scope.memberIds.length) throw inputError('Enrollment unavailable.',403)
    if (write) {
      // Serialize this athlete's changes. Bookings and swaps lock the same groups, in ID order.
      const locked = (await db.query(`SELECT s.form_id,s.slot_group_id FROM scheduling_signup s
        JOIN member m ON m.id=s.member_id AND m.facility_id=$3
        WHERE s.id=$1 AND s.member_id=ANY($2::bigint[]) FOR UPDATE OF s,m`,
      [signup,scope.memberIds,scope.facilityId])).rows[0]
      if (!locked) throw inputError('This enrollment is unavailable for a switch.',404)
      const groups = [locked.slot_group_id, id(request.to.group,'class time')]
      await db.query(`SELECT id FROM scheduling_slot_group WHERE form_id=$1 AND id=ANY($2::bigint[])
        ORDER BY id FOR UPDATE`, [locked.form_id,groups])
      await db.query(`SELECT id FROM scheduling_time_slot WHERE form_id=$1 AND slot_group_id=ANY($2::bigint[])
        ORDER BY id FOR SHARE`, [locked.form_id,groups])
    }
    const source = await loadSource(db,scope,signup)
    const from = current(source)
    const available = await options(db,source,scope.facilityId)
    if (!write) {
      await db.query('COMMIT')
      return { from, ...available }
    }
    const to = available.choices.find(c=>['group','slot','day','start','end'].every(k=>c[k]===request.to[k]))
    if (!to || Object.keys(from).some(k=>from[k]!==request.from[k])) throw stale()
    const changed = await db.query(`UPDATE scheduling_signup SET slot_group_id=$1,time_slot_id=$2
      WHERE id=$3 AND member_id=$4 AND form_id=$5 AND slot_group_id=$6
        AND time_slot_id IS NOT DISTINCT FROM $7::bigint AND status='confirmed' RETURNING id`,
    [to.group,to.slot,signup,source.member,source.form,source.group,source.slot])
    if (changed.rowCount !== 1) throw stale()
    await recordBillingActivity(db,{accountId:source.account,memberId:source.member,signupId:signup,
      actorType:'member',actorUserId:viewer.userId,eventType:'enrollment_time_changed',
      summary:'Member changed the weekly time for '+source.title+'.',beforeValue:from,afterValue:to})
    await db.query('COMMIT')
    return { signupId:signup, to }
  } catch (err) {
    await db.query('ROLLBACK')
    if (['55P03','40P01','23505','P0001'].includes(err.code)) throw stale()
    throw err
  } finally { db.release() }
}

export function registerMemberClassSwitch(app,pool,authenticateMember) {
  const path = '/api/members/enrollments/:signupId/switch'
  const handle = async (req,res) => {
    res.set('Cache-Control','private, no-store')
    try {
      const data = await switchWeeklyTime(pool,req.canonicalAccess,req.params.signupId,req.method==='POST' ? req.body ?? {} : undefined)
      res.json({success:true,data})
    } catch (err) {
      if (!err.statusCode) console.error('Member class switch failed:',err.code)
      res.status(err.statusCode || 500).json({success:false,message:err.statusCode ? err.message : 'Unable to check this enrollment. Please try again.'})
    }
  }
  app.get(path,authenticateMember,handle)
  app.post(path,authenticateMember,handle)
}
