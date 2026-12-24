import { useState, type FormEvent } from 'react'
import { JOB_PHONE_FORMAT_ERROR, normalizeJobApplicationPhone } from '../../../backend/newAdmin/jobApplicationPhone.js'
import { DIRECTOR_OPENINGS } from '../../config/gymnasticsDirectorOpenings'
import { JOB_RESUME_ACCEPT, JOB_ROLES, readResume, validateResume } from '../../config/jobApplication'
import { request } from './api'
import { button, Dialog, ErrorNotice, input, primary } from './shared'

export default function EmailedJobApplication({ path, onClose, onSaved }: {
  path: string
  onClose: () => void
  onSaved: () => void
}) {
  const [role, setRole] = useState('')
  const [requestId] = useState(() => crypto.randomUUID())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    const phone = normalizeJobApplicationPhone(form.get('phone'))
    if (!phone) return setError(JOB_PHONE_FORMAT_ERROR)
    const file = form.get('resumeFile')
    const cv = file instanceof File && file.name ? file : null
    const fileError = cv && validateResume(cv)
    if (fileError) return setError(fileError)
    const coached = form.get('coachedChildren')
    form.delete('resumeFile')
    setBusy(true)
    setError(null)
    try {
      const body = {
        ...Object.fromEntries(form), requestId, phone,
        coachedChildren: coached ? coached === 'yes' : null,
        resumeFile: cv ? await readResume(cv) : null,
      }
      await request<{ id: number }>(path, { method: 'POST', body: JSON.stringify(body) })
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save the application.')
    } finally {
      setBusy(false)
    }
  }

  return <Dialog title="Add emailed application" onClose={() => { if (!busy) onClose() }}>
    <form onSubmit={save} autoComplete="off">
      <p className="mb-4 text-sm text-slate-600">Enter the details from the email or CV. Fields marked * are required. Leave missing answers blank.</p>
      <fieldset disabled={busy} className="grid min-w-0 gap-4 text-sm font-medium sm:grid-cols-2">
        <label>First name *<input className={input} name="firstName" required maxLength={100} /></label>
        <label>Last name *<input className={input} name="lastName" required maxLength={100} /></label>
        <label>Email *<input className={input} type="email" name="email" required maxLength={254} /></label>
        <label>Phone number *<input className={input} type="tel" name="phone" required maxLength={30} placeholder="Include + and country code outside the US" /></label>
        <label>Coaching role *
          <select className={input} required name="role" value={role} onChange={event => setRole(event.target.value)}>
            <option value="">Select a role</option>
            {JOB_ROLES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </label>
        <label>Date received<input className={input} type="date" name="receivedDate" /></label>
        {role === 'gymnastics_director' ? <label className="sm:col-span-2">Director opening
          <select className={input} name="directorOpening">
            <option value="">Not specified</option>
            {DIRECTOR_OPENINGS.map(item => <option key={item.value} value={item.value}>{item.title}</option>)}
          </select>
        </label> : null}
        <label className="min-w-0 sm:col-span-2">Upload CV or résumé
          <input className={input} type="file" name="resumeFile" accept={JOB_RESUME_ACCEPT} aria-describedby="admin-cv-help" />
          <span id="admin-cv-help" className="text-xs font-normal text-slate-600">PDF, DOC, or DOCX up to 5 MB. Only hiring staff can download the file.</span>
        </label>
        <label>Availability<textarea className={input} rows={2} name="availability" maxLength={1000} /></label>
        <label>Certifications<textarea className={input} rows={2} name="certifications" maxLength={1500} /></label>
        <label>Has the applicant coached children?
          <select className={input} name="coachedChildren">
            <option value="">Not specified</option><option value="yes">Yes</option><option value="no">No</option>
          </select>
        </label>
        <label>Youth coaching details<textarea className={input} rows={2} name="youthCoachingDetails" maxLength={2000} /></label>
        <label>Work experience<textarea className={input} rows={4} name="workExperience" maxLength={3000} /></label>
        <label>Additional information<textarea className={input} rows={4} name="additionalInfo" maxLength={1500} /></label>
      </fieldset>
      <ErrorNotice message={error} />
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button className={button} type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className={primary} type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save application'}</button>
      </div>
    </form>
  </Dialog>
}
