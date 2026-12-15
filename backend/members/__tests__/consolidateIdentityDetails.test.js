import test from 'node:test'
import assert from 'node:assert/strict'
import { consolidateLeadChildren, consolidateMemberDetails } from '../consolidateIdentityDetails.js'
const boy={id:10,first_name:'Alex',last_name:'Test',date_of_birth:'2018-01-01',gender:'male'}
const girl={id:11,first_name:'Casey',last_name:'Test',date_of_birth:'2016-02-02',gender:'female'}

test('an unnamed child slot is replaced by the identified child without duplicating them',()=>{
  const result=consolidateLeadChildren([[{gender:'male',firstName:'',dateOfBirth:''}],[{memberId:10,firstName:'Alex',dateOfBirth:'2018-01-01'}]],[boy])
  assert.equal(result.length,1)
  assert.deepEqual(result[0],{memberId:10,firstName:'Alex',lastName:'Test',dateOfBirth:'2018-01-01',gender:'male'})
})
test('a birthday-only snapshot enriches the member and preserves a distinct unregistered child',()=>{
  const result=consolidateLeadChildren([[{gender:'female',dateOfBirth:'2016-02-02',medicalNote:'Retain this'},
    {gender:'female',dateOfBirth:'2019-07-09'}]],[girl])
  assert.equal(result.length,2)
  assert.equal(result[0].medicalNote,'Retain this')
  assert.equal(result[1].dateOfBirth,'2019-07-09')
})
test('adult trial snapshots stay represented by the contact instead of becoming duplicate children',()=>{
  assert.deepEqual(consolidateLeadChildren([[{memberId:20,firstName:'Parent'}]],[girl],{adultMemberIds:[20]}).map(x=>x.memberId),[11])
})
test('an unmatched male child remains and repeated incomplete submissions do not multiply him',()=>{
  const result=consolidateLeadChildren([[{gender:'male'},{gender:'female'}],[{gender:'male'}]],[girl])
  assert.equal(result.length,2)
  assert.deepEqual(result[1],{gender:'male'})
})
test('two incomplete child slots cannot both consume one named child',()=>{
  assert.equal(consolidateLeadChildren([[{gender:'male'},{gender:'male'}]],[boy]).length,2)
})
test('current profile details win and earlier medical details are combined',()=>{
  assert.deepEqual(consolidateMemberDetails({phone:'old',graduation_year:2031,medical_notes:'Allergy'},
    {phone:'current',medical_notes:'Asthma'}),{graduation_year:2031,medical_notes:'Asthma\n\nEarlier profile: Allergy'})
})
