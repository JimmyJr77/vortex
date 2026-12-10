# Release checks

Every pull request and push still reports the required `checks` status. CI chooses its workload from the complete changed-file range, including deletions and renames.

| Change | Checks |
| --- | --- |
| Documentation | Validate the CI planner and whitespace; no app dependency install |
| Website text, styles, media, ordinary UI, standalone frontend features | TypeScript/production build, prerender/SEO verification, navigation smoke tests, affected feature tests |
| Backend, database/migrations, authentication, financial logic, dependencies, CI policy, or unrecognized runtime paths | Existing full backend, database, build, and browser suite |

The frontend route does not install backend dependencies, start PostgreSQL, run billing/database regressions, or run every browser spec. Financial/authentication executable frontend modules and browser tests requiring a database retain the full route. CSS-only changes remain lightweight.

Changed/added browser specs run automatically. `scripts/ci-plan.mjs` also maps existing feature areas to their relevant specs and selects direct consumers of changed configs/fixtures. When adding an independent feature, add its focused browser test in the same PR. Extend the feature mapping when changing an existing area that needs coverage beyond navigation. The jobs page selects `job-applications.spec.ts` plus `portal-navigation.spec.ts`.

Each run explains its selected route and tests in the GitHub Actions summary. Missing change history defaults to full checks; git errors fail the run. The final `checks` job requires the selected workload to succeed and rejects failed, cancelled, or unexpectedly skipped jobs. Branch protection stays in place.

Use the CI workflow's manual **Run workflow** action for an explicit full regression run. There is no automatic schedule.

To inspect an actual change locally, pass full commit SHAs:

```sh
node scripts/ci-plan.mjs --base BASE_SHA --head HEAD_SHA
```

For a frontend plan, run `npm run vercel-build` and `node scripts/ci-run-focused.mjs`. The generated `.ci-plan.json` is temporary and is not committed.
