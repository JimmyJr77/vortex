import assert from 'node:assert/strict'
import { test } from 'node:test'
import { eventRange, planChanges } from '../ci-plan.mjs'
import { verifyCheckResults } from '../ci-gate.mjs'

const navigation = 'tests/e2e/portal-navigation.spec.ts'
const jobs = 'tests/e2e/job-applications.spec.ts'
const feature = 'tests/e2e/a-new-feature.spec.ts'
const inventory = [navigation, jobs, feature, 'tests/e2e/family-workspace.spec.ts']
const plan = (files, options = {}) => planChanges(files, { inventory, ...options })

test('the actual job posting changes use focused checks', () => {
  const result = plan(['src/components/newpage/JobsPage.tsx', 'src/components/newpage/JobsPage.css', 'src/config/hubSeo.ts', jobs])
  assert.equal(result.scope, 'frontend')
  assert.deepEqual(result.browserTests, [jobs, navigation])
})
test('new standalone UI features include their own tests and navigation', () => {
  const result = plan(['src/components/NewFeature.tsx', feature])
  assert.equal(result.scope, 'frontend')
  assert.deepEqual(result.browserTests, [feature, navigation])
})
test('styles, media, and ordinary frontend configuration stay lightweight', () => {
  for (const file of ['src/components/payroll/payroll.css', 'src/config/contact.ts', 'public/photo.webp', 'vite.config.ts']) {
    assert.equal(plan([file]).scope, 'frontend', file)
  }
})
test('documentation does not install or test application dependencies', () => {
  assert.equal(plan(['docs/release-checks.md', 'README.md']).scope, 'docs')
})
test('core systems and unknown files keep the full suite, including mixed changes', () => {
  for (const file of ['backend/billing/stripeBilling.js', 'backend/migrations/900_new.sql', 'backend/auth/jwtSecret.js',
    'backend/newAdmin/registerRoutes.js', 'backend/package-lock.json', 'package.json', 'package-lock.json',
    '.github/workflows/ci.yml', 'scripts/ci-plan.mjs', 'unknown-runtime-file.js',
    'src/components/customerBilling/NewBillingEnrollmentModal.tsx', 'src/components/payroll/RunPayroll.tsx']) {
    assert.equal(plan(['src/components/newpage/JobsPage.css', file]).scope, 'full', file)
  }
})
test('deleting or renaming a backend file cannot avoid full checks', () => {
  assert.equal(plan(['backend/billing/old.js']).scope, 'full')
  assert.equal(plan(['backend/auth/old.js', 'src/components/new.js']).scope, 'full')
})
test('a changed config selects a browser test that imports it', () => {
  const result = plan(['src/config/example.ts'], { read: file => file === feature ? "import data from '../../src/config/example.ts'" : '' })
  assert.deepEqual(result.browserTests, [feature, navigation])
})
test('fixture consumers are selected even when their spec was not edited', () => {
  const result = plan(['tests/e2e/fixtures/example.ts'], { read: file => file === feature ? "import data from './fixtures/example.ts'" : '' })
  assert.deepEqual(result.browserTests, [feature, navigation])
})
test('an unmapped shared fixture keeps full coverage', () => {
  assert.equal(plan(['tests/e2e/fixtures/shared-helper.ts']).scope, 'full')
})
test('database-backed feature tests retain the full database environment', () => {
  const result = plan([feature], { read: file => file === feature ? 'process.env.NEW_ADMIN_TEST_DATABASE_URL' : '' })
  assert.equal(result.scope, 'full')
})
test('deleting a feature spec still runs navigation', () => {
  assert.deepEqual(plan(['tests/e2e/deleted.spec.ts']).browserTests, [navigation])
})
test('missing navigation fails rather than silently running zero tests', () => {
  assert.throws(() => planChanges(['src/components/newpage/JobsPage.tsx'], { inventory: [jobs] }), /baseline navigation/)
})
test('manual runs and missing diff history default to full checks', () => {
  assert.equal(plan([], { forceFull: true }).scope, 'full')
  assert.equal(eventRange('workflow_dispatch', {}), null)
})
test('PRs compare against the merge base; pushes include the complete pushed range', () => {
  assert.deepEqual(eventRange('pull_request', { pull_request: { base: { sha: 'a' }, head: { sha: 'b' } } }), { base: 'a', head: 'b', mergeBase: true })
  assert.deepEqual(eventRange('push', { before: 'a', after: 'b' }), { base: 'a', head: 'b', mergeBase: false })
})

test('the required check accepts only the workload chosen by a successful planner', () => {
  const needs = (scope, frontend, full) => ({ plan: { result: 'success', outputs: { scope } }, frontend: { result: frontend }, full: { result: full } })
  assert.equal(verifyCheckResults(needs('docs', 'skipped', 'skipped')), 'docs')
  assert.equal(verifyCheckResults(needs('frontend', 'success', 'skipped')), 'frontend')
  assert.equal(verifyCheckResults(needs('full', 'skipped', 'success')), 'full')
  for (const status of ['failure', 'cancelled', 'skipped', undefined]) {
    assert.throws(() => verifyCheckResults(needs('frontend', status, 'skipped')))
    assert.throws(() => verifyCheckResults(needs('full', 'skipped', status)))
  }
  assert.throws(() => verifyCheckResults({ ...needs('docs', 'skipped', 'skipped'), plan: { result: 'failure' } }))
  for (const scope of ['unexpected', '__proto__', 'constructor']) {
    assert.throws(() => verifyCheckResults(needs(scope, 'skipped', 'skipped')))
  }
})
