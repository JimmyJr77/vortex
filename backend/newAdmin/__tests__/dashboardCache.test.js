import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { createDashboardCache, invalidateDashboardOnWrite } from '../dashboardCache.js'
import { registerNewAdminRoutes } from '../registerRoutes.js'

test('summary cache shares concurrent reads, isolates facilities, filters and financial permissions, and expires', async () => {
  let now = 0, loads = 0
  const cache = createDashboardCache({ now: () => now })
  const load = async () => ++loads
  assert.deepEqual(await Promise.all([
    cache.read(1, ['enrollment', true], load), cache.read(1, ['enrollment', true], load),
  ]), [1, 1])
  assert.equal(await cache.read(1, ['enrollment', true], load), 1)
  assert.equal(await cache.read(2, ['enrollment', true], load), 2)
  assert.equal(await cache.read(1, ['enrollment', false], load), 3)
  assert.equal(await cache.read(1, ['leads', '2026-11-01'], load), 4)
  now = 45_000
  assert.equal(await cache.read(1, ['enrollment', true], load), 5)
})

test('failed loads are not cached and manual refresh bypasses a successful snapshot', async () => {
  const cache = createDashboardCache()
  await assert.rejects(cache.read(1, [], () => { throw new Error('temporary') }), /temporary/)
  assert.equal(await cache.read(1, [], async () => 'recovered'), 'recovered')
  assert.equal(await cache.read(1, [], async () => 'fresh', { refresh: true }), 'fresh')
  assert.equal(await cache.read(1, [], async () => 'unused'), 'fresh')
})

test('successful writes invalidate snapshots and an older in-flight read cannot repopulate them', async () => {
  const cache = createDashboardCache()
  let finishOld
  const old = cache.read(1, [], () => new Promise(resolve => { finishOld = resolve }))
  await Promise.resolve()
  const res = new EventEmitter()
  res.statusCode = 200
  let next = false
  invalidateDashboardOnWrite(cache)({ method: 'POST' }, res, () => { next = true })
  assert.equal(next, true)
  res.emit('finish')
  const fresh = await cache.read(1, [], async () => 'new')
  finishOld('old')
  assert.equal(await old, 'old')
  assert.equal(fresh, 'new')
  assert.equal(await cache.read(1, [], async () => 'unused'), 'new')
})

test('failed writes and ordinary GET reads do not invalidate summaries, and capacity is bounded', async () => {
  const cache = createDashboardCache({ maxEntries: 2 })
  await cache.read(1, [], async () => 1)
  for (const [method, statusCode, path] of [['PUT', 400], ['POST', 500], ['GET', 200], ['POST', 200, '/analytics/event']]) {
    const res = Object.assign(new EventEmitter(), { statusCode })
    invalidateDashboardOnWrite(cache)({ method, path }, res, () => {})
    res.emit('finish')
    assert.equal(await cache.read(1, [], async () => 'unused'), 1)
  }
  await cache.read(2, [], async () => 2)
  await cache.read(3, [], async () => 3)
  assert.equal(await cache.read(1, [], async () => 'reloaded'), 'reloaded')
})

test('dashboard routes authorize cache hits, scope snapshots by facility and honor refresh and successful writes', async () => {
  let reads = 0, chain, onWrite, setHeaders
  const app = { post() {}, put() {}, patch() {}, delete() {},
    use(path, middleware) {
      if (path === '/api') onWrite = middleware
      if (Array.isArray(path)) setHeaders = middleware
    },
    get(path, ...handlers) { if (path.endsWith('/lead-conversion-trend')) chain = handlers },
  }
  const pool = { connect: async () => {
    reads++
    return { release() {}, query: async sql => ({ rows: sql.includes('AS timezone')
      ? [{ timezone: 'America/New_York', today: '2026-11-27' }]
      : sql.includes("to_regclass('account_enrollment_current')") ? [{ shared: false }] : [] }) }
  } }
  registerNewAdminRoutes(app, pool, { jwtSecret: 'test-only' })
  async function get(facilityId, { allowed = true, refresh } = {}) {
    const req = { canonicalAccess: { portalAccess: { admin: true }, facilityId },
      newAdminPermissions: new Map([['members.view', Promise.resolve(allowed)]]), query: { refresh } }
    const res = { statusCode: 200, headers: {}, set(key, value) { this.headers[key] = value },
      status(code) { this.statusCode = code; return this }, json(body) { this.body = body } }
    setHeaders(req, res, () => {})
    let passed = false
    await chain[0](req, res, () => { passed = true })
    if (passed) await chain[1](req, res)
    return res
  }
  assert.equal((await get(1)).body.success, true)
  assert.equal((await get(1)).headers['Cache-Control'], 'private, no-store')
  assert.equal(reads, 1, 'the second visit reuses the summary')
  assert.equal((await get(1, { allowed: false })).statusCode, 403)
  assert.equal(reads, 1, 'a cached result never bypasses authorization')
  await get(2)
  assert.equal(reads, 2, 'another facility gets its own snapshot')
  await get(1, { refresh: '1' })
  assert.equal(reads, 3, 'explicit Refresh reloads even a fresh summary')
  const response = Object.assign(new EventEmitter(), { statusCode: 200 })
  onWrite({ method: 'PATCH' }, response, () => {})
  response.emit('finish')
  await get(1)
  assert.equal(reads, 4, 'a successful edit invalidates the report')
})
