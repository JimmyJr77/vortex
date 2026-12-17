import { expect, test, type Page } from '@playwright/test'
import type { PipelineMetrics, PipelineRow } from '../../src/components/newAdmin/leadPipelineTypes'

const path = '/api/admin/new-admin/lead-pipeline'
const measurements: PipelineMetrics = {
  families: 20, inquiries: 12, trialsBooked: 8, trialsAttended: 6, converted: 7, direct: 3, reactivated: 2,
  leadConversions: 4, prospectFamilies: 16, inquiryToTrial: 6, inquiryConversions: 4, activeToday: 3, former: 4,
  archivedCount: 1, unassigned: 5, signupIncomplete: 2, overdue: 1, trialConversions: 3,
  firstResponseHours: 4, daysToConversion: 13.2, revenue: 4500,
  bySource: [{ name: 'Open house', count: 10, converted: 3 }], byProgram: [], byAge: [],
  byLoss: [{ name: 'Schedule', count: 4, converted: 0 }], byStaff: [{ name: 'Taylor', count: 8, converted: 6 }],
}
function record(overrides: Partial<PipelineRow> = {}): PipelineRow {
  return {
    key: 'family:4', familyId: 4, memberId: 2, leadId: 91, name: 'Rivera Family', email: 'adult@example.test',
    phone: '2025550123', children: ['Sam', 'Lily'], segment: 'active', stage: 'Trial attended', flags: [],
    source: 'Open house', firstContactOn: '2026-11-10', lastContactOn: '2026-11-12', trialDate: '2026-11-13',
    firstActiveOn: null, activeDays: null, lastActiveOn: null, daysSinceActive: null, convertedOn: null, ownerId: null, ownerName: null, nextAction: 'Help with signup',
    dueOn: '2026-11-14', lostReason: null, preference: 'opted_out', needsReply: false, review: false, version: 'revision-1', ...overrides,
  }
}
const fullAccess = ['members.view', 'members.edit', 'scheduling.manage', 'marketing.manage', 'billing.view']
async function open(page: Page, permissions = fullAccess, overrides: Partial<PipelineRow> = {}) {
  const writes: Array<Record<string,string>> = []
  const emailReviews: unknown[] = []
  const emailSends: unknown[] = []
  const requests: URLSearchParams[] = []
  const active = record(overrides)
  const former = record({ key: 'family:9', familyId: 9, memberId: null, leadId: null, name: 'Morgan Family',
    segment: 'former', stage: 'Former family', firstActiveOn: '2024-01-01', activeDays: 125, daysSinceActive: 925, lastActiveOn: '2024-05-04', needsReply: false })
  const archived = record({ ...former, key: 'family:67', familyId: 67, name: 'Archived Family', flags: ['Archived account'], stage: 'Archived' })
  const paused = record({ ...former, key: 'family:68', familyId: 68, name: 'Paused Family', flags: ['Paused'], stage: 'Paused' })
  const returning = record({ ...former, key: 'family:69', familyId: 69, name: 'Returning Family', flags: ['Upcoming start'], stage: 'Confirmed future start' })
  const review = record({key: 'booking:99', familyId: null, memberId: null, leadId: null, name: 'Casey Unknown',
    review: true, segment: 'review', stage: 'Review', needsReply: false})
  const converted = record({key: 'family:12', familyId: 12, name: 'Hunter Family', segment: 'converted',
    stage: 'Future start', convertedOn: '2026-11-15', nextAction: null, dueOn: null, needsReply: false})
  await page.addInitScript(() => {
    localStorage.setItem('vortex_admin', 'true')
    localStorage.setItem('adminToken', 'test-account')
    localStorage.setItem('vortex-admin-info', JSON.stringify({ id: 1, isMaster: false }))
    localStorage.setItem('vortex_admin_portal', 'new-admin')
  })
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    const pathname = decodeURIComponent(url.pathname)
    const json = (data: unknown) => route.fulfill({ json: { success: true, data } })
    if (pathname === '/api/admin/access/me') return json({ permissions, isMasterAdmin: false, roles: ['ADMIN'], user: { id: 1 } })
    if (pathname === '/api/admin/new-admin/crm/follow-up/review') {
      const review = route.request().postDataJSON()
      emailReviews.push(review)
      const isTrial = review.variant === 'trial'
      return json({reviewId: isTrial ? 'trial-review' : null, variant: review.variant,
        subject: isTrial ? 'Thanks for trying Vortex' : 'Thanks for your interest in Vortex',
        html: '<h1>Vortex newsletter</h1>', sendingEnabled: false,
        recipients: [{kind:'family',id:4,name:active.name,email:active.email,eligible:isTrial,
          reason:isTrial ? null : 'This contact is past the inquiry stage.'}]})
    }
    if (pathname === '/api/admin/new-admin/crm/follow-up/send') {
      emailSends.push(route.request().postDataJSON())
      return json({ recipients: [] })
    }
    if (pathname.startsWith('/api/admin/new-admin/crm')) {
      const person = { id:4, kind:'family', name:'Rivera Family', familyId:4, leadStatus:null, status:'active',
        enrolled:false, archived:false, memberCount:3, childCount:2, updatedAt:'2026-11-10' }
      if (pathname.endsWith('/crm')) return json({rows:[person],total:1,page:1,totalPages:1})
      if (pathname.endsWith('/communications')) return json({email:active.email,preference:{status:'opted_out'},preferences:[],history:[]})
      return json({person, children:[], people:[], inquiries:[], classes:{rows:[],total:0,totalPages:0,page:1}})
    }
    if (pathname === path) {
      requests.push(url.searchParams)
      const byView: Record<string, PipelineRow[]> = {
        actions: [active], active: [active].filter(row => row.segment === 'active'), lost: [active].filter(row => row.segment === 'lost'),
        former: [former, archived, paused, returning], review: [review], converted: [converted], all: [active, former, review, converted],
      }
      const rows = byView[url.searchParams.get('view')!] || []
      return json({ rows, page: 1, pageSize: 25, total: rows.length, totalPages: 1,
        today: '2026-11-15', counts: Object.fromEntries(Object.entries(byView).map(([key, rows]) => [key, rows.length])),
        owners: [{id: 1, name: 'Taylor'}], stages: ['New', 'Connected', 'Trial attended'], sources: ['Open house'],
        reasons: ['Schedule', 'Price', 'Other'], analytics: measurements })
    }
    if (pathname === '/api/admin/new-admin/families') return json({rows:[{id:4,name:'Rivera Family',peopleCount:3,enrolled:false}],page:1,totalPages:1})
    if (pathname.startsWith(path + '/')) {
      const row = [active, former, archived, paused, returning, review, converted].find(item => pathname.includes('/' + item.key))!
      if (route.request().method() === 'POST') {
        const change = route.request().postDataJSON()
        writes.push(change)
        if (change.action === 'lost') Object.assign(row, {segment: 'lost', lostReason: change.reason, stage: 'Lost'})
        if (change.action === 'reopen') Object.assign(row, {segment: 'active', lostReason: null, stage: 'New'})
        if (change.action === 'schedule') Object.assign(row, {nextAction: change.nextAction, dueOn: change.dueOn})
        if (change.action === 'assign') Object.assign(row, {ownerId: change.ownerId, ownerName: 'Taylor'})
        row.version = 'revision-' + (writes.length + 1)
        return json(row)
      }
      return json({ ...row, lead: null, programs: ['Tumbling'], registrationIds: [91, 102],
        contacts: [{name: 'Test Guardian', email: 'adult@example.test', phone: null}],
        events: [{id:'trial:1',at:'2026-11-13',label:'Trial attended',detail:'Sam attended Foundations',actor:'Taylor'}] })
    }
    return json([])
  })
  await page.goto('/')
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name:'Leads', exact:true }).click()
  await expect(page.getByRole('button', { name: 'Rivera Family', exact:true })).toBeVisible()
  return {writes, requests, emailReviews, emailSends}
}

test('household queues expose a single shared record, aging, open actions and confirmed enrollment safeguards', async ({ page }) => {
  const {requests, writes} = await open(page)
  const button = (name: string) => page.getByRole('button', {name, exact:true})
  await expect(button('Action Center')).toHaveAttribute('aria-pressed','true')
  await expect(page.getByText('Sam · Lily')).toHaveCount(1)
  await expect(page.getByText('Opted out')).toBeVisible()
  await expect(page.getByText('Overdue · Nov 14, 2026')).toBeVisible()
  await button('Rivera Family').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Sam attended Foundations')
  await expect(dialog).toContainText('#91, #102')
  await expect(dialog).toContainText('Test Guardian')
  await page.keyboard.press('Escape')
  await button('Former Families').click()
  await expect(page.getByText('925 days since active')).toHaveCount(4)
  await button('Morgan Family').click()
  await expect(dialog).toContainText('First active · Jan 1, 2024')
  await expect(dialog).toContainText('Total enrolled · 125 days')
  await expect(dialog).toContainText('Last active · May 4, 2024')
  await page.keyboard.press('Escape')
  for (const type of ['Archived', 'Paused', 'Returning']) {
    await button('Actions for ' + type + ' Family').click()
    await expect(button('Schedule follow-up')).toHaveCount(0)
    await expect(button('Post-inquiry follow-up email')).toHaveCount(0)
    await expect(button('Post-trial follow-up email')).toHaveCount(0)
    await expect(button('Mark lost')).toHaveCount(0)
    await expect(button('Add internal note')).toHaveCount(type === 'Archived' ? 0 : 1)
    await page.keyboard.press('Escape')
  }
  await page.getByRole('combobox', {name:'Time since active'}).selectOption('731-')
  await expect.poll(()=>requests.at(-1)?.get('ageMinDays')).toBe('731')
  expect(requests.at(-1)?.has('ageMaxDays')).toBe(false)
  await button('Converted').click()
  await button('Actions for Hunter Family').click()
  await expect(dialog).toContainText('Confirmed enrollment has closed recruitment')
  await expect(button('Send enrollment invitation')).toHaveCount(0)
  await expect(button('Mark lost')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await button('Active Leads').click()
  await button('Actions for Rivera Family').click()
  await expect(button('Send enrollment invitation')).toHaveCount(0)
  await expect(button('Book free trial')).toBeVisible()
  expect(writes).toEqual([])
})

test('Actions opens each branded follow-up directly and schedules a staff reminder with sending disabled', async ({ page }) => {
  const { writes, emailReviews, emailSends } = await open(page, fullAccess, {preference:'opted_in'})
  const dialog = page.getByRole('dialog')
  const openTemplate = async (name: string) => {
    await page.getByRole('button', {name:'Actions for Rivera Family', exact:true}).click()
    await dialog.getByRole('button', {name, exact:true}).click()
    await expect(page.getByRole('dialog', {name, exact:true})).toBeVisible()
    await expect(dialog.getByRole('combobox', {name:'Email template'})).toHaveCount(0)
    await dialog.getByRole('button', {name:'Review recipients'}).click()
  }

  await openTemplate('Post-inquiry follow-up email')
  await expect(dialog).toContainText('This contact is past the inquiry stage.')
  await page.keyboard.press('Escape')
  await openTemplate('Post-trial follow-up email')
  await expect(dialog).toContainText('Thanks for trying Vortex')
  await dialog.getByRole('button', {name:'Preview email'}).click()
  await expect(dialog.frameLocator('iframe').getByRole('heading', {name:'Vortex newsletter'})).toBeVisible()
  await expect(dialog.getByRole('button', {name:'Send to 1 recipient'})).toBeDisabled()
  await expect(dialog).toContainText('Follow-up sending is disabled.')
  expect(emailReviews).toEqual([
    {variant:'inquiry',targets:[{kind:'family',id:4}]},
    {variant:'trial',targets:[{kind:'family',id:4}]},
  ])

  await dialog.getByRole('button', {name:'Schedule staff reminder'}).click()
  await expect(dialog.getByLabel('Next action')).toHaveValue('Review post-trial follow-up email')
  await dialog.getByLabel('Due date').fill('2026-11-24')
  await dialog.getByRole('button', {name:'Save reminder'}).click()
  await expect(page.getByRole('listitem').getByText('Review post-trial follow-up email')).toBeVisible()
  expect(writes).toEqual([{action:'schedule',version:'revision-1',nextAction:'Review post-trial follow-up email',dueOn:'2026-11-24'}])
  expect(emailSends).toEqual([])
})

test('staff schedule, assign, record activity, lose and reopen a family with versioned actions', async ({ page }) => {
  const { writes } = await open(page)
  const button = (name: string) => page.getByRole('button', {name, exact:true})
  const choose = async (label:string) => {
    await button('Actions for Rivera Family').click()
    await button(label).click()
  }
  await button('Active Leads').click()
  await choose('Assign staff')
  await page.getByLabel('Assigned to').selectOption('1')
  await button('Save action').click()
  await expect(page.getByRole('listitem').getByText('Taylor', {exact:true})).toBeVisible()
  await choose('Schedule follow-up')
  await page.getByLabel('Next action').fill('Check registration status')
  await page.getByLabel('Due date').fill('2026-11-24')
  await button('Save action').click()
  await expect(page.getByText('Check registration status')).toBeVisible()
  await choose('Complete task')
  await expect(page.getByRole('dialog')).toContainText('Check registration status')
  await button('Save action').click()
  await choose('Log phone call')
  await page.getByLabel('Details', {exact:true}).fill('Guardian asked for Tuesday')
  await button('Save action').click()
  await choose('Add internal note')
  await page.getByLabel('Internal note', {exact:true}).fill('Check availability first')
  await button('Save action').click()
  await choose('Mark lost')
  await button('Mark lost').click()
  expect(writes).toHaveLength(5)
  await page.getByLabel('Reason for loss').selectOption('Other')
  await expect(button('Mark lost')).toBeDisabled()
  await page.getByLabel('Reason for loss').selectOption('Schedule')
  await button('Mark lost').click()
  await expect(page.getByText('No families in this list.')).toBeVisible()
  await button('Lost').click()
  await expect(page.getByText('Lost · Schedule')).toBeVisible()
  await choose('Reopen opportunity')
  await button('Save action').click()
  await expect(page.getByText('No families in this list.')).toBeVisible()
  expect(writes).toEqual([
    { action: 'assign', version: 'revision-1', ownerId: 1 },
    { action: 'schedule', version: 'revision-2', nextAction: 'Check registration status', dueOn: '2026-11-24' },
    { action: 'complete', version: 'revision-3' },
    { action: 'call', version: 'revision-4', note: 'Guardian asked for Tuesday', occurredOn: '2026-11-15' },
    { action: 'note', version: 'revision-5', note: 'Check availability first' },
    { action: 'lost', version: 'revision-6', reason: 'Schedule' },
    { action: 'reopen', version: 'revision-7' },
  ])
})

test('unresolved bookings require a family match and an explanation before linking', async ({page})=>{
  const {writes}=await open(page)
  const button = (name: string) => page.getByRole('button', {name, exact:true})
  await button('Needs review').click()
  await button('Actions for Casey Unknown').click()
  await expect(button('Team email')).toHaveCount(0)
  await expect(button('Post-inquiry follow-up email')).toHaveCount(0)
  await expect(button('Post-trial follow-up email')).toHaveCount(0)
  await button('Link to existing family').click()
  await expect(button('Confirm family link')).toBeDisabled()
  await page.getByLabel('Find family').fill('Rivera')
  await button('Select family #4').click()
  await expect(button('Confirm family link')).toBeDisabled()
  await page.getByLabel('How did you verify the family?').fill('Verified by guardian')
  await button('Confirm family link').click()
  await expect.poll(()=>writes.length).toBe(1)
  expect(writes[0]).toEqual({action:'link',familyId:4,version:'revision-1',note:'Verified by guardian'})
})

test('analytics separates direct conversions and respects billing permissions on small screens',async ({page})=>{
  const {writes}=await open(page,['members.view'])
  const button = (name: string) => page.getByRole('button', {name, exact:true})
  await page.setViewportSize({width:390,height:844})
  await expect(button('Add lead')).toHaveCount(0)
  await expect(button('Inbox')).toHaveCount(0)
  await button('Actions for Rivera Family').click()
  await expect(button('Add internal note')).toHaveCount(0)
  await expect(button('Post-inquiry follow-up email')).toHaveCount(0)
  await expect(button('Post-trial follow-up email')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await button('Analytics').click()
  await expect(page.getByText('25%',{exact:true})).toBeVisible()
  await expect(page.getByText('Net payments from converted families')).toHaveCount(0)
  await button('Loss reason').click()
  await expect(page.getByRole('table',{name:'Loss reason'})).toContainText('Schedule')
  await button('Staff activity').click()
  await expect(page.getByRole('table',{name:'Staff activity'})).toContainText('75%')
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy()
  expect(writes).toHaveLength(0)
})

test('CRM opens the same household timeline and actions through the Leads sidebar', async ({page}) => {
  await open(page)
  const navigation = page.getByRole('navigation', { name: 'Admin sections' })
  await navigation.getByRole('button', { name: 'CRM', exact:true }).click()
  await page.getByRole('button',{ name:'Rivera Family', exact:true }).click()
  await page.getByRole('button',{ name:'Open lead timeline' }).click()
  await expect(navigation.getByRole('button',{ name:'Leads', exact:true })).toHaveAttribute('aria-current','page')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Sam attended Foundations')
  await dialog.getByRole('button',{ name:'Actions for Rivera Family' }).click()
  await expect(dialog.getByRole('button',{name:'Log phone call'})).toBeVisible()
})
