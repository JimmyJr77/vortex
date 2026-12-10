import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import dotenv from '../../backend/node_modules/dotenv/lib/main.js'
import pg from '../../backend/node_modules/pg/lib/index.js'
import { listLeads } from '../../backend/newAdmin/leads.js'

const expectedRelease = '1201ebc557c30c59c0cf704fe641cb1ebfda5fec'
const response = await fetch('https://vortex-backend-qybl.onrender.com/api/health')
assert.equal(response.status, 200)
const health = await response.json()
assert.ok(health.releaseCommit && expectedRelease.startsWith(health.releaseCommit), 'The expected backend release is not live.')
assert.equal(health.dbConnected, true)
assert.equal(health.billingSchemaReady, true)
assert.equal(health.accessSchemaReady, true)

dotenv.config({ path: 'backend/.env.local', quiet: true })
const db = new pg.Client({ connectionString: process.env.EXTERNAL_DB_URL,
  ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 15000,
  options: '-c default_transaction_read_only=on -c statement_timeout=45000 -c jit=off' })
await db.connect()
try {
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  const filename = '888_staff_reissued_free_trials.sql'
  const migration = (await db.query('SELECT filename,checksum FROM schema_migrations WHERE filename=$1', [filename])).rows[0]
  assert.ok(migration, 'The admin trial-reissue migration is missing.')
  const sql = await fs.readFile(new URL(`../../backend/migrations/${filename}`, import.meta.url))
  assert.equal(migration.checksum, crypto.createHash('sha256').update(sql).digest('hex'))
  const index = (await db.query("SELECT indexdef FROM pg_indexes WHERE schemaname='public' AND indexname='uq_drop_in_lifetime_trial_member'")).rows[0]
  assert.match(index.indexdef, /staff_reissued_trial IS NOT TRUE/)
  const leads = await listLeads(db, 1, { includeMembers: 'true', pageSize: 100 })
  const raw = (await db.query('SELECT count(*)::int AS count FROM registrations WHERE facility_id=1 AND archived IS NOT TRUE')).rows[0].count
  await db.query('ROLLBACK')
  const result = { verifiedAt: new Date().toISOString(), expectedRelease, health: { status: response.status,
    releaseCommit: health.releaseCommit, dbConnected: health.dbConnected, billingSchemaReady: health.billingSchemaReady,
    accessSchemaReady: health.accessSchemaReady }, migration, publicTrialConstraintRetained: true,
    rawSubmissions: raw, uniqueLeads: leads.total, returnedLeads: leads.rows.length }
  await fs.writeFile(new URL('./production-release-verification.json', import.meta.url), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result))
} finally { await db.end() }
