export const ENROLL_SITE_KEYS = ['athletics', 'gymnastics', 'basketball'] as const

export type EnrollSiteKey = (typeof ENROLL_SITE_KEYS)[number]

export const ALL_ENROLL_SITES: EnrollSiteKey[] = [...ENROLL_SITE_KEYS]

export const ENROLL_PATH = '/enroll'

// Public schedules stay browsable. Enrollment actions open the member class picker.
export const MEMBER_ENROLLMENT_PATH = '/?enrollment=browse'

export function startMemberEnrollment(catalogHref: string): string {
  return `${catalogHref}${catalogHref.includes('?') ? '&' : '?'}enrollment=browse`
}

export function memberEnrollmentReturn(search: string): string {
  const params = new URLSearchParams(search)
  const target = new URLSearchParams({ enrollment: 'browse' })
  for (const key of ['program', 'form', 'programsId', 'classEventId', 'memberId', 'enrollmentStartDate']) {
    const value = params.get(key)
    if (value) target.set(key, value)
  }
  return '/?' + target.toString()
}
