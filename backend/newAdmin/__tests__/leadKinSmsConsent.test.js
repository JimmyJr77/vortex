import assert from 'node:assert/strict'
import test from 'node:test'
import { kinSmsFormId, kinSmsQuestion, kinSmsYes, kinSmsNo, kinSmsReceipt } from '../leadKinSmsConsent.js'

export const submittedAt = '2026-12-22T18:00:00Z'
export const fixtureSubmission = (answer = kinSmsYes, id = 'submission-1') => ({
  id, contactId: 'kin-parent', formId: 'fb-location', createdAt: submittedAt,
  others: { locationId: 'location', facebookFormId: kinSmsFormId, source: 'Facebook',
    facebookLeadId: '123456789012345', phone: '+12025550127',
    facebookLeadSubmissionDetails: { id: '123456789012345', created_time: submittedAt,
      field_data: [{ name: kinSmsQuestion.toLowerCase().replaceAll(' ', '_'), values: [answer] },
        { name: 'phone_number', values: ['+1 (202) 555-0127'] }] } },
})
const now = Date.parse('2026-12-23T00:00:00Z')
test('only the published Meta disclosure and explicit saved answer establish an inquiry consent receipt', () => {
  assert.equal(kinSmsReceipt(fixtureSubmission(), 'location', now).optedIn, true)
  assert.equal(kinSmsReceipt(fixtureSubmission(kinSmsNo), 'location', now).optedIn, false)
  const invalid = [
    s => { s.others.facebookFormId = '1789890135452972' },
    s => { s.others.locationId = 'other' },
    s => { s.others.phone = '+12025550128' },
    s => { delete s.others.facebookLeadSubmissionDetails },
    s => { s.others.facebookLeadSubmissionDetails.created_time = 'invalid' },
    s => { s.others.facebookLeadSubmissionDetails.created_time = '2026-11-23T12:00:00Z' },
    s => { s.others.facebookLeadSubmissionDetails.created_time = '2027-01-01T00:00:00Z' },
    s => { s.others.facebookLeadSubmissionDetails.id = '987654321012345' },
    s => { s.others.facebookLeadSubmissionDetails.field_data[0].values = ['Yes'] },
    s => { s.others.facebookLeadSubmissionDetails.field_data[0].name = 'sms_consent' },
    s => { s.others.facebookLeadSubmissionDetails.field_data.shift() },
    s => { s.others.facebookLeadSubmissionDetails.field_data.push(s.others.facebookLeadSubmissionDetails.field_data[0]) },
  ]
  for (const mutate of invalid) {
    const source = fixtureSubmission()
    mutate(source)
    assert.equal(kinSmsReceipt(source, 'location', now), null)
  }
})
