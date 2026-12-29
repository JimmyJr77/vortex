import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {buildLeadPipeline,inView,pipelineAnalytics} from '../leadPipelineModel.js'
import {salesOutcome} from '../leadSalesStages.js'
import {familyTrendEvents} from '../leadConversionTrend.js'
import {projectSalesCard,salesPreferences} from '../leadSalesBoard.js'

const email='parent@example.org'
const inquiry={id:1,first_name:'Staff',last_name:'Example',email,created_at:'2026-01-01T12:00:00Z',source:'Web'}
const member={id:11,name:'Staff Example',families:[1],is_active:true,login:true,email,phone:'5555555555',dob:null}
const qualifiedLead={members:[{...member,login:false}],leads:[{...inquiry,lead_status:'qualified'}]}
const current={id:41,family_id:1,member_id:13,kind:'enrolled',status:'confirmed',start:'2026-03-02',created_at:'2026-02-26T16:00:00Z'}
const old={...current,id:42,historical:true,status:'historical',start:'2013-12-04',cancel_on:'2014-01-01'}
const trial={id:51,member_id:12,email,trial:true,status:'confirmed',day:'2026-02-01',created_at:'2026-01-24T16:00:00Z'}
const action=(id,action,occurred_on,extra={})=>({subject_key:'family:1',id,action,created_at:occurred_on+'T18:00:00Z',occurred_on,...extra})
const lost=action(3,'lost','2026-02-03',{reason:'Price'})
function model(extra={}){
  return buildLeadPipeline({today:'2026-03-20',timezone:'America/New_York',families:[{id:1,name:'Family',payer_id:11}],
    members:[member,{id:12,name:'Alex',families:[1],dob:'2017-09-20'},{id:13,name:'Em',families:[1],dob:'2018-01-01'}],
    leads:[inquiry],aliases:[],actions:[],bookings:[],enrollments:[],requests:[],invites:[],mail:[],sends:[],
    owners:[],transitions:[],preferences:[],suppressed:[],...extra})
}
function row(extra){
  const {entries}=model(extra)
  assert.equal(entries.length,1)
  return entries[0].row
}

test('shared primary phones remain identity-review cases rather than enrollment-history warnings',()=>{
  const snapshot=model({families:[],members:[],leads:[
    {...inquiry,id:1,email:'one@example.test',phone:'2025550123'},
    {...inquiry,id:2,email:'two@example.test',phone:'2025550123'},
  ]})
  assert.equal(snapshot.entries.length,2)
  assert.ok(snapshot.entries.every(entry=>entry.row.identityReview && entry.row.review))
})

test('the sales pipeline combines stages and shows the actual start date for new students',()=>{
  const project=extra=>{
    const {entries:[entry],data}=model(extra)
    return projectSalesCard(entry,null,data.today)
  }
  assert.equal(project(qualifiedLead).stage,'new')
  assert.equal(project({bookings:[{...trial,status:'attended'}]}).stage,'pending')
  for(const lead_status of ['new','qualified']){
    const card=project({actions:[lost],leads:[{...inquiry,lead_status}]})
    assert.equal(card.stage,'lost')
    assert.equal(card.status,'lost')
    assert.equal(card.lostReason,'Price')
  }
  const future=project({enrollments:[old,{...current,start:'2026-03-29'},{
    ...current,id:43,start:'2026-03-23',
  }]})
  assert.equal(future.stage,'student')
  assert.equal(future.status,'won')
  assert.equal(future.startDate,'2026-03-23')
  const returned=project({enrollments:[old,current]})
  assert.equal(returned.stage,'student')
  assert.equal(returned.paymentRecorded,false)
  assert.equal(project({enrollments:[{...old,first_paid_at:old.start},current]}).paymentRecorded,false)
  assert.equal(project({enrollments:[{...current,first_paid_at:current.start}]}).paymentRecorded,true)
  assert.equal(returned.startDate,current.start)
  assert.equal(project({enrollments:[{...current,status:'paused',pause_on:'2026-03-12'}]}),null)
  assert.equal(project({families:[{id:1,name:'Family',payer_id:11,archived:true}],enrollments:[current]}),null)
})

test('saved sales placements and settings survive the stage changes',()=>{
  const {entries:[entry],data}=model(qualifiedLead)
  const basis=createHash('sha256').update(JSON.stringify([
    'hot',entry.firstInterest.created_at,null,null,entry.coverage.lastConfirmedAt,entry.row.lostReason,
  ])).digest('hex').slice(0,32)
  for(const [stage,status,expected] of [
    ['hot','open','new'],['follow_up','open','new'],['showed','open','pending'],
    ['lost_no_sale','lost','lost'],['lost_qualified','lost','lost'],
  ]){
    const details={stage,status,basis,lostReason:'Price'}
    const card=projectSalesCard(entry,{details},data.today)
    assert.equal(card.stage,expected)
    assert.equal(card.status,status)
    assert.ok(card.manual)
    assert.equal(card.followUp,stage==='follow_up')
    if(status==='lost')assert.equal(card.lostReason,'Price')
  }
  const stale=projectSalesCard(entry,{details:{stage:'showed',status:'open',basis:'stale'}},data.today)
  assert.equal(stale.stage,'new')
  assert.equal(stale.manual,false)
  assert.deepEqual(salesPreferences().hiddenStages,[])
  const settings=salesPreferences({
    stageOrder:['lost_qualified','hot','lost_no_sale','follow_up','archived'],
    collapsed:['lost_no_sale','future','showed'],hiddenStages:['hot','follow_up','paused','student'],
  })
  assert.deepEqual(settings.stageOrder.slice(0,2),['lost','new'])
  assert.equal(settings.stageOrder.length,10)
  assert.deepEqual(settings.collapsed,['lost','pending'])
  assert.deepEqual(settings.hiddenStages,['student'])
})

test('a follow-up flag stays with the card and only unanswered incoming mail sets the reply indicator',()=>{
  const project=extra=>{
    const {entries:[entry],data}=model(extra)
    return projectSalesCard(entry,null,data.today)
  }
  const incoming={id:22,thread_id:10,family_id:1,direction:'incoming',occurred_at:'2026-02-04T10:00:00Z',needs_reply:true,unread:true}
  const unanswered={mail:[incoming],leads:[{...inquiry,follow_up:true}]}
  assert.equal(project(unanswered).emailReply,'unread')
  assert.equal(project(unanswered).followUp,true)
  assert.equal(project({mail:[{...incoming,unread:false}]}).emailReply,'seen')
  assert.equal(project({mail:[{...incoming,needs_reply:false}]}).emailReply,null)
  assert.equal(project({mail:[{...incoming,direction:'outgoing'}]}).emailReply,null)
  const schedule=action(7,'schedule','2026-02-04',{next_action:'Call tomorrow',due_on:'2026-02-05'})
  assert.equal(project({mail:[incoming],actions:[schedule]}).followUp,true)
  assert.equal(project({actions:[schedule,action(8,'complete','2026-02-05')]}).followUp,false)
})

test('one family across siblings, multiple guardians, repeat inquiries and aggregate conversion reporting',()=>{
  const members=[...model().data.members,{...member,id:14,name:'Another Example',email:'another@example.org',guardian:true}]
  const leads=[inquiry,{...inquiry,id:2,first_name:'Another',email:members.at(-1).email}]
  const m=model({members,leads,bookings:[{...trial,status:'attended'}],enrollments:[current]})
  assert.equal(m.entries.length,1)
  const r=m.entries[0].row
  assert.deepEqual(r.children,['Alex','Em'])
  assert.equal(r.convertedOn,'2026-02-26')
  assert.equal(r.nextAction,null)
  const analytics=pipelineAnalytics(m)
  assert.equal(analytics.trialConversions,1)
  assert.equal(analytics.inquiries,1)
  assert.equal(analytics.leadConversions,1)
  assert.equal(familyTrendEvents(m).filter(e=>e.measure==='convertedLeads').length,1)
})

test('a verified payer without birth date retains contact and suppression, a known child does not become the adult',()=>{
  const r=row({leads:[],preferences:[{email,status:'opted_in'}],suppressed:[{email,status:'opted_out'}]})
  assert.equal(r.email,email)
  assert.equal(r.preference,'opted_out')
  assert.equal(r.stage,'Signup assistance')
  assert.equal(row({members:[{...member,dob:'2015-01-01'}],leads:[]}).email,null)
})

test('historical families remain visible indefinitely including after a loss, and an incoming reply reopens their task',()=>{
  const history={leads:[],enrollments:[old],actions:[lost]}
  const r=row(history)
  assert.equal(r.segment,'former')
  assert.equal(r.lastActiveOn,'2013-12-31')
  assert.ok(r.daysSinceActive>4000)
  assert.ok(inView(r,'lost') && inView(r,'former'))
  assert.equal(r.nextAction,null)
  const returning=row({...history,mail:[{id:22,family_id:1,direction:'incoming',occurred_at:'2026-02-04T18:00:00Z',needs_reply:true}]})
  assert.equal(returning.lostReason,null)
  assert.equal(returning.segment,'former')
  assert.equal(returning.nextAction,'Reply to the family')
})

test('a legacy closure persists, and new enrollment permanently supersedes a prior loss',()=>{
  assert.equal(row({leads:[{...inquiry,lead_status:'closed'}]}).segment,'lost')
  const r=row({actions:[lost],enrollments:[old,{...current,status:'cancelled',cancel_on:'2026-03-18'}]})
  assert.equal(r.lostReason,null)
  assert.equal(r.segment,'former')
  assert.equal(r.lastActiveOn,'2026-03-17')
  assert.equal(r.daysSinceActive,3)
})

test('a no-show survives later contact, while a replacement trial and corrected attendance take precedence',()=>{
  const evidence={bookings:[trial],actions:[action(2,'call','2026-02-02'),action(1,'no_show','2026-02-01',{booking_id:trial.id})]}
  assert.equal(row(evidence).stage,'Trial no-show')
  assert.equal(row({...evidence,bookings:[trial,{...trial,id:52,day:'2026-03-27'}]}).stage,'Trial scheduled')
  assert.equal(row({...evidence,bookings:[{...trial,status:'attended'}]}).stage,'Trial attended')
})

test('a class end in the future never turns an undated cancellation or a waitlist withdrawal into active enrollment',()=>{
  const cancelled={...current,status:'cancelled',program_end:'2026-12-31'}
  const transition={id:1,signup_id:41,type:'enrollment_status_changed',effective:'2026-03-08',status:'cancelled',prior:'waitlisted'}
  const r=row({enrollments:[cancelled],transitions:[transition]})
  assert.equal(r.segment,'active')
  assert.equal(r.convertedOn,null)
  const former=row({enrollments:[{...cancelled,confirmed_at:current.created_at}]})
  assert.equal(former.segment,'former')
  assert.equal(former.lastActiveOn,null)
  assert.ok(former.review)
  const uncertain=row({enrollments:[{...old,cancel_on:null}]})
  assert.equal(uncertain.identityReview,false)
  assert.equal(uncertain.segment,'former')
  assert.equal(uncertain.daysSinceActive,null)
})

test('only a committed enrollment closes acquisition, even for accounts, bookings or a linked legacy lead',()=>{
  for(const overrides of [{assessment:true},{kind:'trial'},{kind:'annual membership'},{kind:'drop-in'},{status:'waitlisted'},
    {status:'pending_setup'},{status:'cancelled',cancel_on:current.start}]){
    const r=row({leads:[{...inquiry,lead_status:'converted',converted_member_id:11}],bookings:[trial],enrollments:[{...current,...overrides}]})
    assert.equal(r.segment,'active')
    assert.equal(r.convertedOn,null)
  }
  const future=row({enrollments:[{...current,start:'2026-03-21'}]})
  assert.equal(future.stage,'Confirmed future start')
  assert.equal(future.nextAction,null)
  assert.equal(future.lastActiveOn,null)
})

test('overlapping siblings and adjacent transfers count each day once without false reactivation',()=>{
  const run=model({enrollments:[current,{...current,id:42,start:'2026-03-01',cancel_on:'2026-03-07'},
    {...current,id:43,start:'2026-02-27',cancel_on:'2026-03-01'}]})
  const [{coverage}]=run.entries
  assert.equal(coverage.activeDays,22)
  assert.equal(coverage.reactivated,false)
  assert.equal(coverage.current,true)
  const r=row({enrollments:[{...current,status:'paused',pause_on:'2026-03-12'}]})
  assert.equal(r.stage,'Paused')
  assert.equal(r.lastActiveOn,'2026-03-11')
  assert.equal(r.nextAction,null)
})

test('response time ignores notes, backfilled activity and timestamps earlier than the inquiry',()=>{
  const m=model({leads:[{...inquiry,first_contacted_at:'2024-01-01T13:00:00Z'}],actions:[action(1,'note','2026-01-01'),
    action(2,'call','2025-10-10',{created_at:'2026-01-01T13:00:00Z'}),action(3,'attempt','2026-01-01')]})
  assert.equal(pipelineAnalytics(m).firstResponseHours,6)
})

test('conflicting KIN outcomes use the newer change, preferring explicit status on a tie',()=>{
  const deal={status:'won',stage:'lost',statusChangedAt:'2026-01-20',stageChangedAt:'2026-01-21'}
  assert.deepEqual(salesOutcome(deal),{status:'lost',stage:'lost'})
  assert.deepEqual(salesOutcome({...deal,statusChangedAt:deal.stageChangedAt}),{status:'won',stage:'student'})
  assert.deepEqual(salesOutcome({...deal,status:'lost',stage:'student'}),{status:'won',stage:'student'})
})
