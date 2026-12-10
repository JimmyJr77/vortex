import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const baseline = 'tests/e2e/portal-navigation.spec.ts'
const featureTests = [
  [/JobsPage|jobApplication|gymnasticsDirectorOpenings/, ['job-applications']],
  [/NewPageInquiry/, ['public-inquiry', 'camp-inquiry']],
  [/NewPageFreeTrial|NewPageTrialRegistration/, ['free-trial-registration', 'lead-registration']],
  [/PublicSiteChrome|PublicNavigationLinks|src\/(App|main)\.|src\/index\.css/, ['client-critical-smoke']],
  [/FamilyWorkspace|MemberRecordActions/, ['family-workspace']],
  [/FloorPlanner|floorPlanner/, ['floor-planner']],
  [/components\/(?:messages|Messages)|MessagePanel/, ['admin-messages', 'message-panel-preferences']],
  [/PublicRecurringSchedule|PublicProgramPage|loadPublicRecurringSchedule/, ['fit-flip-schedule', 'drop-in-signup']],
]

function isDocs(file) {
  return /^(?:docs\/|(?:README|CONTRIBUTING|CHANGELOG|AGENTS)(?:\.[^/]*)?$|LICENSE(?:\.[^/]*)?$)/i.test(file)
}

function isFrontend(file) {
  return /^(?:src\/|public\/|index\.html$|(?:vite|postcss|tailwind|eslint)\.config\.|tsconfig[^/]*\.json$)/.test(file)
    || /^tests\/e2e\/(?:[^/]+\.spec\.ts|fixtures\/)/.test(file)
    || /^scripts\/(?:prerender|generate-sitemap|verify-seo-release)\.mjs$/.test(file)
}

function isCriticalFrontend(file) {
  // Styles remain lightweight; these executable modules include financial/auth logic.
  if (!/\.[cm]?[jt]sx?$/.test(file)) return false
  return /^src\/components\/(?:payroll|customerBilling)\//.test(file)
    || /^src\/utils\/(?:payroll|customerBilling|schedulingApi|api\.|auth)/.test(file)
}

export function planChanges(files, { inventory = [], read = () => '', forceFull = false } = {}) {
  const changedFiles = [...new Set(files)].sort()
  const fullReasons = changedFiles.filter(file => !isDocs(file) && (!isFrontend(file) || isCriticalFrontend(file)))
  let scope = forceFull || fullReasons.length ? 'full'
    : changedFiles.some(file => !isDocs(file)) ? 'frontend' : 'docs'
  const selected = new Set([baseline])
  for (const file of changedFiles) {
    if (/^tests\/e2e\/[^/]+\.spec\.ts$/.test(file) && inventory.includes(file)) selected.add(file)
    for (const [pattern, specs] of featureTests) {
      if (pattern.test(file)) for (const spec of specs) selected.add(`tests/e2e/${spec}.spec.ts`)
    }
  }
  // Include existing tests that directly import changed configs or fixtures.
  for (const spec of inventory) {
    const source = read(spec)
    if (changedFiles.some(file => source.includes(file.replace(/^src\//, '../../src/').replace(/\.[cm]?[jt]sx?$/, ''))
      || (file.startsWith('tests/e2e/fixtures/') && source.includes(file.slice('tests/e2e/'.length).replace(/\.[cm]?[jt]sx?$/, ''))))) selected.add(spec)
  }
  const unmappedFixtures = changedFiles.filter(file => file.startsWith('tests/e2e/fixtures/')
    && !inventory.some(spec => read(spec).includes(file.slice('tests/e2e/'.length).replace(/\.[cm]?[jt]sx?$/, ''))))
  if (scope === 'frontend' && unmappedFixtures.length) {
    scope = 'full'
    fullReasons.push(...unmappedFixtures)
  }
  const browserTests = [...selected].filter(spec => inventory.includes(spec)).sort()
  if (scope === 'frontend' && !browserTests.includes(baseline)) throw new Error('The baseline navigation test is missing.')
  // A data-backed browser feature needs the existing database regression environment.
  const dataBacked = browserTests.filter(spec => /(?:NEW_ADMIN|PAYROLL)_TEST_DATABASE_URL/.test(read(spec)))
  if (scope === 'frontend' && dataBacked.length) {
    scope = 'full'
    fullReasons.push(...dataBacked)
  }
  return { scope, changedFiles, browserTests: scope === 'frontend' ? browserTests : [],
    reasons: forceFull ? ['Manual full run or unavailable change history.'] : fullReasons }
}

export function eventRange(eventName, event) {
  if (eventName === 'pull_request') return { base: event.pull_request?.base?.sha, head: event.pull_request?.head?.sha, mergeBase: true }
  if (eventName === 'push') return { base: event.before, head: event.after, mergeBase: false }
  return null
}

function main() {
  const args = process.argv.slice(2)
  const arg = flag => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined
  const event = process.env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')) : {}
  const range = arg('--base') ? { base: arg('--base'), head: arg('--head'), mergeBase: true }
    : eventRange(process.env.GITHUB_EVENT_NAME, event)
  const usable = range && [range.base, range.head].every(sha => /^[a-f0-9]{40}$/i.test(sha ?? '') && !/^0+$/.test(sha))
  // A git failure fails the job; it must never silently select a lighter plan.
  const files = usable ? execFileSync('git', ['diff', '--name-only', '--no-renames', '-z',
    ...(range.mergeBase ? [`${range.base}...${range.head}`] : [range.base, range.head]), '--'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean) : []
  const inventory = readdirSync(resolve(root, 'tests/e2e')).filter(file => file.endsWith('.spec.ts')).map(file => `tests/e2e/${file}`)
  const plan = planChanges(files, { inventory, read: file => readFileSync(resolve(root, file), 'utf8'), forceFull: !usable })
  writeFileSync(resolve(root, '.ci-plan.json'), `${JSON.stringify(plan, null, 2)}\n`)
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `scope=${plan.scope}\n`)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    `## Release checks: ${plan.scope}\n\nChanged files: ${plan.changedFiles.length}.\n\n${plan.scope === 'frontend'
      ? `Production build, SEO verification, and focused browser tests:\n${plan.browserTests.map(file => `- ${file}`).join('\n')}`
      : plan.scope === 'docs' ? 'Documentation checks only.' : `Full backend, database, build, and browser regression suite.\n\nTriggers:\n${plan.reasons.map(file => `- ${file}`).join('\n')}`}\n`)
  console.log(JSON.stringify(plan, null, 2))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
