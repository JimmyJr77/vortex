import { identifyOrigin } from '../leadKinOrigin.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { reconcileAppointments, salesOpportunities, salesProfiles, salesSnapshot } from '../leadKinOpportunities.js'

const connection = {locationId:'gym'}
const pipeline = {locationId:'gym', id:'sales', stages:[{id:'one', name:'Pending Sign-Up'}]}
const item = {id:'deal',locationId:'gym',pipelineId:'sales',pipelineStageId:'one',status:'won',contactId:'person'}
const event = {id:'event',calendarId:'trial',contactId:'person',locationId:'gym',appointmentStatus:'new',
  title:'Free class',startTime:new Date(Date.now()+86400000).toISOString()}

test('KIN follows the sales cursor across closed deals, chooses the newest opportunity and checks calendar ownership',async()=>{
  const cursor=[100,'abc']
  const request=async (_,path,body,options)=>{
    assert.equal(options.version,'v4')
    if(path.startsWith('/opportunities/pipelines?'))return {pipelines:[pipeline]}
    if(path==='/opportunities/search'){
      if(!body.searchAfter)return {opportunities:Array(100).fill({...item,sort:cursor})}
      assert.deepEqual(body.searchAfter,cursor)
      return {opportunities:[{...item,id:'older',status:'open'},{...item,id:'other',contactId:'second',pipelineStageId:'unknown'}]}
    }
    if(path.startsWith('/calendars/?'))return {calendars:[
      {id:'trial',locationId:'gym',name:'Private assessment'}, {id:'other',locationId:'gym',name:'Staff meetings'},
      {id:'foreign',locationId:'elsewhere',name:'Free trial'},
    ]}
    assert.match(path,/^\/calendars\/events\?locationId=gym&calendarId=trial&/)
    return {events:[{...event,title:'Contact name'}, {...event,locationId:'other'}, {...event,deleted:true},
      {...event,appointmentStatus:'cancelled'}, {...event,calendarId:'other'}, {...event,contactId:'unknown'}]}
  }
  const deals=await salesOpportunities(connection,'sales',request,{})
  assert.equal(deals.size,2)
  assert.equal(deals.get('person').status,'won')
  assert.equal(deals.get('person').stage,'pending')
  assert.deepEqual(deals.get('person').appointments,[{id:'event',start:event.startTime,program:'Private assessment'}])
  assert.equal(deals.get('second').stage,'needs_update')
  assert.deepEqual(deals.get('second').appointments,[])
})

test('KIN distinguishes missing events from cancellations and filters unrelated calendars and contacts',async()=>{
  const request=async (_,path)=>{
    if(path.startsWith('/opportunities/pipelines?'))return {pipelines:[pipeline]}
    if(path==='/opportunities/search')return {opportunities:[{...item,calendarEvents:[event,
      {...event,contactId:'other'}, {...event,locationId:'other'}, {...event,title:'Phone call'}]}]}
    return {calendars:[]}
  }
  const sale=(await salesOpportunities(connection,'sales',request,{})).get('person')
  const previous=salesSnapshot(sale,{},null)
  assert.equal(previous.appointments.length,1)
  assert.deepEqual(salesSnapshot({...sale,appointments:undefined},{},previous).appointments,previous.appointments)
  assert.deepEqual(salesSnapshot({...sale,appointments:[]},{},previous).appointments,[])
})

test('KIN profile batches are limited to the requested IDs and location',async()=>{
  const ids=Array.from({length:51},(_,i)=>String(i))
  const sizes=[]
  const request=async (_,path,body)=>{
    assert.equal(path,'/contacts/search')
    const batch=body.filters[0].filters.map(filter=>filter.value)
    sizes.push(batch.length)
    return {contacts:batch.map(id=>({id,locationId:id==='2'?'other':'gym'})).reverse()}
  }
  const result=new Map()
  for await(const pair of salesProfiles(connection,ids,request))result.set(...pair)
  assert.deepEqual(sizes,[50,1])
  assert.equal(result.get('2'),undefined)
  assert.equal(result.get('50').id,'50')
})

test('contact fallback reads a dedicated trial calendar, clears cancellations and preserves the last read on failure',async()=>{
  const sale = {appointments:[]}
  const deals = new Map([['person',sale]])
  let events = [{...event, title:'Contact', appointmentStatus:'booked'}, {...event, calendarId:'different'}]
  const request=async (_,path,body)=>{
    assert.equal(path,'/contacts/person/appointments')
    assert.equal(body,undefined)
    return {events}
  }
  const read = () => reconcileAppointments(null,1,connection,deals,['person'],{LEAD_KIN_TRIAL_CALENDAR_IDS:'trial'},request)
  await read()
  assert.equal(sale.contactCalendarRead,true)
  assert.equal(sale.appointments.length,1)
  const previous = salesSnapshot({...sale,id:'deal'}, {}, null)
  deals.set('person',{id:'deal',appointments:[]})
  events = undefined
  await read()
  assert.deepEqual(salesSnapshot(deals.get('person'), {}, previous).appointments,previous.appointments)
  events = [{...event,appointmentStatus:'cancelled'}]
  await read()
  assert.deepEqual(deals.get('person').appointments,[])
})

test('only an earlier verified KIN lead syncs, including after conversion',()=>{
  const lead = {created_at:'2026-01-12T10:00:00Z',email:'Family@Example.org',phone:'202-555-0190'}
  const before = {firstKinAt:'2026-01-01T10:00:00Z'}
  const later = {firstKinAt:'2026-02-01T10:00:00Z'}
  const contact = {email:'family@example.org'}
  const verified = identifyOrigin(before,contact,lead)
  assert.equal(verified.leadOrigin,'kin')
  assert.equal(identifyOrigin(later,{}, {...lead,converted_member_id:21},verified).leadOrigin,'kin')
  assert.equal(identifyOrigin(later,contact,lead).leadOrigin,'vortex')
  assert.equal(identifyOrigin(later,{phone:'+12025550190'},lead).matchedBy,'phone')
  assert.equal(identifyOrigin({},contact,lead).leadOrigin,'review')
  assert.equal(identifyOrigin(before,{...contact,phone:'2025550191'},lead).leadOrigin,'review')
  assert.equal(identifyOrigin(before,{},lead).leadOrigin,'review')
})
