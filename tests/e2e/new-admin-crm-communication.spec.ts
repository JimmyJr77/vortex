import { expect, test } from '@playwright/test'

test('CRM reviews and records follow-ups and consent through mocked API calls', async ({ page }) => {
  const crmPath = '/api/admin/new-admin/crm'
  const email = 'family@example.test'
  const target = { kind: 'lead', id: 52 }
  const person = { ...target, name: 'Example Parent', email, phone: null, age: null, dateOfBirth: null,
    familyId: null, familyName: null, status: 'lead', enrolled: false, familyActive: false, familyEnrolled: false,
    leadStatus: 'new', archived: false, childCount: 0, memberCount: 0, updatedAt: null }
  const emptyPage = { rows: [], total: 0, page: 1, pageSize: 25, totalPages: 0 }
  const subject = 'Welcome to Vortex'
  const at = '2026-12-10T16:00:00.000Z'
  let sendingEnabled = false
  let optedIn = false
  let sent = 0

  await page.addInitScript(() => {
    localStorage.setItem('vortex_admin', 'true')
    localStorage.setItem('adminToken', 'crm-test-token')
    localStorage.setItem('vortex-admin-info', JSON.stringify({ id: 1, name: 'Example Admin' }))
    localStorage.setItem('vortex_admin_portal', 'new-admin')
  })

  // Every API request is intercepted. The send response and its history are simulated.
  await page.route('**/api/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    let data: unknown = []
    if (path === '/api/admin/access/me') data = { isMasterAdmin: false, permissions: ['members.view', 'members.edit', 'marketing.manage'] }
    if (path === crmPath) data = { ...emptyPage, rows: [person], total: 1, totalPages: 1 }
    if (path === `${crmPath}/lead/52`) data = { person, children: [], people: [], inquiries: [], classes: emptyPage }
    if (path === `${crmPath}/lead/52/communications`) {
      if (request.method() === 'PATCH') {
        expect(request.postDataJSON()).toEqual({ email, status: 'opted_in', evidence: 'Confirmed by reply' })
        optedIn = true
      }
      const preference = optedIn ? { status: 'opted_in', source: 'staff', at, evidence: 'Confirmed by reply', recordedBy: 'Example Admin' }
        : { status: 'unknown', source: null, at: null }
      const history = sent ? [{ id: 88, variant: 'inquiry', subject, email, status: 'accepted', sentAt: at, createdAt: at,
        sentBy: 'Example Admin', clicks: [{ key: 'free_trial_02', at }] }] : []
      const outcomes = sent ? [
        { id: 'before-send', type: 'trial_booked', occurredAt: '2026-12-09T16:00:00Z', memberName: 'Example Athlete', label: 'Earlier class' },
        { id: 'after-send', type: 'trial_booked', occurredAt: '2026-12-10T17:00:00Z', memberName: 'Example Athlete', label: 'Tornadoes' },
      ] : []
      data = { email, preference, preferences: optedIn ? [preference] : [], history, outcomes }
    }
    if (path === `${crmPath}/follow-up/review`) {
      expect(request.postDataJSON()).toEqual({ variant: 'inquiry', targets: [target] })
      data = { reviewId: 'review-fixture', variant: 'inquiry', subject, html: '<h1>Thanks for asking about Vortex</h1>',
        recipients: [{ ...target, name: person.name, email, eligible: optedIn }], expiresAt: null, sendingEnabled }
    }
    if (path === `${crmPath}/follow-up/send`) {
      expect(sendingEnabled).toBe(true)
      expect(request.postDataJSON()).toEqual({ reviewId: 'review-fixture' })
      sent += 1
      data = { recipients: [{ ...target, email, status: 'accepted' }] }
    }
    await route.fulfill({ json: { success: true, data } })
  })

  await page.goto('/')
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'CRM', exact: true }).click()
  await page.getByRole('button', { name: person.name, exact: true }).click()
  const details = page.getByRole('dialog', { name: person.name })
  await expect(details.getByText('No preference recorded', { exact: true })).toBeVisible()
  await details.getByRole('button', { name: 'Record opt-in', exact: true }).click()
  await details.getByRole('textbox', { name: 'How did the recipient give this preference?' }).fill('Confirmed by reply')
  await details.getByRole('button', { name: 'Save preference' }).click()
  await expect(details.getByText('Email preference saved.')).toBeVisible()
  await expect(details.getByText('Opted in', { exact: true }).first()).toBeVisible()

  await details.getByRole('button', { name: 'Prepare follow-up' }).click()
  await details.getByRole('button', { name: 'Review recipients' }).click()
  await expect(details.getByRole('button', { name: 'Send to 1 recipient' })).toBeDisabled()
  await details.getByRole('button', { name: 'Preview email' }).click()
  await expect(details.frameLocator('iframe').getByRole('heading', { name: 'Thanks for asking about Vortex' })).toBeVisible()
  expect(sent).toBe(0)

  sendingEnabled = true
  await details.getByRole('button', { name: 'Review recipients' }).click()
  await details.getByRole('button', { name: 'Send to 1 recipient' }).click()
  expect(sent).toBe(1)
  await expect(details.getByText('Send results')).toBeVisible()
  await details.getByText('1 link requested', { exact: true }).click()
  await expect(details.getByText(/Free trial ·/)).toBeVisible()
  await expect(details.getByText(/A link request can come from an email security scan/)).toBeVisible()
  await details.getByText('1 event', { exact: true }).click()
  await expect(details.getByText('Example Athlete · Tornadoes', { exact: true })).toBeVisible()
  await expect(details.getByText('Earlier class')).toHaveCount(0)
})

test('the CRM Leads view records trial attendance and prepares the selected recipients', async ({ page }) => {
  const base = '/api/admin/new-admin'
  const empty = { rows: [], total: 0, page: 1, pageSize: 25, totalPages: 0 }
  const lead = { id: 51, firstName: 'Morgan', lastName: 'Example', email: 'morgan@example.test',
    status: 'new', contacted: false, followUp: false, freeTrials: [] }
  let attended = false
  let reviewCount = 0
  await page.addInitScript(() => {
    localStorage.setItem('vortex_admin', 'true')
    localStorage.setItem('adminToken', 'crm-test-token')
    localStorage.setItem('vortex_admin_portal', 'new-admin')
  })
  await page.route('**/api/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    let data: unknown = []
    if (path === '/api/admin/access/me') data = { isMasterAdmin: true, permissions: [] }
    if (path === `${base}/crm`) data = empty
    if (path === `${base}/leads`) data = { ...empty, rows: [lead], total: 1, totalPages: 1 }
    if (path === `${base}/crm/lead/51`) data = { lifecycleTotal: 1, lifecyclePage: 1, lifecyclePageSize: 25,
      lifecycleEvents: [{ id: 'trial:61', type: attended ? 'trial_attended' : 'trial_booked',
        occurredAt: '2026-12-12', label: 'Tornadoes', memberId: 72, memberName: 'Example Athlete',
        bookingId: 61, canMarkAttended: !attended }] }
    if (path === `${base}/crm/trials/61/attendance`) {
      expect(request.method()).toBe('PATCH')
      attended = true
      data = { bookingId: 61, status: 'attended' }
    }
    if (path === `${base}/crm/follow-up/review`) {
      reviewCount += 1
      expect(request.postDataJSON()).toEqual({ variant: 'trial', targets: [{ kind: 'lead', id: 51 }] })
      data = { reviewId: 'review-fixture', variant: 'trial', subject: 'Thanks for trying Vortex', html: '<p>Email preview</p>',
        recipients: [{ kind: 'lead', id: 51, name: 'Morgan Example', email: lead.email, eligible: attended }],
        expiresAt: null, sendingEnabled: false }
    }
    expect(path).not.toBe(`${base}/crm/follow-up/send`)
    await route.fulfill({ json: { success: true, data } })
  })
  await page.goto('/')
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'CRM', exact: true }).click()
  await page.getByRole('group', { name: 'CRM views' }).getByRole('button', { name: 'Leads', exact: true }).click()
  await page.getByRole('button', { name: 'Morgan Example', exact: true }).click()
  await page.getByRole('button', { name: 'Lifecycle', exact: true }).click()
  await page.getByRole('button', { name: 'Mark attended', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Lifecycle history' }).getByText('Trial attended')).toBeVisible()
  await page.getByRole('button', { name: 'Close Notes · Morgan Example', exact: true }).click()
  await page.getByRole('checkbox', { name: 'Select Morgan Example for email' }).check()
  await page.getByRole('button', { name: 'Review follow-up (1)', exact: true }).click()
  await page.getByLabel('Email template').selectOption('trial')
  await page.getByRole('button', { name: 'Review recipients', exact: true }).click()
  await expect(page.getByText('Thanks for trying Vortex', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Send to 1 recipient', exact: true })).toBeDisabled()
  expect(reviewCount).toBe(1)
})
