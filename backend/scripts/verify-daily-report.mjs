import assert from 'node:assert/strict'
import { createRuntimeDatabasePool } from '../platform/runtimeDatabasePool.js'
import { buildVortexDailyReport, dateInTimeZone, renderDailyRosterEmail } from '../scheduling/dailyRoster.js'

async function verifyReport() {
  const pool = createRuntimeDatabasePool()
  try {
    const client = await pool.connect()
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
      await client.query("SET LOCAL statement_timeout = '45s'")
      const now = new Date()
      const roster = await buildVortexDailyReport(client, dateInTimeZone(now), { through: now })
      const message = renderDailyRosterEmail(roster)
      for (const body of [message.text, message.html]) {
        assert.ok(body.includes('Inquiries') && body.includes('Class roster for'), 'Missing daily report content')
      }
      console.log('[daily-report] Read-only preview passed for', roster.date)
    } finally {
      client.release(true)
    }
  } finally {
    await pool.end()
  }
}

// npm start also runs for local development and other services.
if (!process.argv.includes('--render-web-only') ||
    ['vortex-backend', 'vortex-backend-staging'].includes(process.env.RENDER_SERVICE_NAME)) {
  await verifyReport()
}
