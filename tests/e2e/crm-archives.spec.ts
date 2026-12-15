import { expect, test } from '@playwright/test'

test('CRM archive toggle retains sorting and filtering with restore and guarded deletion', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const queries: URLSearchParams[] = []
  let restored = false
  let deleted = false
  let blocked = true
  let deletes = 0
  await page.addInitScript(() => {
    localStorage.setItem('vortex_admin', 'true')
    localStorage.setItem('adminToken', 'fixture')
    localStorage.setItem('vortex-admin-info', JSON.stringify({ id: 1, isMaster: false }))
    localStorage.setItem('vortex_admin_portal', 'new-admin')
  })
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    const path = url.pathname
    let data: unknown = []
    const paged = (rows: unknown[]) => ({ rows, total: rows.length, page: 1, pageSize: 25, totalPages: rows.length ? 1 : 0 })
    if (path === '/api/admin/access/me') data = { isMasterAdmin: false, permissions: ['members.view', 'accounts.lifecycle'], user: { id: 1 } }
    if (path === '/api/admin/notifications') data = { notifications: [], unreadCount: 0 }
    if (path === '/api/admin/new-admin/leads') {
      expect(url.searchParams.get('archived')).toBe('false')
      data = paged(restored ? [{ id: 7, firstName: 'Archived', lastName: 'Lead', email: 'lead@example.test', status: 'new', archived: false, contacted: false, followUp: false }] : [])
    }
    if (path === '/api/admin/new-admin/families') data = paged([])
    if (path === '/api/admin/new-admin/crm') {
      queries.push(url.searchParams)
      const rows = [
        ...(!restored ? [{ id: 7, kind: 'lead', name: 'Archived Lead', email: 'lead@example.test' }] : []),
        ...(!deleted ? [{ id: 8, kind: 'member', name: 'Archived Member', email: 'member@example.test', familyName: 'Example Family' }] : []),
      ].filter(row => row.name.toLowerCase().includes((url.searchParams.get('search') || '').toLowerCase()))
      data = paged(url.searchParams.get('record') === 'archived' ? rows.map(row => ({ ...row, archived: true })) : [])
    }
    if (path === '/api/admin/new-admin/leads/7/archive') {
      expect(route.request().postDataJSON()).toEqual({ archived: false })
      restored = true
    }
    if (path === '/api/admin/members/8' && route.request().method() === 'DELETE') {
      deletes++
      if (blocked) return route.fulfill({ status: 409, json: { success: false, blockers: [{ message: 'Billing history prevents deletion.' }] } })
      deleted = true
    }
    return route.fulfill({ json: { success: true, data } })
  })
  await page.goto('/')
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'CRM', exact: true }).click()
  await page.getByRole('group', { name: 'CRM views' }).getByRole('button', { name: 'Leads', exact: true }).click()
  await expect(page.getByLabel('Show archived leads')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'View Archives', exact: true })).toHaveCount(0)
  const navigation = page.getByRole('navigation', { name: 'Admin sections' })
  await navigation.getByRole('button', { name: 'Members & accounts', exact: true }).click()
  await expect(page.getByRole('button', { name: 'View Archives', exact: true })).toHaveCount(0)
  await navigation.getByRole('button', { name: 'CRM', exact: true }).click()
  await page.getByRole('group', { name: 'CRM views' }).getByRole('button', { name: 'Directory', exact: true }).click()
  const toggle = page.getByRole('button', { name: 'View Archives', exact: true })
  const families = page.getByLabel('Families only')
  const labelBox = await families.locator('..').boundingBox()
  const toggleBox = await toggle.boundingBox()
  expect(toggleBox!.x).toBeGreaterThan(labelBox!.x + labelBox!.width)
  await toggle.click()
  await expect(page.getByRole('heading', { name: 'CRM', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Archived CRM' })).toHaveCount(0)
  await expect(page.getByRole('table', { name: 'CRM records' })).toContainText('Archived Lead')
  await expect(page.getByRole('table')).toContainText('Archived Member')
  await page.getByRole('button', { name: 'Name', exact: true }).click()
  await expect.poll(() => queries.at(-1)?.get('sortDir')).toBe('desc')
  expect(queries.at(-1)?.get('record')).toBe('archived')
  await page.getByRole('searchbox', { name: 'Search people and families' }).fill('Lead')
  await expect(page.getByRole('button', { name: 'Archived Member', exact: true })).toHaveCount(0)
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Restore Archived Lead', exact: true }).first().click()
  await expect(page.getByText('No CRM records match these filters.')).toBeVisible()
  await page.getByRole('button', { name: 'View Current Records', exact: true }).click()
  await expect.poll(() => queries.at(-1)?.get('record')).toBe('active')
  expect(queries.at(-1)?.get('search')).toBe('Lead')
  await page.getByRole('button', { name: 'View Archives', exact: true }).click()
  await page.getByRole('searchbox', { name: 'Search people and families' }).clear()
  const remove = page.getByRole('button', { name: 'Permanently delete Archived Member', exact: true }).first()
  await remove.click()
  const dialog = page.getByRole('dialog', { name: 'Delete permanently', exact: true })
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  expect(deletes).toBe(0)
  for (const succeeds of [false, true]) {
    blocked = !succeeds
    await remove.click()
    await dialog.getByLabel('Type DELETE to confirm').fill('DELETE')
    await dialog.getByRole('button', { name: 'Delete permanently', exact: true }).click()
    if (!succeeds) await expect(page.getByRole('alert')).toContainText('Billing history prevents deletion.')
  }
  await expect(page.getByText('No CRM records match these filters.')).toBeVisible()
  expect(deletes).toBe(2)
  expect(errors).toEqual([])
})

test('an archived lead explains its separate member account and opens that account', async ({ page }) => {
  const errors: string[] = []
  const workspaceRequests: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const lead = { id: 7, kind: 'lead', name: 'Archived Lead', email: 'lead@example.test', phone: null,
    familyId: null, familyName: null, status: 'lead', familyActive: false, archived: true,
    leadStatus: 'closed', childCount: 0, memberCount: 0, age: null, dateOfBirth: null, updatedAt: null }
  const paged = (rows: unknown[]) => ({ rows, total: rows.length, page: 1, pageSize: 25, totalPages: rows.length ? 1 : 0 })
  await page.addInitScript(() => {
    localStorage.setItem('vortex_admin', 'true')
    localStorage.setItem('adminToken', 'fixture')
    localStorage.setItem('vortex-admin-info', JSON.stringify({ id: 1, isMaster: false }))
    localStorage.setItem('vortex_admin_portal', 'new-admin')
  })
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    const path = url.pathname
    let data: unknown = []
    if (path === '/api/admin/access/me') data = { isMasterAdmin: false, permissions: ['members.view'], user: { id: 1 } }
    if (path === '/api/admin/notifications') data = { notifications: [], unreadCount: 0 }
    if (path === '/api/admin/new-admin/crm') data = paged(url.searchParams.get('record') === 'archived' ? [lead] : [])
    if (path === '/api/admin/new-admin/crm/lead/7') data = {
      person: lead, people: [], children: [], classes: paged([]), inquiries: [],
      linkedMember: { id: 62, name: 'Current Member', archived: false },
    }
    if (path === '/api/admin/new-admin/families/42/enrollment-requests') data = { people: [], payerMemberId: null, requests: [] }
    if (path === '/api/admin/new-admin/members/62/workspace') {
      workspaceRequests.push(path)
      data = {
        family: { id: 42, name: 'Preserved Family', archived: false },
        people: [{ id: 62, name: 'Current Member', isActive: true, currentHousehold: true, guardianFor: [], dateOfBirth: null }],
        participation: [], trials: { rows: [], total: 0 }, leads: { rows: [], total: 0 }, financial: null,
        permissions: { canViewBilling: false }, history: { rows: [], nextCursor: null },
      }
    }
    return route.fulfill({ json: { success: true, data } })
  })
  await page.goto('/')
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'CRM', exact: true }).click()
  await page.getByRole('button', { name: 'View Archives', exact: true }).click()
  await expect(page.getByText('Archived members are the original accounts, not separate copies.', { exact: false })).toBeVisible()
  await page.getByRole('table', { name: 'CRM records' }).getByRole('button', { name: 'Archived Lead', exact: true }).click()
  const detail = page.getByRole('dialog', { name: 'Archived Lead', exact: true })
  await expect(detail).toContainText('Archiving or deleting this lead does not archive or delete the member account or its class history.')
  await expect(detail).toContainText('The linked member account is not archived.')
  await detail.getByRole('button', { name: 'Open linked member account', exact: true }).click()
  const workspace = page.getByRole('region', { name: 'Unified family workspace', exact: true })
  await expect(workspace.getByRole('heading', { name: 'Preserved Family', exact: true })).toBeVisible()
  await expect(workspace).toContainText('Current Member')
  expect(workspaceRequests).toEqual(['/api/admin/new-admin/members/62/workspace'])
  await expect(detail).toHaveCount(0)
  expect(errors).toEqual([])
})
