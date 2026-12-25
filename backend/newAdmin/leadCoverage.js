export const shift = (day, count) => day ? new Date(Date.parse(day+'T12:00:00Z')+count*86400000).toISOString().slice(0,10) : null
export const distance = (a,b) => a && b ? Math.round((Date.parse(b)-Date.parse(a))/86400000) : null
export const first = values => values.filter(Boolean).sort()[0] || null
export const last = values => values.filter(Boolean).sort().at(-1) || null
export function dateInZone(timezone) {
  const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'})
  return value => !value?null:value.length===10?value:formatter.format(new Date(value))
}

// All intervals are half-open. Historical drop dates, pauses, moves and
// effective cancellations are the first day without coverage.
export function familyCoverage(enrollments, changes, today, day) {
  let paid=false
  const intervals=[], confirmations=[], uncertain=[], history=[]
  let paused=false, pending=false, waitlist=false, upcoming=false
  for(const row of enrollments) {
    const events=changes.get(row.id) || []
    if (row.assessment || /trial|assessment|request|waitlist|drop.?in|annual.?membership/i.test(row.kind || '')
      || events.some(e=>e.erroneous || e.type==='canceled_enrollment_error_suppressed')) continue
    const status=row.status
    if(status==='pending_setup'){pending=true;continue}
    if(!['confirmed','historical','cancelled','paused','completed','waitlisted'].includes(status))continue
    const transitions=events.filter(e=>e.type==='enrollment_status_changed' && e.effective && e.effective<=today)
      .sort((a,b)=>a.effective.localeCompare(b.effective) || a.id-b.id)
    if(status==='waitlisted') {
      waitlist=true
      if(!transitions.some(e=>e.prior==='confirmed'))continue
    }
    const start=row.start
    const terminal=row.historical || ['cancelled','completed','historical'].includes(status)
    const confirmedBefore=!!row.confirmed_at || events.some(e=>e.prior==='confirmed' || e.status==='confirmed'
      || e.type==='enrollment_class_swapped')
    if(terminal && !row.historical && !confirmedBefore &&
      events.some(e=>['waitlisted','pending_setup'].includes(e.prior)))continue
    const dropped=status==='cancelled'?last(events.filter(e=>['enrollment_cancelled_immediately','enrollment_cancellation_scheduled','enrollment_class_swapped'].includes(e.type)
      || e.status==='cancelled').map(e=>e.effective)):null
    const end=first([row.cancel_on || dropped,row.archived_on,row.orphaned_on,row.completed_on,shift(row.program_end,1)])
    if(row.date_issue || !start) {uncertain.push(row);continue}
    if(end && end<=start) continue
    const pausedNow= !terminal && (status==='paused' || row.pause_on && row.pause_on<=today) && (!end || end>today)
    if(pausedNow) paused=true
    const future=start>today
    if(future && (status!=='confirmed' || row.historical || row.archived_on || row.orphaned_on))continue
    if(future) upcoming=true
    const confirmedAt=row.historical?start:(row.confirmed_at || transitions.find(e=>e.prior==='waitlisted' && e.status==='confirmed')?.occurred_at || row.created_at || start)
    if(day(confirmedAt)>today) continue
    // The class can continue after this particular athlete leaves. An
    // undated cancellation cannot borrow a future class end as active time.
    const unknownEnd=terminal && (!end || end>today)
    if (unknownEnd) {
      uncertain.push(row)
      if(!row.historical && status!=='completed' && !confirmedBefore)continue
    }
    confirmations.push({at:confirmedAt,on:day(confirmedAt),id:row.id})
    history.push(row)
    if(row.first_paid_at && status==='confirmed' && !row.historical && (!end || end>today) && !pausedNow)paid=true
    if(future || unknownEnd)continue
    let from=['waitlisted','pending_setup'].includes(transitions[0]?.prior)?null:start
    const add=until=>{
      if(from && (!until || from<until))intervals.push({start:from,end:until})
      from=null
    }
    for(const t of transitions) {
      if(t.effective<start) {
        if(t.status==='confirmed')from=start
        continue
      }
      if(end && t.effective>=end)continue
      if(['paused','waitlisted','completed','cancelled'].includes(t.status))add(t.effective)
      if(t.status==='confirmed' && !from)from=t.effective
    }
    if(pausedNow) {
      const until=row.pause_on || row.paused_on
      if(until)add(until)
      else if(from)uncertain.push(row)
    } else if(status!=='waitlisted')add(end)
  }
  const merged=[]
  for (const interval of intervals.sort((a,b)=>a.start.localeCompare(b.start))) {
    const previous=merged.at(-1)
    if(!previous || (previous.end && interval.start>previous.end))merged.push({...interval})
    else previous.end=previous.end && interval.end?last([previous.end,interval.end]):null
  }
  const current=merged.some(x=>x.start<=today && (!x.end || x.end>today))
  const knownLast=last(merged.map(x=>x.end && x.end<=today?shift(x.end,-1):null))
  const unknownLast=uncertain.some(r=>!r.start || !knownLast || r.start>knownLast || !merged.some(x=>x.start>r.start))
  const lastActiveOn=current?today:unknownLast?null:knownLast
  const past=!!knownLast || uncertain.some(r=>r.historical || r.status==='completed' || r.confirmed_at || history.includes(r))
  const converted=confirmations.sort((a,b)=>a.on.localeCompare(b.on) || String(a.at).localeCompare(String(b.at)))[0]
  const firstActiveOn=first([...merged.map(x=>x.start), ...history.filter(x=>x.start<=today).map(x=>x.start)])
  const activeDays=merged.reduce((sum,x)=>sum+distance(x.start,first([x.end,shift(today,1)])),0)
  return {current,upcoming,paid,paused:!!paused,pending,waitlist,past,uncertain:unknownLast && !current,
    convertedOn:converted?.on || null,confirmedAt:converted?.at || null,lastConfirmedAt:confirmations.at(-1)?.at || null,
    firstActiveOn,lastActiveOn,
    activeDays:uncertain.length?null:activeDays,reactivated:merged.length>1,history,intervals:merged}
}
