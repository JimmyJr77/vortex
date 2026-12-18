import { expect, test } from '@playwright/test'
import type { SalesCard, SalesPreferences } from '../../src/components/newAdmin/leadSalesTypes'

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
    row, title: row.name, primaryContact: 'Test Taylor', businessName: '', source: row.source, closeDate: '',
    tags: ['trial'], stage: 'new', autoStage: 'new', status: 'open', movable: true, manual: false, lostReason: '',
    notes: 1, unread: 0, appointment: null, createdAt: '2026-11-11T14:00:00.000Z', version: 'card-1',
  }
  let settings: SalesPreferences = {
    layout: 'default', fields: ['smartTags', 'owner', 'business', 'source', 'lostReason'],
    actions: ['call', 'conversations', 'tags', 'notes', 'tasks', 'appointment'],
    color: 'none', stageOrder: ['new', 'hot', 'lost_no_sale'], collapsed: [], sort: 'created_desc', display: 'board',
  }
  const messages: string[] = []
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
      permissions: ['members.view', 'members.edit', 'marketing.manage'], isMasterAdmin: false, roles: ['ADMIN'], user: { id: 1 },
    })
    if (path === leadPath) return respond({ ...options, rows: [row], page: 1, totalPages: 1, total: 1, sources: [row.source] })
    if (path === leadPath + '/' + row.key) return respond({ ...row, programs: ['Tumbling'], contacts: [], events: [], registrationIds: [91] })
    if (path === boardPath + '/settings') { settings = payload(); return respond(settings) }
    if (path === boardPath + '/cards/' + row.key) {
      expect(payload().version).toBe(card.version)
      Object.assign(card, payload(), { version: 'card-2', manual: true })
      return respond(card)
    }
    if (path === boardPath + '/cards/' + row.key + '/texts') {
      if (route.request().method() === 'POST') {
        expect(payload()).toMatchObject({ contactId: 'contact-1', phone, message: 'Thanks for your interest!' })
        expect(payload().requestId).toMatch(/^[\da-f-]{36}$/)
        messages.push(payload().message)
        return respond({ messageId: 'message-1', status: 'pending' })
      }
      return respond({ contactId: 'contact-1', contactName: 'Test Taylor', phone, blocked: false, unread: 0, next: null,
        items: messages.map(body => ({ id: 'message-1', body, direction: 'outbound', date: '2026-11-12T14:00:00Z', status: 'sent' })) })
    }
    if (path === boardPath) {
      const cards = (url.searchParams.get('status') === 'all' || url.searchParams.get('status') === card.status) ? [card] : []
      return respond({
        ...options, settings, sources: [row.source], tags: card.tags, smsConnected: true, total: cards.length,
        page: 1, totalPages: 1, table: cards,
        columns: [['new', 'New Leads'], ['hot', 'Hot Leads'], ['lost_no_sale', 'Lost | No Sale']]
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
  const first = board.getByRole('region', { name: 'New Leads' }).getByTestId('sales-card')
  await expect(first).toContainText('Facebook')
  await expect(first.getByText('Value', { exact: true })).toHaveCount(0)

  await first.getByRole('button', { name: 'Taylor Family' }).click()
  const details = page.getByRole('dialog', { name: 'Taylor Family' })
  await details.getByRole('combobox', { name: 'Stage', exact: true }).selectOption('hot')
  await details.getByRole('button', { name: 'Save opportunity' }).click()
  const hot = board.getByRole('region', { name: 'Hot Leads' }).getByTestId('sales-card')
  await expect(hot).toContainText('Taylor Family')
  await hot.dragTo(board.getByRole('button', { name: 'Collapse New Leads' }))
  await expect(first).toContainText('Taylor Family')
  await first.dragTo(board.getByRole('button', { name: 'Collapse Hot Leads' }))
  await expect(hot).toContainText('Taylor Family')

  await hot.getByRole('button', { name: 'Conversations' }).click()
  const texts = page.getByRole('dialog', { name: 'Conversations · Taylor Family' })
  await texts.getByLabel('Text message').fill('Thanks for your interest!')
  await texts.getByRole('button', { name: 'Send text' }).click()
  await expect(texts.getByText('Thanks for your interest!')).toBeVisible()
  expect(messages).toHaveLength(1)
  await texts.getByRole('button', { name: 'Close Conversations · Taylor Family' }).click()

  await board.getByRole('button', { name: 'Pipeline settings' }).click()
  const configuration = page.getByRole('dialog', { name: 'Sales pipeline settings' })
  await configuration.getByRole('combobox', { name: 'Card layout', exact: true }).selectOption('compact')
  await configuration.getByRole('button', { name: 'Apply settings' }).click()
  await expect(hot).toHaveAttribute('data-layout', 'compact')
  await board.getByRole('button', { name: 'List', exact: true }).click()
  await expect(board.getByRole('table')).toContainText('Hot Leads')
  await page.getByRole('button', { name: 'Action Center' }).click()
  await expect(page.getByRole('button', { name: 'Taylor Family', exact: true })).toBeVisible()
  await expect(page.locator('.lead-family').getByText('New', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Pipeline', exact: true }).click()
  await expect(board.getByRole('table')).toContainText('Taylor Family')
})
