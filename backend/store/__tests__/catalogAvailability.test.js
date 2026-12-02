import assert from 'node:assert/strict'
import test from 'node:test'
import { registerStoreRoutes } from '../registerRoutes.js'

const facilityId = 9
const memberId = 31
const timestamp = '2026-11-28T15:00:00Z'

function product(id, size, inventory) {
  return {
    id, facility_id: facilityId, sku: `VTX-TEE-Y${size}`, name: `Vortex Tee (Red Youth ${size})`,
    category: 'clothing', tags: ['clothing'], price_cents: 2500, inventory_quantity: inventory,
    is_public: true, is_active: true, sort_order: 0, created_at: timestamp, updated_at: timestamp,
  }
}

function routesFor(pool) {
  const routes = new Map()
  const app = Object.fromEntries(['get', 'post', 'patch', 'delete'].map(method => [method, (path, ...handlers) => {
    routes.set(`${method} ${path}`, handlers.at(-1))
  }]))
  registerStoreRoutes(app, pool, { memberAuth: [], requirePermission: () => [] })
  return routes
}

function response() {
  return {
    statusCode: 200, headers: {}, body: null,
    setHeader(name, value) { this.headers[name] = value },
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this },
  }
}

function inventoryPool(initialProducts) {
  const state = { products: structuredClone(initialProducts), order: null, items: [], locks: [], updates: [], rolledBack: false }
  let before
  const query = async (sql, params = []) => {
    const text = String(sql)
    if (text === 'BEGIN') { before = structuredClone({ products: state.products, order: state.order, items: state.items }); return { rows: [] } }
    if (text === 'COMMIT') return { rows: [] }
    if (text === 'ROLLBACK') { Object.assign(state, before); state.rolledBack = true; return { rows: [] } }
    if (text === 'SELECT id FROM facility ORDER BY id ASC LIMIT 1') return { rows: [{ id: facilityId }] }
    if (text.includes('request_fingerprint FROM store_order')) return { rows: [] }
    if (text.includes('AS family_id')) return { rows: [{ family_id: 700 }] }
    if (text.includes('FROM member') && text.includes('is_active = TRUE')) {
      return { rows: [{ id: memberId, facility_id: facilityId, first_name: 'Jordan', last_name: 'Rivera', email: null }] }
    }
    if (text.includes('FROM family_billing_account')) return { rows: [{ id: 51, payer_member_id: memberId }] }
    if (text.includes('INSERT INTO store_order (')) {
      state.order = {
        id: 88, facility_id: facilityId, order_number: params[1], member_id: memberId,
        family_billing_account_id: 51, purchaser_name: 'Jordan Rivera', purchaser_email: null,
        source: 'member', status: 'placed', payment_status: 'billed_to_account', payment_method: 'billing_account',
        subtotal_cents: 0, discount_cents: 0, total_cents: 0, fulfillment_note: 'Pickup at Vortex.',
        created_at: timestamp, updated_at: timestamp,
      }
      return { rows: [{ id: 88 }] }
    }
    if (text.includes('SELECT * FROM store_product')) {
      assert.match(text, /is_active = TRUE/)
      assert.match(text, /is_public = TRUE/)
      if (text.includes('FOR UPDATE')) {
        state.locks.push([...params[1]])
        return { rows: state.products.filter(item => item.facility_id === params[0] && params[1].includes(item.id)
          && item.is_active && (params[2] || item.is_public)).map(item => ({ ...item })) }
      }
      return { rows: state.products.filter(item => item.facility_id === params[0] && item.is_active && item.is_public) }
    }
    if (text.includes('UPDATE store_product')) {
      const item = state.products.find(item => item.id === params[0])
      if (item.inventory_quantity != null) item.inventory_quantity -= params[1]
      state.updates.push({ productId: params[0], quantity: params[1] })
      return { rows: [] }
    }
    if (text.includes('INSERT INTO store_order_item')) {
      state.items.push({
        id: state.items.length + 1, order_id: params[0], product_id: params[1], product_name: params[2],
        sku: params[3], unit_price_cents: params[4], quantity: params[5], line_total_cents: params[6],
      })
      return { rows: [] }
    }
    if (text.includes('UPDATE store_order') && text.includes('SET subtotal_cents')) {
      Object.assign(state.order, { subtotal_cents: params[1], discount_cents: params[2], total_cents: params[3] })
      return { rows: [state.order] }
    }
    if (text.includes('INSERT INTO billing_charge')) return { rows: [{ id: 120 }] }
    if (text.includes('UPDATE store_order') && text.includes('billing_charge_id')) return { rows: [] }
    if (text.includes('FROM store_order o')) return { rows: state.order ? [{ ...state.order }] : [] }
    if (text.includes('FROM store_order_item')) return { rows: state.items.map(item => ({ ...item })) }
    if (text.includes('INSERT INTO store_inventory_adjustment') || text.includes('INSERT INTO store_action_audit')) return { rows: [] }
    throw new Error(`Unexpected catalog availability test query: ${text}`)
  }
  return { state, pool: { query, connect: async () => ({ query, release() {} }) } }
}

const memberRequest = items => ({
  platformAuth: { user: { id: 54, member_id: memberId, facility_id: facilityId } },
  body: { items, paymentMethod: 'billing_account' },
  get: () => 'sized-store-checkout-test',
})

test('public and member catalog responses bypass caches and reflect active public SKU stock', async () => {
  const { pool, state } = inventoryPool([
    product(12, 'S', 1), product(13, 'M', 0),
    { ...product(14, 'L', 7), is_public: false }, { ...product(15, 'XL', 4), is_active: false },
  ])
  const routes = routesFor(pool)
  for (const path of ['/api/store/products', '/api/members/store/products']) {
    const res = response()
    await routes.get(`get ${path}`)(memberRequest([]), res)
    assert.equal(res.statusCode, 200)
    assert.match(res.headers['Cache-Control'], /no-store/)
    assert.deepEqual(res.body.data.map(item => ({ id: item.id, sku: item.sku, stock: item.inventoryQuantity })), [
      { id: 12, sku: 'VTX-TEE-YS', stock: 1 }, { id: 13, sku: 'VTX-TEE-YM', stock: 0 },
    ])
  }
  state.products[0].inventory_quantity = 0
  const refreshed = response()
  await routes.get('get /api/store/products')(memberRequest([]), refreshed)
  assert.equal(refreshed.body.data[0].inventoryQuantity, 0)
})

test('checkout reserves only the selected sized SKU and preserves size on the order receipt item', async () => {
  const { pool, state } = inventoryPool([product(12, 'S', 1), product(13, 'M', 4)])
  const res = response()
  await routesFor(pool).get('post /api/members/store/checkout')(memberRequest([{ productId: 13, quantity: 2 }]), res)
  assert.equal(res.statusCode, 200)
  assert.equal(state.products[0].inventory_quantity, 1)
  assert.equal(state.products[1].inventory_quantity, 2)
  assert.deepEqual(state.locks, [[13]])
  assert.deepEqual(state.updates, [{ productId: 13, quantity: 2 }])
  assert.deepEqual(res.body.data.items, [{
    id: 1, productId: 13, productName: 'Vortex Tee (Red Youth M)', sku: 'VTX-TEE-YM',
    unitPriceCents: 2500, quantity: 2, lineTotalCents: 5000,
  }])
})

test('different sizes of the same clothing item remain separate order lines and stock counts', async () => {
  const { pool, state } = inventoryPool([product(12, 'S', 2), product(13, 'M', 4)])
  const res = response()
  await routesFor(pool).get('post /api/members/store/checkout')(memberRequest([
    { productId: 12, quantity: 1 }, { productId: 13, quantity: 2 },
  ]), res)
  assert.equal(res.statusCode, 200)
  assert.deepEqual(state.products.map(item => item.inventory_quantity), [1, 2])
  assert.deepEqual(res.body.data.items.map(item => [item.sku, item.quantity]), [['VTX-TEE-YS', 1], ['VTX-TEE-YM', 2]])
})

test('a size that sold out after browsing rejects checkout without reserving other sizes', async () => {
  const { pool, state } = inventoryPool([product(12, 'S', 0), product(13, 'M', 4)])
  const res = response()
  await routesFor(pool).get('post /api/members/store/checkout')(memberRequest([
    { productId: 13, quantity: 2 }, { productId: 12, quantity: 1 },
  ]), res)
  assert.equal(res.statusCode, 409)
  assert.match(res.body.message, /Youth S.*out of stock/)
  assert.equal(state.rolledBack, true)
  assert.equal(state.order, null)
  assert.deepEqual(state.products.map(item => item.inventory_quantity), [0, 4])
  assert.deepEqual(state.updates, [])
})

test('archived or internal-only clothing sizes cannot be purchased through member checkout', async () => {
  for (const unavailable of [{ is_active: false }, { is_public: false }]) {
    const { pool, state } = inventoryPool([{ ...product(12, 'S', 4), ...unavailable }])
    const res = response()
    await routesFor(pool).get('post /api/members/store/checkout')(memberRequest([{ productId: 12, quantity: 1 }]), res)
    assert.equal(res.statusCode, 409)
    assert.match(res.body.message, /no longer available/)
    assert.equal(state.rolledBack, true)
    assert.equal(state.products[0].inventory_quantity, 4)
  }
})
