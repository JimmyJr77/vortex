import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import test from 'node:test'

const packageJsonUrl = new URL('../../package.json', import.meta.url)
const renderBlueprintUrl = new URL('../../render.yaml', import.meta.url)
const dockerfileUrl = new URL('../../Dockerfile', import.meta.url)
const deployMigrationCliUrl = new URL('../../scripts/run-deploy-migrations.mjs', import.meta.url)
const backendRootUrl = new URL('../../', import.meta.url)
const i9HiringContextUrl = new URL('../../payroll/i9HiringContext.js', import.meta.url)

test('backend start fails closed behind the allowlisted deploy migration command', async () => {
  const packageJson = JSON.parse(await fs.readFile(packageJsonUrl, 'utf8'))

  assert.deepEqual(packageJson.scripts.prestart.split(' && '), [
    'npm run migrate:deploy',
    'node scripts/verify-daily-report.mjs --render-web-only',
  ])
  assert.equal(packageJson.scripts.start, 'node server.js')
})

test('the Render Blueprint retains the separate deploy migration gate', async () => {
  const blueprint = await fs.readFile(renderBlueprintUrl, 'utf8')
  const webService = blueprint.split('  - type: cron', 1)[0]

  assert.match(webService, /rootDir: backend/)
  assert.match(webService, /preDeployCommand: npm run migrate:deploy/)
  assert.match(webService, /runtime: docker/)
  assert.match(webService, /dockerfilePath: \.\/Dockerfile/)
  assert.doesNotMatch(webService, /(?:startCommand|dockerCommand):/)
})

test('the Render Blueprint declares Stripe webhook verification and usable billing email credentials', async () => {
  const blueprint = await fs.readFile(renderBlueprintUrl, 'utf8')
  const webService = blueprint.split('  - type: cron', 1)[0]
  const reconciliationService = blueprint.split('    name: vortex-stripe-reconciliation', 2)[1]

  assert.match(webService, /- key: STRIPE_ENABLED\s+value: "true"/)
  assert.match(webService, /- key: STRIPE_SECRET_KEY\s+sync: false/)
  assert.match(webService, /- key: STRIPE_WEBHOOK_SECRET\s+sync: false/)
  assert.match(webService, /- key: STRIPE_WEBHOOK_SECRET_TEST\s+sync: false/)
  assert.match(webService, /- key: STRIPE_WEBHOOK_SECRETS\s+sync: false/)
  assert.match(reconciliationService, /- key: SMTP_PASS\s+sync: false/)
  assert.doesNotMatch(reconciliationService, /- key: SMTP_PASSWORD\b/)
})

test('the deploy migration CLI uses the complete release migration list', async () => {
  const source = await fs.readFile(deployMigrationCliUrl, 'utf8')

  assert.match(source, /DEPLOY_RELEASE_MIGRATION_FILES/)
  assert.match(source, /migrationFiles:\s*DEPLOY_RELEASE_MIGRATION_FILES/)
})

test('the production container enters through the guarded npm start lifecycle', async () => {
  const dockerfile = await fs.readFile(dockerfileUrl, 'utf8')

  assert.match(dockerfile, /CMD \["npm", "start"\]/)
})

test('I-9 startup dependencies stay inside the deployed backend root', async () => {
  const source = await fs.readFile(i9HiringContextUrl, 'utf8')
  const relativeImports = [...source.matchAll(/\bfrom\s*['"](\.[^'"]+)['"]/g)].map((match) => match[1])

  assert.ok(relativeImports.length > 0)
  for (const specifier of relativeImports) {
    const resolved = new URL(specifier, i9HiringContextUrl)
    assert.ok(resolved.href.startsWith(backendRootUrl.href), `${specifier} escapes Render's backend deploy root`)
    await fs.access(resolved)
  }
})
