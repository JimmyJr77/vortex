import { expect, test } from '@playwright/test'
import type { ReplyState, SalesCard, SalesPreferences } from '../../src/components/newAdmin/leadSalesTypes'

test('Leads opens the Sales Pipeline alongside the existing lists and saves board settings, stages, and texts', async ({ page }) => {
  const boardPath = '/api/admin/new-admin/sales-pipeline'
  const leadPath = '/api/admin/new-admin/lead-pipeline'
  const row: SalesCard['row'] = {
    key: 'lead:91', familyId: null, memberId: null, leadId: 91, name: 'Taylor Family', email: 'taylor@example.test',
    phone: '202-555-0123', children: ['Jamie'], segment: 'active', stage: 'New', flags: [], source: 'Facebook',
    firstContactOn: '2026-11-11', lastContactOn: null, trialDate: null, firstActiveOn: null, activeDays: null,
    lastActiveOn: null, daysSinceActive: null, convertedOn: null, ownerId: null, ownerName: null,
    nextAction: 'Respond to inquiry', dueOn: '2026-11-11', lostReason: null, preference: 'unknown',
    needsReply: false, review: false, version: 'row-1',
  }
  const card: SalesCard = {
    row, title: row.name, primaryContact: 'Test Taylor', businessName: '', source: row.source, closeDate: '', startDate: null,
    tags: ['trial'], stage: 'new', autoStage: 'new', status: 'open', movable: true, manual: false, lostReason: '',
    notes: 1, followUp: false, followUpFlag: false, emailReply: null,
    kinOrigin: 'imported', appointment: { id: 'trial', source: 'kin', program: 'Assessment', day: '2026-11-24', time: '17:15' },
    createdAt: '2026-11-11T14:00:00.000Z', version: 'card-1',
  }
  const student: SalesCard = {
    ...card, row: { ...row, key: 'family:92', name: 'Morgan Family' }, title: 'Morgan Family',
    kinOrigin: null, kinMatch: {matchedBy:'phone',title:'Earlier local lead',vortexFirst:true,stage:'new',status:'open'},
    stage: 'student', autoStage: 'student', status: 'won', movable: false, paymentRecorded: false, startDate: '2026-11-30',
  }
  let settings: SalesPreferences = {
    layout: 'default', fields: ['smartTags', 'owner', 'business', 'source', 'lostReason'],
    actions: ['call', 'conversations', 'tags', 'notes', 'tasks', 'appointment'],
    color: 'none', stageOrder: ['new', 'booked', 'pending', 'lost', 'student'],
    collapsed: [], hiddenStages: [], sort: 'created_desc', display: 'board',
  }
  const messages: string[] = []
  let textReply: ReplyState | null = 'unread'
  const inbound = { id: 'incoming-1', body: 'Can we try a class?', direction: 'inbound', date: '2026-11-12T13:00:00Z', status: 'received' }
  const seenThrough = { conversationId: 'thread-1', messageAt: Date.parse(inbound.date) }
  const options = { today: '2026-11-12', owners: [], stages: ['New'], reasons: ['Price'] }
  const phone = '+12025550123'
  await page.addInitScript(() => {
    localStorage.setItem('vortex_admin', 'true')
    localStorage.setItem('adminToken', 'test-account')
    localStorage.setItem('vortex-admin-info', JSON.stringify({ id: 1, isMaster: false }))
    localStorage.setItem('vortex_admin_portal', 'new-admin')
  })
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    const path = decodeURIComponent(url.pathname)
    const payload = () => route.request().postDataJSON()
    const respond = (data: unknown) => route.fulfill({ json: { success: true, data } })
    if (path === '/api/admin/access/me') return respond({
      permissions: ['members.view', 'members.edit', 'marketing.manage', 'scheduling.manage'], isMasterAdmin: false, roles: ['ADMIN'], user: { id: 1 },
    })
    if (path === leadPath) return respond({ ...options, rows: [row], page: 1, totalPages: 1, total: 1, sources: [row.source] })
    if (path === leadPath + '/' + row.key) return respond({ ...row, programs: ['Tumbling'], contacts: [], events: [], registrationIds: [91] })
    if (path === boardPath + '/settings') { settings = payload(); return respond(settings) }
    if (path === boardPath + '/cards/' + row.key + '/appointment') {
      expect(payload()).toEqual({version:card.version, appointment:{id:'trial',start:'2026-11-25T18:00'}})
      return respond({updated:true})
    }
    if (path === boardPath + '/cards/' + row.key) {
      expect(payload().version).toBe(card.version)
      Object.assign(card, payload(), { version: 'card-2', manual: true })
      if (typeof payload().followUp === 'boolean') card.followUpFlag = payload().followUp
      return respond(card)
    }
    if (path === boardPath + '/text-replies') return respond(textReply ? { [row.key]: textReply } : {})
    if (path === boardPath + '/cards/' + row.key + '/text-preference') {
      expect(payload()).toEqual({ phone, optedIn: false })
      card.smsPreference = 'opted_out'
      return respond({ smsPreference: card.smsPreference })
    }
    if (path === boardPath + '/cards/' + row.key + '/texts') {
      if (route.request().method() === 'PATCH') {
        expect(payload()).toEqual(seenThrough)
        textReply = 'seen'
        return respond({ seen: true })
      }
      if (route.request().method() === 'POST') {
        expect(payload()).toMatchObject({ phone, consentConfirmed: true, message: 'Thanks for your interest!' })
        expect(payload().requestId).toMatch(/^[\da-f-]{36}$/)
        messages.push(payload().message)
        textReply = null
        return respond({ messageId: 'message-1', status: 'pending' })
      }
      return respond({ contactId: 'contact-1', contactName: 'Test Taylor', phone, blocked: card.smsPreference === 'opted_out', sendingEnabled: true, next: null,
        smsPreference: card.smsPreference || 'opted_in', smsBodyLimit: 1550, smsOptOutFooter: 'Reply CANCEL or STOP to opt out.',
        seenMarkers: textReply ? [seenThrough] : [], items: [inbound, ...messages.map(body => ({
          id: 'message-1', body, direction: 'outbound', date: '2026-11-12T14:00:00Z', status: 'sent',
        }))] })
    }
    if (path === boardPath) {
      const status = url.searchParams.get('status')
      const cards = [card, student].filter(item => status === 'all' || status === item.status)
      return respond({
        ...options, settings, sources: [row.source], tags: card.tags, smsConnected: true, total: cards.length,
        page: 1, totalPages: 1, table: cards,
        columns: [['new', 'New Leads'], ['booked', 'Appointment Booked'], ['pending', 'Pending Sign-Up'], ['lost', 'Lost'], ['student', 'New Student']]
          .map(([id, label]) => ({ id, label, manual: true, total: cards.filter(item => item.stage === id).length, cards: cards.filter(item => item.stage === id) })),
      })
    }
    return respond([])
  })
  await page.goto('/')
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'Leads', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Action Center' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Pipeline', exact: true }).click()
  const board = page.getByRole('region', { name: 'Sales pipeline' })
  const status = board.getByRole('combobox', { name: 'Opportunity status', exact: true })
  await expect(status.getByRole('option')).toHaveText(['All opportunities', 'Open opportunities', 'Won opportunities', 'Lost opportunities', 'Abandoned opportunities'])
  await status.selectOption('won')
  await expect(board.getByText('KIN match by phone · Vortex first')).toBeVisible()
  await expect(board.getByText('No payment recorded')).toBeVisible()
  await expect(board.getByRole('region', { name: 'New Student' }).getByTestId('sales-card')).toContainText('Nov 30, 2026')
  await status.selectOption('open')
  const first = board.getByRole('region', { name: 'New Leads' }).getByTestId('sales-card')
  await expect(first).toContainText('Facebook')
  await first.getByRole('button', { name: 'KIN · Nov 24, 2026 · 5:15 PM' }).click()
  const appointments = page.getByRole('dialog', { name: 'Appointments · Taylor Family' })
  await expect(appointments).toContainText('Assessment · KIN · Nov 24, 2026 · 5:15 PM')
  await appointments.getByRole('button', { name: 'Cancel KIN appointment' }).click()
  await appointments.getByRole('button', { name: 'Keep appointment' }).click()
  await appointments.getByLabel(/New trial time/).fill('2026-11-25T18:00')
  await appointments.getByRole('button', { name: 'Reschedule in KIN' }).click()
  await expect(appointments).toBeHidden()
  await expect(first.getByRole('img', { name: 'Unread message awaiting reply' })).toHaveCSS('background-color', 'rgb(23, 128, 68)')
  await expect(first.getByText('Value', { exact: true })).toHaveCount(0)

  await first.getByRole('button', { name: 'Taylor Family' }).click()
  const details = page.getByRole('dialog', { name: 'Taylor Family' })
  const stage = details.getByRole('combobox', { name: 'Stage', exact: true })
  await expect(stage.getByRole('option')).toHaveText(['New Leads', 'Appointment Booked', 'Pending Sign-Up', 'Lost', 'New Student'])
  await details.getByRole('checkbox', { name: 'Flag for follow-up' }).check()
  await details.getByRole('button', { name: 'Save opportunity' }).click()
  await expect(first.getByRole('img', { name: 'Follow-up flagged' })).toHaveCSS('background-color', 'rgb(190, 40, 54)')
  const booked = board.getByRole('region', { name: 'Appointment Booked' }).getByTestId('sales-card')
  await first.dragTo(board.getByRole('button', { name: 'Collapse Appointment Booked' }))
  await expect(booked.getByRole('img', { name: 'Follow-up flagged' })).toBeVisible()
  await booked.dragTo(board.getByRole('button', { name: 'Collapse New Leads' }))
  await expect(first.getByRole('img', { name: 'Unread message awaiting reply' })).toBeVisible()

  await first.getByRole('button', { name: 'Conversations' }).click()
  const texts = page.getByRole('dialog', { name: 'Conversations · Taylor Family' })
  await expect(texts.getByText(inbound.body)).toBeVisible()
  await expect(first.getByRole('img', { name: 'Seen message awaiting reply', includeHidden: true })).toHaveCSS('background-color', 'rgb(36, 103, 192)')
  await texts.getByLabel('Text message').fill('Thanks for your interest!')
  await texts.getByRole('checkbox', { name: 'This text is about the inquiry or trial.' }).check()
  await texts.getByRole('button', { name: 'Send text' }).click()
  await expect(texts.getByText('Thanks for your interest!')).toBeVisible()
  expect(messages).toHaveLength(1)
  await texts.getByRole('button', { name: 'Close Conversations · Taylor Family' }).click()
  await expect(first.getByRole('img', { name: /message awaiting reply/ })).toHaveCount(0)
  await first.getByRole('button', { name: 'Conversations' }).click()
  await texts.getByRole('button', { name: 'Record SMS opt-out' }).click()
  await expect(texts.getByText('This number opted out of Vortex texts.')).toBeVisible()
  await expect(texts.getByRole('button', { name: 'Send text' })).toHaveCount(0)
  await texts.getByRole('button', { name: 'Close Conversations · Taylor Family' }).click()
  await expect(first.getByText('SMS opted out')).toBeVisible()

  await board.getByRole('button', { name: 'Pipeline settings' }).click()
  const configuration = page.getByRole('dialog', { name: 'Sales pipeline settings' })
  await configuration.getByRole('combobox', { name: 'Card layout', exact: true }).selectOption('compact')
  await configuration.getByRole('button', { name: 'Columns', exact: true }).click()
  await configuration.getByRole('checkbox', { name: 'Show New Leads' }).uncheck()
  await configuration.getByRole('button', { name: 'Apply settings' }).click()
  await expect(board.getByRole('region', { name: 'New Leads' })).toHaveCount(0)
  expect(settings.hiddenStages).toEqual(['new'])
  await page.getByRole('button', { name: 'Action Center' }).click()
  await page.getByRole('button', { name: 'Pipeline', exact: true }).click()
  await expect(board.getByRole('region', { name: 'Appointment Booked' })).toBeVisible()
  await expect(board.getByRole('region', { name: 'New Leads' })).toHaveCount(0)
  await board.getByRole('button', { name: 'List', exact: true }).click()
  await expect(board.getByRole('table')).toContainText('New Leads')
  await board.getByRole('button', { name: 'Pipeline settings' }).click()
  await configuration.getByRole('button', { name: 'Columns', exact: true }).click()
  await configuration.getByRole('checkbox', { name: 'Show New Leads' }).check()
  await configuration.getByRole('button', { name: 'Apply settings' }).click()
  await board.getByRole('button', { name: 'Board', exact: true }).click()
  await expect(first).toHaveAttribute('data-layout', 'compact')
  await first.getByRole('button', { name: 'Taylor Family' }).click()
  const outcome = details.getByRole('combobox', { name: 'Status', exact: true })
  await outcome.selectOption('won')
  await expect(stage).toHaveValue('student')
  await stage.selectOption('lost')
  await expect(outcome).toHaveValue('lost')
  await outcome.selectOption('open')
  await expect(stage).toHaveValue('new')
  await outcome.selectOption('lost')
  await expect(stage).toHaveValue('lost')
  await details.getByRole('textbox', { name: 'Lost reason' }).fill('Price')
  await details.getByRole('button', { name: 'Save opportunity' }).click()
  await status.selectOption('lost')
  await expect(board.getByRole('region', { name: 'Lost', exact: true }).getByTestId('sales-card')).toContainText('Price')
  await board.getByRole('button', { name: 'List', exact: true }).click()
  await expect(board.getByRole('table')).toContainText('Taylor Family')
  await page.getByRole('button', { name: 'Action Center' }).click()
  await expect(page.getByRole('button', { name: 'Taylor Family', exact: true })).toBeVisible()
  await expect(page.locator('.lead-family').getByText('New', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Pipeline', exact: true }).click()
  await status.selectOption('lost')
  await expect(board.getByRole('table')).toContainText('Taylor Family')
})
