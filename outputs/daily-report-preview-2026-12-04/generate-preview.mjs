import fs from 'node:fs/promises'
import dotenv from '../../backend/node_modules/dotenv/lib/main.js'
import pg from '../../backend/node_modules/pg/lib/index.js'
import { buildVortexDailyReport, renderDailyRosterEmail } from '../../backend/scheduling/dailyRoster.js'
import { EMAIL_LOGO_CID, escapeHtml, normalizeOutboundEmailHtml } from '../../backend/email/emailHtml.js'

dotenv.config({ path: 'backend/.env.local', quiet: true })
if (!process.env.EXTERNAL_DB_URL) throw new Error('The production read-only preview connection is unavailable.')
const db = new pg.Client({
  connectionString: process.env.EXTERNAL_DB_URL,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 15000,
  application_name: 'vortex-daily-report-preview',
  options: '-c default_transaction_read_only=on -c statement_timeout=45000 -c jit=off',
})
const generatedAt = new Date()
await db.connect()
try {
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  const roster = await buildVortexDailyReport(db, '2026-12-04', { through: generatedAt })
  const message = renderDailyRosterEmail(roster)
  if (/Household balances by service month|Households with balances due/.test(message.text)) throw new Error('Unexpected household snapshot in the report.')
  const previewNote = `Sample for Friday, December 4, 2026. Generated ${generatedAt.toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'long', timeStyle: 'short' })} Eastern from current records. Recent activity covers the preceding 24 hours; tomorrow’s delivered report may differ.`
  const logo = await fs.readFile(new URL('../../public/vortex-athletics-gymnastics-logo.png', import.meta.url))
  const html = normalizeOutboundEmailHtml(`<p style="padding:12px;background:#fff7ed;border:1px solid #fed7aa;font-size:14px">${escapeHtml(previewNote)}</p>${message.html}`, { text: message.text })
    .replaceAll(`cid:${EMAIL_LOGO_CID}`, `data:image/png;base64,${logo.toString('base64')}`)
  await fs.writeFile(new URL('./sample-report.html', import.meta.url), html)
  await fs.writeFile(new URL('./sample-report.txt', import.meta.url), `${previewNote}\n\n${message.text}\n`)
  const summary = { generatedAt: generatedAt.toISOString(), reportDate: roster.date, subject: message.subject,
    classes: roster.classCount, enrollments: roster.athleteCount, inquiries: roster.report.inquiries.length,
    overdueHouseholds: roster.report.unpaid.length, unpaidCents: roster.report.unpaid.reduce((sum, row) => sum + row.remainingCents, 0),
    trialBookings: roster.report.trials.length }
  await fs.writeFile(new URL('./summary.json', import.meta.url), JSON.stringify(summary, null, 2))
  await db.query('ROLLBACK')
  console.log(JSON.stringify(summary))
} finally { await db.end() }
