import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export function verifyCheckResults(needs) {
  if (needs.plan?.result !== 'success') throw new Error('CI planning did not succeed.')
  const scope = needs.plan.outputs?.scope
  const allowedScopes = ['docs', 'frontend', 'full']
  if (!allowedScopes.includes(scope)) throw new Error(`Unknown release scope: ${scope}`)
  const expected = { docs: { frontend: 'skipped', full: 'skipped' },
    frontend: { frontend: 'success', full: 'skipped' }, full: { frontend: 'skipped', full: 'success' } }[scope]
  for (const [job, result] of Object.entries(expected)) {
    if (needs[job]?.result !== result) throw new Error(`${job}: expected ${result}, received ${needs[job]?.result}`)
  }
  return scope
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`Required release checks passed: ${verifyCheckResults(JSON.parse(process.env.CI_JOB_RESULTS ?? '{}'))}`)
}
