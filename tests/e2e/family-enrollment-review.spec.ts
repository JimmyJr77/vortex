import { expect, test, type Page } from '@playwright/test'

const fixture = '/tests/e2e/fixtures/family-enrollment-review.html'
const person = (id: number, first: string, adult: boolean, edit: boolean) => ({ id, first_name: first, last_name: 'Parent', date_of_birth: adult ? '1985-01-01' : '2016-04-01', address: '42 First Lane', billing_street: '42 First Lane', billing_city: 'Athens', billing_state: 'GA', billing_zip: '30601', phone: null, email: adult ? `${first.toLowerCase()}@example.test` : null, can_edit: edit, is_adult: adult })
const selection = { memberId: 3, programsId: 1, classEventId: 1, formId: 1, slotGroupId: 1, timeSlotId: 1, classLabel: 'Youth class', scheduleLabel: 'Monday 16:00–17:00', enrollmentStartDate: '2030-01-07' }
const template = { id: 1, name: 'Required release', version: 'v1', body: 'Release terms', waiver_type: 'RELEASE_OF_LIABILITY', is_required: true, acceptance_id: null }

async function setup(page: Page, options: { signed?: boolean; viewer?: number } = {}) {
  const writes: Array<{ path: string; body: Record<string, unknown> }> = []
  let payer = 1
  const packet = { people: [person(1,'First',true,true),person(2,'Second',true,false),person(3,'Child',false,true)], payerMemberId: payer, viewerMemberId: options.viewer ?? 1, canReview: true,
    request: { id: 9, status: 'sent', revision: 1, selections: [selection] },
    waivers: [1,2,3].map(member_id => ({ ...template, member_id, acceptance_id: options.signed ? member_id : null })),
    catalog: [{ programs_id: 1, program_name: 'Gymnastics', class_id: 1, class_name: 'Youth class', form_id: 1, group_id: 1, slot_id: 2, day_of_week: 2, start_time: '18:00', end_time: '19:00' }],
  }
  await page.addInitScript(() => localStorage.setItem('adminToken','fixture-admin-token'))
  await page.route('**/api/**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname
    if (req.method() !== 'GET') writes.push({ path, body: req.postDataJSON() })
    let data: unknown = {}
    if (path === '/api/members/enrollment-requests/9' && req.method() === 'PUT') {
      const body = req.postDataJSON()
      packet.people = packet.people.map(p => body.people.find((edited: { id: number }) => edited.id === p.id) ?? p)
      packet.request.selections = body.selections; packet.request.status = 'reviewed'; packet.request.revision++
    }
    if (path === '/api/members/enrollment-requests/9') data = { ...packet, payerMemberId: payer }
    if (path.endsWith('/accept-all')) {
      const body = req.postDataJSON()
      packet.waivers = packet.waivers.map(w => body.memberIds.includes(w.member_id) ? { ...w, acceptance_id: w.member_id } : w)
    }
    if (path.endsWith('/remind-adults')) data = { sent: 1 }
    if (path.endsWith('/payment-method')) data = { url: fixture + '?cardOpened=1' }
    if (path.endsWith('/checkout')) data = { payerMemberId: payer, pendingEnrollments: packet.request.selections }
    if (path === '/api/admin/new-admin/families/1/payer') payer = Number(req.postDataJSON().payerMemberId)
    if (path === '/api/admin/new-admin/families/1/enrollment-requests') data = { people: packet.people, payerMemberId: payer, requests: [{ ...packet.request, sent_at: null, status: 'draft' }] }
    if (path === '/api/admin/scheduling/forms') data = [{ id: 1, title: 'Youth class', isActive: true, programDisplayName: 'Gymnastics', startDate: null, endDate: null }]
    if (path === '/api/admin/scheduling/forms/1') data = { id: 1, title: 'Youth class', isActive: true, slotGroups: [{ id: 1, isActive: true, occurrences: [{ id: 1, isActive: true, scheduleMode: 'day', dayName: 'Monday', startTime: '16:00', endTime: '17:00', spotsRemaining: 4 }] }] }
    return route.fulfill({ json: { success: true, data } })
  })
  return { writes, packet }
}

test('parent corrects a child and class time or accepts existing details; adult releases are included', async ({ page }, testInfo) => {
  const { writes } = await setup(page)
  await page.goto(fixture + '?enrollmentRequest=9')
  const child = page.getByRole('group', { name: 'Child Parent', exact: true })
  await child.getByLabel('Date of birth', { exact: true }).fill('2016-05-01')
  await child.getByLabel('Street address', { exact: true }).fill('88 New Lane')
  await child.getByLabel('First name', { exact: true }).fill('Corrected')
  await page.getByRole('combobox', { name: 'Class and time', exact: true }).selectOption('1:2')
  await page.getByRole('checkbox', { name: /I have reviewed/ }).check()
  await page.getByRole('button', { name: 'Accept details and continue' }).click()
  await expect(page.getByRole('status')).toContainText('saved')
  const save = writes.find(w => w.path.endsWith('/9'))!
  expect((save.body.people as Array<{ first_name: string }>).map(p => p.first_name)).toEqual(['First','Corrected'])
  expect((save.body.selections as Array<{ timeSlotId: number }>)[0].timeSlotId).toBe(2)
  await expect(page.getByRole('button', { name: 'Review order and complete enrollment' })).toBeDisabled()
  await expect(page.getByText('Waiting for this adult or an authorized guardian to sign.')).toBeVisible()
  const release = page.locator('form').last()
  await release.getByRole('checkbox', { name: /I've read/ }).check()
  await release.getByRole('checkbox', { name: 'I AGREE TO THE SELECTED WAIVERS ABOVE' }).check()
  await release.getByLabel('Full Name (signature)').fill('First Parent')
  await release.getByRole('button', { name: 'Sign releases' }).click()
  await expect(page.locator('form')).toHaveCount(1)
  expect(writes.find(w => w.path.endsWith('/accept-all'))?.body.memberIds).toEqual([3])
  await page.getByRole('button', { name: 'Email adults to sign their releases' }).click()
  await expect(page.getByRole('status')).toContainText('1 adult')
  expect(writes.some(w => w.path.endsWith('/remind-adults'))).toBe(true)
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('parent-review.png'), fullPage: true })
})

test('unchanged information can be accepted and the signed family can continue to checkout', async ({ page }) => {
  const { writes } = await setup(page, { signed: true })
  await page.goto(fixture + '?enrollmentRequest=9')
  await page.getByRole('checkbox', { name: /I have reviewed/ }).check()
  await page.getByRole('button', { name: 'Accept details and continue' }).click()
  await expect(page.getByRole('button', { name: 'Review order and complete enrollment' })).toBeEnabled()
  expect(writes[0].body.selections).toEqual([selection])
  await page.getByRole('button', { name: 'Add my card and become payer' }).click()
  await expect(page).toHaveURL(/cardOpened=1/)
})

test('staff can switch the parent payer and send the prepared enrollment', async ({ page }) => {
  const { writes } = await setup(page)
  await page.goto(fixture + '?payer=1')
  await page.getByRole('combobox', { name: 'Parent payer', exact: true }).selectOption('2')
  await page.getByRole('button', { name: 'Switch payer' }).click()
  await expect(page.getByText('Current payer:')).toContainText('Second Parent')
  await page.getByRole('combobox', { name: 'Parent to complete enrollment', exact: true }).selectOption('1')
  await page.getByRole('button', { name: 'Send for parent completion' }).click()
  expect(writes.find(w => w.path.endsWith('/payer'))?.body.payerMemberId).toBe(2)
  expect(writes.find(w => w.path.endsWith('/send'))?.body.recipientMemberId).toBe(1)
})

test('the staff enrollment dialog offers immediate enrollment and parent completion', async ({ page }) => {
  const { writes } = await setup(page)
  await page.goto(fixture + '?staff=1')
  await page.getByRole('button', { name: /Youth class/ }).click()
  await page.getByRole('button', { name: /Monday · 16:00/ }).click()
  await page.getByRole('button', { name: 'Review addition' }).click()
  await expect(page.getByRole('button', { name: 'Enroll immediately' })).toBeVisible()
  await page.getByRole('button', { name: 'Prepare for parent completion' }).click()
  await expect(page.getByRole('status')).toContainText('prepared')
  expect(writes.some(w => w.path.endsWith('/enrollment-requests'))).toBe(true)
  expect(writes.some(w => w.path.endsWith('/signups'))).toBe(false)
})

test('staff can still enroll immediately without preparing a parent request', async ({ page }) => {
  const { writes } = await setup(page)
  await page.goto(fixture + '?staff=1')
  await page.getByRole('button', { name: /Youth class/ }).click()
  await page.getByRole('button', { name: /Monday · 16:00/ }).click()
  await page.getByRole('button', { name: 'Review addition' }).click()
  await page.getByRole('button', { name: 'Enroll immediately' }).click()
  await expect(page.getByRole('status')).toContainText('was added')
  expect(writes.some(w => w.path.endsWith('/signups'))).toBe(true)
  expect(writes.some(w => w.path.endsWith('/enrollment-requests'))).toBe(false)
})
