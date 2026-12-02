import { expect, test, type Page } from '@playwright/test'
import type { StoreOrder, StoreProduct } from '../../src/utils/storeApi'

const timestamp = '2026-11-28T15:00:00Z'
const products: StoreProduct[] = [
  { id: 1, name: 'Vortex training shirt (Adult M)', category: 'clothing', priceCents: 2500, inventoryQuantity: 10 },
  { id: 2, name: 'Vortex water bottle', category: 'equipment', priceCents: 1500, inventoryQuantity: 2 },
  { id: 3, name: 'Training snack', category: 'food', priceCents: 300, inventoryQuantity: 0 },
].map(product => ({
  ...product, category: product.category as StoreProduct['category'], tags: [product.category as StoreProduct['category']],
  sku: product.id === 1 ? 'VTX-TEE-AM' : `STORE-${product.id}`, description: 'Ready for your next class.', isPublic: true, isActive: true,
  sortOrder: 0, createdAt: timestamp, updatedAt: timestamp,
}))

const sizedProducts: StoreProduct[] = [
  { ...products[0], id: 10, sku: 'VTX-TEE-YS', name: 'Vortex training shirt (Youth S)', inventoryQuantity: 2 },
  { ...products[0], id: 11, sku: 'VTX-TEE-YM', name: 'Vortex training shirt (Youth M)', inventoryQuantity: 0 },
  { ...products[0], id: 12, sku: 'VTX-TEE-AM', name: 'Vortex training shirt (Adult M)', inventoryQuantity: 1, priceCents: 2800 },
  { ...products[0], id: 13, sku: 'VTX-TEE-AL', name: 'Vortex training shirt (Adult L)', inventoryQuantity: 4, priceCents: 2800 },
]

type CheckoutPayload = { items: Array<{ productId: number; quantity: number }>; paymentMethod: StoreOrder['paymentMethod']; discountCode?: string }

async function mockStore(page: Page, { member = false, historyFailure = false, catalogFailure = false, catalog = products } = {}) {
  const state = { catalogFailure, catalog: catalog.map(product => ({ ...product })), checkouts: [] as { body: unknown; authorization?: string; key?: string }[], productRequests: [] as string[] }
  const errors: string[] = []
  const orders: StoreOrder[] = []
  page.on('pageerror', error => errors.push(error.message))
  if (member) await page.addInitScript(() => {
    localStorage.setItem('vortex_member_token', 'store-member-token')
    localStorage.setItem('vortex_member', JSON.stringify({ id: 74, fullName: 'Jordan Rivera', availablePortals: ['member'] }))
  })
  await page.route('**/api/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const json = (data: unknown) => route.fulfill({ json: { success: true, data } })
    if (path === '/api/store/products' || path === '/api/members/store/products') {
      state.productRequests.push(path)
      if (state.catalogFailure) return route.fulfill({ status: 503, json: { success: false, message: 'Catalog temporarily unavailable.' } })
      return json(state.catalog)
    }
    if (path === '/api/members/store/orders') {
      if (historyFailure) return route.fulfill({ status: 503, json: { success: false } })
      return json(orders)
    }
    if (path === '/api/members/store/checkout') {
      state.checkouts.push({ body: request.postDataJSON(), authorization: request.headers().authorization, key: request.headers()['idempotency-key'] })
      const payload = request.postDataJSON() as CheckoutPayload
      const items = payload.items.map((line, index) => {
        const product = state.catalog.find(product => product.id === line.productId)!
        return { id: index + 1, productId: product.id, productName: product.name, sku: product.sku,
          unitPriceCents: product.priceCents, quantity: line.quantity, lineTotalCents: product.priceCents * line.quantity }
      })
      const subtotalCents = items.reduce((sum, item) => sum + item.lineTotalCents, 0)
      const discountCents = payload.discountCode === 'SAVE20' ? Math.round(subtotalCents * 0.2) : 0
      state.catalog = state.catalog.map(product => {
        const line = payload.items.find(line => line.productId === product.id)
        return line && product.inventoryQuantity != null
          ? { ...product, inventoryQuantity: Math.max(0, product.inventoryQuantity - line.quantity) }
          : product
      })
      const order: StoreOrder = {
        id: 90, orderNumber: 'STORE-90', memberId: 74, purchaserName: 'Jordan Rivera', purchaserEmail: 'jordan@example.test',
        source: 'member', status: 'placed', paymentStatus: 'billed_to_account', paymentMethod: 'billing_account',
        subtotalCents, discountCents, totalCents: subtotalCents - discountCents, discountCode: payload.discountCode ?? null, externalReference: null,
        fulfillmentNote: '', pickedUpAt: null, receiptSentAt: timestamp, createdAt: timestamp, updatedAt: timestamp,
        stripeCheckoutUrl: null, items,
      }
      orders.push(order)
      return json(order)
    }
    if (path === '/api/members/me') return json({ id: 74, firstName: 'Jordan', lastName: 'Rivera', dateOfBirth: '1990-01-01', isActive: true, enrollments: [] })
    if (path === '/api/members/portal-config') return json({ hiddenTabs: [], tabOrder: ['home', 'store'], navLayout: [{ type: 'tab', key: 'home' }, { type: 'tab', key: 'store' }] })
    if (path === '/api/public/classes-offered') return json({ programs: [] })
    return json([])
  })
  return { state, errors }
}

test('guests browse the modern store, filter products, and retain a stock-limited cart through sign-in', async ({ page }) => {
  const { state, errors } = await mockStore(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/store')
  await page.getByRole('button', { name: 'Necessary only', exact: true }).click()
  await expect(page.locator('header.np-public-header')).toBeVisible()
  await expect(page.getByRole('contentinfo').getByRole('link', { name: 'Vortex Training Blog' })).toHaveAttribute('href', '/blog')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Gear for training days.')
  await expect(page.getByRole('button', { name: 'Out of stock', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Equipment', exact: true }).click()
  await expect(page.locator('.np-store-product')).toHaveCount(1)
  await page.getByRole('searchbox', { name: 'Search store products' }).fill('missing')
  await expect(page.getByRole('heading', { name: 'No items match your search.' })).toBeVisible()
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(page.locator('.np-store-product')).toHaveCount(3)
  const bottle = page.getByRole('article', { name: 'Vortex water bottle', exact: true })
  await bottle.getByRole('button', { name: 'Add to cart', exact: true }).click()
  await bottle.getByRole('button', { name: 'Add Vortex water bottle', exact: true }).click()
  await expect(bottle.getByRole('button', { name: 'Add Vortex water bottle', exact: true })).toBeDisabled()
  const order = page.getByRole('complementary', { name: 'Your order', exact: true })
  await expect(order.locator('.np-store-subtotal')).toContainText('$30.00')
  await page.reload()
  await expect(order.locator('.np-store-subtotal')).toContainText('$30.00')
  await page.getByRole('link', { name: /View cart/ }).click()
  await expect(order).toBeInViewport()
  await order.getByRole('button', { name: 'Sign in to checkout' }).click()
  await expect(page.getByRole('dialog', { name: 'Account Login', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Close account login' }).click()
  await expect(order.locator('.np-store-subtotal')).toContainText('$30.00')
  await order.getByRole('button', { name: 'Remove Vortex water bottle from cart' }).click()
  await expect(order.getByText('Your cart is ready when you are.')).toBeVisible()
  expect(state.productRequests.every(path => path === '/api/store/products')).toBe(true)
  expect(state.checkouts).toHaveLength(0)
  expect(errors).toEqual([])
})

test('the member Store shortcut opens the same website store and retains account checkout and orders', async ({ page }) => {
  const { state, errors } = await mockStore(page, { member: true })
  await page.goto('/')
  await page.getByRole('button', { name: 'My portal', exact: true }).click()
  await page.getByRole('navigation', { name: 'Member navigation' }).getByRole('button', { name: 'Store', exact: true }).click()
  await expect(page).toHaveURL('/store')
  await page.getByRole('button', { name: 'Necessary only', exact: true }).click()
  await expect(page.locator('header.np-public-header')).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Gear for training days.')
  await expect(page.getByRole('navigation', { name: 'Member navigation' })).toHaveCount(0)
  await expect(page.getByRole('contentinfo').getByRole('link', { name: 'Vortex Training Blog' })).toBeAttached()
  await page.getByRole('article', { name: 'Vortex water bottle', exact: true }).getByRole('button', { name: 'Add to cart' }).click()
  const order = page.getByRole('complementary', { name: 'Your order', exact: true })
  await order.getByText('Have a discount code?').click()
  await order.getByLabel('Store discount code').fill('save20')
  await order.getByRole('button', { name: 'Monthly account', exact: true }).click()
  await expect(order.getByRole('button', { name: 'Monthly account', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await order.getByRole('button', { name: 'Bill to monthly account' }).click()
  await expect(page.getByText('Order STORE-90 is confirmed.', { exact: true })).toBeVisible()
  await expect(order.getByText('Your cart is ready when you are.')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Recent store orders' }).getByText('STORE-90', { exact: true })).toBeVisible()
  expect(state.checkouts).toEqual([{ body: expect.objectContaining({ items: [{ productId: 2, quantity: 1 }], paymentMethod: 'billing_account', discountCode: 'SAVE20' }), authorization: 'Bearer store-member-token', key: expect.stringMatching(/^member-store-/) }])
  expect(state.productRequests).toContain('/api/members/store/products')
  expect(errors).toEqual([])
})

test('a failed order-history request does not prevent members shopping, and the store fits desktop and mobile', async ({ page }) => {
  const { errors } = await mockStore(page, { member: true, historyFailure: true })
  await page.goto('/store')
  await expect(page.locator('.np-store-product')).toHaveCount(3)
  await expect(page.getByText('We couldn’t load your recent orders.', { exact: false })).toBeVisible()
  await page.getByRole('article', { name: 'Vortex water bottle', exact: true }).getByRole('button', { name: 'Add to cart' }).click()
  await expect(page.getByRole('button', { name: 'Continue to card payment' })).toBeEnabled()
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await expect(page.locator('.np-store-product')).toHaveCount(3)
  }
  expect(errors).toEqual([])
})

test('catalog errors can be retried without reloading the store', async ({ page }) => {
  const { state, errors } = await mockStore(page, { catalogFailure: true })
  await page.goto('/store')
  await expect(page.getByRole('alert')).toContainText('Catalog temporarily unavailable.')
  state.catalogFailure = false
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(page.locator('.np-store-product')).toHaveCount(3)
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(errors).toEqual([])
})


test('clothing shows one card with published sizes, requires a selection, and keeps sold-out sizes unavailable', async ({ page }) => {
  const parent = { ...products[0], sku: 'VTX-TEE', name: 'Vortex training shirt' }
  const { errors } = await mockStore(page, { catalog: [parent, ...sizedProducts, products[1]] })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/store')
  await page.getByRole('button', { name: 'Necessary only', exact: true }).click()
  const shirt = page.getByRole('article', { name: 'Vortex training shirt', exact: true })
  await expect(shirt).toHaveCount(1)
  await expect(page.locator('.np-store-product')).toHaveCount(2)
  const size = shirt.getByRole('combobox', { name: 'Size for Vortex training shirt', exact: true })
  await expect(size).toHaveValue('')
  await expect(size.getByRole('option', { name: 'Choose a size', exact: true })).toBeAttached()
  await expect(size.getByRole('option', { name: 'Youth M (out of stock)', exact: true })).toHaveJSProperty('disabled', true)
  await expect(size.getByRole('option')).toHaveCount(5)
  await expect(shirt.getByRole('button', { name: 'Add to cart', exact: true })).toBeDisabled()
  await size.selectOption({ label: 'Youth S' })
  await expect(shirt.locator('.np-store-product-price')).toContainText('$25.00')
  await expect(shirt.getByRole('button', { name: 'Add to cart', exact: true })).toBeEnabled()
  await size.selectOption({ label: 'Adult M' })
  await expect(shirt.locator('.np-store-product-price')).toContainText('$28.00')
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  }
  expect(errors).toEqual([])
})

test('multiple clothing sizes persist as separate cart lines and checkout reserves their exact catalog IDs', async ({ page }) => {
  const { state, errors } = await mockStore(page, { member: true, catalog: sizedProducts })
  await page.goto('/store')
  await page.getByRole('button', { name: 'Necessary only', exact: true }).click()
  const shirt = page.getByRole('article', { name: 'Vortex training shirt', exact: true })
  const size = shirt.getByRole('combobox', { name: 'Size for Vortex training shirt', exact: true })
  await size.selectOption({ label: 'Youth S' })
  await shirt.getByRole('button', { name: 'Add to cart', exact: true }).click()
  await shirt.getByRole('button', { name: 'Add Vortex training shirt (Youth S)', exact: true }).click()
  await expect(shirt.getByRole('button', { name: 'Add Vortex training shirt (Youth S)', exact: true })).toBeDisabled()
  await size.selectOption({ label: 'Adult M' })
  await shirt.getByRole('button', { name: 'Add to cart', exact: true }).click()
  const order = page.getByRole('complementary', { name: 'Your order', exact: true })
  await expect(order.getByRole('heading', { name: 'Vortex training shirt (Youth S)', exact: true })).toBeVisible()
  await expect(order.getByRole('heading', { name: 'Vortex training shirt (Adult M)', exact: true })).toBeVisible()
  await expect(order.locator('.np-store-subtotal')).toContainText('$78.00')
  await page.reload()
  await expect(order.getByRole('heading', { name: 'Vortex training shirt (Youth S)', exact: true })).toBeVisible()
  await expect(order.getByRole('heading', { name: 'Vortex training shirt (Adult M)', exact: true })).toBeVisible()
  await expect(order.locator('.np-store-subtotal')).toContainText('$78.00')
  await order.getByRole('button', { name: 'Monthly account', exact: true }).click()
  const catalogRequests = state.productRequests.length
  await order.getByRole('button', { name: 'Bill to monthly account' }).click()
  await expect(page.getByText('Order STORE-90 is confirmed.', { exact: true })).toBeVisible()
  expect(state.checkouts).toEqual([{ body: expect.objectContaining({
    items: expect.arrayContaining([{ productId: 10, quantity: 2 }, { productId: 12, quantity: 1 }]),
    paymentMethod: 'billing_account',
  }), authorization: 'Bearer store-member-token', key: expect.stringMatching(/^member-store-/) }])
  await expect.poll(() => state.productRequests.length).toBeGreaterThan(catalogRequests)
  await expect(size.getByRole('option', { name: 'Youth S (out of stock)', exact: true })).toHaveJSProperty('disabled', true)
  await expect(size.getByRole('option', { name: 'Adult M (out of stock)', exact: true })).toHaveJSProperty('disabled', true)
  await expect(order.getByText('Your cart is ready when you are.')).toBeVisible()
  expect(errors).toEqual([])
})

test('the store uses active public inventory and requires configured sizes for clothing', async ({ page }) => {
  const { errors } = await mockStore(page, { catalog: [
    ...sizedProducts,
    { ...sizedProducts[0], id: 20, sku: 'OTHER-TEE-YS' },
    { ...products[0], id: 21, name: 'Vortex warmup top', sku: 'WARMUP' },
    { ...products[0], id: 22, name: 'Retired shirt', isActive: false },
    { ...products[0], id: 23, name: 'Staff-only shirt', isPublic: false },
  ] })
  await page.goto('/store')
  await expect(page.locator('.np-store-product')).toHaveCount(3)
  await expect(page.getByRole('heading', { name: 'Retired shirt', exact: true })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Staff-only shirt', exact: true })).toHaveCount(0)
  await expect(page.getByRole('article', { name: 'Vortex training shirt', exact: true })).toHaveCount(2)
  const unsized = page.getByRole('article', { name: 'Vortex warmup top', exact: true })
  await expect(unsized.getByRole('combobox')).toHaveCount(0)
  await expect(unsized.getByRole('button', { name: 'Add to cart', exact: true })).toHaveCount(0)
  await expect(unsized.getByText('Size availability not listed', { exact: true })).toBeVisible()
  await expect(unsized.getByRole('link', { name: 'Ask about sizes', exact: true })).toHaveAttribute('href', '/contact#inquiry')
  expect(errors).toEqual([])
})

test('returning to the store refreshes inventory and reconciles saved cart quantities and removed items', async ({ page }) => {
  const { state, errors } = await mockStore(page, { member: true, catalog: sizedProducts })
  await page.goto('/store')
  await page.getByRole('button', { name: 'Necessary only', exact: true }).click()
  const shirt = page.getByRole('article', { name: 'Vortex training shirt', exact: true })
  const size = shirt.getByRole('combobox', { name: 'Size for Vortex training shirt', exact: true })
  await size.selectOption({ label: 'Youth S' })
  await shirt.getByRole('button', { name: 'Add to cart', exact: true }).click()
  await shirt.getByRole('button', { name: 'Add Vortex training shirt (Youth S)', exact: true }).click()
  await size.selectOption({ label: 'Adult M' })
  await shirt.getByRole('button', { name: 'Add to cart', exact: true }).click()
  const order = page.getByRole('complementary', { name: 'Your order', exact: true })
  await expect(order.locator('.np-store-subtotal')).toContainText('$78.00')
  const requests = state.productRequests.length
  state.catalog = state.catalog.filter(product => product.id !== 12)
    .map(product => product.id === 10 ? { ...product, inventoryQuantity: 1 } : product)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect.poll(() => state.productRequests.length).toBeGreaterThan(requests)
  await expect(order.locator('.np-store-subtotal')).toContainText('$25.00')
  await expect(order.getByRole('heading', { name: 'Vortex training shirt (Adult M)', exact: true })).toHaveCount(0)
  await expect(order.getByRole('button', { name: 'Add Vortex training shirt (Youth S)', exact: true })).toBeDisabled()
  await expect(page.getByRole('status').filter({ hasText: 'Your cart was updated to match current availability. Please review your order.' })).toBeVisible()
  await page.reload()
  await expect(order.locator('.np-store-subtotal')).toContainText('$25.00')
  expect(errors).toEqual([])
})

test('red shirts keep YXS as youth and XXL as adult through size selection and checkout', async ({ page }) => {
  const { state, errors } = await mockStore(page, { member: true, catalog: [
    { ...sizedProducts[0], id: 30, sku: 'VTX-TEE-RED-YL', name: 'Vortex T-Shirt (Red Youth L)' },
    { ...sizedProducts[0], id: 31, sku: 'VTX-TEE-RED-AM', name: 'Vortex T-Shirt (Red Adult M)' },
    { ...sizedProducts[0], id: 32, sku: 'VTX-TEE-BLUE-AM', name: 'Vortex T-Shirt (Blue Adult M)' },
    { ...sizedProducts[0], id: 33, sku: 'VTX-TEE-RED-YXS', name: 'Vortex T-Shirt (Red Youth XS)' },
    { ...sizedProducts[0], id: 34, sku: 'VTX-TEE-RED-AXXL', name: 'Vortex T-Shirt (Red Adult XXL)' },
  ] })
  await page.goto('/store')
  await page.getByRole('button', { name: 'Necessary only', exact: true }).click()
  await expect(page.locator('.np-store-product')).toHaveCount(2)
  const red = page.getByRole('article', { name: 'Vortex T-Shirt (Red)', exact: true })
  const size = red.getByRole('combobox', { name: 'Size for Vortex T-Shirt (Red)', exact: true })
  await expect(size.getByRole('option')).toHaveText(['Choose a size', 'Youth XS', 'Youth L', 'Adult M', 'Adult XXL'])
  await expect(size.getByRole('option', { name: 'Youth XXL', exact: true })).toHaveCount(0)
  await size.selectOption({ label: 'Youth L' })
  await red.getByRole('button', { name: 'Add to cart', exact: true }).click()
  await expect(page.getByRole('complementary', { name: 'Your order', exact: true })
    .getByRole('heading', { name: 'Vortex T-Shirt (Red Youth L)', exact: true })).toBeVisible()
  await expect(page.getByRole('article', { name: 'Vortex T-Shirt (Blue)', exact: true })).toHaveCount(1)
  for (const label of ['Youth XS', 'Adult XXL']) {
    await size.selectOption({ label })
    await red.getByRole('button', { name: 'Add to cart', exact: true }).click()
    await expect(page.getByRole('complementary', { name: 'Your order', exact: true })
      .getByRole('heading', { name: `Vortex T-Shirt (Red ${label})`, exact: true })).toBeVisible()
  }
  const order = page.getByRole('complementary', { name: 'Your order', exact: true })
  await order.getByRole('button', { name: 'Monthly account', exact: true }).click()
  await order.getByRole('button', { name: 'Bill to monthly account' }).click()
  await expect(page.getByText('Order STORE-90 is confirmed.', { exact: true })).toBeVisible()
  expect(state.checkouts).toHaveLength(1)
  expect(state.checkouts[0].body).toMatchObject({ items: expect.arrayContaining([
    { productId: 33, quantity: 1 }, { productId: 34, quantity: 1 },
  ]) })
  expect(errors).toEqual([])
})

test('clothing prices reflect purchasable sizes when the cheapest size is sold out', async ({ page }) => {
  const { errors } = await mockStore(page, { catalog: [
    { ...sizedProducts[0], inventoryQuantity: 0 },
    sizedProducts[2],
    sizedProducts[3],
  ] })
  await page.goto('/store')
  const shirt = page.getByRole('article', { name: 'Vortex training shirt', exact: true })
  await expect(shirt.locator('.np-store-product-price > strong')).toHaveText('$28.00')
  await expect(shirt.getByRole('combobox', { name: 'Size for Vortex training shirt', exact: true })
    .getByRole('option', { name: 'Youth S (out of stock)', exact: true })).toHaveJSProperty('disabled', true)
  expect(errors).toEqual([])
})
