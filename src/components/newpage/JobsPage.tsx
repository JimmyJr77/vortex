import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ArrowDown, ArrowRight, Check } from 'lucide-react'
import { BUSINESS_FACILITY_PHOTO, BUSINESS_NAP } from '../../config/contact'
import { DIRECTOR_BENEFITS, DIRECTOR_OPENINGS, DIRECTOR_PROGRAM_DESCRIPTION, DIRECTOR_SCHEDULE } from '../../config/gymnasticsDirectorOpenings'
import {
  JOB_APPLICATION_URL,
  JOB_AGE_GROUPS,
  JOB_CERTIFICATIONS,
  JOB_DISCIPLINES,
  JOB_EMPLOYMENT_TYPES,
  JOB_ROLES,
  JOB_RESUME_ACCEPT,
  JOB_RESUME_MAX_BYTES,
} from '../../config/jobApplication'
import { getApiUrl } from '../../utils/api'
import { isCompletePhoneNumber, PHONE_FORMAT_ERROR } from '../../utils/phoneUtils'
import './JobsPage.css'

const ratings = [1, 2, 3, 4, 5] as const
const getText = (data: FormData, field: string) => String(data.get(field) ?? '').trim()

function readResume(file: File): Promise<{ name: string; contentBase64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Unable to read your résumé. Please select the file again.'))
    reader.onload = () => resolve({ name: file.name, contentBase64: String(reader.result).split(',')[1] })
    reader.readAsDataURL(file)
  })
}

export default function JobsPage() {
  const [role, setRole] = useState('')
  const [directorOpening, setDirectorOpening] = useState('')
  const [coachingExperience, setCoachingExperience] = useState('')
  const [status, setStatus] = useState<'idle' | 'sending' | 'success'>('idle')
  const [error, setError] = useState('')
  const activeRequest = useRef<AbortController | null>(null)
  const submission = useRef<{ requestId: string; details: string } | null>(null)
  const errorRef = useRef<HTMLParagraphElement>(null)
  const successRef = useRef<HTMLHeadingElement>(null)
  const selectedOpening = role === 'gymnastics_director'
    ? DIRECTOR_OPENINGS.find(opening => opening.value === directorOpening) : undefined
  const openingNote = selectedOpening ? `Applied for: ${selectedOpening.shortTitle} (${selectedOpening.salary}).` : ''
  const additionalInfoLimit = 1500 - (openingNote ? openingNote.length + 2 : 0)

  useEffect(() => () => {
    activeRequest.current?.abort()
    activeRequest.current = null
  }, [])

  useEffect(() => {
    if (error) errorRef.current?.focus()
    if (status === 'success') successRef.current?.focus()
  }, [error, status])

  async function submitApplication(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (activeRequest.current || status === 'success') return

    const data = new FormData(event.currentTarget)
    const firstName = getText(data, 'firstName')
    const lastName = getText(data, 'lastName')
    const phone = getText(data, 'phone')
    const availability = getText(data, 'availability')
    const coachedChildren = getText(data, 'coachedChildren') === 'yes'
    const ageGroups = coachedChildren ? data.getAll('ageGroup').map(String) : []
    const youthCoachingDetails = coachedChildren ? getText(data, 'youthCoachingDetails') : ''
    const selectedResume = data.get('resumeFile')
    const resumeFile = selectedResume instanceof File && selectedResume.size > 0 ? selectedResume : null

    if (resumeFile && (resumeFile.size > JOB_RESUME_MAX_BYTES || !/\.(pdf|doc|docx)$/i.test(resumeFile.name))) {
      setError('Upload your résumé as a PDF, DOC, or DOCX file, up to 5 MB.')
      return
    }

    if (!firstName || !lastName) {
      setError('Enter your first and last name.')
      return
    }
    if (!isCompletePhoneNumber(phone)) {
      setError(PHONE_FORMAT_ERROR)
      return
    }
    if (!availability) {
      setError('Tell us what days and times you can work.')
      return
    }
    if (coachedChildren && (!ageGroups.length || !youthCoachingDetails)) {
      setError('Select the ages you’ve coached and describe the types of training you led.')
      return
    }
    if (role === 'gymnastics_director' && !selectedOpening) {
      setError('Select the director opening you’re applying for.')
      return
    }
    const additionalInfo = getText(data, 'additionalInfo')
    if (additionalInfo.length > additionalInfoLimit) {
      setError(`Keep your additional information to ${additionalInfoLimit} characters or fewer.`)
      return
    }

    const payload = {
      firstName,
      lastName,
      email: getText(data, 'email'),
      phone,
      role: getText(data, 'role'),
      availability,
      coachedChildren,
      ageGroups,
      youthCoachingDetails: youthCoachingDetails || undefined,
      ratings: Object.fromEntries(JOB_DISCIPLINES.map(({ value }) => [value, Number(data.get(value))])),
      employmentType: getText(data, 'employmentType') || undefined,
      earliestStartDate: getText(data, 'earliestStartDate') || undefined,
      workExperience: getText(data, 'workExperience') || undefined,
      certificationKeys: data.getAll('certificationKey').map(String),
      certifications: getText(data, 'certifications') || undefined,
      resumeUrl: getText(data, 'resumeUrl') || undefined,
      additionalInfo: [openingNote, additionalInfo].filter(Boolean).join('\n\n') || undefined,
    }
    const controller = new AbortController()
    activeRequest.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 15000)
    setError('')
    setStatus('sending')

    try {
      const completePayload = { ...payload, ...(resumeFile ? { resumeFile: await readResume(resumeFile) } : {}) }
      if (activeRequest.current !== controller) return
      const details = JSON.stringify(completePayload)
      // An unchanged application and attachment can be retried without creating a second submission.
      if (submission.current?.details !== details) {
        submission.current = { requestId: crypto.randomUUID(), details }
      }
      const response = await fetch(`${getApiUrl()}/api/public/job-applications`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: submission.current.requestId, ...completePayload }),
        signal: controller.signal,
      })
      const result: { success?: boolean; message?: string } | null = await response.json().catch(() => null)
      if (activeRequest.current !== controller) return
      if (!response.ok || result?.success !== true) {
        setError(typeof result?.message === 'string' && result.message
          ? result.message
          : 'We couldn’t confirm that your application was received. Please try again.')
        setStatus('idle')
        return
      }
      submission.current = null
      setStatus('success')
    } catch (cause) {
      if (activeRequest.current !== controller) return
      setError(cause instanceof Error && cause.message.startsWith('Unable to read your résumé')
        ? cause.message : 'We couldn’t confirm that your application was received. Check your connection and try again.')
      setStatus('idle')
    } finally {
      window.clearTimeout(timeout)
      if (activeRequest.current === controller) activeRequest.current = null
    }
  }

  return (
    <div className="np-jobs-page">
      <section className="np-jobs-hero" aria-labelledby="np-jobs-heading">
        <div className="np-container np-jobs-hero-layout">
          <div>
            <p className="np-eyebrow">Bowie, Maryland</p>
            <h1 id="np-jobs-heading">Coaching jobs at Vortex Athletics</h1>
            <p>Apply to coach tumbling, gymnastics, or youth fitness.</p>
            {status !== 'success' && <a className="np-button" href="#job-application">
              Start application <ArrowDown size={17} aria-hidden="true" />
            </a>}
          </div>
          <img
            src={BUSINESS_FACILITY_PHOTO.src}
            srcSet={BUSINESS_FACILITY_PHOTO.srcSet}
            sizes="(max-width: 760px) calc(100vw - 44px), (max-width: 1320px) 45vw, 560px"
            width={BUSINESS_FACILITY_PHOTO.width}
            height={BUSINESS_FACILITY_PHOTO.height}
            alt={BUSINESS_FACILITY_PHOTO.alt}
          />
        </div>
      </section>

      <nav className="np-container np-jobs-openings-nav" aria-label="Current openings">
        {DIRECTOR_OPENINGS.map(opening => <a key={opening.value} href={`#${opening.value}-director`}>
          <strong>{opening.shortTitle}</strong><span>{opening.salary} annually</span>
        </a>)}
        <a href="#gymnastics-tumbling-coach">
          <strong>Gymnastics &amp; Tumbling Coach</strong><span>$18–$25 per hour · Flexible hours</span>
        </a>
      </nav>

      {DIRECTOR_OPENINGS.map(opening => <section key={opening.value} id={`${opening.value}-director`} className="np-container np-jobs-opening" aria-labelledby={`np-jobs-${opening.value}-heading`}>
        <p className="np-eyebrow">Now hiring · Full-time · In person</p>
        <h2 id={`np-jobs-${opening.value}-heading`}>{opening.title}</h2>
        <p><strong>{opening.salary} annually</strong>, depending on {opening.salaryBasis}.</p>
        <p>{BUSINESS_NAP.streetAddress}, {BUSINESS_NAP.addressLocality}, {BUSINESS_NAP.addressRegion} {BUSINESS_NAP.postalCode}</p>
        <p><strong>Initial expected on-site hours:</strong> {DIRECTOR_SCHEDULE}</p>
        <h3>{opening.heading}</h3>
        {opening.description.map(paragraph => <p key={paragraph}>{paragraph}</p>)}
        <p>{DIRECTOR_PROGRAM_DESCRIPTION}</p>
        <h3>{opening.responsibilitiesHeading}</h3>
        <ul>{opening.responsibilities.map(responsibility => <li key={responsibility}>{responsibility}</li>)}</ul>
        <h3>What you bring</h3>
        <ul>{opening.qualifications.map(qualification => <li key={qualification}>{qualification}</li>)}</ul>
        <p>{opening.growth}</p>
        <p><strong>Benefits and other compensation:</strong> {DIRECTOR_BENEFITS}</p>
        <p>We’re interviewing immediately and seeking someone who can start within three weeks.</p>
        <p>{opening.applicationDetails}</p>
        <a className="np-button" href="#job-application" onClick={() => {
          setRole('gymnastics_director')
          setDirectorOpening(opening.value)
        }}>Apply for {opening.value === 'developing' ? 'the developing director role' : 'the experienced director role'} <ArrowDown size={17} aria-hidden="true" /></a>
        <p className="np-jobs-address">Application address: <a href={JOB_APPLICATION_URL}>{JOB_APPLICATION_URL}</a></p>
      </section>)}

      <section id="gymnastics-tumbling-coach" className="np-container np-jobs-opening" aria-labelledby="np-jobs-coach-heading">
        <p className="np-eyebrow">Now hiring · Flexible hours · In person</p>
        <h2 id="np-jobs-coach-heading">Gymnastics &amp; Tumbling Coach</h2>
        <p><strong>$18–$25 per hour</strong>, depending on relevant experience and coaching ability.</p>
        <p>{BUSINESS_NAP.streetAddress}, {BUSINESS_NAP.addressLocality}, {BUSINESS_NAP.addressRegion} {BUSINESS_NAP.postalCode}</p>
        <h3>Bring the energy. Help kids build skills and confidence.</h3>
        <p>Join the day-to-day coaching team at Vortex Athletics. We’re looking for positive, energetic gymnastics and tumbling coaches who love working with kids and can make every class engaging, encouraging, and productive.</p>
        <p>Your focus is coaching classes: teach skills, keep kids moving, and deliver a great experience using the program’s lesson plans and progressions.</p>
        <p>{DIRECTOR_PROGRAM_DESCRIPTION}</p>
        <h3>What you’ll do</h3>
        <ul>
          <li>Coach gymnastics and tumbling classes using the program’s lesson plans and skill progressions.</li>
          <li>Demonstrate skills clearly and give age-appropriate feedback and encouragement.</li>
          <li>Bring positive energy, keep students engaged, and help every child feel welcome.</li>
          <li>Maintain safe class routines, use equipment appropriately, and spot skills within your training and qualifications.</li>
          <li>Arrive prepared and dependable for your scheduled classes.</li>
        </ul>
        <h3>What you bring</h3>
        <ul>
          <li>A strong gymnastics or tumbling background and the ability to teach foundational skills.</li>
          <li>Patience, enthusiasm, and a positive approach to working with children.</li>
          <li>Clear communication, dependability, and a willingness to learn from the program’s coaches.</li>
          <li>College athletes with gymnastics or tumbling experience, or candidates with considerable competitive gymnastics experience, are preferred.</li>
        </ul>
        <p><strong>Schedule:</strong> Flexible hours are available. Share the days and times you can coach in your application.</p>
        <p><strong>Benefits and other compensation:</strong> Earned sick and safe leave is provided as required by Maryland law. No additional benefits or bonuses are offered.</p>
        <p>Tell us about your gymnastics or tumbling background, experience working with kids, and availability.</p>
        <a className="np-button" href="#job-application" onClick={() => setRole('gymnastics')}>Apply for a gymnastics and tumbling coach role <ArrowDown size={17} aria-hidden="true" /></a>
        <p className="np-jobs-address">Application address: <a href={JOB_APPLICATION_URL}>{JOB_APPLICATION_URL}</a></p>
      </section>

      <section id="job-application" className="np-container np-jobs-application" aria-labelledby="np-jobs-application-heading">
        {status === 'success' ? (
          <div className="np-jobs-success" role="status">
            <Check size={26} aria-hidden="true" />
            <h2 id="np-jobs-application-heading" ref={successRef} tabIndex={-1}>Application received</h2>
            <p>Thank you for applying to coach at Vortex Athletics.</p>
            <Link to="/">Back to Vortex Athletics <ArrowRight size={16} aria-hidden="true" /></Link>
          </div>
        ) : (
          <>
            <h2 id="np-jobs-application-heading">Job application</h2>
            <form className="np-jobs-form" onSubmit={submitApplication} aria-labelledby="np-jobs-application-heading" aria-busy={status === 'sending'}>
              <fieldset className="np-jobs-form-fields" disabled={status === 'sending'}>
                <fieldset className="np-jobs-section">
                  <legend>Contact details</legend>
                  <div className="np-jobs-grid">
                    <label className="np-jobs-field">First name
                      <input name="firstName" autoComplete="given-name" maxLength={100} required />
                    </label>
                    <label className="np-jobs-field">Last name
                      <input name="lastName" autoComplete="family-name" maxLength={100} required />
                    </label>
                    <label className="np-jobs-field">Email
                      <input name="email" type="email" autoComplete="email" maxLength={254} required />
                    </label>
                    <label className="np-jobs-field">Phone number
                      <input name="phone" type="tel" autoComplete="tel" maxLength={30} required />
                    </label>
                  </div>
                </fieldset>

                <fieldset className="np-jobs-section">
                  <legend>Role and availability</legend>
                  <div className="np-jobs-grid">
                    <label className="np-jobs-field">Which coaching role are you looking for?
                      <select name="role" value={role} onChange={event => setRole(event.target.value)} required>
                        <option value="" disabled>Select a role</option>
                        {JOB_ROLES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                      </select>
                    </label>
                    {role === 'gymnastics_director' ? <label className="np-jobs-field">Which director opening are you applying for?
                      <select name="directorOpening" value={directorOpening} onChange={event => setDirectorOpening(event.target.value)} required>
                        <option value="" disabled>Select an opening</option>
                        {DIRECTOR_OPENINGS.map(opening => <option key={opening.value} value={opening.value}>{opening.shortTitle} ({opening.salary})</option>)}
                      </select>
                    </label> : null}
                    <label className="np-jobs-field">Employment preference <span>(optional)</span>
                      <select name="employmentType" defaultValue="">
                        <option value="">Select a preference</option>
                        {JOB_EMPLOYMENT_TYPES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                      </select>
                    </label>
                    <label className="np-jobs-field">Earliest start date <span>(optional)</span>
                      <input name="earliestStartDate" type="date" />
                    </label>
                    <label className="np-jobs-field np-jobs-wide">What days and times can you work?
                      <textarea name="availability" rows={3} maxLength={1000} required />
                    </label>
                  </div>
                </fieldset>

                <fieldset className="np-jobs-section">
                  <legend>Coaching children</legend>
                  <fieldset className="np-jobs-choices">
                    <legend>Have you coached or trained children?</legend>
                    <div className="np-jobs-choice-list">
                      {[['yes', 'Yes'], ['no', 'No']].map(([value, label]) => <label key={value}>
                        <input
                          name="coachedChildren"
                          type="radio"
                          value={value}
                          checked={coachingExperience === value}
                          onChange={(event) => setCoachingExperience(event.target.value)}
                          required
                        />
                        {label}
                      </label>)}
                    </div>
                  </fieldset>
                  {coachingExperience === 'yes' && <>
                    <fieldset className="np-jobs-choices np-jobs-follow-up">
                      <legend>Which ages did you coach? Select all that apply.</legend>
                      <div className="np-jobs-choice-list">
                        {JOB_AGE_GROUPS.map(({ value, label }) => <label key={value}>
                          <input name="ageGroup" type="checkbox" value={value} />
                          {label}
                        </label>)}
                      </div>
                    </fieldset>
                    <label className="np-jobs-field np-jobs-follow-up">What types of training did you lead with children?
                      <textarea
                        name="youthCoachingDetails"
                        rows={4}
                        maxLength={2000}
                        placeholder="Include where you coached, how long, and the types of classes or training you led."
                        required
                      />
                    </label>
                  </>}
                </fieldset>

                <fieldset className="np-jobs-section" aria-describedby="np-jobs-rating-scale">
                  <legend>Rate your experience</legend>
                  <p id="np-jobs-rating-scale" className="np-jobs-help">Choose a rating for each discipline. 1 means no experience and 5 means expert level.</p>
                  <div className="np-jobs-ratings">
                    {JOB_DISCIPLINES.map(({ value, label }) => (
                      <fieldset key={value} className="np-jobs-rating">
                        <legend>{label}</legend>
                        <div className="np-jobs-rating-options">
                          {ratings.map(rating => <label key={rating}>
                            <input
                              type="radio"
                              name={value}
                              value={rating}
                              aria-label={rating === 1 ? '1, no experience' : rating === 5 ? '5, expert level' : String(rating)}
                              required
                            />
                            <span aria-hidden="true">{rating}</span>
                          </label>)}
                        </div>
                      </fieldset>
                    ))}
                  </div>
                </fieldset>

                <fieldset className="np-jobs-section">
                  <legend>Certifications and training</legend>
                  <fieldset className="np-jobs-choices">
                    <legend>Select any certifications or training you’ve completed.</legend>
                    <div className="np-jobs-certifications">
                      {JOB_CERTIFICATIONS.map(({ value, label }) => <label key={value}>
                        <input name="certificationKey" type="checkbox" value={value} />
                        {label}
                      </label>)}
                    </div>
                  </fieldset>
                  <label className="np-jobs-field np-jobs-follow-up">Other certifications <span>(optional)</span>
                    <textarea name="certifications" rows={3} maxLength={1500} placeholder="Include the issuer, level, or expiration dates if you know them." />
                  </label>
                </fieldset>

                <fieldset className="np-jobs-section">
                  <legend>Work history and résumé</legend>
                  <div className="np-jobs-grid">
                    <label className="np-jobs-field np-jobs-wide">Relevant work or volunteer experience <span>(optional)</span>
                      <textarea name="workExperience" rows={4} maxLength={3000} placeholder="Include organizations, roles, and approximate dates." />
                    </label>
                    <label className="np-jobs-field np-jobs-wide">Upload your résumé <span>(optional)</span>
                      <input name="resumeFile" type="file" accept={JOB_RESUME_ACCEPT} aria-describedby="resume-file-help" />
                      <span id="resume-file-help">PDF, DOC, or DOCX, up to 5 MB. Your résumé is shared only with authorized hiring staff.</span>
                    </label>
                    <label className="np-jobs-field np-jobs-wide">Link to your résumé or portfolio <span>(optional)</span>
                      <input name="resumeUrl" type="url" maxLength={2048} placeholder="https://" />
                    </label>
                    <label className="np-jobs-field np-jobs-wide">Anything else you’d like us to know? <span>(optional)</span>
                      <textarea name="additionalInfo" rows={3} maxLength={additionalInfoLimit} />
                    </label>
                  </div>
                </fieldset>

                <div className="np-jobs-submit">
                  <p>We use your information to review your application and contact you about coaching opportunities. <Link to="/privacy-policy">Privacy policy</Link></p>
                  <button className="np-button" type="submit">
                    {status === 'sending' ? 'Submitting application…' : 'Submit application'}
                    <ArrowRight size={17} aria-hidden="true" />
                  </button>
                </div>
              </fieldset>
              {error && <p ref={errorRef} className="np-jobs-error" role="alert" tabIndex={-1}>{error}</p>}
            </form>
          </>
        )}
      </section>
    </div>
  )
}
