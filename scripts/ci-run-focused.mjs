import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

const plan = JSON.parse(readFileSync('.ci-plan.json', 'utf8'))
if (plan.scope !== 'frontend' || !plan.browserTests?.length
  || plan.browserTests.some(file => !/^tests\/e2e\/[a-z0-9-]+\.spec\.ts$/.test(file) || !existsSync(file))) {
  throw new Error('A valid, nonempty frontend test plan is required.')
}
const result = spawnSync('npx', ['playwright', 'test', '--config=playwright.config.ts', ...plan.browserTests], { stdio: 'inherit' })
if (result.error) throw result.error
process.exit(result.status ?? 1)
