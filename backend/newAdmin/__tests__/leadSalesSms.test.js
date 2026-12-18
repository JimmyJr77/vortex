import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { kinConnection, listKinTextReplies, loadKinTextThread, sendKinText } from '../leadSalesSms.js'

test('KIN texts bind to the facility, exact recipient and an idempotent send request', async t => {
  const env = { LEAD_KIN_FACILITY_ID: '2', LEAD_KIN_LOCATION_ID: 'location-2', LEAD_KIN_PRIVATE_TOKEN: 'test-token' }
  const original = Object.entries(env).map(([key]) => [key, process.env[key]])
  Object.assign(process.env, env)
  t.after(() => {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  const target = { key: 'lead:7', name: 'Fictional parent', phone: '+12025550123' }
  const access = { facilityId: 2, userId: 3 }
  const contact = { id: 'contact-7', locationId: 'location-2', phone: target.phone, dnd: false }
  const incomingDate = '2026-11-12T13:00:00.000Z'
  const incomingThread = { ...contact, id: 'thread-1', contactId: contact.id, type: 'TYPE_PHONE', unreadCount: 1,
    lastMessageDirection: 'inbound', lastMessageType: 'TYPE_SMS', lastMessageDate: Date.parse(incomingDate) }
  let sends = 0
  let duplicateContact = false
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    assert.equal(url.origin, 'https://services.leadconnectorhq.com')
    assert.equal(options.headers.Version, 'v3')
    if (url.pathname === '/contacts/search') {
      const payload = JSON.parse(options.body)
      assert.equal(payload.locationId, 'location-2')
      assert.equal(payload.filters[0].value, target.phone)
      return Response.json({ contacts: duplicateContact ? [contact, { ...contact, id: 'other' }] : [contact] })
    }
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
    assert.equal(url.pathname, '/conversations/messages')
    const payload = JSON.parse(options.body)
    assert.deepEqual(payload, { type: 'SMS', contactId: contact.id, message: 'Thanks!', autoMarkAsRead: false })
    sends++
    return Response.json({ messageId: 'sent-1' }, { status: 201 })
  })
  const reservations = new Map()
  const db = { query: async (sql, [, key, third, , hash]) => {
    if (sql.includes('INSERT INTO')) {
      if (reservations.has(key)) return { rowCount: 0 }
      reservations.set(key, { request_hash: hash, result: null })
      return { rowCount: 1 }
    }
    const reservation = reservations.get(key)
    if (sql.includes('UPDATE')) { reservation.result = JSON.parse(third); return { rowCount: 1 } }
    return { rows: [reservation] }
  } }
  assert.equal(kinConnection(9), null)
  const thread = await loadKinTextThread(access.facilityId, target)
  assert.equal(thread.unread, 1)
  assert.deepEqual(thread.items.map(message => message.body), ['Hello'])
  assert.deepEqual(thread.seenThrough, { conversationId: 'thread-1', messageAt: Date.parse(incomingDate) })
  assert.equal((await loadKinTextThread(access.facilityId, target, 'page-1')).seenThrough, null)
  assert.deepEqual((await listKinTextReplies(access.facilityId)).map(item => [item.conversationId, item.unread]), [['thread-1', true], ['seen', false]])
  const body = { phone: target.phone, contactId: contact.id, requestId: randomUUID(), message: 'Thanks!' }
  await assert.rejects(sendKinText(db, access, target, { ...body, phone: '+12025550124' }), { statusCode: 409 })
  await assert.rejects(sendKinText(db, access, target, { ...body, contactId: 'different' }), { statusCode: 409 })
  contact.dndSettings = { SMS: { status: 'active' } }
  await assert.rejects(sendKinText(db, access, target, body), { statusCode: 409 })
  delete contact.dndSettings
  duplicateContact = true
  await assert.rejects(sendKinText(db, access, target, body), { statusCode: 409 })
  duplicateContact = false
  assert.deepEqual(await sendKinText(db, access, target, body), { messageId: 'sent-1', status: 'pending' })
  assert.deepEqual(await sendKinText(db, access, target, body), { messageId: 'sent-1', status: 'pending' })
  assert.equal(sends, 1)
})
