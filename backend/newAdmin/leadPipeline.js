import { sendStage } from './leadKinWrites.js'
import { automaticSalesStage } from './leadSalesStages.js'
import { id, inputError, pagination, pageResult, handler } from './common.js'
import { isValidCalendarDate } from '../members/dateOnlyAge.js'
import { canonicalAdminPermission } from '../platform/canonicalAdminAuth.js'
import { existingRegistrationAccountError } from '../auth/registrationEmail.js'
import { loadAccountNotes } from './accountNotes.js'
import { leadRow, listLeads } from './leads.js'
import { readLeadSources } from './leadPipelineSource.js'
import { buildLeadPipeline, inView, inquiryStatus, pipelineAnalytics, reasons, stages } from './leadPipelineModel.js'
import { readSmsPreferences, smsPhone, smsPreferenceStatus } from './leadSmsConsent.js'

const views=['actions','active','former','converted','lost','review','all']
const labels={note:'Internal note',call:'Phone call',text:'Text message',visit:'In-person conversation',
  attempt:'Contact attempted',stage:'Stage changed',schedule:'Follow-up scheduled',complete:'Task completed',
  assign:'Assignment changed',lost:'Opportunity lost',reopen:'Opportunity reopened',link:'Family link verified',no_show:'Trial no-show'}
const pipeline=async(db,facilityId,options)=>buildLeadPipeline(await readLeadSources(db,facilityId,options))
function resolve(snapshot,key) {
  const entry=snapshot.byKey.get(snapshot.sourceKeys.get(key) || key)
  if(!entry)throw inputError('This family could not be found. Refresh the list.',404)
  return entry
}

function days(value){
  if(value==null || value==='')return null
  if(!/^\d{1,7}$/.test(String(value)))throw inputError('Enter whole days since enrollment.')
  return Number(value)
}
export function pipelineList(snapshot, query={}, userId) {
  const view=query.view || 'actions'
  if(!views.includes(view)) throw inputError('Unknown lead list.')
  const paging=pagination(query)
  const owner=query.owner==='me'?userId:query.owner==='unassigned'?null:query.owner?id(query.owner,'owner'):undefined
  const minimum=days(query.ageMinDays),maximum=days(query.ageMaxDays)
  if(minimum!=null && maximum!=null && minimum>maximum)throw inputError('Check the date range.')
  const search=String(query.search || '').toLowerCase().trim().slice(0,200).split(/\s+/).filter(Boolean)
  const visible=snapshot.entries.filter(({row,group,programs})=>{
    if(!inView(row,view) || (owner!==undefined && row.ownerId!==owner) || (query.stage && row.stage!==query.stage)
      || (query.source && row.source!==query.source))return false
    if(minimum!=null && (row.daysSinceActive==null || row.daysSinceActive<minimum))return false
    if(maximum!=null && (row.daysSinceActive==null || row.daysSinceActive>maximum))return false
    if(!search.length)return true
    const text=[row.name,row.email,row.phone,...row.children,...programs,...row.flags,row.stage,row.key,
      ...group.members.flatMap(m=>[m.name,m.email,m.phone]),...group.leads.flatMap(l=>[l.first_name,l.last_name,l.email,l.phone])].join(' ').toLowerCase()
    return search.every(term=>text.includes(term) || (/^\d{5,}$/.test(term) && text.replace(/\D/g,'').includes(term)))
  }).map(e=>e.row)
  const priority=r=>r.needsReply?0:r.dueOn && r.dueOn<=snapshot.data.today?1:r.dueOn?2:3
  visible.sort((a,b)=> (view==='actions'?(priority(a)-priority(b) || String(a.dueOn).localeCompare(String(b.dueOn))):
    view==='former'?String(b.lastActiveOn || '').localeCompare(String(a.lastActiveOn || '')):
      String(b.firstContactOn || '').localeCompare(String(a.firstContactOn || ''))) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key))
  return {...pageResult(visible.slice(paging.offset,paging.offset+paging.pageSize),visible.length,paging),
    today:snapshot.data.today,owners:snapshot.data.owners,stages,reasons,
    counts:Object.fromEntries(views.map(key=>[key,snapshot.entries.filter(e=>inView(e.row,key)).length])),
    sources:[...new Set(snapshot.entries.map(e=>e.row.source))].sort(),
    filterStages:[...new Set(snapshot.entries.map(e=>e.row.stage))].sort(),analytics:pipelineAnalytics(snapshot)}
}

export async function listPipeline(db,facilityId,query={},userId,financial=false) {
  const result=pipelineList(await pipeline(db,facilityId,{financial}),query,userId)
  const preferences=await readSmsPreferences(db,facilityId,result.rows.map(row=>row.phone))
  result.rows=result.rows.map(row=>({...row,smsPreference:smsPreferenceStatus(preferences.get(smsPhone(row.phone)))}))
  return result
}

function timeline(snapshot, entry, notes, actionNotes) {
  const events=[],{group,coverage}=entry
  const add=(id,at,label,detail=null,actor=null)=>events.push({id,at:at || null,label,detail:detail || null,actor:actor || null})
  for(const l of group.leads)add('lead:'+l.id,l.created_at,l.inquiry_source==='free_trial'?'Trial inquiry':'Inquiry received',
    [l.source,l.merged_into_registration_id?'Consolidated submission':l.archived?'Archived':null].filter(Boolean).join(' · '),l.submitted_by_name)
  for(const note of notes)add('note:'+note.id,note.createdAt,note.noteType==='user_comment'?'Original message':'Account note',note.body,note.authorName)
  for(const m of group.members)add('member:'+m.id,m.created_at,m.signup_source==='jackrabbit_history'?'Imported member':'Member added',m.name)
  for(const i of group.invites) {
    add('invite:'+i.id,i.created_at,i.purpose==='trial'?'Trial invitation':'Enrollment invitation',i.delivery_status)
    if(i.used_at)add('used:'+i.id,i.used_at,'Signup completed')
  }
  for(const r of group.requests)add('request:'+r.id,r.reviewed_at || r.sent_at || r.created_at,'Enrollment request',r.status)
  for(const b of group.bookings) {
    const label=b.trial?'Free trial':'Drop-in'
    add('booking:'+b.id,b.created_at,label+' · '+b.status.replaceAll('_',' '),[b.program,b.day].filter(Boolean).join(' · '))
    if(b.status==='attended')add('attended:'+b.id,b.day,label+' attended',b.program)
  }
  for(const e of group.enrollments) {
    add('signup:'+e.id,e.historical?e.start:e.confirmed_at || e.created_at,e.historical?'Historical enrollment':'Enrollment · '+e.status.replaceAll('_',' '),
      [e.program,e.start,e.cancel_on?'Drop date '+e.cancel_on:null].filter(Boolean).join(' · '))
    if(e.cancel_on)add('drop:'+e.id,e.cancel_on,'Enrollment ended or scheduled to end',e.program)
    if(e.completed_on)add('complete:'+e.id,e.completed_on,'Class completed',e.program)
    if(e.pause_on)add('pause:'+e.id,e.pause_on,'Class pause',e.program)
  }
  if(coverage.convertedOn)add('converted',coverage.confirmedAt,'First family conversion')
  for(const interval of coverage.intervals.slice(1))add('return:'+interval.start,interval.start,'Enrollment resumed')
  for(const m of group.mail)add('mail:'+m.id,m.occurred_at,m.direction==='incoming'?'Team email received':'Team email sent',null,m.actor_name)
  for(const m of group.sends)add('sent:'+m.id,m.occurred_at,'Follow-up sent',m.subject,m.actor_name)
  for(const a of group.actions) {
    const assigned=['assign','schedule'].includes(a.action)?snapshot.data.owners.find(o=>o.id===a.owner_id)?.name || 'Front desk':null
    const detail=[a.stage,a.reason,assigned,a.next_action,a.due_on,actionNotes.get(a.id)].filter(Boolean).join(' · ')
    add('action:'+a.id,a.occurred_on===snapshot.day(a.created_at)?a.created_at:a.occurred_on,labels[a.action],detail,a.actor_name)
  }
  return events.sort((a,b)=>String(b.at || '').localeCompare(String(a.at || '')) || b.id.localeCompare(a.id))
}

export async function pipelineDetail(db,facilityId,key) {
  const snapshot=await pipeline(db,facilityId)
  const entry=resolve(snapshot,key)
  const {row,group,programs}=entry
  const registrationIds=group.leads.map(r=>r.id)
  const notes=await loadAccountNotes(db,{facilityId,familyId:row.familyId,memberId:row.memberId,leadId:row.leadId,leadIds:registrationIds})
  const actionNotes=new Map()
  if(group.actions.length) {
    const result=await db.query('SELECT id,note FROM lead_pipeline_event WHERE facility_id=$1 AND id=ANY($2::bigint[])',
      [facilityId,group.actions.map(a=>a.id)])
    for(const r of result.rows)actionNotes.set(Number(r.id),r.note)
  }
  const contacts=group.members.filter(m=>m.is_active && (m.email || m.phone)).map(m=>({name:m.name,email:m.email,phone:m.phone}))
  for(const r of group.leads)if(!r.merged_into_registration_id && (r.email || r.phone)
      && !contacts.some(c=>r.email?c.email?.toLowerCase()===r.email.toLowerCase():c.phone===r.phone)){
    contacts.push({name:[r.first_name,r.last_name].filter(Boolean).join(' '),email:r.email,phone:r.phone})
  }
  let lead=null
  if(row.leadId){
    const record=(await db.query(`SELECT r.*,r.last_contacted_date::text AS last_contacted_date_text,to_jsonb(a) AS acquisition_snapshot,
      (SELECT jsonb_build_object('id',i.id,'username',i.suggested_username,'expiresAt',i.expires_at,
        'purpose',CASE WHEN i.pending_payload->>'purpose'='trial' THEN 'trial' ELSE 'registration' END,
        'status',CASE WHEN i.used_at IS NOT NULL THEN 'completed' WHEN i.expires_at<=now() THEN 'expired' ELSE i.delivery_status END)
        FROM account_invite i WHERE i.facility_id=$1 AND i.registration_id=r.id AND i.invite_type='lead_registration' ORDER BY id DESC LIMIT 1) AS invitation
      FROM registrations r LEFT JOIN business_acquisition a ON a.record_kind='inquiry' AND a.record_id=r.id
      WHERE r.facility_id=$1 AND r.id=$2`,[facilityId,row.leadId])).rows[0]
    if(!record)throw inputError('The inquiry has changed. Refresh this family.',409)
    lead=leadRow({...record,linked_member_id:record.trial_contact_member_id || record.converted_member_id || record.member_id,
      matched_member_id:row.memberId,related_registration_ids:registrationIds,
      free_trials:group.bookings.filter(b=>b.trial).map(b=>({id:b.id,memberId:b.member_id,date:b.day,className:b.program,
        status:b.status,childIndex:null,childName:[b.first_name,b.last_name].filter(Boolean).join(' ')}))})
    applyLeadOutcome(lead,row)
  }
  return {...row,lead,registrationIds,programs,contacts,events:timeline(snapshot,entry,notes,actionNotes)}
}

export function applyLeadOutcome(lead,row) {
  lead.recruitmentClosed=!!(row.convertedOn || row.lostReason || row.review || row.segment==='archived' || row.familyId || row.memberId)
  lead.displayStatus=row.convertedOn?'converted':'lead'
  lead.convertedAt=row.convertedOn
  lead.linkedMemberId ||= lead.convertedMemberId
  lead.convertedMemberId=row.convertedOn?row.memberId:null
  lead.status=inquiryStatus(row,lead.status)
  return lead
}

export async function pipelineInquiries(db,facilityId,query) {
  const snapshot=await pipeline(db,facilityId)
  const outcomes={converted:[],lost:[],dates:{}}
  for(const {group,row} of snapshot.entries) for(const item of group.leads) {
    if(row.convertedOn){outcomes.converted.push(item.id);outcomes.dates[item.id]=row.convertedOn}
    if(row.lostReason)outcomes.lost.push(item.id)
  }
  const result=await listLeads(db,facilityId,query,outcomes)
  for(const lead of result.rows) {
    const rows=lead.relatedRegistrationIds.map(num=>resolve(snapshot,'lead:'+num).row)
    applyLeadOutcome(lead,rows[0])
    if(rows.some(row=>row.key!==rows[0].key))lead.recruitmentClosed=true
  }
  return result
}

export async function assertInvitationEligible(db,facilityId,leadId,{redeeming=false}={}) {
  if(!(await db.query("SELECT to_regclass('lead_pipeline_event') IS NOT NULL AS installed")).rows[0].installed)return
  const {row,closed}=resolve(await pipeline(db,facilityId),'lead:'+leadId)
  // An invitation can predate a verified household association. Accepting it
  // must not create another account. Opting out still permits a requested signup.
  if(redeeming){
    if(row.memberId || row.familyId)throw existingRegistrationAccountError()
    if(row.review)throw inputError('Please contact Vortex to verify this registration before continuing.',409)
    return
  }
  if(closed || row.memberId || row.familyId || row.lostReason || row.review || ['opted_out','suppressed'].includes(row.preference))
    throw inputError('Review the existing family, opportunity and email preference before issuing an invitation.',409)
}

export async function assertPipelineOutreachAllowed(db,facilityId,target) {
  if(!(await db.query("SELECT to_regclass('lead_pipeline_event') IS NOT NULL AS installed")).rows[0].installed)return
  const snapshot=await pipeline(db,facilityId)
  const key=snapshot.sourceKeys.get(target.kind+':'+id(target.id))
  if(!key && target.kind==='member')return
  const entry=resolve(snapshot,key)
  if(entry.closed || entry.row.lostReason || entry.row.review || entry.row.needsReply)
    throw inputError('Recruitment is paused for this household. Review its status and open conversations.',409)
}

function validateAction(snapshot,entry,body) {
  const {row,trial,group,closed}=entry
  if(!body.version || row.version!==body.version)throw inputError('This family changed. Refresh before saving.',409)
  const action=body.action
  if(!Object.hasOwn(labels,action) || typeof action!=='string')throw inputError('Choose a valid lead action.')
  if(row.segment==='archived' || group.family?.archived)throw inputError('Restore the archived record first.',409)
  if((closed || row.lostReason) && !['note','call','visit','text','attempt','link','reopen'].includes(action))
    throw inputError('The recruitment opportunity is closed.',409)
  if(action==='reopen' && (!row.lostReason || closed))throw inputError('Only lost opportunities can be reopened.',409)
  const note=typeof body.note==='string'?body.note.trim():''
  if(note.length>10000 || note.includes('\0'))throw inputError('Enter a shorter note without invalid characters.')
  if(!note && (['note','visit','call','attempt','text','no_show','link'].includes(action) || (action==='lost' && body.reason==='Other')))
    throw inputError('Add details for this action.')
  const occurredOn=body.occurredOn || snapshot.data.today
  if(typeof occurredOn!=='string' || !isValidCalendarDate(occurredOn) || occurredOn>snapshot.data.today)throw inputError('Choose a valid activity date through today.')
  if(action==='no_show' && (trial?.status!=='confirmed' || trial.day>occurredOn || row.stage==='Trial no-show'))
    throw inputError('Only an unrecorded past trial can be marked as missed.',409)
  const ownerId=action==='assign'?(body.ownerId==null?null:id(body.ownerId,'staff')):action==='schedule'?row.ownerId:null
  if(ownerId && !snapshot.data.owners.some(o=>o.id===ownerId))throw inputError('Choose active staff in this facility.')
  const nextAction=action==='schedule' && typeof body.nextAction==='string'?body.nextAction.trim():null
  if(action==='schedule' && (!nextAction || nextAction.length>250 || typeof body.dueOn!=='string'
    || !isValidCalendarDate(body.dueOn) || body.dueOn<snapshot.data.today))throw inputError('Enter a next action and a due date from today onward.')
  if(action==='stage' && !stages.includes(body.stage))throw inputError('Choose an open stage.')
  if(action==='lost' && !reasons.includes(body.reason))throw inputError('Choose a reason for losing this opportunity.')
  if(action==='complete' && !row.nextAction)throw inputError('There is no current task.',409)
  let familyId=null
  if(action==='link'){
    if(group.actions.some(a=>a.action==='link' && a.subject_key===row.key))
      throw inputError('This prospect already has a recorded link. Review the conflicting household records.',409)
    familyId=id(body.familyId,'family')
    if(!/^(lead|booking):/.test(row.key) || group.members.length || group.enrollments.some(e=>e.family_id || e.member_id)
      || !snapshot.data.families.some(f=>f.id===familyId && !f.archived))throw inputError('Choose an unlinked prospect and an existing family in this facility.',409)
  }
  return {action,note:note||null,ownerId,nextAction,occurredOn,familyId}
}

export async function recordPipelineAction(pool,facilityId,userId,key,body={}) {
  const db=await pool.connect()
  try{
    await db.query('BEGIN')
    // Serialize staff decisions on this source, then verify the version against
    // fresh enrollment, identity and action evidence before appending anything.
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['lead-pipeline:'+facilityId+':'+key])
    const before=await pipeline(db,facilityId)
    const entry=resolve(before,key)
    if(entry.row.key!==key)throw inputError('The family link changed. Refresh the list.',409)
    const actor=before.data.owners.find(o=>o.id===id(userId))
    if(!actor)throw inputError('Active staff access is required.',403)
    const {action,note,ownerId,nextAction,occurredOn,familyId}=validateAction(before,entry,body)
    await db.query(`INSERT INTO lead_pipeline_event(facility_id,subject_key,action,actor_id,actor_name,
      occurred_on,note,owner_id,next_action,due_on,stage,reason,link_family_id,booking_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [facilityId,key,action,userId,actor.name,occurredOn,note,ownerId,action==='complete'?entry.row.nextAction:nextAction,
        action==='schedule'?body.dueOn:null,action==='stage'?body.stage:null,action==='lost'?body.reason:null,familyId,
        action==='no_show'?entry.trial.id:null])
    if (['lost','reopen','stage'].includes(action)) {
      const stage = action === 'lost' ? 'lost' : action === 'reopen' ? 'new'
        : automaticSalesStage({row:{...entry.row,stage:body.stage,review:false,lostReason:null}})
      await sendStage(db, facilityId, entry, {stage, status:action === 'lost' ? 'lost' : 'open'})
    }
    const after=resolve(await pipeline(db,facilityId),key).row
    await db.query('COMMIT')
    return after
  }catch(error){await db.query('ROLLBACK');throw error}finally{db.release()}
}

export function registerLeadPipelineRoutes(app,pool,{allow}) {
  const base='/api/admin/new-admin/lead-pipeline'
  app.use(base,allow('members.view'),(_req,res,next)=>{res.set('Cache-Control','private, no-store');next()})
  app.get(base,handler(async req=>listPipeline(pool,req.canonicalAccess.facilityId,req.query,req.canonicalAccess.userId,
    await canonicalAdminPermission(pool,req.canonicalAccess.userId,'billing.view'))))
  app.get(base+'/:key',handler(req=>pipelineDetail(pool,req.canonicalAccess.facilityId,req.params.key)))
  app.post(base+'/:key/actions',allow('members.edit'),handler(async req=>{
    if(req.body?.action==='no_show' && !await canonicalAdminPermission(pool,req.canonicalAccess.userId,'scheduling.manage'))
      throw inputError('Scheduling permission required.',403)
    return recordPipelineAction(pool,req.canonicalAccess.facilityId,req.canonicalAccess.userId,req.params.key,req.body || {})
  }))
}
