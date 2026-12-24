import { expect, test } from '@playwright/test'
import { JOB_DISCIPLINES, JOB_EXPERIENCE_SCALE } from '../../src/config/jobApplication'
import { DIRECTOR_OPENINGS } from '../../src/config/gymnasticsDirectorOpenings'

test('a coaching application can be retried, reviewed in Admin, and moved into review', async ({ page }, testInfo) => {
  const resumeBytes = Buffer.from('%PDF-1.4\nSynthetic coaching resume\n%%EOF')
  const submissions: Record<string, unknown>[] = []
  let application: Record<string, unknown> | null = null
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.route('**/api/**', async route => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    let data: unknown = []
    if (pathname === '/api/public/job-applications' && request.method() === 'POST') {
      const payload = request.postDataJSON() as Record<string, unknown>
      submissions.push(payload)
      if (!application) {
        application = { ...payload, resumeFile: { name: 'coaching-resume.pdf', type: 'application/pdf', size: resumeBytes.length },
          id: 22, createdAt: '2026-11-17T14:00:00Z', status: 'new' }
        return route.fulfill({ status: 503, json: { success: false, message: 'Please try again.' } })
      }
      return route.fulfill({ status: 201, json: { success: true, data: { id: 22 } } })
    }
    if (pathname === '/api/admin/access/me') {
      data = { isMasterAdmin: false, permissions: ['admin_access.manage'], roles: ['ADMIN'], user: { id: 1 } }
    }
    if (pathname === '/api/admin/new-admin/job-applications') {
      data = { rows: application ? [application] : [], page: 1, pageSize: 25, total: application ? 1 : 0, totalPages: application ? 1 : 0 }
    }
    if (pathname === '/api/admin/new-admin/job-applications/22') {
      if (request.method() === 'PATCH') {
        expect(request.postDataJSON()).toEqual({ status: 'in_review' })
        application = { ...application, status: 'in_review' }
      }
      data = application
    }
    if (pathname === '/api/admin/new-admin/job-applications/22/resume') {
      expect(request.headers().authorization).toBe('Bearer job-review-test-token')
      return route.fulfill({ body: resumeBytes, headers: { 'Content-Type': 'application/pdf',
        'Content-Disposition': 'attachment; filename="coaching-resume.pdf"' } })
    }
    return route.fulfill({ json: { success: true, data } })
  })

  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: 'Necessary only', exact: true }).click()
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Jobs', exact: true }).click()
  await expect(page).toHaveURL('/jobs')
  await expect(page.getByRole('heading', { name: 'Coaching jobs at Vortex Athletics' })).toBeVisible()
  await expect(page.getByText('Select position below for more details.', { exact: true })).toBeVisible()
  await expect(page.locator('.np-jobs-position-toggle[aria-expanded="true"]')).toHaveCount(0)
  await expect(page.getByRole('link', { name: /^Apply for/ })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('jobs-collapsed.png'), fullPage: false })
  for (const opening of DIRECTOR_OPENINGS) {
    const posting = page.getByRole('region', { name: opening.title, exact: true })
    await expect(posting.getByRole('heading', { name: opening.title, exact: true })).toBeVisible()
    await posting.getByRole('button', { name: opening.title, exact: true }).click()
    await expect(page.locator('.np-jobs-position-toggle[aria-expanded="true"]')).toHaveCount(1)
    await expect(posting.getByText(`${opening.salary} annually`, { exact: true })).toBeVisible()
    await expect(posting.getByText(/Monday–Friday, 2–9 p.m./)).toBeVisible()
    await expect(posting.getByText(/Earned sick and safe leave is provided as required by Maryland law/)).toBeVisible()
    await expect(posting.getByRole('link', { name: 'https://vortexathletics.com/jobs', exact: true })).toHaveAttribute('href', 'https://vortexathletics.com/jobs')
  }
  const coachPosting = page.getByRole('region', { name: 'Gymnastics & Tumbling Coach', exact: true })
  await expect(coachPosting.getByRole('heading', { name: 'Gymnastics & Tumbling Coach', exact: true })).toBeVisible()
  await expect(coachPosting.getByText(/FULL-TIME & FLEXIBLE HOURS available/)).toBeVisible()
  const coachToggle = coachPosting.getByRole('button', { name: 'Gymnastics & Tumbling Coach', exact: true })
  await coachToggle.click()
  await expect(page.locator('.np-jobs-position-toggle[aria-expanded="true"]')).toHaveCount(1)
  await expect(page.getByRole('link', { name: 'Apply for the experienced director role', exact: true })).toHaveCount(0)
  await expect(coachPosting.getByText('$18–$25 per hour', { exact: true })).toBeVisible()
  await expect(coachPosting.getByText(/Schedule: Full-time & flexible hours available/)).toBeVisible()
  await expect(coachPosting.getByText(/College athletes with gymnastics or tumbling experience/)).toBeVisible()
  await expect(page.getByText('No additional benefits or bonuses are offered.', { exact: false })).toHaveCount(0)
  await coachToggle.click()
  await expect(page.locator('.np-jobs-position-toggle[aria-expanded="true"]')).toHaveCount(0)
  await coachToggle.press('Enter')
  await expect(coachToggle).toHaveAttribute('aria-expanded', 'true')
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await coachToggle.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('jobs-mobile-expanded.png'), fullPage: false })

  await page.getByRole('button', { name: DIRECTOR_OPENINGS[1].title, exact: true }).click()
  await page.getByRole('link', { name: 'Apply for the experienced director role', exact: true }).click()
  await expect(page.getByLabel('Which director opening are you applying for?')).toHaveValue('experienced')
  await coachToggle.click()
  await page.getByRole('link', { name: 'Apply for a gymnastics and tumbling coach role', exact: true }).click()
  await expect(page.getByLabel('Which coaching role are you looking for?')).toHaveValue('gymnastics')
  await expect(page.getByLabel('Which director opening are you applying for?')).toHaveCount(0)
  await page.getByLabel('Which coaching role are you looking for?').selectOption('both')
  await expect(page.getByLabel('Which director opening are you applying for?')).toHaveCount(0)
  await page.getByRole('button', { name: DIRECTOR_OPENINGS[0].title, exact: true }).click()
  await page.getByRole('link', { name: 'Apply for the developing director role', exact: true }).click()
  await expect(page.getByLabel('Which coaching role are you looking for?')).toHaveValue('gymnastics_director')
  await expect(page.getByLabel('Which director opening are you applying for?')).toHaveValue('developing')

  await page.getByLabel('First name', { exact: true }).fill('Jordan')
  await page.getByLabel('Last name', { exact: true }).fill('Rivera')
  await page.getByLabel('Email', { exact: true }).fill('jordan@example.test')
  const phone = page.getByLabel('Phone number', { exact: true })
  await expect(phone).toHaveAccessibleDescription(/country code.*\+852/)
  await phone.fill('+852 5123')
  await page.getByLabel('Which coaching role are you looking for?').selectOption('gymnastics_director')
  await page.getByLabel('What days and times can you work?').fill('Weekdays after 4 p.m. and Saturday mornings')
  await page.getByRole('group', { name: 'Have you coached or trained children?' }).getByRole('radio', { name: 'Yes' }).check()
  const duration = page.getByLabel('How long have you coached or trained children?')
  await expect(duration.locator('option')).toHaveText(['Select length of time', '<6mo', '>6mo', '1+ years', '2+ years', '3+ years', '4+ years', '5–10 years', '10+ years'])
  await duration.selectOption('2+ years')
  await page.getByRole('checkbox', { name: '8–11', exact: true }).check()
  await page.getByLabel('What types of training did you lead with children?').fill('Beginner tumbling and youth strength sessions')
  await expect(page.getByRole('group', { name: /artistic gymnastics/i })).toHaveCount(0)
  for (const rating of JOB_EXPERIENCE_SCALE) {
    await expect(page.locator('#np-jobs-rating-scale').getByText(`${rating.value} = ${rating.description}`, { exact: true })).toBeVisible()
  }
  for (const { value, label } of JOB_DISCIPLINES) {
    const score = value === 'tumbling' ? 5 : value === 'dance' ? 1 : 3
    await page.getByRole('group', { name: label, exact: true }).getByRole('radio', { name: new RegExp(`^${score}, `) }).check()
  }
  await page.getByRole('checkbox', { name: 'CPR/AED', exact: true }).check()
  await page.getByRole('checkbox', { name: 'Certified Personal Trainer (CPT)', exact: true }).check()
  await page.getByLabel('Other certifications').fill('Youth coaching certificate from my recreation league')
  expect(await page.locator('[name="resumeFile"], [name="resumeUrl"], [name="workExperience"]').evaluateAll(fields => fields.map(field => field.getAttribute('name'))))
    .toEqual(['resumeFile', 'resumeUrl', 'workExperience'])
  await page.getByLabel('Upload your résumé').setInputFiles({ name: 'coaching-resume.pdf', mimeType: 'application/pdf', buffer: resumeBytes })
  await page.getByLabel('Anything else you’d like us to know?').fill('Ready to help build the program.')

  const submit = page.getByRole('button', { name: 'Submit application', exact: true })
  await submit.click()
  await expect(page.getByRole('alert')).toContainText('country code')
  expect(submissions).toHaveLength(0)
  await phone.fill('+852 5123 4567')
  await submit.click()
  await expect(page.getByRole('alert')).toHaveText('Please try again.')
  await submit.click()
  await expect(page.getByRole('heading', { name: 'Application received', exact: true })).toBeVisible()
  expect(submissions).toHaveLength(2)
  expect(submissions[0]).toMatchObject({
    phone: '+85251234567',
    firstName: 'Jordan', lastName: 'Rivera', role: 'gymnastics_director', coachedChildren: true, ageGroups: ['8_11'],
    youthCoachingDetails: 'Coaching experience duration: 2+ years.\n\nBeginner tumbling and youth strength sessions',
    certificationKeys: ['cpr_aed', 'personal_trainer'], certifications: 'Youth coaching certificate from my recreation league',
    ratings: { tumbling: 5, dance: 1, beam: 3, parallelBars: 3, unevenBars: 3, pommelHorse: 3, parkour: 3, ninja: 3 },
    resumeFile: { name: 'coaching-resume.pdf', contentBase64: resumeBytes.toString('base64') },
    additionalInfo: 'Applied for: Developing Program Director / Head Coach ($50,000–$65,000).\n\nReady to help build the program.',
  })
  expect(Object.keys(submissions[0].ratings as object)).toHaveLength(18)
  expect(submissions[1]).toEqual(submissions[0])

  await page.setViewportSize({ width: 1280, height: 900 })
  await page.evaluate(() => {
    localStorage.setItem('vortex_admin', 'true')
    localStorage.setItem('adminToken', 'job-review-test-token')
    localStorage.setItem('vortex-admin-info', JSON.stringify({ id: 1, name: 'Hiring reviewer', isMaster: false }))
    localStorage.setItem('vortex_admin_portal', 'new-admin')
  })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'Job applications', exact: true }).click()
  await page.getByRole('button', { name: 'Review Jordan Rivera', exact: true }).click()
  const review = page.getByRole('dialog', { name: 'Jordan Rivera' })
  await expect(review.getByText('+85251234567', { exact: true })).toBeVisible()
  await expect(review.getByText(/Coaching experience duration: 2\+ years/)).toBeVisible()
  await expect(review.getByText('Beginner tumbling and youth strength sessions')).toBeVisible()
  await expect(review.getByText('CPR/AED', { exact: true })).toBeVisible()
  await expect(review.getByText('Youth coaching certificate from my recreation league')).toBeVisible()
  await expect(review.getByText('5 / 5', { exact: true })).toBeVisible()
  await expect(review.getByText('Pommel Horse', { exact: true })).toBeVisible()
  await expect(review.getByText('Ninja', { exact: true })).toBeVisible()
  await expect(review.getByText(/Applied for: Developing Program Director \/ Head Coach/)).toBeVisible()
  const downloadEvent = page.waitForEvent('download')
  await review.getByRole('button', { name: 'Download résumé', exact: true }).click()
  const download = await downloadEvent
  expect(download.suggestedFilename()).toBe('coaching-resume.pdf')
  const stream = await download.createReadStream()
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(Buffer.from(chunk))
  expect(Buffer.concat(chunks)).toEqual(resumeBytes)
  await review.getByRole('combobox', { name: 'Review status', exact: true }).selectOption('in_review')
  await review.getByRole('button', { name: 'Save review status', exact: true }).click()
  await expect(review.getByRole('status')).toHaveText('Review status saved.')
  await review.getByRole('button', { name: 'Close Jordan Rivera', exact: true }).click()
  await expect(page.getByRole('list', { name: 'Applicants' })).toContainText('In review')
})

test('staff can enter an emailed CV and review an application with no self ratings', async ({ page }) => {
  const cv = Buffer.from('%PDF-1.4\nExample CV\n%%EOF')
  const applications: Record<string, unknown>[] = []
  await page.addInitScript(() => {
    localStorage.setItem('vortex_admin', 'true')
    localStorage.setItem('adminToken', 'job-review-test-token')
    localStorage.setItem('vortex-admin-info', JSON.stringify({ id: 1, name: 'Hiring reviewer', isMaster: false }))
    localStorage.setItem('vortex_admin_portal', 'new-admin')
  })
  await page.route('**/api/**', async route => {
    const req = route.request()
    const { pathname } = new URL(req.url())
    let data: unknown = []
    if (pathname === '/api/admin/access/me') {
      data = { isMasterAdmin: false, permissions: ['admin_access.manage'], roles: ['ADMIN'], user: { id: 1 } }
    }
    if (pathname === '/api/admin/new-admin/job-applications') {
      if (req.method() === 'POST') {
        expect(req.headers().authorization).toBe('Bearer job-review-test-token')
        const body = req.postDataJSON()
        expect(body).toMatchObject({
          email: 'alex@example.com', phone: '+85251234567', role: 'gymnastics_director', directorOpening: 'experienced',
          coachedChildren: null, resumeFile: { name: 'cv.pdf', contentBase64: cv.toString('base64') },
        })
        expect(body).not.toHaveProperty('ratings')
        applications.push({ ...body, id: 42, createdAt: '2026-12-24T14:00:00Z', status: 'new', source: 'email',
          resumeFile: { name: 'cv.pdf', size: cv.length, type: 'application/pdf' }, ageGroups: [], ratings: {}, certificationKeys: [] })
        data = { id: 42 }
      } else data = { rows: applications, total: applications.length, page: 1, pageSize: 25, totalPages: 1 }
    }
    if (pathname === '/api/admin/new-admin/job-applications/42') data = applications[0]
    return route.fulfill({ json: { success: true, data } })
  })
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.getByRole('navigation', { name: 'Admin sections' }).getByRole('button', { name: 'Job applications', exact: true }).click()
  await page.getByRole('button', { name: 'Add emailed application' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add emailed application' })
  await dialog.getByLabel('First name').fill('Alex')
  await dialog.getByLabel('Last name').fill('Lee')
  await dialog.getByLabel('Email *').fill('alex@example.com')
  await dialog.getByLabel('Phone number').fill('+852 5123 4567')
  await dialog.getByLabel('Coaching role').selectOption('gymnastics_director')
  await dialog.getByLabel('Director opening').selectOption('experienced')
  await dialog.getByLabel('Date received').fill('2026-12-23')
  const file = dialog.getByLabel('Upload CV or résumé')
  const submit = dialog.getByRole('button', { name: 'Save application' })
  await file.setInputFiles({ name: 'cv.txt', mimeType: 'text/plain', buffer: cv })
  await submit.click()
  await expect(dialog.getByRole('alert')).toContainText('PDF')
  expect(applications).toHaveLength(0)
  await file.setInputFiles({ name: 'cv.pdf', mimeType: 'application/pdf', buffer: cv })
  await submit.click()
  await expect(page.getByText('Emailed application saved.')).toBeVisible()
  await page.getByRole('button', { name: 'Review Alex Lee' }).click()
  const review = page.getByRole('dialog', { name: 'Alex Lee' })
  await expect(review.getByText('Experienced Gymnastics Program Director / Head Coach')).toBeVisible()
  await expect(review.getByText(/Self ratings were not collected/)).toBeVisible()
  await expect(review.getByText(/No prior experience/)).toHaveCount(0)
  await expect(review.getByText(/Email received.*23/)).toBeVisible()
  await expect(review.getByRole('button', { name: 'Download résumé' })).toBeVisible()
})
