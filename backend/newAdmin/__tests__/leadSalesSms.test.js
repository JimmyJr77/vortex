import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { kinConnection, listKinTextReplies, loadKinTextThread, markKinTextSeen, validKinId } from '../leadSalesSms.js'

import { validLeadSmsSignature } from '../leadSmsInbound.js'
import { latestSmsActivity, pendingInboundSms, smsContactEligible } from '../leadSmsConsent.js'
import { sendTwilioText } from '../leadSalesTwilio.js'
import { mirrorKinStageOrder } from '../leadKinLayout.js'
import { salesStages } from '../leadSalesStages.js'

test('known member contacts can text despite uncertain enrollment dates, while identity safeguards fail closed', () => {
  const row = { phone:'2025550123', review:true, identityReview:false, segment:'former', stage:'Former family', flags:['Enrollment dates uncertain'] }
  assert.equal(smsContactEligible(row),true)
  assert.equal(smsContactEligible({...row,identityReview:true}),false)
  assert.equal(smsContactEligible({...row,identityReview:undefined}),false)
  assert.equal(smsContactEligible({...row,phone:null}),false)
  assert.equal(smsContactEligible({...row,segment:'archived'}),false)
  assert.equal(smsContactEligible({...row,flags:['Archived account']}),false)
})

test('Twilio phone conversation markers can be marked seen without broadening KIN identifiers', async () => {
  const conversationId = 'twilio-+12025550123'
  const messageAt = Date.now() - 1000
  const writes = []
  const db = { query: async (sql, params) => { writes.push({sql, params}); return {rowCount:1} } }
  assert.equal(validKinId(conversationId),false)
  assert.deepEqual(await markKinTextSeen(db,2,'family:7',{conversationId,messageAt}),{seen:true})
  assert.deepEqual(writes[0].params,[2,'family:7',conversationId,messageAt])
  assert.match(writes[0].sql,/greatest\(lead_sales_text_seen.message_at_ms,EXCLUDED.message_at_ms\)/)
  for (const id of ['twilio-+1202555012','twilio-+442025550123','other-+12025550123']) {
    await assert.rejects(markKinTextSeen(db,2,'family:7',{conversationId:id,messageAt}),{statusCode:400})
  }
  assert.equal(writes.length,1)
})

test('reply indicators retain unanswered texts after failed sends and clear after same-second accepted replies', () => {
  const inbound = {direction:'inbound',body:'Hello',date:'2026-12-22T12:00:00Z',status:'received'}
  const failed = {direction:'outbound',body:'Reply',date:'2026-12-22T12:00:01Z',status:'failed'}
  const sent = {...failed,date:inbound.date,status:'sent'}
  assert.equal(latestSmsActivity([inbound,failed]),inbound)
  assert.equal(pendingInboundSms([inbound,failed]),inbound)
  for (const items of [[inbound,sent],[sent,inbound]]) {
    assert.equal(latestSmsActivity(items),sent)
    assert.equal(pendingInboundSms(items),null)
  }
})

test('KIN text history only reads the exact linked recipient and facility', async t => {
  const env = { LEAD_KIN_FACILITY_ID: '2', LEAD_KIN_LOCATION_ID: 'location-2', LEAD_KIN_PRIVATE_TOKEN: 'test-token' }
  const original = Object.entries(env).map(([key]) => [key, process.env[key]])
  Object.assign(process.env, env)
  t.after(() => {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  const target = { key: 'lead:7', name: 'Fictional parent', phone: '+12025550123', kinLink: { contact_id: 'contact-7', location_id: 'location-2' } }
  const access = { facilityId: 2, userId: 3 }
  const contact = { id: 'contact-7', locationId: 'location-2', phone: target.phone, dnd: false }
  const incomingDate = '2026-11-12T13:00:00.000Z'
  const incomingThread = { ...contact, id: 'thread-1', contactId: contact.id, type: 'TYPE_PHONE', unreadCount: 1,
    lastMessageDirection: 'inbound', lastMessageType: 'TYPE_SMS', lastMessageDate: Date.parse(incomingDate) }
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    assert.equal(url.origin, 'https://services.leadconnectorhq.com')
    assert.equal(options.method, 'GET')
    assert.equal(options.headers.Version, 'v3')
    if (url.pathname === '/contacts/contact-7') return Response.json({ contact })
    if (url.pathname === '/conversations/search') {
      if (url.searchParams.has('lastMessageDirection')) {
        assert.equal(url.searchParams.get('locationId'), contact.locationId)
        assert.equal(url.searchParams.get('lastMessageDirection'), 'inbound')
        assert.equal(url.searchParams.get('lastMessageType'), 'TYPE_SMS')
        return Response.json({ conversations: [
          incomingThread,
          { ...incomingThread, id: 'seen', unreadCount: 0 },
          { ...incomingThread, id: 'other-location', locationId: 'location-3' },
          { ...incomingThread, id: 'answered', lastMessageDirection: 'outbound' },
        ], total: 4 })
      }
      assert.equal(url.searchParams.get('contactId'), contact.id)
      return Response.json({ conversations: [incomingThread] })
    }
    if (url.pathname === '/conversations/thread-1/messages') return Response.json({ messages: { messages: [
      { id: 'incoming-1', locationId: contact.locationId, contactId: contact.id, conversationId: 'thread-1', body: 'Hello',
        direction: 'inbound', dateAdded: incomingDate },
      { id: 'different-contact', locationId: contact.locationId, contactId: 'other', conversationId: 'thread-1', body: 'Wrong thread' },
    ] } })
    assert.fail('Unexpected KIN endpoint: ' + url.pathname)
  })
  assert.equal(kinConnection(9), null)
  const thread = await loadKinTextThread(access.facilityId, target)
  assert.equal(thread.unread, 1)
  assert.deepEqual(thread.items.map(message => message.body), ['Hello'])
  assert.deepEqual(thread.seenThrough, { conversationId: 'thread-1', messageAt: Date.parse(incomingDate) })
  assert.equal((await loadKinTextThread(access.facilityId, target, 'page-1')).seenThrough, null)
  assert.deepEqual((await listKinTextReplies(access.facilityId)).map(item => [item.conversationId, item.unread]), [['thread-1', true], ['seen', false]])
  assert.deepEqual((await loadKinTextThread(2, { ...target, kinLink: null })).items, [])
  contact.phone = '+12025550124'
  await assert.rejects(loadKinTextThread(2, target), { statusCode: 409 })
})

test('Vortex-only lead texts go through Twilio once after explicit consent', async t => {
  const env = { LEAD_TWILIO_FACILITY_ID: '2', TWILIO_ACCOUNT_SID: 'AC' + 'a'.repeat(32),
    TWILIO_FROM_NUMBER: '+12025550142', TWILIO_AUTH_TOKEN: 'fixture-token',
    TWILIO_API_KEY_SID: '', TWILIO_API_KEY_SECRET: '', LEAD_TWILIO_FROM_NUMBER: '' }
  const original = Object.entries(env).map(([key]) => [key, process.env[key]])
  Object.assign(process.env, env)
  t.after(() => {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  const target = { key: 'lead:7', phone: '+12025550123', inquirySmsConsent: true }
  const access = { facilityId: 2, userId: 3 }
  const body = { phone: target.phone, requestId: randomUUID(), message: 'Thanks!', consentConfirmed: true }
  const sid = 'SM' + 'b'.repeat(32)
  let sends = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(new URL(url).origin, 'https://api.twilio.com')
    assert.equal(options.method, 'POST')
    assert.deepEqual(Object.fromEntries(options.body), { From: env.TWILIO_FROM_NUMBER, To: target.phone, Body: 'Vortex Athletics: Thanks!\n\nReply CANCEL or STOP to opt out.' })
    sends++
    return Response.json({ sid, status: 'queued' })
  })
  let row
  let smsPreference
  const db = { query: async (sql, params) => {
    if (sql.includes('FROM lead_sms_phone_preference')) return { rows: smsPreference ? [smsPreference] : [] }
    if (sql.includes('INSERT')) {
      assert.deepEqual(params.slice(7), [undefined, undefined, undefined])
      if (row) return { rowCount: 0 }
      row = { request_hash: params[4] }
      return { rowCount: 1 }
    }
    if (sql.includes('UPDATE')) Object.assign(row, { provider_sid: params[2], status: params[3] })
    return { rows: [row] }
  } }
  await assert.rejects(sendTwilioText(db, access, target, { ...body, consentConfirmed: false }), { statusCode: 409 })
  await assert.rejects(sendTwilioText(db, access, { ...target, blocked: true }, body), { statusCode: 409 })
  assert.deepEqual(await sendTwilioText(db, access, target, body), { messageId: sid, status: 'queued' })
  assert.deepEqual(await sendTwilioText(db, access, target, body), { messageId: sid, status: 'queued' })
  smsPreference = { phone: target.phone, opted_in: false, carrier_blocked: true }
  await assert.rejects(sendTwilioText(db, access, target, { ...body, requestId: randomUUID() }), /opted out/)
  assert.equal(sends, 1)
})

test('Twilio callbacks require a signed form and opt-out keywords do not count as inquiries', () => {
  const url = 'https://example.test/api/twilio/lead-sms'
  const params = { To: '+12025550142', Body: 'CANCEL', From: '+12025550123' }
  const signature = '2MaTUc/bgQ//MZmaly8ku6pkYaA='
  assert.equal(validLeadSmsSignature(url, params, signature, 'sms-test-token'), true)
  assert.equal(validLeadSmsSignature(url, { ...params, Body: 'START' }, signature, 'sms-test-token'), false)
  assert.equal(validLeadSmsSignature(url, { ...params, Body: ['CANCEL', 'START'] }, signature, 'sms-test-token'), false)
  assert.equal(pendingInboundSms([{ ...params, body: 'CANCEL', direction: 'inbound', date: '2026-12-22T12:00:00Z' }]), null)
})

test('KIN layout sync reorders existing stage IDs and refuses to remove stages', async () => {
  const env = { LEAD_KIN_FACILITY_ID: '2', LEAD_KIN_LOCATION_ID: 'kin', LEAD_KIN_PIPELINE_ID: 'sales',
    LEAD_KIN_PRIVATE_TOKEN: 'read', LEAD_KIN_LAYOUT_TOKEN: 'layout', LEAD_KIN_LAYOUT_USER_ID: '3' }
  const stages = salesStages.map(({ id, label }, position) => ({ id, name: label, position, showInFunnel: true }))
  const order = salesStages.map(x => x.id).reverse()
  let writes = 0
  const request = async (connection, url, body, options) => {
    if (!body) {
      assert.equal(connection.token, 'read')
      return { pipelines: [{ id: 'sales', locationId: 'kin', stages }] }
    }
    assert.equal(connection.token, 'layout')
    assert.equal(url, '/opportunities/pipelines/sales')
    assert.equal(options.method, 'PUT')
    assert.deepEqual(body.stages.map(x => x.id), order)
    assert.equal(body.stages.every(x => x.showInFunnel), true)
    writes++
  }
  await mirrorKinStageOrder({ facilityId: 2, userId: 4 }, { stageOrder: order, hiddenStages: [] }, env, request)
  assert.equal(writes, 0)
  await mirrorKinStageOrder({ facilityId: 2, userId: 3 }, { stageOrder: order, hiddenStages: [] }, env, request)
  assert.equal(writes, 1)
  stages.push({ id: 'extra', name: 'Unmapped stage', position: stages.length })
  await assert.rejects(mirrorKinStageOrder({ facilityId: 2, userId: 3 }, { stageOrder: order, hiddenStages: [] }, env, request), { statusCode: 409 })
  assert.equal(writes, 1)
})
