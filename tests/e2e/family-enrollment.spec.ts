import { expect, test, type Page, type Route } from '@playwright/test'

const fixture = '/tests/e2e/fixtures/family-enrollment.html'
const schedule = { slotGroupId: 4, timeSlotId: 5, offeringId: null, offeringLabel: null,
  offeringDates: null, scheduleLabel: 'Monday · 16:00–17:00', startTime: '16:00', daySort: 1,
  priceCents: 15000, priceLabel: '$150/mo' }
const catalog = { formId: 3, offerings: [], scheduleOptions: [schedule] }
const preview = { hasPricing: true, memberId: 101, existingClasses: [], newSignups: [],
  formSummaries: [], existingMonthlyTotal: 0, newSignupMonthlyTotal: 150,
  estimatedMonthlyTotal: 150, totalDiscountMonthly: 0, disclaimer: '' }
const json = (route: Route, data: unknown) => route.fulfill({ json: { success: true, data } })

type SignupRequest = { familyBatches?: Array<{ signupAuthToken: string; signups: Array<Record<string, unknown>> }>; signupAuthToken: string; promoCodes: string[]; signups: Array<Record<string, unknown>> }
type Capture = { batches: SignupRequest[]; previews: SignupRequest[] }
async function setup(page: Page, options: { stripe?: boolean; delayFirst?: boolean; failPreview?: boolean; paid?: boolean; checkoutFails?: boolean } = {}): Promise<Capture> {
  const captured: Capture = { batches: [], previews: [] }
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    const body = route.request().method() === 'POST' ? route.request().postDataJSON() : {}
    if (path.endsWith('/offerings')) return json(route, catalog)
    if (path.endsWith('/annual-membership')) return json(route, { available: false, active: false })
    if (path.endsWith('/auth/member-session')) return json(route, { signupAuthToken: `athlete-${body.targetMemberId}` })
    if (path.endsWith('/family-enrollment-preview')) {
      if (options.failPreview) return route.fulfill({ status: 503, json: { success: false, message: 'Pricing unavailable for test' } })
      return json(route, { ...preview, newSignupMonthlyTotal: body.familyBatches.length * 150, estimatedMonthlyTotal: body.familyBatches.length * 150,
        discounts: { enabled: false, lines: [], orderDiscounts: [], totalDiscountCents: 0 } })
    }
    if (path.endsWith('/order-preview')) {
      captured.previews.push(body)
      if (options.delayFirst && body.signupAuthToken === 'athlete-101') {
        await new Promise((resolve) => setTimeout(resolve, 1500))
      }
      if (options.failPreview) return route.fulfill({ status: 503, json: { success: false, message: 'Pricing unavailable for test' } })
      return json(route, { ...preview, estimatedMonthlyTotal: body.signupAuthToken === 'athlete-102' ? 200 : 150,
        additionalFeesOneTime: options.stripe || options.paid ? 1 : 0 })
    }
    if (path.endsWith('/signups/batch')) {
      captured.batches.push(body)
      return json(route, { signups: [{ id: 123 }] })
    }
    if (path.endsWith('/enrollment-checkout-session')) {
      if (options.checkoutFails) return route.fulfill({ status: 503, json: { success: false, message: 'Payment service unavailable' } })
      captured.batches.push(body)
      return json(route, { url: fixture + '?returned=1', pendingEnrollmentId: 1 })
    }
    if (path === '/api/signup/catalog/programs') return json(route, [{ id: 1, name: 'Test Gymnastics' }])
    if (path === '/api/signup/catalog/programs/1/classes') return json(route, [{ id: 2, name: 'Test Class', schedulingFormId: 3 }])
    if (path === '/api/signup/waivers') return json(route, [])
    if (path === '/api/signup/check-email') return json(route, { exists: false, loginRequired: false })
    if (path === '/api/signup/suggest-username') return json(route, { username: 'fixture-parent' })
    // Never let this fixture call an unmocked production API.
    return json(route, {})
  })
  return captured
}

async function chooseClass(page: Page, date = '2027-01-04') {
  await page.getByLabel('Enrollment start date').fill(date)
  await page.getByRole('checkbox', { name: /Monday/ }).check()
}

test('siblings keep their own dates and classes in one family checkout', async ({ page }) => {
  const requests = await setup(page, { stripe: true })
  await page.goto(fixture + '?stripe=1')
  await expect(page.getByText('Select Enroll to review and pay for everyone together.', { exact: false })).toBeVisible()
  await expect(page.getByText(/complete checkout for one athlete at a time/i)).toHaveCount(0)
  await chooseClass(page)
  await page.getByLabel('Enroll athlete', { exact: true }).selectOption('102')
  await expect(page.getByRole('checkbox', { name: /Monday/ })).not.toBeChecked()
  await chooseClass(page, '2027-01-11')
  await page.getByRole('button', { name: 'Enroll (1)', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Family checkout' })).toContainText('Athlete One')
  await expect(page.getByRole('region', { name: 'Family checkout' })).toContainText('Athlete Two')
  await page.getByLabel('Discount / promo code').fill('FAMILY')
  await page.getByRole('button', { name: 'Apply', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm & pay' }).click()
  await page.waitForURL('**?returned=1')
  expect(requests.batches).toHaveLength(1)
  expect(requests.batches[0]).toMatchObject({ promoCodes: ['FAMILY'], familyBatches: [
    { signupAuthToken: 'athlete-101', signups: [{ enrollmentStartDate: '2027-01-04', timeSlotId: 5 }] },
    { signupAuthToken: 'athlete-102', signups: [{ enrollmentStartDate: '2027-01-11', timeSlotId: 5 }] },
  ] })
})

test('an existing enrollment for one sibling does not remove the other sibling draft', async ({ page }) => {
  await setup(page)
  await page.goto(fixture + '?existing=1')
  await chooseClass(page)
  await page.getByLabel('Enroll athlete', { exact: true }).selectOption('102')
  await expect(page.getByRole('checkbox', { name: /Monday/ })).toBeDisabled()
  await page.getByLabel('Enroll athlete', { exact: true }).selectOption('101')
  await expect(page.getByRole('checkbox', { name: /Monday/ })).toBeChecked()
})

test('cancelled payment navigation retains both sibling drafts, and logout clears drafts', async ({ page }) => {
  const requests = await setup(page, { stripe: true })
  await page.goto(fixture + '?stripe=1')
  await chooseClass(page)
  await page.getByLabel('Enroll athlete', { exact: true }).selectOption('102')
  await chooseClass(page, '2027-01-11')
  await page.getByLabel('Enroll athlete', { exact: true }).selectOption('101')
  await page.getByRole('button', { name: 'Enroll (1)', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm & pay' }).click()
  await page.waitForURL('**?returned=1')
  expect(requests.batches[0].familyBatches?.map(batch => batch.signupAuthToken)).toEqual(['athlete-101', 'athlete-102'])
  await expect(page.getByRole('checkbox', { name: /Monday/ })).toBeChecked()
  await page.getByLabel('Enroll athlete', { exact: true }).selectOption('102')
  await expect(page.getByRole('checkbox', { name: /Monday/ })).toBeChecked()
  await expect(page.getByLabel('Enrollment start date')).toHaveValue('2027-01-11')
  await page.getByRole('button', { name: 'Test logout' }).click()
  const keys = await page.evaluate(() => Object.keys(sessionStorage).filter((key) => key.startsWith('vortex_member_enrollment_draft_v1:')))
  expect(keys).toEqual([])
})

test('late pricing from another athlete cannot overwrite the current quote', async ({ page }) => {
  const requests = await setup(page, { delayFirst: true })
  await page.goto(fixture)
  await chooseClass(page)
  await expect.poll(() => requests.previews.length).toBeGreaterThan(0)
  await page.getByLabel('Enroll athlete', { exact: true }).selectOption('102')
  await chooseClass(page)
  await expect(page.getByText('$200.00/mo', { exact: true })).toBeVisible()
  await page.waitForTimeout(1800) // Let the intentionally delayed previous-athlete response arrive.
  await expect(page.getByText('$200.00/mo', { exact: true })).toBeVisible()
  await expect(page.getByText('$150.00/mo', { exact: true })).toHaveCount(0)
})

test('failed pricing cannot submit an unpriced enrollment', async ({ page }) => {
  const requests = await setup(page, { failPreview: true })
  await page.goto(fixture)
  await chooseClass(page)
  await page.getByRole('button', { name: 'Enroll (1)', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Confirm & pay', exact: true })).toBeDisabled()
  expect(requests.batches).toEqual([])
})

test('family signup copies a class into a separate enrollment without replacing the first child', async ({ page }) => {
  await setup(page)
  await page.goto(fixture + '?family=1')
  await fillPrimaryAdult(page)
  for (const [index, name] of ['First', 'Second'].entries()) {
    await page.getByRole('button', { name: 'Add member', exact: true }).click()
    await page.getByPlaceholder('First name *', { exact: true }).nth(index).fill(name)
    await page.getByPlaceholder('Last name *', { exact: true }).nth(index).fill('Example')
    await page.getByLabel('Date of Birth', { exact: false }).nth(index).fill('2018-01-01')
    await page.getByLabel('Gender', { exact: false }).nth(index).selectOption('female')
  }
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await page.getByRole('button', { name: 'Add enrollment', exact: true }).click()
  await page.getByLabel('Family member', { exact: true }).selectOption({ label: 'First Example' })
  await page.locator('select').filter({ has: page.locator('option[value="1"]') }).selectOption('1')
  await page.locator('select').filter({ has: page.locator('option[value="2"]') }).selectOption('2')
  await page.getByLabel('Enrollment start date').fill('2027-01-04')
  await page.getByRole('checkbox', { name: /Monday/ }).check()
  await page.getByRole('button', { name: 'Enroll another family member in this class', exact: true }).click()
  await expect(page.getByLabel('Family member', { exact: true })).toHaveCount(2)
  await page.getByLabel('Family member', { exact: true }).nth(1).selectOption({ label: 'Second Example' })
  const firstId = await page.getByLabel('Family member', { exact: true }).nth(0).inputValue()
  const secondId = await page.getByLabel('Family member', { exact: true }).nth(1).inputValue()
  expect(firstId).not.toBe(secondId)
  await expect(page.getByLabel('Family member', { exact: true }).nth(0).locator('option:checked')).toHaveText('First Example')
  await expect(page.getByRole('checkbox', { name: /Monday/ }).nth(0)).toBeChecked()
  await expect(page.getByRole('checkbox', { name: /Monday/ }).nth(1)).toBeChecked()
  await page.getByRole('checkbox', { name: /Monday/ }).nth(1).uncheck()
  await expect(page.getByRole('checkbox', { name: /Monday/ }).nth(0)).toBeChecked()
  await expect(page.getByLabel('Enrollment start date').nth(1)).toHaveValue('2027-01-04')
  await page.getByRole('checkbox', { name: /Monday/ }).nth(1).check()
  await page.getByLabel('Family member', { exact: true }).nth(1).selectOption({ label: 'First Example' })
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect(page.getByText('This class time is selected more than once for the same family member. Choose a different family member or remove the duplicate enrollment.')).toBeVisible()
})

async function fillPrimaryAdult(page: Page, username = 'fixture-parent', onUsernameEntered?: () => Promise<void>) {
  await page.getByPlaceholder('First name *', { exact: true }).fill('Parent')
  await page.getByPlaceholder('Last name *', { exact: true }).fill('Example')
  await page.getByPlaceholder('Email *', { exact: true }).fill('parent@example.invalid')
  await page.getByPlaceholder('###-###-####').fill('2025550100')
  await page.getByPlaceholder('Street address *').fill('123 Example Street')
  await page.getByPlaceholder('City *', { exact: true }).fill('Bowie')
  await page.locator('select').filter({ has: page.locator('option[value="MD"]') }).selectOption('MD')
  await page.getByPlaceholder('ZIP *').fill('20715')
  await page.getByLabel('Date of Birth', { exact: false }).fill('1980-01-01')
  await page.getByLabel('Gender', { exact: false }).selectOption('female')
  await page.getByPlaceholder('Username *').fill(username)
  await onUsernameEntered?.()
  await page.getByPlaceholder('Password *', { exact: true }).fill('FixtureOnly123!')
  await page.getByPlaceholder('Confirm password *').fill('FixtureOnly123!')
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
}

const portalMember = { id: 101, firstName: 'Parent', lastName: 'Example', availablePortals: ['member'] }

async function setupMemberEntry(page: Page) {
  const requests = await setup(page, { stripe: true })
  await page.route('**/api/members/login', route => route.fulfill({ json: { success: true, token: 'member-session', member: portalMember } }))
  await page.route('**/api/members/me', route => {
    if (route.request().headers().authorization !== 'Bearer member-session') return route.fulfill({ status: 401, json: { success: false } })
    return json(route, { ...portalMember, isActive: true, householdAccess: { isPayer: true } })
  })
  await page.route('**/api/members/portal-config', route => json(route, { stripeEnabled: true, hiddenTabs: [] }))
  await page.route('**/api/members/multi-class-passes', route => json(route, []))
  await page.route('**/api/public/classes-offered', route => json(route, { programs: [{
    id: 1, displayName: 'Test Gymnastics', primarySportName: 'Gymnastics',
    classes: [{ id: 2, displayName: 'Test Class', formId: 3, enrollVisible: true }],
  }] }))
  return requests
}

test('Enroll prompts guests to sign in and takes them straight to member classes', async ({ page }) => {
  await setupMemberEntry(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Necessary only', exact: true }).click()
  await page.getByRole('main').getByRole('link', { name: 'Enroll', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Account Login' })
  await expect(dialog).toContainText('Sign in or sign up to enroll in a class.')
  await expect(dialog.getByRole('button', { name: 'Sign up' })).toBeVisible()
  await dialog.getByLabel('Email, username, or phone number').fill('parent@example.invalid')
  await dialog.getByLabel('Password', { exact: true }).fill('FixtureOnly123!')
  await dialog.getByRole('button', { name: 'Login', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Classes Offered' })).toBeVisible()
  await expect(page.getByLabel('Enroll athlete', { exact: true })).toHaveValue('101')
  await expect(page.getByRole('checkbox', { name: /Monday/ })).toBeVisible()
})

test('leaving Enroll clears its message and the next signup still returns to classes', async ({ page }) => {
  await setupMemberEntry(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Necessary only', exact: true }).click()
  const enroll = page.getByRole('banner').getByRole('link', { name: 'Enroll', exact: true })
  const dialog = page.getByRole('dialog', { name: 'Account Login' })
  await enroll.click()
  await expect(dialog).toBeVisible()
  await page.goBack()
  await expect(dialog).toBeHidden()
  await page.getByRole('button', { name: 'Member login' }).click()
  await expect(dialog).toContainText('Welcome back.')
  await page.keyboard.press('Escape')
  await enroll.click()
  await dialog.getByRole('button', { name: 'Sign up', exact: true }).click()
  await expect(page).toHaveURL(url => url.pathname === '/signup/family' && url.searchParams.get('return') === '/?enrollment=browse')
  await expect(page.getByText(/Step 1 of 3/)).toBeVisible()
})

test('a class-specific enrollment requires a member account and keeps the selected class', async ({ page }) => {
  await setupMemberEntry(page)
  await page.route('**/api/members/login', route => route.fulfill({ json: {
    success: true, token: 'staff-session', member: { id: 102, availablePortals: ['coach'] },
  } }), { times: 1 })
  await page.goto('/enroll?program=Test%20Gymnastics&form=3&enrollment=browse')
  const dialog = page.getByRole('dialog', { name: 'Account Login' })
  await dialog.getByLabel('Email, username, or phone number').fill('coach')
  await dialog.getByLabel('Password', { exact: true }).fill('FixtureOnly123!')
  const login = dialog.getByRole('button', { name: 'Login', exact: true })
  await login.click()
  await expect(dialog.getByRole('alert')).toContainText('Sign in with a member account')
  await dialog.getByLabel('Email, username, or phone number').fill('parent@example.invalid')
  await login.click()
  await expect(page.getByLabel('Enroll athlete', { exact: true })).toBeVisible()
  await expect(page.getByPlaceholder('Search classes…')).toHaveValue('Test Class')
  await expect(page.getByRole('combobox', { name: 'Program', exact: true })).toHaveValue('1')
})

test('mobile Enroll restores a member session and asks for login again if it expired', async ({ page }) => {
  await setupMemberEntry(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await page.getByRole('button', { name: 'Necessary only', exact: true }).click()
  await page.evaluate(member => {
    localStorage.setItem('vortex_member_token', 'member-session')
    localStorage.setItem('vortex_member', JSON.stringify(member))
  }, portalMember)
  await page.reload()
  await page.getByRole('button', { name: 'Open menu' }).click()
  await page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('link', { name: 'Enroll', exact: true }).click()
  await expect(page.getByLabel('Enroll athlete', { exact: true })).toBeVisible()
  await expect(page.getByRole('dialog', { name: 'Account Login' })).toHaveCount(0)
  await page.evaluate(() => localStorage.setItem('vortex_member_token', 'expired'))
  await page.reload()
  await expect(page.getByRole('dialog', { name: 'Account Login' })).toContainText('Sign in or sign up to enroll in a class.')
})

test('Member login signup creates the account before class selection and checkout', async ({ page }) => {
  const requests = await setupMemberEntry(page)
  await page.route('**/api/signup/waivers', route => json(route, [{ id: 1, name: 'Test waiver', body: 'Test terms', version: '1', is_required: true }]))
  await page.route('**/api/signup/family', route => {
    expect(route.request().postDataJSON().enrollments).toEqual([])
    return json(route, { payerMemberId: 101, pendingEnrollments: [] })
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Necessary only', exact: true }).click()
  await page.getByRole('button', { name: 'Member login' }).click()
  await page.getByRole('button', { name: 'Sign up', exact: true }).click()
  await fillPrimaryAdult(page)
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await page.getByRole('checkbox', { name: /agree to Test waiver/ }).check()
  await page.getByRole('checkbox', { name: 'I AGREE TO THE SELECTED WAIVERS ABOVE' }).check()
  await page.getByPlaceholder('Legal name').fill('Parent Example')
  await page.getByRole('button', { name: 'Create account', exact: true }).click()
  await expect(page.getByLabel('Enroll athlete', { exact: true })).toHaveValue('101')
  await chooseClass(page, '2027-01-04')
  await page.getByRole('button', { name: 'Enroll (1)', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Family checkout' })).toContainText('Test Class')
  expect(requests.batches).toEqual([])
})

test('paid classes cannot fall back to direct signup when Stripe is disabled', async ({ page }) => {
  const requests = await setup(page, { paid: true })
  await page.goto(fixture)
  await chooseClass(page)
  await page.getByRole('button', { name: 'Enroll (1)', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Confirm & pay', exact: true })).toBeDisabled()
  await expect(page.getByText(/Online checkout is currently unavailable/)).toBeVisible()
  expect(requests.batches).toEqual([])
})

test('checkout failure cannot confirm enrollment or discard the selected class', async ({ page }) => {
  const requests = await setup(page, { stripe: true, checkoutFails: true })
  await page.goto(fixture + '?stripe=1')
  await chooseClass(page)
  await page.getByRole('button', { name: 'Enroll (1)', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm & pay' }).click()
  await expect(page.getByText('Payment service unavailable', { exact: true })).toBeVisible()
  expect(requests.batches).toEqual([])
  await expect(page.getByText('Enrollment complete', { exact: true })).toHaveCount(0)
})

for (const loginFails of [false, true]) test(`family account creation hands classes to checkout (login failure: ${loginFails})`, async ({ page }) => {
  const requests = await setup(page, { stripe: true })
  const credentials = { emailOrUsername: 'Parent', password: 'FixtureOnly123!' }
  let releaseSuggestion!: () => void
  const chosenUsername = new Promise<void>((resolve) => { releaseSuggestion = resolve })
  await page.route('**/api/signup/waivers', (route) => json(route, [{ id: 1, name: 'Test waiver', body: 'Test terms', version: '1', is_required: true }]))
  await page.route('**/api/signup/suggest-username?*', async (route) => {
    await chosenUsername
    await json(route, { username: 'fixture-parent' })
  })
  await page.route('**/api/signup/family', async (route) => {
    const body = route.request().postDataJSON()
    expect(body.enrollments).toHaveLength(1)
    expect(body.primaryAdult).toMatchObject({ username: credentials.emailOrUsername, password: credentials.password })
    await json(route, { payerMemberId: 101, enrollmentReceipts: [], pendingEnrollments: [{
      memberId: 101, classEventId: 2, formId: 3, slotGroupId: 4, timeSlotId: 5,
      classLabel: 'Test Class', scheduleLabel: 'Monday', programsId: 1, enrollmentStartDate: '2027-01-04',
    }] })
  })
  await page.route('**/api/members/login', (route) => {
    expect(route.request().postDataJSON()).toEqual(credentials)
    return loginFails
      ? route.fulfill({ status: 503, json: { success: false } })
      : route.fulfill({ json: { success: true, token: 'fixture-token', member: { id: 101 } } })
  })
  // Render the member checkout fixture at the real handoff destination.
  await page.route('**/?enrollment=checkout', async (route) => {
    const response = await route.fetch({ url: new URL(fixture, route.request().url()).href })
    await route.fulfill({ response, body: (await response.text()).replace('./family-enrollment.tsx', '/tests/e2e/fixtures/family-enrollment.tsx') })
  })
  const suggestionResponse = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/signup/suggest-username')
  await page.goto(fixture + '?family=1')
  await fillPrimaryAdult(page, credentials.emailOrUsername, async () => {
    releaseSuggestion()
    await suggestionResponse
  })
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await page.getByRole('button', { name: 'Add enrollment', exact: true }).click()
  await page.getByLabel('Family member', { exact: true }).selectOption({ label: 'Parent Example' })
  await page.locator('select').filter({ has: page.locator('option[value="1"]') }).selectOption('1')
  await page.locator('select').filter({ has: page.locator('option[value="2"]') }).selectOption('2')
  await chooseClass(page)
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await page.getByRole('checkbox', { name: /agree to Test waiver/ }).check()
  await page.getByRole('checkbox', { name: 'I AGREE TO THE SELECTED WAIVERS ABOVE' }).check()
  await page.getByPlaceholder('Legal name').fill('Parent Example')
  await page.getByRole('button', { name: 'Create account', exact: true }).click()
  if (loginFails) {
    await expect(page.getByText(/Account created. Your class selections are awaiting checkout/)).toBeVisible()
    await expect(page.getByRole('link', { name: 'Continue to member portal' })).toHaveAttribute('href', '/?enrollment=checkout')
    await expect(page.getByRole('button', { name: 'Create account', exact: true })).toHaveCount(0)
  } else {
    await page.waitForURL('**/?enrollment=checkout')
    await expect(page.getByRole('region', { name: 'Family checkout' })).toContainText('2027-01-04')
  }
  expect(requests.batches).toEqual([])
  const draft = await page.evaluate(() => JSON.parse(sessionStorage.getItem('vortex_member_enrollment_draft_v1:101:101') || '{}'))
  expect(draft.cart).toMatchObject([{ formId: 3, slotGroupId: 4, timeSlotId: 5, enrollmentStartDate: '2027-01-04' }])
  if (!loginFails) {
    let directSignups = 0
    await page.route('**/api/scheduling/signups/batch', (route) => {
      directSignups += 1
      return json(route, { signups: [] })
    })
    await page.getByRole('button', { name: 'Confirm & pay' }).click()
    await page.waitForURL('**?returned=1')
    expect(directSignups).toBe(0)
    expect(requests.batches).toHaveLength(1)
    expect(requests.batches[0]).toMatchObject({ familyBatches: [{ signupAuthToken: 'athlete-101',
      signups: [{ formId: 3, slotGroupId: 4, timeSlotId: 5, enrollmentStartDate: '2027-01-04' }] }] })
  }
})

for (const action of ['close', 'keep', 'expired', 'changed', 'same-key'] as const) {
  test(`unpaid membership blocking family checkout: ${action}`, async ({ page }) => {
    await setup(page, { stripe: true })
    const attempts: Array<{ key: string; body: string | null }> = []
    const closes: unknown[] = []
    const dialogs: string[] = []
    page.on('dialog', async dialog => {
      dialogs.push(dialog.message())
      if (action === 'keep') await dialog.dismiss()
      else await dialog.accept()
    })
    const old = { kind: 'annual_membership', id: 7, amountCents: 8500 }
    await page.route('**/billing/enrollment-checkout-session', async route => {
      const req = route.request()
      attempts.push({ key: req.headers()['idempotency-key'], body: req.postData() })
      if (attempts.length > 1) return json(route, { url: fixture + '?returned=1', pendingEnrollmentId: 9 })
      const state = action === 'expired' ? 'released' : action === 'same-key' ? 'expired' : 'open'
      return route.fulfill({ status: 409, json: { success: false, checkoutRecovery: { state, ...old } } })
    })
    await page.route('**/billing/close-unpaid-checkout', async route => {
      closes.push(route.request().postDataJSON())
      if (action === 'changed') return route.fulfill({ status: 409, json: { success: false, message: 'Check Billing before trying again.' } })
      return json(route, { state: 'released' })
    })
    await page.goto(fixture + '?stripe=1')
    await chooseClass(page)
    await page.getByRole('button', { name: 'Enroll (1)', exact: true }).click()
    await page.getByRole('button', { name: 'Confirm & pay' }).click()
    if (action === 'keep' || action === 'changed') {
      await expect(page.getByRole('alert')).toContainText(action === 'keep' ? 'still open' : 'Check Billing')
      expect(attempts).toHaveLength(1)
      await expect(page.getByRole('region', { name: 'Family checkout' })).toContainText('Athlete One')
    } else {
      await page.waitForURL('**?returned=1')
      expect(attempts).toHaveLength(2)
      expect(attempts[1].body).toEqual(attempts[0].body)
      expect(attempts[0].key).toBeTruthy()
      expect(attempts[0].key === attempts[1].key).toBe(action !== 'same-key')
    }
    expect(closes).toEqual(action === 'close' || action === 'changed' ? [old] : [])
    expect(dialogs).toHaveLength(action === 'expired' || action === 'same-key' ? 0 : 1)
    if (dialogs.length) expect(dialogs[0]).toContain('$85.00 annual membership')
  })
}

for (const unassigned of [false, true]) test(`member classes navigation and ${unassigned ? 'unassigned placement on mobile' : 'weekly switch'}`, async ({page}) => {
  const captured = await setupMemberEntry(page)
  if (unassigned) await page.setViewportSize({width:375,height:812})
  const from = { member:101,form:3,group:4,slot:unassigned ? null : 5,day:unassigned ? null : 1,
    start:unassigned ? null : '16:00',end:unassigned ? null : '17:00' }
  const to = { group:7,slot:8,day:4,start:'15:00',end:'16:00',remaining:2 }
  let moved = false
  let attempts = 0
  await page.route('**/api/members/enrollments', route => route.fulfill({json:{success:true,enrollments:[
    {id:42,member_id:101,member_first_name:'Parent',member_last_name:'Example',class_name:'Test Class',
      source:'scheduling',form_id:3,status:'confirmed',billing_type:'recurring',slot_group_id:moved?7:4,
      time_slot_id:moved?8:from.slot,slot_label:moved?'Thursday afternoon':unassigned?'TBD':'Monday afternoon'},
    {id:43,member_id:101,member_first_name:'Parent',member_last_name:'Example',class_name:'Trial',
      status:'confirmed',source:'drop_in',slot_label:'Saturday'},
  ]}}))
  await page.route('**/api/members/enrollments/42/switch', route => {
    expect(route.request().headers().authorization).toBe('Bearer member-session')
    if (route.request().method()==='GET') return json(route,{from,choices:[to]})
    expect(route.request().postDataJSON()).toEqual({from,to})
    if (++attempts===1 && !unassigned) return route.fulfill({status:409,json:{success:false,message:'Time changed.'}})
    moved=true
    return json(route,{signupId:42,to})
  })
  await page.goto('/')
  await page.getByRole('button',{name:'Necessary only',exact:true}).click()
  await page.evaluate(member=>{
    localStorage.setItem('vortex_member_token','member-session')
    localStorage.setItem('vortex_member',JSON.stringify(member))
  },portalMember)
  await page.goto(unassigned ? '/?enrollment=browse' : '/?login=1')
  const nav=page.getByRole('navigation',{name:'Class options'})
  if (!unassigned) {
    await page.getByRole('navigation',{name:'Member navigation'}).getByRole('button',{name:'Classes',exact:true}).click()
    await expect(nav.getByRole('button',{name:'Current Classes'})).toHaveAttribute('aria-pressed','true')
    await nav.getByRole('button',{name:'Additional Sign-ups'}).click()
  }
  await expect(nav.getByRole('button',{name:'Additional Sign-ups'})).toHaveAttribute('aria-pressed','true')
  await expect(page.getByLabel('Enroll athlete',{exact:true})).toBeVisible()
  await nav.getByRole('button',{name:'Current Classes'}).click()
  await expect(page.getByRole('heading',{name:'Enrollments',exact:true})).toBeVisible()
  await expect(page.getByLabel('Enroll athlete',{exact:true})).toHaveCount(0)
  await nav.getByRole('button',{name:'Switch Classes'}).click()
  await expect(page.getByLabel('Athlete and enrollment').locator('option')).toHaveCount(1)
  const option=page.getByRole('radio',{name:/Thursday/})
  await expect(option).toBeVisible()
  if (unassigned) await expect(page.getByText(/No time assigned/)).toBeVisible()
  await option.check()
  await page.getByRole('button',{name:'Cancel',exact:true}).click()
  expect(attempts).toBe(0)
  await option.check()
  await expect.poll(() => nav.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  const confirm=page.getByRole('button',{name:unassigned?'Confirm time':'Confirm switch'})
  await confirm.click()
  if (!unassigned) {
    await expect(page.getByRole('alert')).toContainText('Time changed.')
    await page.getByRole('button',{name:'Refresh times'}).click()
    await expect(option).not.toBeChecked()
    await option.check()
    await confirm.click()
  }
  await expect(nav.getByRole('button',{name:'Current Classes'})).toHaveAttribute('aria-pressed','true')
  await expect(page.getByText(/now attends Test Class on Thursday/)).toBeVisible()
  await expect(page.getByText('Thursday afternoon',{exact:true})).toBeVisible()
  expect(captured.batches).toHaveLength(0)
})
