import { applyChoices, availability, blockedReason } from '../januaryAvailability.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { key, matchJanuary, placements, schedule } from '../january2027.js'
import { matchesFreeTrialClass, filterFreeTrialCatalog } from '../freeTrials.js'
import { januaryReview, moveJanuary, startJanuaryTransition } from '../januaryTransition.js'

test('January keeps exact gymnastics sessions and holds changed times without merging weekly spots', () => {
  assert.equal(schedule.length,50)
  assert.equal(new Set(schedule.map(key)).size,50)
  const rows=placements([
    { id: 1, member: 7, form: 9, day: 1, start: '16:00', end: '17:30' },
    { id: 2, member: 7, form: 9, day: 1, start: '17:30', end: '19:00' },
    { id: 3, member: 8, form: 22, day: 1, start: '16:00', end: '17:30' },
    { id: 4, member: 8, form: 22, day: 3, start: '16:00', end: '17:30' },
    { id: 5, member: 9, form: 14, day: 5, start: '17:30', end: '19:00' },
    { id: 6, member: 10, form: 9, day: 6, start: '10:00', end: '11:30' },
  ])
  assert.deepEqual(rows.filter(r=>r.reason).map(r=>r.id),[2,3,4,5,6])
  assert.equal(key(rows[0].target),key(rows[0]))
  assert.deepEqual(rows.filter(r=>r.member===8).map(r=>r.day),[1,3])
  assert.equal(schedule.filter(r=>r.form===38).length,17)
  assert.equal(schedule.filter(r=>r.form===11).length,6)
  assert.equal(schedule.filter(r=>r.form===29).length,3)
})

test('Mommy & Me uses Saturday morning, protecting capacity and duplicate enrollments',()=>{
  const rows=placements([1,2,3,4,4,5].map((member,i)=>({id:i+1,member,form:11,status:'confirmed'})))
  assert.deepEqual(rows.slice(0,4).map(r=>key(r.target)),Array(4).fill('11/6/09:00/10:00'))
  assert.match(rows[4].reason,/already/)
  assert.match(rows[5].reason,/capacity/)
})

test('Fit & Flip follows age at transition, preserving each weekday, with concurrent trials',()=>{
  for (const [min,max,form] of [[7,9,'twisters'],[10,12,30],[13,15,31]]) {
    for(const day of [2,3,4,5]) for(const age of [min,max]) {
      const slot=matchJanuary({day,form:30,age})
      assert.equal(key(slot),[form,day,'19:00','20:30'].join('/'))
      const row={ageMin:min,ageMax:max,programName:'Fit & Flip',className:slot.title}
      assert.ok(matchesFreeTrialClass(row,'fit-flip',age))
      assert.deepEqual(filterFreeTrialCatalog({classes:[row],sessions:[]},{program:'fit-flip',age}).ageBand,{min,max})
      assert.ok(!matchesFreeTrialClass(row,'fit-flip',max+1))
    }
  }
  for(const age of [6,16,21,null]) assert.ok(!matchJanuary({form:30,day:3,age}))
})

test('staff placement report never crosses facilities',async()=>{
  assert.equal(await januaryReview({},2),null)
})

test('January scheduler registers on the deployed server regardless of service name, never on local startup or an unarmed database', async () => {
  const delays = []
  const options = {
    environment: { RENDER_GIT_COMMIT: 'a'.repeat(40), RENDER_SERVICE_NAME: 'renamed-service' },
    scheduleNext: (_, delay) => { delays.push(delay); return { unref() {} } },
  }
  let armed = false
  const queries = []
  const pool = { async connect() {
    return {
      async query(sql) {
        queries.push(sql)
        if (sql.includes('to_regclass')) return { rows: [{ plan: armed ? 'bowie_january_2027' : null }] }
        if (sql.includes('FOR UPDATE')) return { rows: [{ due: false, applied_at: null, worker_seen_at: null }] }
        return { rows: [] }
      },
      release() {},
    }
  } }
  await startJanuaryTransition(pool, { ...options, environment: {} })
  assert.equal(queries.length, 0)
  await startJanuaryTransition(pool, options)
  assert.equal(delays.length, 0)
  assert.ok(!queries.some(q => q.startsWith('UPDATE')))
  armed = true
  await startJanuaryTransition(pool, options)
  assert.equal(delays.length, 1)
  assert.equal(queries.filter(q => q.startsWith('UPDATE')).length, 1)
  assert.ok(queries.some(q => q.includes('SET worker_seen_at=now()')))
  assert.equal(queries.at(-1), 'COMMIT')
})

test('January seats include registration holds and peak one-time bookings with swaps',()=>{
  const slot = {...schedule.find(s=>s.form===9),group:10}
  const weekly = ['confirmed','paused','waitlisted','pending_setup'].map(status=>({status,target:slot}))
  const visits = ['2027-01-04','2027-01-04','2027-01-11'].map(date=>({date,target:slot}))
  const [before] = availability([slot],weekly,visits)
  assert.equal(before.remaining,4)
  const [after] = availability([slot],weekly,visits,new Map([['10:2027-01-04',1]]))
  assert.equal(after.remaining,3)
  assert.equal(availability([slot],weekly,visits,new Map([['10:2027-01-04',20]]))[0].remaining,0)
})

test('January choices preserve separate weekly spots, enforce age, and reject overlapping classes',()=>{
  const rows = placements([1,3].map(day=>({id:day,member:10,form:22,groupId:day,slotId:day,
    day,start:'16:00',end:'17:30',age:10,status:'confirmed'})))
  const slots = availability(schedule,[],[])
  const slot=slots.find(s=>s.form===22 && s.day===1)
  const sameTime=slots.find(s=>s.form===29 && s.day===1)
  const choice={code:slot.code,member:10,groupId:1,slotId:1}
  const result=applyChoices(rows,{1:choice,3:{...choice,slotId:3,groupId:3}},slots,[])
  assert.equal(result.placed.length,1)
  assert.equal(slot.remaining,7)
  assert.equal(result.waiting.length,1)
  assert.equal(result.waiting[0].blocked[sameTime.code],'Time conflict')
  assert.equal(blockedReason(rows[1],{...sameTime,start:'19:00',end:'20:30'},rows),null)
  assert.equal(blockedReason(rows[1],{...slot,min:7,max:9},[]),'Ages 7–9')
  assert.equal(blockedReason(rows[1],{...slot,remaining:0},[]),'Full')
})

test('staff moves recheck access, the original enrollment and available capacity before saving',async()=>{
  await assert.rejects(moveJanuary({}, {facilityId:2,userId:1},1,{code:'x'}),{statusCode:404})
  const sql=[]
  const row={id:7,form:14,member:9,groupId:1,slotId:1,status:'confirmed',age:9}
  const db={release(){},async query(q,values) {
    sql.push(q)
    if(q.includes('to_regclass')) return {rows:[{plan:true}]}
    if(q.includes('FOR UPDATE')) return {rows:[{due:false,applied_at:null}]}
    if(q.includes('FROM scheduling_signup')) return {rows:[row]}
    if(q.includes('SET history=')) assert.equal(JSON.parse(values[0]).choices['7'].actor,5)
    return {rows:[]}
  }}
  const pool={connect:async()=>db}
  const staff={facilityId:1,userId:5}
  const body={member:9,groupId:1,slotId:1,applied:false,code:'22/1/17:30/19:00'}
  for (const bad of [{groupId:2},{code:'bad'},{code:'11/6/09:00/10:00'},{applied:true}]) {
    await assert.rejects(moveJanuary(pool,staff,7,{...body,...bad}),{statusCode:409})
    assert.equal(sql.at(-1),'ROLLBACK')
  }
  await moveJanuary(pool,staff,7,body)
  assert.equal(sql.at(-1),'COMMIT')
  assert.equal(sql.filter(q=>q.startsWith('UPDATE')).length,1)
  assert.ok(!sql.some(q=>q.includes('UPDATE scheduling_signup')))
})
