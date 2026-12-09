// Per-process summary cache. Authorization still runs on every request, and
// callers include every data-shaping permission and filter in their cache key.
export function createDashboardCache({ ttlMs = 45_000, maxEntries = 100, now = Date.now } = {}) {
  const entries = new Map()
  return {
    read(facilityId, filters, load, { refresh = false } = {}) {
      const key = JSON.stringify([facilityId, filters])
      const cached = entries.get(key)
      if (cached && (cached.pending || (!refresh && cached.expiresAt > now()))) return cached.task
      entries.delete(key)
      for (const [oldKey, entry] of entries) {
        if (!entry.pending && entry.expiresAt <= now()) entries.delete(oldKey)
      }
      while (entries.size >= maxEntries) entries.delete(entries.keys().next().value)
      const entry = { pending: true, expiresAt: 0, task: null }
      entry.task = Promise.resolve().then(load).then(data => {
        entry.pending = false
        entry.expiresAt = now() + ttlMs
        return data
      }, error => {
        if (entries.get(key) === entry) entries.delete(key)
        throw error
      })
      entries.set(key, entry)
      return entry.task
    },
    clear() { entries.clear() },
  }
}

export function invalidateDashboardOnWrite(cache) {
  return (req, res, next) => {
    // Public page views and clicks cannot change report data. Counting them as
    // writes would discard the cache whenever anyone browses the website.
    if (req.path !== '/analytics/event' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      res.once('finish', () => {
        // Include member signups, legacy admin writes and payment webhooks. A
        // removed in-flight entry cannot repopulate the cache after this clear.
        if (res.statusCode >= 200 && res.statusCode < 400) cache.clear()
      })
    }
    next()
  }
}
