import { expect, test } from '@playwright/test'

test('youth signup directs a returning guardian to sign in before creating a pending household', async ({ page }) => {
  const writes: string[] = []
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/signup/check-email') return route.fulfill({ json: { success: true, data: { exists: true } } })
    if (path === '/api/signup/minor-start') writes.push(path)
    return route.fulfill({ json: { success: true, data: [] } })
  })
  await page.goto('/signup/family?mode=minor')
  await page.getByLabel('Parent/guardian email *').fill(' Parent@Example.TEST ')
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('guardian already has an account')
  await expect(page.getByRole('link', { name: 'Sign in or reset password' })).toHaveAttribute('href', '/?login=1')
  await expect(page.getByText('Step 1 of 2')).toBeVisible()
  expect(writes).toEqual([])
})

test('an invite for an existing guardian cannot be completed as a new account', async ({ page }) => {
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/signup/invite/token/verify') return route.fulfill({ status: 409, json: {
      success: false, code: 'EXISTING_ACCOUNT_LOGIN_REQUIRED', message: 'An account with this email already exists.',
    } })
    return route.fulfill({ json: { success: true, data: [] } })
  })
  await page.goto('/signup/invite?token=token')
  await expect(page.getByRole('alert')).toContainText('already exists')
  await expect(page.getByRole('link', { name: 'Sign in or reset password' })).toHaveAttribute('href', '/?login=1')
  await expect(page.getByRole('button', {name:/Complete signup/})).toHaveCount(0)
})
