import fs from 'node:fs/promises'
import { chromium } from 'playwright'
import { expect } from '@playwright/test'

const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 2200, height: 1100 } })
  await page.addInitScript(() => {
    localStorage.setItem('vortex_admin', 'true')
    localStorage.setItem('adminToken', 'release-verification-fixture')
    localStorage.setItem('vortex-admin-info', JSON.stringify({ id: 1, isMaster: false }))
    localStorage.setItem('vortex_admin_portal', 'new-admin')
  })
  const base = { phone: null, status: 'new', notes: null, message: '', contacted: false,
    followUp: false, firstContactedAt: null, createdAt: '2026-12-01T12:00:00Z', hasFreeTrialUsed: true }
  const records = [
    { ...base, id: 1, firstName: 'Trial', lastName: 'Prospect', email: 'prospect@example.test', displayStatus: 'lead', convertedMemberId: null },
    { ...base, id: 2, firstName: 'Converted', lastName: 'Member', email: 'member@example.test', displayStatus: 'converted', convertedMemberId: 100 },
  ]
  // Validate the deployed client with isolated synthetic API responses. No
  // production account session or production write is used by this browser.
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    let data = []
    if (url.pathname === '/api/admin/access/me') data = { isMasterAdmin: false,
      permissions: ['members.view', 'members.edit', 'scheduling.manage'], roles: ['ADMIN'], user: { id: 1 } }
    if (url.pathname === '/api/admin/new-admin/families') data = { rows: [], total: 0, page: 1, pageSize: 25, totalPages: 0 }
    if (url.pathname === '/api/admin/new-admin/leads') data = { rows: records, total: 2, page: 1, pageSize: 25, totalPages: 1 }
    await route.fulfill({ json: { success: true, data } })
  })
  await page.goto('https://vortexathletics.com/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Leads', exact: true }).click()
  const prospect = page.getByRole('row').filter({ has: page.getByRole('button', { name: 'Trial Prospect', exact: true }) })
  const converted = page.getByRole('row').filter({ has: page.getByRole('button', { name: 'Converted Member', exact: true }) })
  for (const row of [prospect, converted]) {
    await expect(row.getByRole('button', { name: 'Notes', exact: true })).toBeVisible()
    await expect(row.getByRole('button', { name: 'Free trial', exact: true })).toBeEnabled()
  }
  await expect(prospect.getByRole('button', { name: 'Convert', exact: true })).toBeVisible()
  await expect(converted.getByRole('button', { name: 'Member', exact: true })).toBeVisible()
  await expect(converted.getByRole('button', { name: 'Convert', exact: true })).toHaveCount(0)
  await page.screenshot({ path: new URL('./production-leads.png', import.meta.url).pathname, fullPage: true })
  const result = { checkedAt: new Date().toISOString(), url: page.url(), syntheticApiResponses: true,
    notesVisible: true, repeatTrialActionVisible: true, prospectConvertVisible: true, convertedMemberVisible: true }
  await fs.writeFile(new URL('./production-leads-verification.json', import.meta.url), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result))
} finally { await browser.close() }
