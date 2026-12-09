import { expect, test, type Page } from '@playwright/test'
import { buildLeadConversionTrend } from '../../backend/newAdmin/leadConversionTrend.js'

async function prepare(page: Page, { failure = false, permission = true, empty = false, legacy = false, cohort = false, delayed = false, failureCount = 1, failureStatus = 503, financial = false } = {}) {
  const requests: URL[] = [], errors: string[] = [], reportRequests: string[] = []
  let failuresLeft = failure ? failureCount : 0
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    localStorage.setItem('vortex_admin', 'true')
    localStorage.setItem('adminToken', 'test-admin')
    localStorage.setItem('vortex-admin-info', JSON.stringify({ id: 1, name: 'Dashboard Admin', isMaster: false }))
    localStorage.setItem('vortex_admin_portal', 'new-admin')
  })
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url())
    if (['lead-conversion-trend', 'enrollment-trend', 'billing-dashboard'].some(path => url.pathname.endsWith(path))) reportRequests.push(url.pathname)
    let data: unknown = null
    if (url.pathname === '/api/admin/access/me') data = { isMasterAdmin: false, permissions: [permission ? 'members.view' : 'classes.view', ...(financial ? ['billing.view'] : [])], roles: ['ADMIN'], user: { id: 1 } }
    if (url.pathname.endsWith('/families') || url.pathname.endsWith('/classes')) data = { rows: [], total: 0, page: 1, pageSize: 25, totalPages: 0 }
    if (url.pathname.endsWith('/lead-conversion-trend')) {
      requests.push(url)
      if (failuresLeft-- > 0) {
        if (failureStatus === 0) return route.abort('failed')
        return route.fulfill({ status: failureStatus, json: { success: false, message: 'Lead history is temporarily unavailable.' } })
      }
      const totals: { inquiries: number; freeTrials: number; dropIns: number; directSignups: number; conversions: number; totalLeads?: number; convertedLeads?: number; conversionRate?: number | null } = empty
        ? { inquiries: 0, freeTrials: 0, dropIns: 0, directSignups: 0, conversions: 0, totalLeads: 0, convertedLeads: 0, conversionRate: null }
        : { inquiries: 18, freeTrials: 5, dropIns: 3, directSignups: 2, conversions: 6, convertedLeads: 6, totalLeads: url.searchParams.get('interval') === 'day' ? 10 : 20, conversionRate: url.searchParams.get('interval') === 'day' ? 60 : 30 }
      if (legacy) { delete totals.totalLeads; delete totals.convertedLeads; delete totals.conversionRate }
      const start = url.searchParams.get('start') ?? (delayed ? '2026-11-01' : '2025-11-28'), end = url.searchParams.get('end') ?? (delayed ? '2026-12-10' : '2026-11-27')
      data = { start, end, today: '2026-11-27', timezone: 'America/New_York', interval: url.searchParams.get('interval'), totals,
        buckets: [{ key: start, start, end, ...totals }] }
      if (cohort) {
        const counts = { inquiries: 0, freeTrials: 0, dropIns: 0, directSignups: 0, conversions: 0, totalLeads: 0, convertedLeads: 0, conversionRate: null as number | null }
        data = { start: '2026-11-01', end: '2026-11-20', today: '2026-11-27', timezone: 'America/New_York', interval: 'day',
          totals: { inquiries: 2, freeTrials: 1, dropIns: 1, directSignups: 1, conversions: 2, totalLeads: 3, convertedLeads: 2, conversionRate: 2 / 3 * 100 },
          buckets: [
            { ...counts, key: '2026-11-01', start: '2026-11-01', end: '2026-11-01', inquiries: 1, freeTrials: 1, conversions: 1, totalLeads: 1, convertedLeads: 1, conversionRate: 100 },
            { ...counts, key: '2026-11-02', start: '2026-11-02', end: '2026-11-02', inquiries: 1, dropIns: 1, totalLeads: 1, conversionRate: 0 },
            { ...counts, key: '2026-11-03', start: '2026-11-03', end: '2026-11-03', directSignups: 1, conversions: 1, totalLeads: 1, convertedLeads: 1, conversionRate: 100 },
            { ...counts, key: '2026-11-04', start: '2026-11-04', end: '2026-11-04' },
          ] }
      }
      if (delayed) data = buildLeadConversionTrend([
        ...['inquiries', 'totalLeads', 'conversions', 'convertedLeads'].map(measure => ({ day: '2026-11-05', measure, count: 1 })),
        { day: '2026-11-10', measure: 'freeTrials', count: 1 },
        ...['directSignups', 'totalLeads', 'conversions', 'convertedLeads'].map(measure => ({ day: '2026-12-08', measure, count: 1 })),
      ], { start, end, interval: url.searchParams.get('interval') ?? 'month' }, '2026-12-10', 'America/New_York')
    }
    return route.fulfill({ json: { success: true, data } })
  })
  await page.goto('/')
  if (permission) await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'Dashboard', exact: true }).click()
  return { requests, errors, reportRequests }
}

test('dashboard opens with lead timeline, selectable breakdowns, bar graph and exact table totals', async ({ page }) => {
  const { errors } = await prepare(page)
  const panel = page.getByRole('region', { name: 'Leads & conversions', exact: true })
  await expect(panel.getByRole('heading', { name: 'Leads & conversions', exact: true })).toBeVisible()
  const rate = panel.getByRole('group', { name: 'Conversion rate', exact: true })
  await expect(rate.getByText('30.0%', { exact: true })).toBeVisible()
  await expect(rate.getByText('6 converted leads ÷ 20 total leads', { exact: true })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Leads & conversions', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('region', { name: 'Enrollment & Loss Data' })).toHaveCount(0)
  await expect(panel.getByRole('img', { name: /Timeline of lead activity/ })).toBeVisible()
  await panel.getByRole('button', { name: 'Bar graph', exact: true }).click()
  await expect(panel.getByRole('img', { name: /Bar graph of lead activity/ })).toBeVisible()
  await panel.getByRole('button', { name: 'Table', exact: true }).click()
  const table = panel.getByRole('table')
  await expect(table.getByRole('row', { name: /^Total/ }).getByRole('cell')).toHaveText(['18', '5', '3', '2', '6', '20', '30.0%'])
  await panel.getByRole('checkbox', { name: 'Non-member drop-ins', exact: true }).uncheck()
  await expect(table.getByRole('columnheader', { name: 'Non-member drop-ins', exact: true })).toHaveCount(0)
  for (const label of ['Inquiries', 'Free trials', 'Direct sign-ups', 'Conversions', 'Total leads', 'Conversion rate']) await panel.getByRole('checkbox', { name: label, exact: true }).uncheck()
  await expect(panel.getByText('Select at least one series to display.')).toBeVisible()
  await expect(rate.getByText('30.0%', { exact: true })).toBeVisible()
  await panel.getByRole('checkbox', { name: 'Conversions', exact: true }).check()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(table).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: test.info().outputPath('lead-conversions-mobile.png') })
  expect(errors).toEqual([])
})

test('date controls request daily and weekly data and can reset the range', async ({ page }) => {
  const { requests, errors } = await prepare(page)
  const panel = page.getByRole('region', { name: 'Leads & conversions', exact: true })
  await panel.getByLabel('From', { exact: true }).fill('2026-11-01')
  await panel.getByLabel('Through', { exact: true }).fill('2026-11-20')
  await panel.getByLabel('Group by', { exact: true }).selectOption('day')
  await panel.getByRole('button', { name: 'Apply dates' }).click()
  await expect.poll(() => requests.at(-1)?.searchParams.get('interval')).toBe('day')
  expect(requests.at(-1)?.searchParams.get('start')).toBe('2026-11-01')
  expect(requests.at(-1)?.searchParams.get('end')).toBe('2026-11-20')
  await expect(panel.getByRole('group', { name: 'Conversion rate', exact: true }).getByText('60.0%', { exact: true })).toBeVisible()
  await panel.getByLabel('Group by', { exact: true }).selectOption('week')
  await panel.getByRole('button', { name: 'Apply dates' }).click()
  await expect.poll(() => requests.at(-1)?.searchParams.get('interval')).toBe('week')
  await panel.getByRole('button', { name: 'Last 12 months' }).click()
  await expect(panel.getByLabel('From', { exact: true })).toHaveValue('2025-11-28')
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.screenshot({ path: test.info().outputPath('lead-conversions-desktop.png') })
  expect(errors).toEqual([])
})

test('temporary lead history failure recovers automatically and an empty date range is explicit', async ({ page }) => {
  const { errors, requests } = await prepare(page, { failure: true, empty: true })
  const panel = page.getByRole('region', { name: 'Leads & conversions', exact: true })
  await expect(panel.getByText('No recorded lead or conversion activity in this date range.')).toBeVisible()
  const rate = panel.getByRole('group', { name: 'Conversion rate', exact: true })
  await expect(rate.getByText('—', { exact: true })).toBeVisible()
  await expect(rate.getByText('0 converted leads ÷ 0 total leads', { exact: true })).toBeVisible()
  await expect(rate.getByText('No new leads in this range.')).toBeVisible()
  await expect(panel.getByRole('button', { name: /retry/i })).toHaveCount(0)
  expect(requests).toHaveLength(2)
  expect(errors).toEqual([])
})

test('persistent failures offer manual retry after two automatic attempts', async ({ page }) => {
  const { requests } = await prepare(page, { failure: true, failureCount: 3 })
  const panel = page.getByRole('region', { name: 'Leads & conversions', exact: true })
  await expect(panel.getByText('Lead history is temporarily unavailable.')).toBeVisible()
  expect(requests).toHaveLength(3)
  await panel.getByRole('button', { name: /retry/i }).click()
  await expect(panel.getByRole('group', { name: 'Conversion rate' })).toContainText('30.0%')
  expect(requests).toHaveLength(4)
})

test('validation failures are shown immediately without retrying', async ({ page }) => {
  const { requests } = await prepare(page, { failure: true, failureCount: 10, failureStatus: 400 })
  await expect(page.getByText('Lead history is temporarily unavailable.')).toBeVisible()
  expect(requests).toHaveLength(1)
})

test('network failures recover automatically and explicit Refresh requests fresh summaries', async ({ page }) => {
  const { requests } = await prepare(page, { failure: true, failureStatus: 0 })
  await expect(page.getByRole('group', { name: 'Conversion rate' })).toContainText('30.0%')
  expect(requests).toHaveLength(2)
  await page.getByRole('button', { name: 'Refresh Admin', exact: true }).click()
  await expect.poll(() => requests.length).toBe(3)
  expect(requests.at(-1)?.searchParams.get('refresh')).toBe('1')
  await expect(page.getByRole('group', { name: 'Conversion rate' })).toContainText('30.0%')
})

test('permission failures never retry and billing tabs stay hidden without access', async ({ page }) => {
  const { requests } = await prepare(page, { failure: true, failureCount: 10, failureStatus: 403 })
  await expect(page.getByText('Lead history is temporarily unavailable.')).toBeVisible()
  expect(requests).toHaveLength(1)
  await expect(page.getByRole('tab', { name: 'Billing & revenue', exact: true })).toHaveCount(0)
})

test('tabs load only their selected report and keyboard navigation does not prefetch reports', async ({ page }) => {
  const { reportRequests, errors } = await prepare(page, { financial: true })
  const leads = page.getByRole('tab', { name: 'Leads & conversions', exact: true })
  const enrollment = page.getByRole('tab', { name: 'Enrollment & retention', exact: true })
  await expect(page.getByRole('group', { name: 'Conversion rate' })).toContainText('30.0%')
  expect(reportRequests).toEqual(['/api/admin/new-admin/lead-conversion-trend'])
  await leads.press('ArrowRight')
  await expect(enrollment).toBeFocused()
  await expect(leads).toHaveAttribute('aria-selected', 'true')
  expect(reportRequests).toHaveLength(1)
  await enrollment.press('Enter')
  await expect(page.getByRole('region', { name: 'Enrollment & Loss Data' })).toBeVisible()
  await expect.poll(() => reportRequests.length).toBe(2)
  expect(reportRequests.at(-1)).toBe('/api/admin/new-admin/enrollment-trend')
  await expect(page.getByRole('region', { name: 'Leads & conversions', exact: true })).toHaveCount(0)
  await page.getByRole('tab', { name: 'Billing & revenue', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Billing & Revenue', exact: true })).toBeVisible()
  await expect.poll(() => reportRequests.length).toBe(3)
  expect(reportRequests.at(-1)).toBe('/api/admin/new-admin/billing-dashboard')
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: test.info().outputPath('dashboard-tabs-mobile.png') })
  expect(errors).toEqual([])
})

test('leaving a failed report cancels its pending automatic retry', async ({ page }) => {
  await page.clock.install()
  const { requests } = await prepare(page, { failure: true, failureCount: 10 })
  await expect.poll(() => requests.length).toBe(1)
  await page.getByRole('tab', { name: 'Enrollment & retention', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Enrollment & Loss Data' })).toBeVisible()
  await page.clock.fastForward(10_000)
  expect(requests).toHaveLength(1)
})

test('staff without dashboard permission cannot load lead history', async ({ page }) => {
  const { requests } = await prepare(page, { permission: false })
  await expect(page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'Dashboard', exact: true })).toHaveCount(0)
  expect(requests).toHaveLength(0)
})

test('conversion rate stays unavailable until lead totals are returned', async ({ page }) => {
  const { errors } = await prepare(page, { legacy: true })
  const rate = page.getByRole('group', { name: 'Conversion rate', exact: true })
  await expect(rate.getByText('Unavailable', { exact: true })).toBeVisible()
  expect(errors).toEqual([])
})

test('unique lead totals and cohort conversion rate work in timeline, bars and table', async ({ page }) => {
  const { errors, requests } = await prepare(page, { cohort: true })
  const panel = page.getByRole('region', { name: 'Leads & conversions', exact: true })
  const rate = panel.getByRole('group', { name: 'Conversion rate', exact: true })
  await expect(rate.getByText('66.7%', { exact: true })).toBeVisible()
  await expect(rate).toContainText('2 converted leads ÷ 3 total leads')
  const leadsCheckbox = panel.getByRole('checkbox', { name: 'Total leads', exact: true })
  await expect(leadsCheckbox).toBeChecked()
  await expect(panel.getByRole('checkbox', { name: 'Conversion rate', exact: true })).toBeChecked()
  await expect(panel.locator('.recharts-line-curve[stroke="#005A32"]')).toHaveCSS('stroke-dasharray', 'none')
  await expect(panel.locator('.recharts-line-curve[stroke="#DC2626"]')).toHaveAttribute('stroke-dasharray', '6 4')
  for (const label of ['Inquiries', 'Free trials', 'Non-member drop-ins', 'Direct sign-ups', 'Conversions']) {
    await panel.getByRole('checkbox', { name: label, exact: true }).uncheck()
  }
  await expect(panel.locator('.recharts-line')).toHaveCount(2)
  await expect(panel.locator('.recharts-line-curve[stroke="#6D28D9"]')).toHaveCSS('stroke-dasharray', 'none')
  await leadsCheckbox.uncheck()
  await expect(panel.locator('.recharts-line')).toHaveCount(1)
  await expect(panel.locator('.recharts-line-curve[stroke="#6D28D9"]')).toHaveCount(0)
  await leadsCheckbox.check()
  await expect(panel.locator('.recharts-line')).toHaveCount(2)
  await panel.getByRole('img', { name: /Timeline of lead activity/ }).screenshot({ path: test.info().outputPath('total-leads-and-conversion-rate.png') })
  await expect(panel.getByText('100%', { exact: true })).toBeVisible()
  await panel.getByRole('button', { name: 'Bar graph', exact: true }).click()
  await expect(panel.locator('.recharts-bar')).toHaveCount(1)
  await expect(panel.locator('.recharts-line')).toHaveCount(1)
  await panel.getByRole('button', { name: 'Table', exact: true }).click()
  const table = panel.getByRole('table')
  await expect(table.getByRole('columnheader')).toHaveText(['Period', 'Total leads', 'Conversion rate'])
  await expect(table.getByRole('row', { name: /^Nov 1,/ }).getByRole('cell')).toHaveText(['1', '100.0%'])
  await expect(table.getByRole('row', { name: /^Nov 2,/ }).getByRole('cell')).toHaveText(['1', '0.0%'])
  await expect(table.getByRole('row', { name: /^Nov 3,/ }).getByRole('cell')).toHaveText(['1', '100.0%'])
  await expect(table.getByRole('row', { name: /^Nov 4,/ }).getByRole('cell')).toHaveText(['0', '—'])
  await expect(table.getByRole('row', { name: /^Total/ }).getByRole('cell')).toHaveText(['3', '66.7%'])
  await panel.getByRole('checkbox', { name: 'Total leads', exact: true }).uncheck()
  await panel.getByRole('button', { name: 'Timeline', exact: true }).click()
  await expect(panel.locator('.recharts-line')).toHaveCount(1)
  await expect(panel.getByText('100%', { exact: true })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: test.info().outputPath('lead-conversion-rate-mobile.png') })
  expect(requests).toHaveLength(1)
  expect(errors).toEqual([])
})

test('November inquiry retains its December conversion when viewing November only', async ({ page }) => {
  const { errors, requests } = await prepare(page, { delayed: true })
  const panel = page.getByRole('region', { name: 'Leads & conversions', exact: true })
  await panel.getByRole('button', { name: 'Table', exact: true }).click()
  const table = panel.getByRole('table')
  await expect(table.getByRole('row', { name: /^Nov 1,/ }).getByRole('cell')).toHaveText(['1', '1', '0', '0', '1', '1', '100.0%'])
  await expect(table.getByRole('row', { name: /^Dec 1,/ }).getByRole('cell')).toHaveText(['0', '0', '0', '1', '1', '1', '100.0%'])
  await panel.getByLabel('Through', { exact: true }).fill('2026-11-30')
  await panel.getByRole('button', { name: 'Apply dates', exact: true }).click()
  await expect.poll(() => requests.at(-1)?.searchParams.get('end')).toBe('2026-11-30')
  await expect(table.getByRole('row')).toHaveCount(3)
  await expect(table.getByRole('row', { name: /^Nov 1,/ }).getByRole('cell')).toHaveText(['1', '1', '0', '0', '1', '1', '100.0%'])
  await expect(panel.getByRole('group', { name: 'Conversion rate', exact: true })).toContainText('1 converted leads ÷ 1 total leads')
  await expect(panel.getByText('Leads first recorded in this range who signed up by Dec 10, 2026', { exact: true })).toBeVisible()
  await panel.getByRole('button', { name: 'Timeline', exact: true }).click()
  await expect(panel.getByRole('img', { name: /Timeline of lead activity/ })).toBeVisible()
  await expect(panel.locator('.recharts-line')).toHaveCount(7)
  expect(errors).toEqual([])
})
