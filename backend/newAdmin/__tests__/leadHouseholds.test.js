import test from 'node:test'
import assert from 'node:assert/strict'
import { groupLeadHouseholds } from '../leadHouseholds.js'

const email='guardian@example.test'
const families=[{id:44},{id:56}]
const members=[
  {id:1,families:[44],name:'First Guardian',email:'first@example.test'},
  {id:2,families:[44],name:'First Child'},
  {id:3,families:[56],name:'Other Guardian',email:'other@example.test'},
]
const group=(values={})=>groupLeadHouseholds({
  families,members,aliases:[],leads:[],bookings:[],enrollments:[],
  requests:[],invites:[],mail:[],sends:[],actions:[],...values,
})
const link=(subject_key,link_family_id)=>({id:1,action:'link',subject_key,link_family_id})

test('a verified trial on a second address unifies prior inquiries, bookings and their activity in either order',()=>{
  const bookings=[
    {id:11,email,trial:true},
    {id:12,email:' GUARDIAN@Example.test ',member_id:2,trial:true},
  ]
  const leads=[{id:7,email},{id:8,email:email.toUpperCase()}]
  const mail=[{id:9,registration_id:8}], actions=[{id:10,subject_key:'booking:11',action:'note'}]
  for(const reverse of [false,true]) {
    const {groups,sourceKeys}=group({mail,actions,leads:reverse?[...leads].reverse():leads,
      bookings:reverse?[...bookings].reverse():bookings})
    for(const key of ['lead:7','lead:8','booking:11','booking:12']) assert.equal(sourceKeys.get(key),'family:44')
    const family=groups.get('family:44')
    assert.equal(groups.size,2)
    assert.equal(family.review,false)
    assert.deepEqual(family.leads,leads)
    assert.deepEqual(family.bookings,bookings)
    assert.deepEqual(family.mail,mail)
    assert.deepEqual(family.actions,actions)
  }
})

test('verified booking, contact, or child ownership supersedes a stale staff link and preserves the audit trail',()=>{
  for(const [subject,record] of [
    ['booking:7',{member_id:2}],['lead:7',{trial_contact_member_id:1}],
    ['lead:7',{converted_member_id:2}],['lead:7',{campers:[{memberId:'2'}]}],
    ['lead:7',{campers:[{member_id:2}]}],
  ]) {
    const actions=[{id:0,subject_key:subject,action:'note'},link(subject,56)]
    const kind=subject.startsWith('lead:')?'leads':'bookings'
    const rows=[{id:7,email,...record}]
    const {groups,sourceKeys}=group({[kind]:rows,actions})
    assert.equal(sourceKeys.get(subject),'family:44')
    assert.equal(groups.get('family:44').review,true)
    assert.deepEqual(groups.get('family:44')[kind],rows)
    assert.deepEqual(groups.get('family:44').actions,actions)
    assert.equal(groups.get('family:56')[kind].length,0)
    assert.equal(groups.get('family:56').actions.length,0)
    assert.equal(groups.size,2)
  }
})

test('a verified staff link for a booking groups other submissions and remains valid after an agreeing member link',()=>{
  for(const member_id of [null,2]){
    const {groups,sourceKeys}=group({bookings:[{id:5,email,member_id}],leads:[{id:8,email}],actions:[link('booking:5',44)]})
    assert.equal(sourceKeys.get('booking:5'),'family:44')
    assert.equal(sourceKeys.get('lead:8'),'family:44')
    assert.equal(groups.get('family:44').review,false)
    assert.equal(groups.size,2)
  }
})

test('competing verified households retain their own records and isolate email-only matches for review',()=>{
  const first={id:12,email,member_id:2},second={id:13,email:email.toUpperCase(),member_id:3}
  for(const bookings of [[first,second],[second,first]]) {
    const {groups,sourceKeys}=group({bookings:[...bookings,{id:20,email}],leads:[{id:15,email}]})
    assert.equal(sourceKeys.get('booking:12'),'family:44')
    assert.equal(sourceKeys.get('booking:13'),'family:56')
    for(const key of ['lead:15','booking:20']) {
      assert.equal(sourceKeys.get(key),key)
      assert.equal(groups.get(key).review,true)
    }
    assert.deepEqual(groups.get('family:44').bookings,[first])
    assert.deepEqual(groups.get('family:56').bookings,[second])
  }
})

test('a manual link cannot combine multiple verified child households or resolve a missing member by email',()=>{
  const actions=[link('lead:6',44)]
  const {groups,sourceKeys}=group({actions,leads:[
    {id:6,email,member_id:1,campers:[{memberId:2},{memberId:3}]},
    {id:7,email},
  ],bookings:[{id:8,email:'first@example.test',member_id:999}]})
  for(const key of ['lead:6','lead:7','booking:8']) {
    assert.equal(sourceKeys.get(key),key)
    assert.equal(groups.get(key).review,true)
  }
  assert.deepEqual(groups.get('lead:6').actions,actions)
  for(const key of ['family:44','family:56'])assert.equal(groups.get(key).leads.length,0)
})

test('shared email is matched against every name in a household and conflicting names remain separate',()=>{
  const {groups,sourceKeys}=group({members:[...members,{id:4,families:[44],email:'first@example.test',name:'Second Guardian'}],
    leads:[
      {id:7,email:'FIRST@example.test',first_name:'Second',last_name:'Guardian'},
      {id:8,email:'first@example.test',first_name:'Someone',last_name:'Else'},
    ]})
  assert.equal(sourceKeys.get('lead:7'),'family:44')
  assert.equal(sourceKeys.get('lead:8'),'lead:8')
  assert.equal(groups.get('family:44').review,false)
  assert.equal(groups.get('lead:8').review,true)
})

test('retired member IDs and consolidated inquiry aliases preserve messages, invitations and staff activity',()=>{
  const aliases=[{retired_member_id:19,canonical_member_id:21},{retired_member_id:21,canonical_member_id:22},
    {retired_member_id:22,canonical_member_id:2}]
  const leads=[{id:10,email,merged_into_registration_id:11},{id:11,email,merged_into_registration_id:12},
    {id:12,email,campers:[{memberId:19}]}]
  const actions=[{id:1,subject_key:'lead:10',action:'note'},{id:2,subject_key:'member:19',action:'call'}]
  const mail=[{id:3,member_id:21}],sends=[{id:4,registration_id:11}],invites=[{id:5,registration_id:10}]
  const data={aliases,leads,actions,mail,sends,invites,bookings:[{id:7,email,member_id:22}]}
  const before=structuredClone(data)
  const {groups,sourceKeys}=group(data)
  for(const key of ['member:19','member:21','member:22','lead:10','lead:11','lead:12','booking:7'])
    assert.equal(sourceKeys.get(key),'family:44')
  const family=groups.get('family:44')
  assert.equal(family.review,false)
  assert.deepEqual(family.leads.map(r=>r.id),[12,10,11])
  for(const kind of ['actions','mail','sends','invites','bookings'])assert.deepEqual(family[kind],data[kind])
  assert.deepEqual(data,before)
})

test('unverified submissions have a stable key, invalid placeholders stay separate and email cannot claim a paid enrollment',()=>{
  const {groups,sourceKeys}=group({leads:[{id:8,email},{id:7,email},{id:4,email:'n/a'},{id:5,email:'N/A'}],
    bookings:[{id:2,email}],enrollments:[{id:9,email,status:'confirmed'},{id:10,email,status:'pending_setup'}]})
  for(const key of ['lead:7','lead:8','booking:2','signup:10'])assert.equal(sourceKeys.get(key),'lead:7')
  for(const key of ['lead:4','lead:5','signup:9']){
    assert.equal(sourceKeys.get(key),key)
    assert.equal(groups.get(key).review,true)
  }
  assert.deepEqual(groups.get('lead:7').enrollments.map(r=>r.id),[10])
})
