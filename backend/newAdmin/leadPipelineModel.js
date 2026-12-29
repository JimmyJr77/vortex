import { salesOutcome } from './leadSalesStages.js'
import { createHash } from 'node:crypto'
import { familyCoverage, dateInZone, first, last, shift, distance } from './leadCoverage.js'
import { groupLeadHouseholds } from './leadHouseholds.js'

export const stages=['New','Contact attempted','Connected','Qualified','Trial offered','Enrollment pending','Signup assistance']
export const reasons=['Price','Schedule conflict','Location or distance','Class unavailable','No suitable program',
  'Chose another facility','Child uninterested','Family circumstances','Medical or injury','Signup difficulty',
  'Unable to reach','No longer interested','Other']
const unique = values=>[...new Set(values.filter(Boolean))]
const emailKey = email=>String(email || '').trim().toLowerCase()
const contactName = row=>[row?.first_name ?? row?.firstName,row?.last_name ?? row?.lastName].filter(Boolean).join(' ').trim()
const ageOn = (dob,on) => !dob || !on?null:Number(on.slice(0,4))-Number(dob.slice(0,4))-Number(on.slice(5)<dob.slice(5))
const inTimeOrder = (a,b) => Date.parse(a.created_at)-Date.parse(b.created_at) || a.id-b.id
const eventTime = item=>item?.created_at ? Date.parse(item.created_at):0
const mean = values=>values.length?Math.round(10*values.reduce((a,b)=>a+b,0)/values.length)/10:null

function followUp({today,segment,stage,trial,review,needsReply,closed,lostReason,lastContactOn,lastActiveOn,
  entryOn,inboundOn,attempts,action,day,returnInterest,noShow}) {
  const task=(nextAction,dueOn,scheduledFollowUp=false)=>({nextAction,dueOn,scheduledFollowUp})
  if(segment==='archived') return task(null,null)
  const recent=last([inboundOn,entryOn,lastContactOn,lastActiveOn,trial?.day<=today?trial.day:null])
  const freshAction=action && day(action.created_at)>=recent
  const scheduled=!closed && !lostReason && freshAction && action.action==='schedule'
  if(needsReply) return task('Reply to the family',inboundOn || today,Boolean(scheduled))
  if(closed || lostReason)return task(null,null)
  if(scheduled)return task(action.next_action,action.due_on,true)
  if(freshAction && action.action==='complete') {
    const completed=day(action.created_at)
    if(segment==='former' && !returnInterest) {
      const next=[30,90,180].map(n=>shift(lastActiveOn,n)).find(d=>d>completed)
      return next?task('Review return interest',next):task(null,null)
    }
    return task('Review next step',shift(completed,7))
  }
  if(review)return task('Review identity or enrollment history',entryOn || today)
  if(segment==='former' && !returnInterest) return task('Review return interest',shift(lastActiveOn,30) || today)
  if(trial?.status==='confirmed' && !noShow) {
    if(trial.day<today)return task('Record trial attendance or no-show',trial.day)
    return task(trial.day===today?'Confirm trial attendance':'Confirm upcoming trial',shift(trial.day,-1))
  }
  if(noShow || trial?.status==='cancelled')return task('Offer another trial date',last([trial?.day,entryOn]) || today)
  if(trial?.status==='attended' && (!lastContactOn || lastContactOn<trial.day))return task('Follow up after trial',shift(trial.day,1))
  if(stage==='Enrollment pending' || stage==='Signup assistance')return task('Help finish signup',shift(last([entryOn,lastContactOn]),1) || today)
  if(!lastContactOn || lastContactOn<entryOn) return task('Respond to inquiry',entryOn || today)
  if(attempts>=3)return task('Review contact attempts',shift(lastContactOn,14))
  return task('Follow up with family',shift(lastContactOn,attempts>1?4:2))
}

export function buildLeadPipeline(data) {
  const {today}=data, day=dateInZone(data.timezone)
  const clock = new Intl.DateTimeFormat('en-GB',{timeZone:data.timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
  const {groups,sourceKeys}=groupLeadHouseholds(data)
  const changes=new Map(), owners=new Map(data.owners.map(u=>[u.id,u.name]))
  for(const e of data.transitions){
    if(!changes.has(e.signup_id))changes.set(e.signup_id,[])
    changes.get(e.signup_id).push(e)
  }
  const preferences=new Map()
  for (const lead of data.leads) if(lead.newsletter_consent_at)preferences.set(emailKey(lead.newsletter_consent_email),'opted_in')
  for (const p of [...data.preferences,...data.suppressed])preferences.set(emailKey(p.email),p.status)
  const entries=[]
  for (const group of groups.values()) {
    const {key,family,members,leads,bookings,actions,mail,sends,invites,requests,enrollments}=group
    actions.sort((a,b)=>a.id-b.id)
    mail.sort((a,b)=>Date.parse(a.occurred_at)-Date.parse(b.occurred_at) || a.id-b.id)
    bookings.sort((a,b)=>a.id-b.id)
    const coverage=familyCoverage(enrollments,changes,today,day)
    const lead=leads[0], live=leads.filter(r=>!r.archived && !r.merged_into_registration_id)
    const sales=live.map(r=>r.kin_sale).filter(Boolean)
    const kin=sales.length===1 && !group.review ? { ...sales[0], ...salesOutcome(sales[0]) } : null
    const event=kin?.appointments.find(item=>Date.parse(item.start)>=Number(data.now ?? Date.parse(today)))
    const kinAppointment=event ? {source:'kin',id:event.id,day:day(event.start),time:clock.format(new Date(event.start)),
      program:event.program} : null
    const trials=bookings.filter(b=>b.trial).sort((a,b)=>a.day.localeCompare(b.day) || a.id-b.id)
    const trial=trials.find(b=>b.status==='confirmed' && b.day>=today) || trials.at(-1)
    const adults=members.filter(m=>m.is_active && (m.dob ? ageOn(m.dob,today)>=18 :
      m.id===family?.payer_id || m.guardian))
    const payer=adults.find(m=>m.email) || adults[0]
    const contact=live.find(r=>r.email) || lead
    const primary=adults.find(m=>m.email && emailKey(m.email)===emailKey(contact?.email)) || payer
    const booking=bookings[0], orphan=enrollments.find(e=>!e.member_id && e.email)
    const email=primary?.email || contact?.email || booking?.email || orphan?.email || null
    const phone=primary?.phone || contact?.phone || booking?.phone || null
    const children=unique([...members.filter(m=>m.dob && ageOn(m.dob,today)<18).map(m=>m.name),
      ...leads.filter(r=>!r.merged_into_registration_id).flatMap(r=>(Array.isArray(r.campers)?r.campers:[])
        .filter(c=>c && !members.some(m=>m.id===Number(c.memberId))).map(contactName))])
    const name=family?.name || primary?.name || contactName(contact) || members[0]?.name || contactName(booking) || email || 'Unidentified contact'
    const archived=family?.archived || (lead && !live.length && !family && !bookings.length && !members.length && !enrollments.length)
    const inbound=mail.filter(m=>m.direction==='incoming'),outbound=mail.filter(m=>m.direction==='outgoing')
    const needsReply=mail.some(m=>m.needs_reply)
    const accountOnly=!!members.length && !live.length && !bookings.length && !enrollments.length
    const review=!!(group.review || coverage.uncertain || (!members.length && !lead && !bookings.length && !enrollments.length)
      || (!email && !phone && !coverage.current && !archived) || key.startsWith('signup:'))
    const interests=[...live,...bookings,...inbound.map(m=>({created_at:m.occurred_at,source:'Team email'}))]
      .filter(i=>i.created_at).sort(inTimeOrder)
    const lastInterest=interests.at(-1)
    const accountOn=first([day(family?.created_at),...members.map(m=>day(m.created_at))])
    const entryOn=day(lastInterest?.created_at) || last(requests.map(r=>day(r.sent_at))) || accountOn || day(orphan?.created_at)
    const inboundOn=last(inbound.map(m=>day(m.occurred_at)))
    const returnInterest=coverage.past && !!(lastInterest && coverage.lastActiveOn && entryOn>coverage.lastActiveOn)
    const freshSince=coverage.past?coverage.lastActiveOn:null
    const closed=!!(coverage.current || coverage.upcoming || coverage.paused || archived)
    const lastOutcome=actions.findLast(a=>a.action==='lost' || a.action==='reopen')
    const laterInterest=lastOutcome && eventTime(lastInterest)>eventTime(lastOutcome)
    const obsoleteLoss=lastOutcome && (Date.parse(coverage.lastConfirmedAt)>eventTime(lastOutcome)
      || coverage.lastActiveOn>day(lastOutcome.created_at))
    const legacyClosed=live.length && live.every(r=>r.lead_status==='closed')
      && eventTime(lastInterest)<=Math.max(...live.map(r=>Date.parse(r.updated_at || r.created_at) || 0))
    const kinOutcome=kin && !closed && (!lastOutcome || ['won','lost'].includes(kin.status)
      || Math.max(Date.parse(kin.statusChangedAt)||0, Date.parse(kin.stageChangedAt)||0)>eventTime(lastOutcome))
    const lostReason=kinOutcome ? ({lost:'Lost in KIN',abandoned:'Abandoned in KIN'}[kin.status] || null) :
      closed || laterInterest || obsoleteLoss?null:lastOutcome?.action==='lost'?lastOutcome.reason:
      !lastOutcome && legacyClosed?'Previously closed':null
    const segment=coverage.current?'converted':coverage.past?'former':closed && !archived?'converted':
      archived?'archived':lostReason?'lost':review && !live.length && !bookings.length && !accountOnly?'review':'active'
    const newestLead=[...live].sort(inTimeOrder).at(-1)
    const lastContactOn=last([...leads.map(l=>l.last_contacted_date || day(l.first_contacted_at)),
      ...actions.filter(a=>['call','text','visit','attempt'].includes(a.action)).map(a=>a.occurred_on),
      ...[...mail,...sends].map(m=>day(m.occurred_at))])
    const contacts=actions.filter(a=>['call','text','visit','attempt'].includes(a.action))
    const firstResponse=first([...contacts.filter(a=>a.occurred_on===day(a.created_at)).map(a=>a.created_at),
      ...leads.map(l=>l.first_contacted_at),...[...outbound,...sends].map(m=>m.occurred_at)]
      .filter(time=>Date.parse(time)>=eventTime(interests[0])))
    const hasSignup=coverage.pending || requests.some(r=>r.status!=='draft') || invites.some(i=>i.used_at && i.purpose!=='trial')
    const latestInvite=[...invites].sort(inTimeOrder).at(-1)
    const activeActions=actions.filter(a=>(!freshSince || day(a.created_at)>freshSince) && (!lastOutcome || a.id>=lastOutcome.id)
      && (!laterInterest || eventTime(a)>=eventTime(lastInterest)))
    const stageAction=activeActions.findLast(a=>['stage','call','visit','text','attempt','reopen'].includes(a.action))
    const noShow=trial?.status==='confirmed' && actions.some(a=>a.action==='no_show' && a.booking_id===trial.id)
    const manual=stageAction && eventTime(stageAction)>=eventTime(lastInterest) &&
      (!trial?.attended_recorded_at || eventTime(stageAction)>=Date.parse(trial.attended_recorded_at))
    const nextKin=kinAppointment && !(trial?.status==='confirmed' && trial.day>=today && trial.day<kinAppointment.day)
    const stage=coverage.current?(coverage.reactivated?'Reactivated':'Enrolled'):coverage.upcoming?'Confirmed future start':
      coverage.paused?'Paused':archived?'Archived':lostReason?'Lost':kinOutcome && kin.status==='won'?'Won in KIN':
      nextKin?'Trial scheduled in KIN':noShow?'Trial no-show':
      manual && stageAction.action==='stage'?stageAction.stage:
      trial?.status==='confirmed' && (!freshSince || trial.day>freshSince)?(trial.day<today?'Attendance pending':'Trial scheduled'):
      coverage.waitlist?'Waitlisted':
      coverage.past && !returnInterest && !manual?'Former family':
      hasSignup?'Enrollment pending':trial?.status==='attended'?'Trial attended':
      trial?.status==='cancelled'?'Trial cancelled':
      latestInvite?.purpose==='trial' && !latestInvite.used_at?'Trial offered':
      manual && stageAction.action==='attempt'?'Contact attempted':
      manual && ['call','visit','text'].includes(stageAction.action)?'Connected':
      returnInterest?'Returning interest':accountOnly || members.some(m=>m.login)?'Signup assistance':
      newestLead?.lead_status==='qualified'?'Qualified':lastContactOn || newestLead?.contacted?'Contact attempted':'New'
    const assignment=actions.findLast(a=>a.action==='assign' || (a.action==='schedule' && a.owner_id))
    const ownerId=owners.has(assignment?.owner_id)?assignment.owner_id:null
    const taskAction=activeActions.findLast(a=>['schedule','complete'].includes(a.action))
    const {nextAction,dueOn,scheduledFollowUp}=followUp({today,segment,stage,
      trial:nextKin?{...kinAppointment,status:'confirmed'}:trial,review,needsReply,closed:closed || stage==='Won in KIN',lostReason,lastContactOn,
      lastActiveOn:coverage.lastActiveOn,entryOn,inboundOn,attempts:contacts.length,action:taskAction,day,
      returnInterest:returnInterest || activeActions.some(a=>a.action==='reopen'),noShow:noShow && !nextKin})
    const flags=[review && 'Needs review',needsReply && 'Needs reply',dueOn && dueOn<today && 'Overdue',
      !ownerId && nextAction && 'Unassigned',coverage.uncertain && 'Enrollment dates uncertain',
      coverage.upcoming && 'Upcoming start',coverage.paused && 'Paused',coverage.waitlist && 'Waitlist',
      returnInterest && !closed && !lostReason && 'Returning interest',coverage.pending && !closed && 'Signup incomplete',
      live.some(r=>r.follow_up) && !closed && 'Follow-up requested',trial?.staff_reissued_trial && 'Trial reissued',
      !email && !phone && 'Contact details missing',family?.archived && 'Archived account'].filter(Boolean)
    const firstInterest=interests[0]
    const direct=!!coverage.confirmedAt && (!firstInterest || Date.parse(firstInterest.created_at)>Date.parse(coverage.confirmedAt))
    const firstContactOn=direct?coverage.convertedOn:day(firstInterest?.created_at) || accountOn || day(orphan?.created_at)
    const source=direct?'Direct enrollment':firstInterest?.source || (firstInterest?.trial?'Free trial':booking?'Drop-in':accountOnly?'Account signup':'Vortex')
    const programs=unique([...enrollments.map(e=>e.program),...bookings.map(b=>b.program),
      ...leads.flatMap(r=>[...(r.class_types || []),...(r.interests_array || []),r.interest])])
    const row={key,familyId:family?.id || null,memberId:primary?.id || members[0]?.id || null,leadId:lead?.id || null,
      name,email,phone,children,segment,stage,flags,source,firstContactOn,lastContactOn,trialDate:nextKin?kinAppointment.day:trial?.day || null,
      ...(nextKin && {kinTrialTime:kinAppointment.time}),
      lastActiveOn:coverage.lastActiveOn,daysSinceActive:distance(coverage.lastActiveOn,today),
      firstActiveOn:coverage.firstActiveOn,activeDays:coverage.activeDays,convertedOn:coverage.convertedOn,
      ownerId,ownerName:owners.get(ownerId) || null,nextAction,dueOn,lostReason,preference:preferences.get(emailKey(email)) || 'unknown',
      needsReply,review,identityReview:!!(group.review || key.startsWith('signup:'))}
    row.version=createHash('sha256').update(JSON.stringify([row,actions.at(-1)?.id,leads.map(r=>r.updated_at),trial?.status,mail.at(-1)?.id,kin])).digest('hex').slice(0,24)
    const ages=unique(members.filter(m=>m.dob && ageOn(m.dob,today)<18).map(m=>ageOn(m.dob,firstContactOn)).concat(
      leads.flatMap(r=>[...(r.child_ages||[]),r.athlete_age]))).filter(age=>age>=0 && age<=120)
    entries.push({row,group,coverage,trial,kin,kinAppointment,firstInterest,firstResponse,direct,programs,ages,closed,scheduledFollowUp,
      counted:segment!=='archived' && (segment!=='review' || coverage.past || !!firstInterest || !!members.length)})
  }
  return {data,entries,sourceKeys,byKey:new Map(entries.map(e=>[e.row.key,e])),day}
}

export function inView(row,view) {
  if(view==='all')return true
  if(view==='actions')return !!row.nextAction
  if(view==='review')return row.review && row.segment!=='archived'
  if(view==='lost')return !!row.lostReason
  return row.segment===view
}

// Legacy registration fields also store contact links made during account
// setup. A contact link by itself is not a family conversion.
export function inquiryStatus(row, savedStatus) {
  if(row.convertedOn)return 'converted'
  if(row.lostReason)return 'closed'
  if(savedStatus==='converted')return 'qualified'
  return !savedStatus || savedStatus==='closed'?'new':savedStatus
}

export function pipelineAnalytics({entries,data,day}) {
  const eligible=entries.filter(e=>e.counted)
  const totals={families:eligible.length,inquiries:0,trialsBooked:0,trialsAttended:0,converted:0,direct:0,reactivated:0,
    signupIncomplete:0,overdue:0,trialConversions:0,leadConversions:0,prospectFamilies:0,inquiryToTrial:0,
    inquiryConversions:0,activeToday:0,former:0,archivedCount:entries.filter(e=>e.row.segment==='archived').length,unassigned:0}
  const response=[],duration=[],sources=new Map(),programs=new Map(),ages=new Map(),losses=new Map(),staff=new Map()
  const payments=new Map(data.revenue?.map(r=>[r.family_id,r.cents]))
  let cents=0
  function add(map,name,converted) {
    if(!map.has(name))map.set(name,{name,count:0,converted:0})
    const item=map.get(name)
    item.count++
    if(converted)item.converted++
  }
  for(const {row,group,coverage,firstInterest,direct,firstResponse,programs:interests,ages:children} of eligible) {
    const converted=!!coverage.convertedOn
    const trials=group.bookings.filter(b=>b.trial && ['attended','confirmed'].includes(b.status))
    const attended=trials.filter(b=>b.status==='attended')
    if(trials.length)totals.trialsBooked++
    if(attended.length)totals.trialsAttended++
    if(coverage.current)totals.activeToday++
    if(row.segment==='former')totals.former++
    if(coverage.reactivated)totals.reactivated++
    if(['Signup assistance','Enrollment pending'].includes(row.stage))totals.signupIncomplete++
    if(row.dueOn && row.dueOn<data.today)totals.overdue++
    if(!row.ownerId && row.nextAction)totals.unassigned++
    if(direct)totals.direct++
    else {
      totals.prospectFamilies++
      if(firstInterest) {
        totals.inquiries++
        if(trials.length)totals.inquiryToTrial++
        if(converted)totals.inquiryConversions++
        const hours=(Date.parse(firstResponse)-Date.parse(firstInterest.created_at))/3600000
        if(hours>=0)response.push(hours)
      }
      if(converted) {
        totals.leadConversions++
        if(attended.some(t=>t.day<=coverage.convertedOn))totals.trialConversions++
        if(row.firstContactOn)duration.push(distance(row.firstContactOn,coverage.convertedOn))
      }
    }
    if(converted){totals.converted++;cents+=payments.get(row.familyId) || 0}
    add(sources,row.source,converted)
    for(const p of interests)add(programs,p,converted)
    for(const band of unique(children.map(a=>a<5?'Under 5':a<9?'5–8':a<13?'9–12':a<18?'13–17':'18+')))add(ages,band,converted)
    for(const a of group.actions.filter(x=>x.action==='lost'))add(losses,a.reason,false)
    if(row.lostReason==='Previously closed')add(losses,row.lostReason,false)
    let scheduled=null
    for(const a of group.actions) {
      if(a.action==='schedule') {
        scheduled=data.owners.find(u=>u.id===a.owner_id)?.name || row.ownerName || 'Front desk'
        add(staff,scheduled,false)
      } else if(a.action==='complete' && scheduled) {staff.get(scheduled).converted++;scheduled=null}
      else if(a.action==='lost') scheduled=null
    }
  }
  const list=map=>[...map.values()].sort((a,b)=>b.count-a.count || a.name.localeCompare(b.name))
  return {...totals,firstResponseHours:mean(response),daysToConversion:mean(duration),revenue:data.revenue?cents/100:null,
    bySource:list(sources),byProgram:list(programs),byAge:list(ages),byLoss:list(losses),byStaff:list(staff)}
}
