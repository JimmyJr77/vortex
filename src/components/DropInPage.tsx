import { trackBookingConfirmation, trackEvent } from '../utils/analyticsClient'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { FIT_AND_FLIP_AGE_GROUPS } from '../config/fitAndFlipCopy'
import { CalendarDays, LayoutGrid, Loader2, Search, X } from 'lucide-react'
import { checkoutDropIn, fetchNonmemberDropIns, type DropInClass, type DropInSession } from '../utils/dropInApi'
import { fetchClassesOffered, type PublicProgramOffered } from '../utils/publicClassesApi'
import {
  ADULT_BOOKING_PROGRAM, ADULT_DROP_IN_HREF,
  DEVELOPMENTAL_GYMNASTICS_DROP_IN_HREF, DEVELOPMENTAL_GYMNASTICS_PROGRAM,
  FIT_AND_FLIP_BOOKING_PROGRAM, FIT_AND_FLIP_DROP_IN_HREF,
  getPublicBookingDescription, getPublicBookingPrograms, getScopedDropInProgram,
  isAdultBookingProgram, isAdultBookingSearch, matchesPublicBookingSearch,
} from '../utils/publicBookingPrograms'
import { getDropInDateOptions } from '../utils/dropInDateOptions'
import { getEasternDateString } from '../utils/dateUtils'
import { getMemberSessionToken } from '../utils/portalSession'
import { CLASS_SKILL_LEVEL_FILTER_OPTIONS, classMatchesPublicAge, formatPublicAgeRange, formatSkillLevel, parsePublicClassAge, type ClassSkillLevelFilter } from '../utils/classDisplayUtils'
import { DROP_IN_FAQS } from '../config/localSeoFaqs'
import { CONTACT_INQUIRY_PATH, PARKING_AND_ACCESSIBILITY_PATH } from '../config/contact'
import EnrollmentStartDateField from './enroll/EnrollmentStartDateField'
import ParticipantAgeField from './enroll/ParticipantAgeField'
import './DropInPage.css'

const DropInSignup = lazy(() => import('./signup/DropInSignup'))

const SCOPED_DROP_IN_COPY = {
  [DEVELOPMENTAL_GYMNASTICS_PROGRAM]: {
    heading: 'Youth gymnastics drop-ins.',
    intro: 'Reserve a single youth gymnastics class in Bowie. Choose a class to see its upcoming openings, or filter by the date you want to attend.',
    programHref: '/gymnastics#youth-gymnastics-schedule',
    programLink: 'youth gymnastics weekly times and tuition',
  },
  [ADULT_BOOKING_PROGRAM]: {
    heading: 'Adult gymnastics drop-ins.',
    intro: 'Reserve one coach-led Typhoons class for adults 18 and up in Bowie.',
    programHref: '/adult-gymnastics#adult-class-schedule',
    programLink: 'adult gymnastics weekly times and tuition',
    datesHeading: 'Available Typhoons drop-in dates',
    empty: 'There are no Typhoons drop-in openings right now.',
    contactLink: 'Ask about adult gymnastics',
  },
  [FIT_AND_FLIP_BOOKING_PROGRAM]: {
    heading: 'Fit & Flip drop-ins.',
    intro: `Reserve one coach-led class in Bowie. We offer ${FIT_AND_FLIP_AGE_GROUPS}.`,
    programHref: '/fit-and-flip#fit-flip-schedule',
    programLink: 'Fit & Flip weekly times and tuition',
    datesHeading: 'Available Fit & Flip drop-in dates',
    empty: 'There are no Fit & Flip drop-in openings right now.',
    contactLink: 'Ask about Fit & Flip',
  },
} as const

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`
const prettyDate = (date: string) => new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(`${date}T12:00:00`))
const prettyTime = (time: string) => new Date(`2000-01-01T${time}:00`).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

function TrialDateLabel({ session }: { session: DropInSession }) {
  if (session.allowsFreeTrial !== true || session.isFull || session.excludedFromDropIns) return null
  return <span className="np-drop-in-trial-label">Accepts free trials</span>
}

function DropInSessionOption({ session, alternative = false, showClassName = false, onSelect }: {
  session: DropInSession
  alternative?: boolean
  showClassName?: boolean
  onSelect: (session: DropInSession) => void
}) {
  return <button type="button" disabled={session.isFull} onClick={() => onSelect(session)} className={`np-drop-in-session-option${alternative ? ' np-drop-in-session-alternative' : ''} min-h-24 w-full touch-manipulation rounded-xl border border-gray-200 p-4 text-left hover:border-vortex-red disabled:cursor-not-allowed disabled:bg-gray-50 disabled:opacity-60`}>
    {alternative && <span className="np-drop-in-different-date">Different date</span>}
    <div className="flex items-start justify-between gap-3">
      <div>
        {showClassName && <p className="mb-2 text-sm font-semibold text-gray-600">{session.className}</p>}
        <div className="flex items-center gap-2 font-bold"><CalendarDays className="h-4 w-4 shrink-0 text-vortex-red" /> {prettyDate(session.date)}</div>
        <p className="mt-1 text-sm text-gray-600">{prettyTime(session.startTime)}–{prettyTime(session.endTime)}</p>
      </div>
      <div className="shrink-0 text-right"><strong className="text-vortex-red">{money(session.totalCents)}</strong><span className="block text-xs text-gray-600">Nonmember</span></div>
    </div>
    <TrialDateLabel session={session} />
    <p className="mt-3 text-xs font-semibold text-gray-600">{session.isFull ? 'Class full' : `${session.spotsRemaining} spots available`}</p>
    <p className="mt-1 text-xs text-gray-500">{session.monthlyEnrolled} monthly + {session.dropInEnrolled} drop-in · maximum {session.maxParticipants}</p>
  </button>
}

export default function DropInPage() {
  const [params, setParams] = useSearchParams()
  const scopedProgram = getScopedDropInProgram(params.get('program'))
  const scopedCopy = scopedProgram ? SCOPED_DROP_IN_COPY[scopedProgram] : null
  const isFitFlip = scopedProgram === FIT_AND_FLIP_BOOKING_PROGRAM
  const showScopedDates = scopedProgram === ADULT_BOOKING_PROGRAM || isFitFlip
  const signupSlotGroupId = Number(params.get('signupSlot'))
  const signupDate = params.get('signupDate')
  const bookingId = Number(params.get('booking'))
  const checkoutSessionId = params.get('checkout') === 'paid' ? params.get('session_id') : null
  const [paymentStatus, setPaymentStatus] = useState<'payment_pending' | 'confirmed'>('payment_pending')
  const [paymentBusy, setPaymentBusy] = useState(false)
  const [paymentError, setPaymentError] = useState<string | null>(null)
  const memberToken = getMemberSessionToken()
  const [sessions, setSessions] = useState<DropInSession[]>([])
  const [classes, setClasses] = useState<DropInClass[]>([])
  const [programOptions, setProgramOptions] = useState<PublicProgramOffered[]>([])
  const [selectedClassId, setSelectedClassId] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [catalogVersion, setCatalogVersion] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [ageInput, setAgeInput] = useState('')
  const participantAge = parsePublicClassAge(ageInput)
  const [programFilter, setProgramFilter] = useState<number | 'all'>('all')
  const [levelFilter, setLevelFilter] = useState<ClassSkillLevelFilter>('all')
  const [dropInDate, setDropInDate] = useState('')
  const classTrigger = useRef<HTMLButtonElement>(null)
  const classSheetHeading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (selectedClassId !== null && !signupDate) classSheetHeading.current?.focus({ preventScroll: true })
  }, [selectedClassId, signupDate])

  useEffect(() => {
    if (bookingId <= 0 || !checkoutSessionId || !memberToken) return
    let active = true
    void checkoutDropIn(bookingId, checkoutSessionId).then((checkout) => {
      if (active) {
        setPaymentStatus(checkout.status)
        if (checkout.status === 'confirmed') trackBookingConfirmation('drop_in_confirmed', '/drop-in', bookingId)
      }
    }).catch((error) => { if (active) setPaymentError(error.message) })
    return () => { active = false }
  }, [bookingId, checkoutSessionId, memberToken])

  const payForBooking = async (id: number) => {
    setPaymentBusy(true)
    setPaymentError(null)
    try {
      if (!checkoutSessionId) trackEvent('drop_in_checkout_start', '/drop-in')
      const checkout = await checkoutDropIn(id, checkoutSessionId ?? undefined)
      setPaymentStatus(checkout.status)
      if (checkout.url) window.location.assign(checkout.url)
      else if (checkout.status === 'confirmed') {
        trackBookingConfirmation('drop_in_confirmed', '/drop-in', id)
      }
      else setPaymentError('Payment is still being confirmed. Check again in a moment.')
    } catch (error) {
      setPaymentError(error instanceof Error ? error.message : 'Unable to open checkout.')
    } finally {
      setPaymentBusy(false)
    }
  }

  useEffect(() => {
    let active = true
    setLoading(true)
    setError(null)
    Promise.all([showScopedDates ? null : fetchClassesOffered(), fetchNonmemberDropIns()]).then(([catalog, data]) => {
      if (!active) return
      const dropInClassById = new Map((data.classes ?? []).map((row) => [row.classId, row]))
      const publicPrograms = catalog ? getPublicBookingPrograms(catalog.programs)
        .filter(program => !scopedProgram || program.displayName === scopedProgram) : []
      setProgramOptions(publicPrograms)
      setClasses(publicPrograms.flatMap((program) => program.classes
        .filter((classItem) => classItem.formId != null && !(classItem.excludeFromDropIns ?? program.excludeFromDropIns))
        .map((classItem): DropInClass => {
          const dropInClass = dropInClassById.get(classItem.id)
          return {
            ...(dropInClass ?? {
              formId: Number(classItem.formId), classId: classItem.id,
              className: classItem.displayName, classDescription: classItem.description,
              programId: program.id, sportName: program.primarySportName ?? null,
              skillLevel: classItem.skillLevel, ageMin: classItem.ageMin, ageMax: classItem.ageMax,
              monthlyCents: 0, baseCents: 0, discountPercent: 0, discountCents: 0, totalCents: 0,
            }),
            programName: program.displayName,
            programDescription: getPublicBookingDescription(
              program.displayName, dropInClass ? dropInClass.programDescription : program.description,
            ),
          }
        })))
      setSessions(data.sessions)
    }).catch((err) => {
      if (active) setError(err instanceof Error ? err.message : 'Unable to load classes')
    }).finally(() => {
      if (active) setLoading(false)
    })
    // Refresh public availability after checkout. Benefits are loaded for the selected athlete.
    return () => { active = false }
  }, [catalogVersion, scopedProgram, showScopedDates])

  const scopedSessions = useMemo(() => showScopedDates ? sessions
    .filter((session) => getScopedDropInProgram(session.programName) === scopedProgram && !session.excludedFromDropIns && !session.isFull)
    .sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime)) : [], [sessions, scopedProgram, showScopedDates])

  const fitCohorts = useMemo(() => {
    if (!isFitFlip) return []
    const matching = sessions.filter(session =>
      getScopedDropInProgram(session.programName) === FIT_AND_FLIP_BOOKING_PROGRAM && !session.excludedFromDropIns,
    )
    return [...new Map(matching.map(session => [session.classId, session])).values()]
      .sort((left, right) => (left.ageMin ?? Infinity) - (right.ageMin ?? Infinity) || left.className.localeCompare(right.className))
  }, [isFitFlip, sessions])
  const selectedCohort = fitCohorts.find(({ classId }) => String(classId) === params.get('cohort'))
  const displayedSessions = selectedCohort ? scopedSessions.filter(({ classId }) => classId === selectedCohort.classId) : scopedSessions

  const programSections = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    const filtered = classes.filter((row) =>
      (scopedProgram || programFilter === 'all' || row.programId === programFilter) &&
      (levelFilter === 'all' || row.skillLevel == null || row.skillLevel === levelFilter) &&
      classMatchesPublicAge(participantAge, row.ageMin, row.ageMax) &&
      (!dropInDate || sessions.some(
        (session) => session.classId === row.classId && session.date === dropInDate && !session.excludedFromDropIns,
      )) &&
      matchesPublicBookingSearch(query, row.programName, row.skillLevel, [
        row.sportName, row.programName, row.className, row.skillLevel, row.classDescription,
      ]),
    )
    const grouped = new Map<number, DropInClass[]>()
    for (const row of filtered) grouped.set(row.programId, [...(grouped.get(row.programId) ?? []), row])
    return [...grouped.values()]
  }, [classes, dropInDate, levelFilter, participantAge, programFilter, scopedProgram, searchQuery, sessions])

  const { onSelectedDate, upcoming } = useMemo(
    () => getDropInDateOptions(sessions, selectedClassId, dropInDate),
    [dropInDate, selectedClassId, sessions],
  )

  const selectedClass = classes.find((row) => row.classId === selectedClassId) ?? null
  const selectedProgram = scopedProgram ? undefined : programOptions.find((program) => program.id === programFilter)
  const hasFilters = searchQuery !== '' || ageInput !== '' || dropInDate !== '' || (!scopedProgram && programFilter !== 'all') || levelFilter !== 'all'
  const updateDropInDate = (value: string) => {
    setDropInDate(value)
    setSelectedClassId(null)
  }
  const closeClassSheet = () => {
    setSelectedClassId(null)
    classTrigger.current?.focus({ preventScroll: true })
  }
  const clearFilters = () => {
    updateDropInDate('')
    setSearchQuery('')
    setAgeInput('')
    setProgramFilter('all')
    setLevelFilter('all')
  }
  const selectSession = (session: DropInSession) => {
    trackEvent('drop_in_start', '/drop-in')
    setError(null)
    const signupParams = new URLSearchParams({ signupSlot: String(session.slotGroupId), signupDate: session.date })
    if (scopedProgram) signupParams.set('program', scopedProgram)
    if (selectedCohort?.classId === session.classId) signupParams.set('cohort', String(selectedCohort.classId))
    setParams(signupParams)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const closeSignup = (programName: string | null = null) => {
    const program = scopedProgram ?? (isAdultBookingProgram(programName) ? ADULT_BOOKING_PROGRAM : null)
    const next = new URLSearchParams()
    if (program) next.set('program', program)
    if (selectedCohort) next.set('cohort', String(selectedCohort.classId))
    setParams(next)
    setSelectedClassId(null)
    setError(null)
    setCatalogVersion(current => current + 1)
  }

  if (signupSlotGroupId > 0 && signupDate) {
    const signupSession = sessions.find((session) => session.slotGroupId === signupSlotGroupId && session.date === signupDate &&
      (!scopedProgram || getScopedDropInProgram(session.programName) === scopedProgram))
    return <div className="np-drop-in-page min-h-screen">
      <section className="np-drop-in-hero">
        <div className="np-drop-in-container">
          <p className="np-drop-in-eyebrow">Your next class starts here</p>
          <h1>Drop-in registration.</h1>
          <p className="np-drop-in-intro">Choose who’s attending and review their price, waivers, and available benefits.</p>
        </div>
      </section>
      <section className="np-drop-in-container np-drop-in-content">
        <div className="mx-auto max-w-3xl rounded-2xl border border-gray-200 bg-white p-6 shadow-sm md:p-8">
        {signupSession && <div className="mb-6 rounded-xl bg-gray-50 p-4">
            <p className="font-bold">{signupSession.className}</p>
            <p className="text-sm text-gray-600">{prettyDate(signupSession.date)} · {prettyTime(signupSession.startTime)}–{prettyTime(signupSession.endTime)}</p>
            <TrialDateLabel session={signupSession} />
          {dropInDate && signupSession.date !== dropInDate && <p className="np-drop-in-alternate-notice">You selected an alternate date: <strong>{prettyDate(signupSession.date)}</strong>, instead of {prettyDate(dropInDate)}.</p>}
          </div>}
          {loading ? <div role="status" className="flex items-center gap-3"><Loader2 className="h-6 w-6 animate-spin" />Loading your class…</div>
            : signupSession ? <Suspense fallback={<p role="status">Loading registration…</p>}>
              <DropInSignup key={`${signupSession.slotGroupId}:${signupSession.date}`} session={signupSession} onCancel={() => closeSignup(signupSession.programName)} />
            </Suspense> : <div role="alert" className="space-y-4">
              <p>{error || 'This drop-in is no longer available. Choose another class or date to continue.'}</p>
              <button type="button" onClick={() => closeSignup()} className="rounded-lg bg-vortex-red px-4 py-3 font-semibold text-white">Browse drop-in classes</button>
            </div>}
        </div>
      </section>
    </div>
  }

  return <div className="np-drop-in-page min-h-screen">
    <section className="np-drop-in-hero">
      <div className="np-drop-in-container">
        <p className="np-drop-in-eyebrow">Gymnastics &amp; athletic development · Bowie, MD</p>
        <h1>{scopedCopy?.heading ?? 'Drop-in gymnastics & fitness in Bowie'}</h1>
        {scopedCopy ? <p className="np-drop-in-intro">
          {scopedCopy.intro} For recurring enrollment, see{' '}
          <Link className="font-semibold underline underline-offset-4" to={scopedCopy.programHref}>{scopedCopy.programLink}</Link>.
          {scopedProgram === ADULT_BOOKING_PROGRAM && <>{' '}
            <Link className="font-semibold underline underline-offset-4" to="/adult-gymnastics#class-format">See what to expect at your first adult class</Link>.
          </>}
          {scopedProgram !== ADULT_BOOKING_PROGRAM && <>{' '}
            <Link className="font-semibold underline underline-offset-4" to="/drop-in">Browse all drop-in classes</Link>.
          </>}
        </p> : <>
          <p className="np-drop-in-intro">
            Reserve one scheduled, coach-led class. Compare weekly times and tuition for{' '}
            <Link className="font-semibold underline underline-offset-4" to={SCOPED_DROP_IN_COPY[DEVELOPMENTAL_GYMNASTICS_PROGRAM].programHref}>youth gymnastics</Link>,{' '}
            <Link className="font-semibold underline underline-offset-4" to={SCOPED_DROP_IN_COPY[FIT_AND_FLIP_BOOKING_PROGRAM].programHref}>Fit &amp; Flip youth fitness</Link>, or{' '}
            <Link className="font-semibold underline underline-offset-4" to={SCOPED_DROP_IN_COPY[ADULT_BOOKING_PROGRAM].programHref}>adult gymnastics</Link>.
            {' '}See <Link className="font-semibold underline underline-offset-4" to="/adult-gymnastics#class-format">what to expect in a first adult class</Link>.
          </p>
          <nav aria-label="Drop-in calendars by program" className="mt-4 flex flex-wrap gap-x-5 text-sm font-semibold underline underline-offset-4">
            <Link className="inline-flex min-h-11 items-center" to={DEVELOPMENTAL_GYMNASTICS_DROP_IN_HREF} data-analytics-cta="browse_youth_gymnastics_drop_ins" data-analytics-section="drop_in_programs">Youth gymnastics dates</Link>
            <Link className="inline-flex min-h-11 items-center" to={FIT_AND_FLIP_DROP_IN_HREF} data-analytics-cta="browse_fit_flip_drop_ins" data-analytics-section="drop_in_programs">Fit &amp; Flip dates</Link>
            <Link className="inline-flex min-h-11 items-center" to={ADULT_DROP_IN_HREF} data-analytics-cta="browse_typhoons_drop_ins" data-analytics-section="drop_in_programs">Typhoons drop-in dates</Link>
          </nav>
        </>}
        <p className="np-drop-in-hero-note">
          Look for <strong>Accepts free trials</strong> when you choose a time. Registration checks whether the selected athlete has an unused one-time trial.{' '}
          <Link className="font-semibold underline underline-offset-4" to={PARKING_AND_ACCESSIBILITY_PATH}>See parking and accessibility</Link>.
        </p>
        <p className="np-drop-in-hero-note">
          Missed a class?{' '}
          <Link className="font-semibold underline underline-offset-4" to={CONTACT_INQUIRY_PATH}>Ask Vortex about make-up options</Link>{' '}
          before booking your drop-in.
        </p>
      </div>
    </section>

    <section className="np-drop-in-container np-drop-in-content" data-prerender-dynamic="">
      {bookingId > 0 && (
        <div className="mb-8 rounded-xl border bg-white p-5" aria-live="polite">
          <h2 className="text-lg font-bold">{paymentStatus === 'confirmed' ? 'Drop-in confirmed' : 'Drop-in payment'}</h2>
          {paymentStatus === 'payment_pending' && <>
            <p className="mt-1 text-sm text-gray-600">Your drop-in is confirmed once payment is received.</p>
            {memberToken ? (
              <button type="button" disabled={paymentBusy} onClick={() => void payForBooking(bookingId)} className="mt-3 rounded-lg bg-vortex-red px-4 py-2 font-semibold text-white disabled:opacity-60">
                {paymentBusy ? 'Checking booking…' : checkoutSessionId ? 'Check payment status' : 'Pay by credit card'}
              </button>
            ) : <Link className="mt-3 inline-block font-semibold text-vortex-red underline" to={`?${new URLSearchParams({ ...Object.fromEntries(params), login: '1' })}`}>Sign in to pay</Link>}
            {paymentError && <p className="mt-2 text-sm text-red-700" role="alert">{paymentError}</p>}
          </>}
        </div>
      )}
      {loading ? <div className="flex min-h-64 items-center justify-center"><Loader2 className="h-9 w-9 animate-spin text-vortex-red" /></div> : scopedCopy && 'datesHeading' in scopedCopy ? (
        <section aria-labelledby="program-drop-in-dates" className="space-y-4">
          <h2 id="program-drop-in-dates" className="text-2xl font-bold text-gray-900">{scopedCopy.datesHeading}</h2>
          {fitCohorts.length > 1 && (
            <label className="flex w-full max-w-64 flex-col gap-1 text-sm font-semibold text-gray-700">
              Age group
              <select className="min-h-11 rounded-lg border border-gray-300 bg-white px-3"
                value={selectedCohort ? String(selectedCohort.classId) : ''}
                onChange={(event) => {
                  const next = new URLSearchParams(params)
                  if (event.target.value) next.set('cohort', event.target.value)
                  else next.delete('cohort')
                  setParams(next, { replace: true })
                }}>
                <option value="">All age groups</option>
                {fitCohorts.map(({ classId, ageMin, ageMax, className }) => (
                  <option key={classId} value={classId}>{ageMin != null && ageMax != null ? `Ages ${ageMin}–${ageMax}` : className}</option>
                ))}
              </select>
            </label>
          )}
          {error || displayedSessions.length === 0 ? <p className="rounded-xl border border-gray-200 bg-white p-5 text-gray-700">
            {error ? 'We couldn’t load the current drop-in dates.' : selectedCohort ? 'There are no Fit & Flip drop-in openings for this age group right now.' : scopedCopy.empty}{' '}
            <Link className="font-semibold text-vortex-red underline" to="/contact">{scopedCopy.contactLink}</Link>.
          </p> : <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {displayedSessions.map((session) => <li key={`${session.slotGroupId}:${session.date}:${session.startTime}`}>
              <DropInSessionOption session={session} showClassName onSelect={selectSession} />
            </li>)}
          </ul>}
        </section>
      ) : <div className={`grid items-start gap-6 ${selectedClassId ? 'lg:grid-cols-[minmax(0,1fr)_24rem]' : ''}`}>
        <div className="space-y-6">
          <div className="np-drop-in-filters rounded-xl border border-gray-200 bg-white p-4 md:p-5 space-y-4 shadow-sm">
            <div className="flex items-start justify-between gap-4"><div><h2 className="flex items-center gap-2 text-2xl font-bold text-gray-900"><LayoutGrid className="h-7 w-7 text-vortex-red" /> Browse classes</h2><p className="mt-1 text-sm text-gray-600">Select a class to see its upcoming single-day openings.</p></div>{hasFilters && <button type="button" onClick={clearFilters} className="inline-flex shrink-0 items-center gap-1.5 text-sm font-semibold text-gray-600 hover:text-vortex-red"><X className="h-4 w-4" /> Clear</button>}</div>
            <div className="relative"><Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" /><input type="search" aria-label="Search drop-in classes" value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="Search classes…" className="h-10 w-full rounded-lg border border-gray-300 bg-white pl-9 pr-3 text-sm" /></div>
            {(isAdultBookingSearch(searchQuery) || (participantAge != null && participantAge >= 18)) && (
              <p className="text-sm">
                <Link className="font-semibold text-vortex-red underline underline-offset-4" to={ADULT_DROP_IN_HREF}>
                  See Typhoons adult gymnastics drop-ins
                </Link>
              </p>
            )}
            <EnrollmentStartDateField
              id="drop-in-date"
              minDate={getEasternDateString()}
              label="Drop-in date"
              value={dropInDate}
              onChange={updateDropInDate}
              required={false}
              className="max-w-sm"
              helpText="Optional. Choose a date to see which classes meet that day."
            />
            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
              <ParticipantAgeField value={ageInput} onChange={(value) => {
                setAgeInput(value)
                setSelectedClassId(null)
              }} />
              {!scopedProgram && <label className="flex min-w-[10rem] flex-1 flex-col gap-1 sm:max-w-[14rem]"><span className="text-xs font-semibold text-gray-600">Program</span><select aria-label="Program" value={programFilter} onChange={(event) => setProgramFilter(event.target.value === 'all' ? 'all' : Number(event.target.value))} className="h-10 rounded-lg border border-gray-300 bg-white px-3 text-sm"><option value="all">All programs</option>{programOptions.map((program) => <option key={program.id} value={program.id}>{program.displayName}</option>)}</select></label>}
              <label className="flex min-w-[10rem] flex-1 flex-col gap-1 sm:max-w-[14rem]"><span className="text-xs font-semibold text-gray-600">Experience level</span><select aria-label="Experience level" value={levelFilter} onChange={(event) => setLevelFilter(event.target.value as ClassSkillLevelFilter)} className="h-10 rounded-lg border border-gray-300 bg-white px-3 text-sm">{CLASS_SKILL_LEVEL_FILTER_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
            </div>
          </div>

          {programSections.length === 0 && <div className="rounded-xl border border-gray-200 bg-white p-8 text-center text-sm text-gray-600">{error || (selectedProgram && selectedProgram.classes.every(classItem => classItem.excludeFromDropIns ?? selectedProgram.excludeFromDropIns)
            ? <>{selectedProgram.displayName} does not offer drop-in classes. <Link className="font-semibold text-vortex-red underline" to={`/enroll?programsId=${selectedProgram.id}`}>View enrollment options</Link></>
            : <>
              <p>No classes match your search or filters.</p>
              {dropInDate && (
                <button type="button" onClick={() => updateDropInDate('')} className="mt-2 min-h-11 font-semibold text-vortex-red underline">
                  Show classes on any date
                </button>
              )}
            </>)}</div>}
          {programSections.map((rows) => <div key={rows[0].programId} className="np-drop-in-program space-y-4 rounded-xl border border-vortex-red bg-white p-4 shadow-sm md:p-5">
            <div><h2 className="text-lg font-bold text-vortex-red">{rows[0].programName}</h2>{rows[0].programDescription && <p className="mt-1 text-sm text-gray-600">{rows[0].programDescription}</p>}</div>
            {rows.map((row) => <button type="button" key={row.classId} aria-expanded={selectedClassId === row.classId} onClick={(event) => {
              classTrigger.current = event.currentTarget
              setSelectedClassId(row.classId)
            }} className={`np-drop-in-class block w-full rounded-xl border p-4 text-left transition-colors ${selectedClassId === row.classId ? 'border-vortex-red bg-red-50 ring-1 ring-red-200' : 'border-gray-100 bg-gray-50 hover:border-gray-300'}`}>
              <h3 className="text-base font-bold text-gray-900">{row.className}</h3><div className="mt-0.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500"><span>Age: {formatPublicAgeRange(row.ageMin, row.ageMax)}</span><span>Level: {formatSkillLevel(row.skillLevel)}</span></div>{row.classDescription && <p className="mt-1 text-sm text-gray-600">{row.classDescription}</p>}<p className="mt-3 text-sm font-semibold text-vortex-red">View drop-in times →</p>
            </button>)}
          </div>)}
        </div>

        {/* Keep the open mobile calendar and backdrop above the cookie banner. */}
        {selectedClassId && <button type="button" aria-label="Close upcoming classes" onClick={closeClassSheet} className="fixed inset-0 z-[105] bg-black/45 lg:hidden" />}
        {selectedClassId && <aside aria-labelledby="drop-in-class-heading" onKeyDown={(event) => {
          if (event.key === 'Escape') closeClassSheet()
        }} className="np-drop-in-sessions fixed inset-x-0 bottom-0 z-[110] max-h-[85dvh] overflow-hidden rounded-t-2xl border border-gray-200 bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-2xl md:p-5 lg:sticky lg:inset-auto lg:top-[calc(var(--site-header-height,0px)+1rem)] lg:z-auto lg:max-h-none lg:rounded-xl lg:pb-5 lg:shadow-sm">
          <div className="mx-auto mb-3 h-1.5 w-12 rounded-full bg-gray-300 lg:hidden" />
          <div className="flex items-start justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wide text-vortex-red">Upcoming classes</p><h2 ref={classSheetHeading} tabIndex={-1} id="drop-in-class-heading" className="mt-1 text-xl font-bold text-gray-900">{selectedClass?.className}</h2><p className="mt-1 text-sm text-gray-600">Choose one day, date, and time.</p></div><button type="button" onClick={closeClassSheet} className="rounded-lg p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700" aria-label="Close upcoming classes"><X className="h-5 w-5" /></button></div>
          <div className="mt-5 max-h-[58dvh] overflow-y-auto overscroll-contain pr-1 lg:max-h-[65vh]">
            {dropInDate && <section aria-labelledby="drop-in-selected-date-heading" className="space-y-3">
              <div className="np-drop-in-date-heading">
                <h3 id="drop-in-selected-date-heading">Your selected date</h3>
                <p>{prettyDate(dropInDate)}</p>
              </div>
              {onSelectedDate.map((session) => <DropInSessionOption key={`${session.slotGroupId}:${session.date}:${session.startTime}`} session={session} onSelect={selectSession} />)}
              {onSelectedDate.length === 0 && <p className="rounded-xl bg-gray-50 p-4 text-sm text-gray-600">No times are available for this class on your selected date.</p>}
            </section>}
            {(!dropInDate || upcoming.length > 0) && (
              <section aria-labelledby="drop-in-upcoming-heading" className={dropInDate ? 'np-drop-in-alternatives space-y-3' : 'space-y-3'}>
                <div className="np-drop-in-date-heading">
                  <h3 id="drop-in-upcoming-heading">{dropInDate ? 'Other dates & times' : 'Upcoming dates & times'}</h3>
                  {dropInDate && <p>These options are on a different date from {prettyDate(dropInDate)}.</p>}
                </div>
                {upcoming.map((session) => <DropInSessionOption key={`${session.slotGroupId}:${session.date}:${session.startTime}`} session={session} alternative={Boolean(dropInDate)} onSelect={selectSession} />)}
                {upcoming.length === 0 && <p className="rounded-xl bg-gray-50 p-4 text-sm text-gray-600">This class has no drop-in openings right now.</p>}
              </section>
            )}
          </div>
        </aside>}
      </div>}
    </section>

    <section className="np-drop-in-faq border-t border-gray-200 bg-white py-14">
      <div className="np-drop-in-container">
        <p className="np-drop-in-eyebrow">Before you join us</p>
        <h2>Drop-in questions, answered.</h2>
        <p className="mt-3 max-w-2xl text-gray-600">
          Try one available class in Bowie without committing to monthly enrollment.
        </p>
        <div className="mt-8 space-y-4">
          {DROP_IN_FAQS.map((faq) => (
            <details key={faq.question} className="rounded-2xl border border-gray-200 bg-gray-50 p-6">
              <summary className="cursor-pointer text-lg font-bold text-gray-950">
                {faq.question}
              </summary>
              <p className="mt-4 leading-relaxed text-gray-700">{faq.answer}</p>
            </details>
          ))}
        </div>
      </div>
    </section>

  </div>
}
