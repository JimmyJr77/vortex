import { useState, type FormEvent, type ReactNode } from 'react'
import {
  JOB_AGE_GROUPS, JOB_CERTIFICATIONS, JOB_DISCIPLINES, JOB_EMPLOYMENT_TYPES, JOB_ROLES,
  type JobAgeGroup, type JobCertification, type JobDiscipline, type JobEmploymentType, type JobRole,
} from '../../config/jobApplication'
import { formatDateShort, formatTimestampDate } from '../../utils/dateUtils'
import { DIRECTOR_OPENINGS } from '../../config/gymnasticsDirectorOpenings'
import EmailedJobApplication from './EmailedJobApplication'
import { formatPhoneForDisplay } from '../../utils/phoneUtils'
import { adminApiRequest } from '../../utils/api'
import { request, useRead, type Page } from './api'
import { button, Dialog, Empty, ErrorNotice, input, Loading, Pager, primary } from './shared'

const applicationsPath = '/api/admin/new-admin/job-applications'
const reviewStatuses = {
  new: 'New',
  in_review: 'In review',
  interview: 'Interview',
  closed: 'Closed',
} as const

const legacyDisciplines = [
  { value: 'womensArtisticGymnastics', label: 'Women’s artistic gymnastics' },
  { value: 'mensArtisticGymnastics', label: 'Men’s artistic gymnastics' },
] as const

const reviewDisciplines = [...JOB_DISCIPLINES, ...legacyDisciplines]

type ReviewStatus = keyof typeof reviewStatuses
type RatedDiscipline = JobDiscipline | typeof legacyDisciplines[number]['value']

interface ApplicationSummary {
  id: number
  firstName: string
  lastName: string
  email: string
  phone: string
  role: JobRole
  status: ReviewStatus
  createdAt: string
  source: 'email' | 'online'
}

interface Application extends ApplicationSummary {
  employmentType: JobEmploymentType | null
  availability: string | null
  receivedDate?: string | null
  directorOpening?: string
  earliestStartDate: string | null
  coachedChildren: boolean | null
  ageGroups: JobAgeGroup[]
  youthCoachingDetails: string | null
  ratings: Partial<Record<RatedDiscipline, number>>
  workExperience: string | null
  certificationKeys: JobCertification[]
  certifications: string | null
  resumeUrl: string | null
  resumeFile?: { name: string; type: string; size: number } | null
  additionalInfo: string | null
}

function applicantName(application: ApplicationSummary) {
  return `${application.firstName} ${application.lastName}`
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return <div className="min-w-0">
    <dt className="text-xs font-semibold text-slate-600">{label}</dt>
    <dd className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{children}</dd>
  </div>
}

function ApplicationDetails({ application }: { application: Application }) {
  const [downloading, setDownloading] = useState(false)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const ageGroups = JOB_AGE_GROUPS.filter(({ value }) => application.ageGroups.includes(value))
  const certifications = JOB_CERTIFICATIONS.filter(({ value }) => application.certificationKeys.includes(value))
  const emailed = application.source === 'email'
  const opening = DIRECTOR_OPENINGS.find(item => item.value === application.directorOpening)

  async function downloadResume() {
    if (!application.resumeFile || downloading) return
    setDownloading(true)
    setDownloadError(null)
    try {
      const response = await adminApiRequest(`${applicationsPath}/${application.id}/resume`)
      if (!response.ok) {
        const result = await response.json().catch(() => null)
        throw new Error(result?.message || 'Unable to download the résumé. Please try again.')
      }
      const url = URL.createObjectURL(await response.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = application.resumeFile.name
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) {
      setDownloadError(error instanceof Error ? error.message : 'Unable to download the résumé. Please try again.')
    } finally {
      setDownloading(false)
    }
  }

  return <div className="space-y-6 text-sm">
    <dl className="grid gap-4 rounded-xl border border-slate-200 p-4 sm:grid-cols-2">
      <Detail label="Email">{application.email}</Detail>
      <Detail label="Phone">{formatPhoneForDisplay(application.phone)}</Detail>
      <Detail label="Role interest">{opening?.title ?? JOB_ROLES.find(({ value }) => value === application.role)?.label}</Detail>
      <Detail label={emailed ? 'Recorded by staff' : 'Submitted'}>{formatTimestampDate(application.createdAt)}</Detail>
      {emailed ? <Detail label="Source">Email{application.receivedDate ? ` received ${formatDateShort(application.receivedDate)}` : ''}</Detail> : null}
      {application.employmentType ? <Detail label="Employment preference">{JOB_EMPLOYMENT_TYPES.find(({ value }) => value === application.employmentType)?.label}</Detail> : null}
      {application.earliestStartDate ? <Detail label="Earliest start">{formatDateShort(application.earliestStartDate)}</Detail> : null}
      <div className="sm:col-span-2"><Detail label="Availability">{application.availability || 'Not provided'}</Detail></div>
    </dl>

    <section>
      <h3 className="mb-3 font-semibold">Experience coaching children</h3>
      {application.coachedChildren === true ? <p>Yes</p>
        : <p>{application.coachedChildren === false ? 'No prior experience coaching children.' : 'Not provided'}</p>}
      {ageGroups.length || application.youthCoachingDetails ? <dl className="mt-2 space-y-3">
        {ageGroups.length ? <Detail label="Ages coached">{ageGroups.map(({ label }) => label).join(', ')}</Detail> : null}
        {application.youthCoachingDetails ? <Detail label="Types of training and experience">{application.youthCoachingDetails}</Detail> : null}
      </dl> : null}
    </section>

    {emailed ? <p className="text-slate-600">Self ratings were not collected for this emailed application.</p> : <section>
      <h3 className="font-semibold">Self ratings</h3>
      <p className="mb-3 mt-1 text-xs text-slate-600">1 means no experience. 5 means expert.</p>
      <dl className="grid gap-x-6 sm:grid-cols-2">
        {reviewDisciplines.map(({ value, label }) => {
          const rating = application.ratings[value]
          return rating == null ? null : <div key={value} className="flex justify-between gap-4 border-b border-slate-200 py-2">
            <dt>{label}</dt><dd className="shrink-0 font-semibold">{rating} / 5</dd>
          </div>
        })}
      </dl>
    </section>}

    <section>
      <h3 className="mb-3 font-semibold">Certifications and safety training</h3>
      {certifications.length ? <ul className="list-disc space-y-1 pl-5">
        {certifications.map(({ value, label }) => <li key={value}>{label}</li>)}
      </ul> : emailed ? <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{application.certifications || 'Not provided'}</p>
        : <p className="text-slate-600">No checklist items selected.</p>}
      {!emailed && application.certifications ? <dl className="mt-3"><Detail label="Other certifications">{application.certifications}</Detail></dl> : null}
    </section>

    <dl className="space-y-3">
      {application.workExperience ? <Detail label="Work, coaching, or volunteer experience">{application.workExperience}</Detail> : null}
      {application.resumeFile ? <Detail label="Uploaded résumé">
        <span className="block">{application.resumeFile.name} · {Math.ceil(application.resumeFile.size / 1024)} KB</span>
        <button type="button" className={`${button} mt-2`} disabled={downloading} onClick={() => void downloadResume()}>
          {downloading ? 'Downloading résumé…' : 'Download résumé'}
        </button>
        <ErrorNotice message={downloadError} />
      </Detail> : null}
      {application.resumeUrl ? <Detail label="Résumé or portfolio">
        <a className="font-medium text-red-700 underline" href={application.resumeUrl} target="_blank" rel="noopener noreferrer">Open résumé or portfolio</a>
      </Detail> : null}
      {application.additionalInfo ? <Detail label="Additional information">{application.additionalInfo}</Detail> : null}
    </dl>
  </div>
}

function ReviewApplication({ summary, revision, onClose, onSaved }: {
  summary: ApplicationSummary
  revision: number
  onClose: () => void
  onSaved: () => void
}) {
  const [retry, setRetry] = useState(0)
  const [statusDraft, setStatusDraft] = useState<ReviewStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [savedApplication, setSavedApplication] = useState<{ revision: number; value: Application } | null>(null)
  const path = `${applicationsPath}/${summary.id}`
  const detail = useRead<Application>(path, revision + retry)
  const application = savedApplication?.revision === revision ? savedApplication.value : detail.data
  const status = statusDraft ?? application?.status

  async function updateStatus(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!application || !status || status === application.status || busy) return
    setBusy(true)
    setSaveError(null)
    setSaved(false)
    try {
      const updated = await request<Application>(path, { method: 'PATCH', body: JSON.stringify({ status }) })
      setSavedApplication({ revision, value: updated })
      setStatusDraft(null)
      onSaved()
      setSaved(true)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Unable to save the review status.')
    } finally {
      setBusy(false)
    }
  }

  return <Dialog title={applicantName(summary)} onClose={onClose}>
    <ErrorNotice message={detail.error} onRetry={() => setRetry(value => value + 1)} />
    {detail.loading ? <Loading label="Loading application…" /> : null}
    {saved ? <p role="status" className="mb-4 text-sm font-medium text-emerald-800">Review status saved.</p> : null}
    {application ? <>
      <form onSubmit={updateStatus} className="mb-5">
        <div className="flex flex-wrap items-end gap-3">
          <label className="block min-w-44 text-sm font-medium">Review status
            <select className={input} value={status} disabled={busy} onChange={event => {
              setStatusDraft(event.target.value as ReviewStatus)
              setSaved(false)
            }}>
              {Object.entries(reviewStatuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <button type="submit" className={primary} disabled={busy || status === application.status}>{busy ? 'Saving…' : 'Save review status'}</button>
        </div>
        <ErrorNotice message={saveError} />
      </form>
      <ApplicationDetails application={application} />
    </> : null}
  </Dialog>
}

export default function JobApplications({ revision }: { revision: number }) {
  const [page, setPage] = useState(1)
  const [retry, setRetry] = useState(0)
  const [selected, setSelected] = useState<ApplicationSummary | null>(null)
  const [adding, setAdding] = useState(false)
  const [created, setCreated] = useState(false)
  const applications = useRead<Page<ApplicationSummary>>(`${applicationsPath}?page=${page}&pageSize=25`, revision + retry)
  return <section aria-labelledby="job-applications-heading">
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <h2 id="job-applications-heading" className="text-2xl font-bold">Job applications</h2>
      <button type="button" className={primary} onClick={() => { setCreated(false); setAdding(true) }}>Add emailed application</button>
    </div>
    {adding ? <EmailedJobApplication path={applicationsPath} onClose={() => setAdding(false)} onSaved={() => {
      setAdding(false)
      setCreated(true)
      setPage(1)
      setRetry(value => value + 1)
    }} /> : null}
    {created ? <p role="status" className="mb-4 text-sm font-medium text-emerald-800">Emailed application saved.</p> : null}
    <ErrorNotice message={applications.error} onRetry={() => setRetry(value => value + 1)} />
    {applications.loading ? <Loading label="Loading job applications…" /> : null}
    {applications.data ? <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
      {applications.data.rows.length ? <ul className="divide-y divide-slate-200" aria-label="Applicants">
        {applications.data.rows.map(application => <li key={application.id} className="grid gap-3 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <p className="font-semibold">{applicantName(application)}</p>
            <p className="mt-1 text-sm text-slate-700">{JOB_ROLES.find(({ value }) => value === application.role)?.label} · {application.email}</p>
            <p className="mt-1 text-xs text-slate-600">{formatTimestampDate(application.createdAt)} · {reviewStatuses[application.status]}{application.source === 'email' ? ' · Email' : ''}</p>
          </div>
          <button type="button" className={`${button} justify-self-start`} aria-label={`Review ${applicantName(application)}`} onClick={() => setSelected(application)}>Review</button>
        </li>)}
      </ul> : <Empty>No job applications yet.</Empty>}
      <Pager data={applications.data} onPage={setPage} />
    </div> : null}
    {selected ? <ReviewApplication key={selected.id} summary={selected} revision={revision} onClose={() => setSelected(null)} onSaved={() => setRetry(value => value + 1)} /> : null}
  </section>
}
