import { expect, test, type Page } from '@playwright/test'

async function prepare(page: Page, { failure = false, permission = true, empty = false, legacy = false, cohort = false } = {}) {
  const requests: URL[] = [], errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    localStorage.setItem('vortex_admin', 'true')
    localStorage.setItem('adminToken', 'test-admin')
    localStorage.setItem('vortex-admin-info', JSON.stringify({ id: 1, name: 'Dashboard Admin', isMaster: false }))
    localStorage.setItem('vortex_admin_portal', 'new-admin')
  })
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url())
    let data: unknown = null
    if (url.pathname === '/api/admin/access/me') data = { isMasterAdmin: false, permissions: [permission ? 'members.view' : 'classes.view'], roles: ['ADMIN'], user: { id: 1 } }
    if (url.pathname.endsWith('/families') || url.pathname.endsWith('/classes')) data = { rows: [], total: 0, page: 1, pageSize: 25, totalPages: 0 }
    if (url.pathname.endsWith('/lead-conversion-trend')) {
      requests.push(url)
      if (failure) { failure = false; return route.fulfill({ status: 503, json: { success: false, message: 'Lead history is temporarily unavailable.' } }) }
      const totals: { inquiries: number; freeTrials: number; dropIns: number; directSignups: number; conversions: number; totalLeads?: number; convertedLeads?: number; conversionRate?: number | null } = empty
        ? { inquiries: 0, freeTrials: 0, dropIns: 0, directSignups: 0, conversions: 0, totalLeads: 0, convertedLeads: 0, conversionRate: null }
        : { inquiries: 18, freeTrials: 5, dropIns: 3, directSignups: 2, conversions: 8, convertedLeads: 6, totalLeads: url.searchParams.get('interval') === 'day' ? 10 : 20, conversionRate: url.searchParams.get('interval') === 'day' ? 60 : 30 }
      if (legacy) { delete totals.totalLeads; delete totals.convertedLeads; delete totals.conversionRate }
      const start = url.searchParams.get('start') ?? '2025-11-28', end = url.searchParams.get('end') ?? '2026-11-27'
      data = { start, end, today: '2026-11-27', timezone: 'America/New_York', interval: url.searchParams.get('interval'), totals,
        buckets: [{ key: start, start, end, ...totals }] }
      if (cohort) {
        const counts = { inquiries: 0, freeTrials: 0, dropIns: 0, directSignups: 0, conversions: 0, totalLeads: 0, convertedLeads: 0, conversionRate: null as number | null }
        data = { start: '2026-11-01', end: '2026-11-20', today: '2026-11-27', timezone: 'America/New_York', interval: 'day',
          totals: { inquiries: 2, freeTrials: 1, dropIns: 1, directSignups: 1, conversions: 4, totalLeads: 3, convertedLeads: 2, conversionRate: 2 / 3 * 100 },
          buckets: [
            { ...counts, key: '2026-11-01', start: '2026-11-01', end: '2026-11-01', inquiries: 1, freeTrials: 1, totalLeads: 1, convertedLeads: 1, conversionRate: 100 },
            { ...counts, key: '2026-11-02', start: '2026-11-02', end: '2026-11-02', inquiries: 1, dropIns: 1, totalLeads: 1, conversionRate: 0 },
            { ...counts, key: '2026-11-03', start: '2026-11-03', end: '2026-11-03', directSignups: 1, conversions: 4, totalLeads: 1, convertedLeads: 1, conversionRate: 100 },
            { ...counts, key: '2026-11-04', start: '2026-11-04', end: '2026-11-04' },
          ] }
      }
    }
    return route.fulfill({ json: { success: true, data } })
  })
  await page.goto('/')
  if (permission) await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'Dashboard', exact: true }).click()
  return { requests, errors }
}

test('dashboard opens with lead timeline, selectable breakdowns, bar graph and exact table totals', async ({ page }) => {
  const { errors } = await prepare(page)
  const panel = page.getByRole('region', { name: 'Leads & conversions', exact: true })
  await expect(panel.getByRole('heading', { name: 'Leads & conversions', exact: true })).toBeVisible()
  const rate = panel.getByRole('group', { name: 'Conversion rate', exact: true })
  await expect(rate.getByText('30.0%', { exact: true })).toBeVisible()
  await expect(rate.getByText('6 converted leads ÷ 20 total leads', { exact: true })).toBeVisible()
  expect(await panel.evaluate(element => element.nextElementSibling?.getAttribute('aria-label'))).toBe('Enrollment & Loss Data')
  await expect(panel.getByRole('img', { name: /Timeline of lead activity/ })).toBeVisible()
  await panel.getByRole('button', { name: 'Bar graph', exact: true }).click()
  await expect(panel.getByRole('img', { name: /Bar graph of lead activity/ })).toBeVisible()
  await panel.getByRole('button', { name: 'Table', exact: true }).click()
  const table = panel.getByRole('table')
  await expect(table.getByRole('row', { name: /^Total/ }).getByRole('cell')).toHaveText(['18', '5', '3', '2', '8', '20', '30.0%'])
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

test('failed history can retry and an empty date range is explicit', async ({ page }) => {
  const { errors } = await prepare(page, { failure: true, empty: true })
  const panel = page.getByRole('region', { name: 'Leads & conversions', exact: true })
  await expect(panel.getByText('Lead history is temporarily unavailable.')).toBeVisible()
  await panel.getByRole('button', { name: /retry/i }).click()
  await expect(panel.getByText('No recorded lead or conversion activity in this date range.')).toBeVisible()
  const rate = panel.getByRole('group', { name: 'Conversion rate', exact: true })
  await expect(rate.getByText('—', { exact: true })).toBeVisible()
  await expect(rate.getByText('0 converted leads ÷ 0 total leads', { exact: true })).toBeVisible()
  await expect(rate.getByText('No new leads in this range.')).toBeVisible()
  expect(errors).toEqual([])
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
  for (const label of ['Inquiries', 'Free trials', 'Non-member drop-ins', 'Direct sign-ups', 'Conversions']) {
    await panel.getByRole('checkbox', { name: label, exact: true }).uncheck()
  }
  await expect(panel.locator('.recharts-line')).toHaveCount(2)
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
