import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  DEPLOY_MIGRATION_CHECKSUM_COMPATIBILITY,
  DEPLOY_MIGRATION_FILES,
  DEPLOY_APPLICATION_MIGRATION_FILES,
  DEPLOY_MIGRATION_LOCK_ID,
  DEPLOY_RELEASE_MIGRATION_FILES,
  legacyMigrationChecksum,
  migrationChecksum,
  runDeployMigrations,
} from '../../deployMigrations.js'

async function migrationDirectory(filenames = DEPLOY_MIGRATION_FILES) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'vortex-deploy-migrations-'))
  for (const [index, filename] of filenames.entries()) {
    await fs.writeFile(path.join(directory, filename), `SELECT ${index + 1};\n`)
  }
  return directory
}

function fakeMigrationClient() {
  const applied = new Map()
  const calls = []
  let transactionSnapshot = null
  return {
    applied,
    calls,
    async query(sql, params = []) {
      const text = String(sql)
      calls.push({ text, params })
      if (text.includes('pg_advisory_lock') || text.includes('pg_advisory_unlock')) return { rows: [] }
      if (text === 'BEGIN') {
        transactionSnapshot = new Map(applied)
        return { rows: [] }
      }
      if (text === 'COMMIT') {
        transactionSnapshot = null
        return { rows: [] }
      }
      if (text === 'ROLLBACK') {
        if (transactionSnapshot) {
          applied.clear()
          for (const [filename, checksum] of transactionSnapshot) applied.set(filename, checksum)
        }
        transactionSnapshot = null
        return { rows: [] }
      }
      if (text.includes('CREATE TABLE IF NOT EXISTS schema_migrations')) return { rows: [] }
      if (text.includes('SELECT filename, checksum')) {
        const checksum = applied.get(params[0])
        return { rows: checksum === undefined ? [] : [{ filename: params[0], checksum }] }
      }
      if (text.includes('INSERT INTO schema_migrations')) {
        applied.set(params[0], params[1])
        return { rows: [] }
      }
      if (text.includes('UPDATE schema_migrations')) {
        if (params.length >= 3 && applied.get(params[0]) !== params[2]) {
          return { rows: [], rowCount: 0 }
        }
        applied.set(params[0], params[1])
        return { rows: [], rowCount: 1 }
      }
      if (text.includes('FROM schema_migrations')) {
        return { rows: [...applied.keys()].map((filename) => ({ filename })) }
      }
      if (
        text.includes('to_regclass')
        || text.includes('information_schema.columns')
        || text.includes('pg_attrdef')
        || text.includes('pg_trigger')
        || text.includes('pg_proc')
        || text.includes('pg_constraint')
        || text.includes('FROM facility')
        || text.includes('FROM app_user au')
        || text.includes('FROM member m')
      ) return { rows: [] }
      if (/^SELECT \d+;/.test(text)) {
        return { rows: [] }
      }
      throw new Error(`Unexpected deploy migration query: ${text}`)
    },
  }
}

test('deploy migration runner applies only the fixed allowlist and is idempotent', async (t) => {
  const migrationsDirectory = await migrationDirectory()
  t.after(() => fs.rm(migrationsDirectory, { recursive: true, force: true }))
  const client = fakeMigrationClient()
  const logger = { info() {} }

  const first = await runDeployMigrations(client, { migrationsDirectory, logger })
  assert.deepEqual(first.applied, DEPLOY_MIGRATION_FILES)
  assert.deepEqual(first.skipped, [])
  assert.equal(first.readiness.ready, true)

  const migrationSqlCalls = () => client.calls.filter(({ text }) => /^SELECT \d+;/.test(text)).length
  assert.equal(migrationSqlCalls(), DEPLOY_MIGRATION_FILES.length)
  const second = await runDeployMigrations(client, { migrationsDirectory, logger })
  assert.deepEqual(second.applied, [])
  assert.deepEqual(second.skipped, DEPLOY_MIGRATION_FILES)
  assert.equal(migrationSqlCalls(), DEPLOY_MIGRATION_FILES.length)
  assert.ok(client.calls.some(({ text, params }) => (
    text.includes('pg_advisory_lock') && params[0] === DEPLOY_MIGRATION_LOCK_ID
  )))
})

test('release deploy includes application content migrations without broadening the schema-only default', async (t) => {
  assert.deepEqual(DEPLOY_APPLICATION_MIGRATION_FILES, [
    '841_new_admin.sql',
    '842_jackrabbit_history.sql',
    '843_shared_account_records.sql',
    '844_enrollment_marketing_spend.sql',
    '847_program_archive_guard.sql',
    '848_class_owned_pricing.sql',
    '849_staff_timesheets.sql',
    '850_weekly_timesheets.sql',
    '851_optional_class_dates.sql',
    '852_enrollment_archive_guards.sql',
    '853_registration_hold_start_dates.sql',
    '854_family_notes.sql',
    '855_repeat_public_inquiries.sql',
    '857_admin_lead_submission.sql',
    '858_enrollment_catalog_order.sql',
    '859_trial_assessment_class.sql',
    '860_trial_assessment_booking_policy.sql',
    '861_merged_member_activity_detachment.sql',
    '862_retire_member_archive_family_fanout.sql',
    '863_class_schedule_drop_in_overrides.sql',
    '819_coaching_exercise_difficulty_complexity_compatibility.sql',
    '820_coaching_exercise_difficulty_complexity_nullable.sql',
    '818_coaching_athleticism_accelerator_library.sql',
    '821_floor_planner.sql',
    '822_floor_planner_views.sql',
    '865_floor_planner_class_colors.sql',
    '866_message_panel_preferences.sql',
    '867_message_panel_widths.sql',
    '868_initial_member_waiver_check.sql',
    '806_storefront.sql',
    '869_stripe_terminal_payments.sql',
    '871_store_terminal_payment.sql',
    '872_scheduling_occurrence_cancellations.sql',
    '873_schedule_free_trial_overrides.sql',
    '874_scheduling_day_cancellations.sql',
    '875_business_acquisition.sql',
    '876_job_applications.sql',
    '877_free_trial_leads.sql',
    '878_vortex_private_gymnastics_evaluations.sql',
    '879_scheduling_class_swaps.sql',
    '882_lead_trial_contact_identity.sql',
    '883_lead_last_contacted_date.sql',
    '884_note_contact_tracking.sql',
    '885_vortex_shirt_adult_xxl.sql',
    '888_staff_reissued_free_trials.sql',
    '889_job_application_resumes.sql',
    '890_family_enrollment_requests.sql',
    '891_crm_follow_up.sql',
    '892_crm_trial_attendance.sql',
    '893_billing_payer_requests.sql',
    '894_billing_payer_request_selection.sql',
    '895_account_identity_consolidation.sql',
    '896_normalized_member_contact_email.sql',
    '898_family_lead_pipeline.sql',
    '899_lead_mailbox.sql',
    '900_lead_mail_oauth.sql',
    '901_lead_sales_board.sql',
    '902_lead_sales_text_seen.sql',
    '903_lead_kin_sync.sql',
    '904_lead_twilio.sql',
    '905_lead_sms_consent.sql',
    '906_lead_kin_sms_consent.sql',
    '907_lead_kin_updates.sql',
    '840_staff_legal_signatures.sql',
  ])
  assert.deepEqual(DEPLOY_RELEASE_MIGRATION_FILES, [
    ...DEPLOY_MIGRATION_FILES,
    ...DEPLOY_APPLICATION_MIGRATION_FILES,
  ])
  assert.equal(new Set(DEPLOY_RELEASE_MIGRATION_FILES).size, DEPLOY_RELEASE_MIGRATION_FILES.length)
  for (const filename of DEPLOY_APPLICATION_MIGRATION_FILES) {
    assert.equal(DEPLOY_MIGRATION_FILES.includes(filename), false)
  }

  const migrationsDirectory = await migrationDirectory(DEPLOY_RELEASE_MIGRATION_FILES)
  t.after(() => fs.rm(migrationsDirectory, { recursive: true, force: true }))
  const client = fakeMigrationClient()

  const result = await runDeployMigrations(client, {
    migrationsDirectory,
    migrationFiles: DEPLOY_RELEASE_MIGRATION_FILES,
    logger: { info() {} },
  })

  assert.deepEqual(result.applied, DEPLOY_RELEASE_MIGRATION_FILES)
  assert.equal(client.applied.has('819_coaching_exercise_difficulty_complexity_compatibility.sql'), true)
  assert.equal(client.applied.has('820_coaching_exercise_difficulty_complexity_nullable.sql'), true)
  assert.equal(client.applied.has('818_coaching_athleticism_accelerator_library.sql'), true)
})

test('deploy migration dry run validates readiness and rolls every change back', async (t) => {
  const migrationsDirectory = await migrationDirectory()
  t.after(() => fs.rm(migrationsDirectory, { recursive: true, force: true }))
  const client = fakeMigrationClient()

  const result = await runDeployMigrations(client, {
    migrationsDirectory,
    logger: { info() {} },
    dryRun: true,
  })

  assert.equal(result.dryRun, true)
  assert.deepEqual(result.applied, DEPLOY_MIGRATION_FILES)
  assert.equal(result.readiness.ready, true)
  assert.equal(client.applied.size, 0)
  assert.equal(client.calls.filter(({ text }) => text === 'BEGIN').length, 1)
  assert.equal(client.calls.filter(({ text }) => text === 'ROLLBACK').length, 1)
  assert.equal(client.calls.filter(({ text }) => text === 'COMMIT').length, 0)
})

test('deploy migration checksums are SHA-256 digests', () => {
  assert.match(migrationChecksum('SELECT 1;\n'), /^[0-9a-f]{64}$/)
  assert.notEqual(migrationChecksum('SELECT 1;\n'), migrationChecksum('SELECT 2;\n'))
})

test('deploy checksum compatibility inventory is exact, filename-scoped, and canonically pinned', async () => {
  assert.deepEqual(DEPLOY_MIGRATION_CHECKSUM_COMPATIBILITY, {
    '057_stripe_pending_enrollment.sql': {
      canonicalSha256: '5bab4f671953a4ba113d8a8b91f223b4e22f771b6467a78c502852fad0df52c4',
      historicalVariants: [
        {
          legacyChecksum: '3788120324',
          sha256: 'edf084bb143c4365728ec6fbcd8c462b88698c86bf403129ef55a23669e7d1e4',
        },
        {
          legacyChecksum: '322505987',
          sha256: 'ee89aad175bcc427b090cb80145a1502d11621fe98a89869fb8917db8b35e8c9',
        },
      ],
    },
    '058_billing_stripe_links.sql': {
      canonicalSha256: '95ed6eaa12aaa8067c9a30e9280d088e876a8f5f159b20e30dba6646109c4c08',
      historicalVariants: [
        {
          legacyChecksum: '2266470195',
          sha256: '1f0635f80093c1beea17030b9cfc4a469fc58de19bc06069663cb23678ba8dab',
        },
      ],
    },
    '800_canonical_identity_access_context.sql': {
      canonicalSha256: 'c17fc3e298b3e6bd51ea5e180cd0843733a7c973335a28e41b71e0563e8466f8',
      historicalVariants: [
        {
          legacyChecksum: '2766698630',
          sha256: '1f99fc49e2227e55f914c6dea3fa59932e6bcb402817fd05dbacf864367e7aa9',
        },
      ],
    },
    '802_retire_legacy_member_status_derivation.sql': {
      canonicalSha256: 'e1ccb13419a5ea49f7532989e83c0ccce86501b3bbbad17213cd2410fbafda9c',
      historicalVariants: [
        {
          legacyChecksum: '3297345882',
          sha256: 'ac46f48d7e7ab47bf7e52c69822ffe79725755c826d7be072bc4aa9ef0c4932f',
        },
      ],
    },
    '803_normalize_duplicate_legacy_usernames.sql': {
      canonicalSha256: '85a9dc4f5b732c2a1ec0e0b84f46ac1829384013886b4a2127a43d6ef2eee857',
      historicalVariants: [
        {
          legacyChecksum: '4138141813',
          sha256: '5a7fe1b572d0e9e31d890289bc5c5310e6b067c512eb103ed592c06e7c021fc5',
        },
      ],
    },
  })

  for (const [filename, compatibility] of Object.entries(DEPLOY_MIGRATION_CHECKSUM_COMPATIBILITY)) {
    const sql = await fs.readFile(new URL(`../../migrations/${filename}`, import.meta.url), 'utf8')
    assert.equal(migrationChecksum(sql), compatibility.canonicalSha256, filename)
  }
})

test('deploy migration runner fails closed on checksum drift and releases its lock', async (t) => {
  const migrationsDirectory = await migrationDirectory()
  t.after(() => fs.rm(migrationsDirectory, { recursive: true, force: true }))
  const client = fakeMigrationClient()
  const filename = DEPLOY_MIGRATION_FILES[0]
  client.applied.set(filename, migrationChecksum('different migration text'))

  await assert.rejects(
    runDeployMigrations(client, { migrationsDirectory, logger: { info() {} } }),
    (error) => error.code === 'DEPLOY_MIGRATION_CHECKSUM_MISMATCH',
  )
  assert.ok(client.calls.some(({ text }) => text.includes('pg_advisory_unlock')))
})

test('deploy migration runner transactionally upgrades only an exact legacy checksum', async (t) => {
  const migrationsDirectory = await migrationDirectory()
  t.after(() => fs.rm(migrationsDirectory, { recursive: true, force: true }))
  const client = fakeMigrationClient()
  for (const [index, filename] of DEPLOY_MIGRATION_FILES.entries()) {
    const sql = `SELECT ${index + 1};\n`
    client.applied.set(filename, migrationChecksum(sql))
  }
  const legacyFilename = DEPLOY_MIGRATION_FILES[0]
  const legacySql = 'SELECT 1;\n'
  const legacyChecksum = legacyMigrationChecksum(legacySql)
  client.applied.set(legacyFilename, legacyChecksum)

  const result = await runDeployMigrations(client, {
    migrationsDirectory,
    logger: { info() {} },
  })

  assert.deepEqual(result.applied, [])
  assert.deepEqual(result.skipped, DEPLOY_MIGRATION_FILES)
  assert.equal(client.applied.get(legacyFilename), migrationChecksum(legacySql))
  assert.ok(client.calls.some(({ text, params }) => (
    text.includes('AND checksum = $3') && params[2] === legacyChecksum
  )))
})

test('deploy upgrades the restored base 057 and 058 legacy rows to their immutable SHA-256 digests', async (t) => {
  const migrationsDirectory = await migrationDirectory()
  t.after(() => fs.rm(migrationsDirectory, { recursive: true, force: true }))
  const historicalFiles = new Map([
    ['057_stripe_pending_enrollment.sql', '4195216797'],
    ['058_billing_stripe_links.sql', '924214856'],
  ])
  for (const filename of historicalFiles.keys()) {
    await fs.copyFile(
      new URL(`../../migrations/${filename}`, import.meta.url),
      path.join(migrationsDirectory, filename),
    )
  }

  const client = fakeMigrationClient()
  for (const [index, filename] of DEPLOY_MIGRATION_FILES.entries()) {
    const sql = await fs.readFile(path.join(migrationsDirectory, filename), 'utf8')
    client.applied.set(filename, migrationChecksum(sql || `SELECT ${index + 1};\n`))
  }
  for (const [filename, checksum] of historicalFiles) client.applied.set(filename, checksum)

  const result = await runDeployMigrations(client, {
    migrationsDirectory,
    logger: { info() {} },
  })

  assert.deepEqual(result.applied, [])
  assert.deepEqual(result.skipped, DEPLOY_MIGRATION_FILES)
  for (const [filename, legacyChecksum] of historicalFiles) {
    const sql = await fs.readFile(path.join(migrationsDirectory, filename), 'utf8')
    assert.equal(client.applied.get(filename), migrationChecksum(sql), filename)
    assert.ok(client.calls.some(({ text, params }) => (
      text.includes('AND checksum = $3')
      && params[0] === filename
      && params[2] === legacyChecksum
    )), filename)
  }
})

test('deploy transactionally upgrades every approved historical checksum variant', async (t) => {
  const migrationsDirectory = await migrationDirectory()
  t.after(() => fs.rm(migrationsDirectory, { recursive: true, force: true }))
  for (const filename of Object.keys(DEPLOY_MIGRATION_CHECKSUM_COMPATIBILITY)) {
    await fs.copyFile(
      new URL(`../../migrations/${filename}`, import.meta.url),
      path.join(migrationsDirectory, filename),
    )
  }

  for (const [historicalFilename, compatibility] of Object.entries(
    DEPLOY_MIGRATION_CHECKSUM_COMPATIBILITY,
  )) {
    for (const historicalVariant of compatibility.historicalVariants) {
      for (const historicalChecksum of [
        historicalVariant.legacyChecksum,
        historicalVariant.sha256,
      ]) {
        const client = fakeMigrationClient()
        for (const filename of DEPLOY_MIGRATION_FILES) {
          const sql = await fs.readFile(path.join(migrationsDirectory, filename), 'utf8')
          client.applied.set(filename, migrationChecksum(sql))
        }
        client.applied.set(historicalFilename, historicalChecksum)

        const result = await runDeployMigrations(client, {
          migrationsDirectory,
          logger: { info() {} },
        })

        assert.deepEqual(result.applied, [])
        assert.deepEqual(result.skipped, DEPLOY_MIGRATION_FILES)
        assert.equal(
          client.applied.get(historicalFilename),
          historicalVariant.sha256,
          `${historicalFilename}:${historicalChecksum}`,
        )
        if (historicalChecksum === historicalVariant.legacyChecksum) {
          assert.ok(client.calls.some(({ text, params }) => (
            text.includes('AND checksum = $3')
            && params[0] === historicalFilename
            && params[1] === historicalVariant.sha256
            && params[2] === historicalChecksum
          )), `${historicalFilename}:${historicalChecksum}`)
        } else {
          assert.equal(client.calls.some(({ text, params }) => (
            text.includes('UPDATE schema_migrations')
            && params[0] === historicalFilename
          )), false, `${historicalFilename}:${historicalChecksum}`)
        }
      }
    }
  }
})

test('deploy accepts the original 802 checksum and applies its follow-up migration', async (t) => {
  const migrationsDirectory = await migrationDirectory()
  t.after(() => fs.rm(migrationsDirectory, { recursive: true, force: true }))
  const client = fakeMigrationClient()
  const historicalFilename = '802_retire_legacy_member_status_derivation.sql'
  const followupFilename = '804_retire_legacy_member_column_contract.sql'

  await fs.copyFile(
    new URL(`../../migrations/${historicalFilename}`, import.meta.url),
    path.join(migrationsDirectory, historicalFilename),
  )

  for (const filename of DEPLOY_MIGRATION_FILES) {
    if (filename === followupFilename) continue
    const sql = await fs.readFile(path.join(migrationsDirectory, filename), 'utf8')
    client.applied.set(filename, migrationChecksum(sql))
  }
  client.applied.set(
    historicalFilename,
    DEPLOY_MIGRATION_CHECKSUM_COMPATIBILITY[historicalFilename].historicalVariants[0].sha256,
  )

  const result = await runDeployMigrations(client, {
    migrationsDirectory,
    logger: { info() {} },
  })

  assert.deepEqual(result.applied, [followupFilename])
  assert.ok(result.skipped.includes(historicalFilename))
  assert.equal(
    client.applied.get(historicalFilename),
    DEPLOY_MIGRATION_CHECKSUM_COMPATIBILITY[historicalFilename].historicalVariants[0].sha256,
  )
  assert.equal(
    client.applied.get(followupFilename),
    migrationChecksum(await fs.readFile(path.join(migrationsDirectory, followupFilename), 'utf8')),
  )
})

test('deploy rejects an approved checksum under the wrong filename or changed canonical target', async (t) => {
  const migrationsDirectory = await migrationDirectory()
  t.after(() => fs.rm(migrationsDirectory, { recursive: true, force: true }))
  for (const filename of Object.keys(DEPLOY_MIGRATION_CHECKSUM_COMPATIBILITY)) {
    await fs.copyFile(
      new URL(`../../migrations/${filename}`, import.meta.url),
      path.join(migrationsDirectory, filename),
    )
  }

  const wrongFilenameClient = fakeMigrationClient()
  wrongFilenameClient.applied.set('057_stripe_pending_enrollment.sql', '2266470195')
  await assert.rejects(
    runDeployMigrations(wrongFilenameClient, {
      migrationsDirectory,
      logger: { info() {} },
    }),
    (error) => error.code === 'DEPLOY_MIGRATION_CHECKSUM_MISMATCH',
  )

  const changedTargetClient = fakeMigrationClient()
  for (const filename of DEPLOY_MIGRATION_FILES) {
    const sql = await fs.readFile(path.join(migrationsDirectory, filename), 'utf8')
    changedTargetClient.applied.set(filename, migrationChecksum(sql))
  }
  changedTargetClient.applied.set('058_billing_stripe_links.sql', '2266470195')
  await fs.appendFile(path.join(migrationsDirectory, '058_billing_stripe_links.sql'), '\n')

  await assert.rejects(
    runDeployMigrations(changedTargetClient, {
      migrationsDirectory,
      logger: { info() {} },
    }),
    (error) => error.code === 'DEPLOY_MIGRATION_CHECKSUM_MISMATCH',
  )
})

test('deploy fails closed if an approved historical checksum changes before its CAS upgrade', async (t) => {
  const migrationsDirectory = await migrationDirectory()
  t.after(() => fs.rm(migrationsDirectory, { recursive: true, force: true }))
  const historicalFilename = '058_billing_stripe_links.sql'
  await fs.copyFile(
    new URL(`../../migrations/${historicalFilename}`, import.meta.url),
    path.join(migrationsDirectory, historicalFilename),
  )

  const client = fakeMigrationClient()
  for (const filename of DEPLOY_MIGRATION_FILES) {
    const sql = await fs.readFile(path.join(migrationsDirectory, filename), 'utf8')
    client.applied.set(filename, migrationChecksum(sql))
  }
  client.applied.set(historicalFilename, '2266470195')

  const query = client.query.bind(client)
  let injectedRace = false
  client.query = async (sql, params = []) => {
    const text = String(sql)
    if (!injectedRace && text.includes('UPDATE schema_migrations')) {
      injectedRace = true
      client.applied.set(historicalFilename, 'concurrent-checksum-change')
    }
    return query(sql, params)
  }

  await assert.rejects(
    runDeployMigrations(client, { migrationsDirectory, logger: { info() {} } }),
    (error) => error.code === 'DEPLOY_MIGRATION_CHECKSUM_MISMATCH',
  )
  assert.equal(injectedRace, true)
  assert.ok(client.calls.some(({ text, params }) => (
    text.includes('AND checksum = $3')
    && params[0] === historicalFilename
    && params[2] === '2266470195'
  )))
})

test('deploy migration runner fails closed if a legacy checksum changes before its CAS upgrade', async (t) => {
  const migrationsDirectory = await migrationDirectory()
  t.after(() => fs.rm(migrationsDirectory, { recursive: true, force: true }))
  const client = fakeMigrationClient()
  for (const [index, filename] of DEPLOY_MIGRATION_FILES.entries()) {
    const sql = `SELECT ${index + 1};\n`
    client.applied.set(filename, migrationChecksum(sql))
  }
  const legacyFilename = DEPLOY_MIGRATION_FILES[0]
  client.applied.set(legacyFilename, legacyMigrationChecksum('SELECT 1;\n'))

  const query = client.query.bind(client)
  let injectedRace = false
  client.query = async (sql, params = []) => {
    const text = String(sql)
    if (!injectedRace && text.includes('UPDATE schema_migrations')) {
      injectedRace = true
      client.applied.set(legacyFilename, 'concurrent-checksum-change')
    }
    return query(sql, params)
  }

  await assert.rejects(
    runDeployMigrations(client, { migrationsDirectory, logger: { info() {} } }),
    (error) => error.code === 'DEPLOY_MIGRATION_CHECKSUM_MISMATCH',
  )
  assert.equal(injectedRace, true)
  assert.ok(client.calls.some(({ text, params }) => (
    text.includes('AND checksum = $3')
    && params[2] === legacyMigrationChecksum('SELECT 1;\n')
  )))
  assert.ok(client.calls.some(({ text }) => text.includes('pg_advisory_unlock')))
})

test('deploy migration runner fails closed when an allowlisted file is missing', async (t) => {
  const migrationsDirectory = await migrationDirectory()
  t.after(() => fs.rm(migrationsDirectory, { recursive: true, force: true }))
  await fs.unlink(path.join(migrationsDirectory, DEPLOY_MIGRATION_FILES[1]))

  await assert.rejects(
    runDeployMigrations(fakeMigrationClient(), { migrationsDirectory, logger: { info() {} } }),
    (error) => error.code === 'DEPLOY_MIGRATION_MISSING',
  )
})


test('Stripe customer display projection is part of the deployment contract', () => {
  assert.equal(DEPLOY_MIGRATION_FILES.filter(file => file === '840_stripe_customer_projection.sql').length, 1)
  assert.equal(DEPLOY_RELEASE_MIGRATION_FILES.filter(file => file === '840_stripe_customer_projection.sql').length, 1)
})
