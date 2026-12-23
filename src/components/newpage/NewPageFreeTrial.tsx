import { trackEvent } from '../../utils/analyticsClient'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, ArrowRight, ArrowUpRight, CalendarDays, Check, ChevronDown, Clock3, LoaderCircle, RefreshCw, Users } from 'lucide-react'
import { CONTACT_INQUIRY_PATH, TEAM_EMAIL, TEAM_PHONE, TEAM_PHONE_E164 } from '../../config/contact'
import { januarySchedule } from '../../config/januarySchedule'
import { FIT_AND_FLIP_AGE_GROUPS } from '../../config/fitAndFlipCopy'
import { fetchFreeTrialAvailability, type FreeTrialAvailability, type FreeTrialProgram, type FreeTrialSession, type GymnasticsTrialAnswers } from '../../utils/freeTrialApi'
import NewPageTrialRegistration from './NewPageTrialRegistration'
import './NewPageFreeTrial.css'

type TrialStep = 'program' | 'age' | 'qualification' | 'classes' | 'review' | 'registration'

const PROGRAMS = [
  { id: 'gymnastics' as const, name: 'Gymnastics', description: 'Build a foundation in gymnastics, with purposeful skill development.', image: '/gymnastics-card.webp' },
  { id: 'fit-flip' as const, name: 'Fit & Flip', description: 'Develop strength, explosiveness, and body control for your sport.', image: '/fit-and-flip-card.webp' },
]

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const STEP_LABELS = ['Program', 'Age', 'Class', 'Register']

function formatTrialDate(date: string, weekday = false) {
  return new Intl.DateTimeFormat('en-US', {
    ...(weekday ? { weekday: 'long' as const } : {}),
    month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(`${date}T12:00:00Z`))
}

function formatTrialTime(time: string) {
  const [hours, minutes] = time.split(':').map(Number)
  return `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours >= 12 ? 'PM' : 'AM'}`
}

function weekdayFor(date: string) {
  return new Date(`${date}T12:00:00Z`).getUTCDay()
}

export default function NewPageFreeTrial({
  initialProgram,
  sourcePath = '/',
  onDone,
}: {
  initialProgram?: FreeTrialProgram
  sourcePath?: string
  onDone: () => void
}) {
  const [step, setStep] = useState<TrialStep>(initialProgram ? 'age' : 'program')
  const [program, setProgram] = useState<FreeTrialProgram | null>(initialProgram ?? null)
  const [ageInput, setAgeInput] = useState('')
  const [age, setAge] = useState<number | null>(null)
  const [availability, setAvailability] = useState<FreeTrialAvailability | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [classFilter, setClassFilter] = useState('all')
  const [dayFilter, setDayFilter] = useState<number | null>(null)
  const [visibleCount, setVisibleCount] = useState(8)
  const [selected, setSelected] = useState<FreeTrialSession | null>(null)
  const [loadedAt, setLoadedAt] = useState<Date | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [gymnasticsAnswers, setGymnasticsAnswers] = useState<GymnasticsTrialAnswers>({})
  const [pottyNotReady, setPottyNotReady] = useState(false)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const allDaysRef = useRef<HTMLButtonElement>(null)
  const previousStep = useRef(step)
  const programName = PROGRAMS.find(option => option.id === program)?.name ?? ''
  const activeStep = step === 'program' ? 0 : step === 'age' || step === 'qualification' ? 1 : step === 'registration' ? 3 : 2
  const gymnasticsRouting = availability?.gymnasticsRouting
  const isEvaluation = program === 'gymnastics' && gymnasticsAnswers.gymnasticsTrack === 'experienced' && gymnasticsAnswers.experience === 'experienced'

  useEffect(() => {
    if (previousStep.current !== step) {
      headingRef.current?.focus({ preventScroll: true })
      headingRef.current?.closest('dialog')?.scrollTo({ top: 0, behavior: 'instant' })
      previousStep.current = step
    }
  }, [step])

  useEffect(() => {
    if (step !== 'classes' || !program || age === null) return
    const controller = new AbortController()
    let active = true
    const timeout = window.setTimeout(() => controller.abort(), 15000)
    setLoading(true)
    setError('')
    void fetchFreeTrialAvailability(program, age, controller.signal, gymnasticsAnswers).then(data => {
      if (!active) return
      setAvailability(data)
      setLoadedAt(new Date())
      if (program === 'gymnastics' && !gymnasticsAnswers.gymnasticsTrack) {
        setStep('qualification')
        return
      } else {
        const outcome = data.sessions.some(session => !session.isFull) ? 'available' : 'empty'
        trackEvent('trial_availability', sourcePath, { properties: { program_slug: program, outcome } })
      }
    }).catch((failure: unknown) => {
      if (!active) return
      setAvailability(null)
      trackEvent('trial_availability', sourcePath, { properties: { program_slug: program, outcome: 'error' } })
      setError(controller.signal.aborted
        ? 'Class availability is taking longer than expected. Please try again.'
        : failure instanceof Error ? failure.message : 'We couldn’t load trial classes. Please try again.')
    }).finally(() => {
      window.clearTimeout(timeout)
      if (active) setLoading(false)
    })
    return () => { active = false; window.clearTimeout(timeout); controller.abort() }
  }, [step, program, age, refresh, gymnasticsAnswers, sourcePath])

  const sessions = useMemo(() => [...(availability?.sessions ?? [])].sort((a, b) =>
    a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime) || a.className.localeCompare(b.className),
  ), [availability])

  const offeredClasses = useMemo(() => [...new Map(sessions.map(session => [session.classId, session.className])).entries()], [sessions])
  const days = useMemo(() => [1, 2, 3, 4, 5, 6, 0].filter(day => sessions.some(session =>
    weekdayFor(session.date) === day && (classFilter === 'all' || String(session.classId) === classFilter),
  )), [sessions, classFilter])
  const filteredSessions = sessions.filter(session =>
    (classFilter === 'all' || String(session.classId) === classFilter)
    && (dayFilter === null || weekdayFor(session.date) === dayFilter),
  )
  const firstOpenTrialIndex = sessions.findIndex(session => !session.isFull)
  const hasOpenTrials = firstOpenTrialIndex >= 0
  const hasOpenFilteredTrials = filteredSessions.some(session => !session.isFull)

  function clearTrialFilters() {
    setClassFilter('all')
    setDayFilter(null)
    setVisibleCount(Math.max(8, firstOpenTrialIndex + 1))
    allDaysRef.current?.focus()
  }

  function chooseProgram(nextProgram: FreeTrialProgram) {
    trackEvent('program_interest', sourcePath, { properties: { program_slug: nextProgram, target: 'trial_program' } })
    setProgram(nextProgram)
    setAvailability(null)
    setSelected(null)
    setError('')
    setGymnasticsAnswers({})
    setPottyNotReady(false)
    setStep('age')
  }

  function submitAge(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const nextAge = Number(ageInput)
    if (!ageInput.trim() || !Number.isInteger(nextAge) || nextAge < 1 || nextAge > 17) {
      setError('Enter your child’s age in years, from 1 to 17.')
      return
    }
    setAge(nextAge)
    setAvailability(null)
    setSelected(null)
    setClassFilter('all')
    setDayFilter(null)
    setVisibleCount(8)
    setError('')
    setGymnasticsAnswers({})
    setPottyNotReady(false)
    setStep('classes')
  }

  function back() {
    setError('')
    if (step === 'age') setStep('program')
    if (step === 'qualification') setStep('age')
    if (step === 'classes') {
      if (program === 'gymnastics') setGymnasticsAnswers({})
      setStep(program === 'gymnastics' ? 'qualification' : 'age')
    }
    if (step === 'review' || step === 'registration') setStep('classes')
  }

  function chooseGymnasticsPath(answers: GymnasticsTrialAnswers) {
    setGymnasticsAnswers(answers)
    setPottyNotReady(false)
    setClassFilter('all')
    setDayFilter(null)
    setVisibleCount(8)
    setSelected(null)
    setStep('classes')
  }

  function chooseGymnasticsExperience(experienced: boolean) {
    if (experienced) chooseGymnasticsPath({ gymnasticsTrack: 'experienced', experience: 'experienced' })
    else if (gymnasticsRouting?.track === 'preschool') chooseGymnasticsPath({ gymnasticsTrack: 'preschool', experience: 'none' })
    else if (gymnasticsRouting?.track === 'school-age') chooseGymnasticsPath({ gymnasticsTrack: 'beginner', experience: 'none' })
    else setGymnasticsAnswers({ experience: 'none' })
  }

  const title = step === 'program' ? 'Find their first class.'
    : step === 'age' ? 'How old is your athlete?'
    : step === 'qualification' ? !gymnasticsAnswers.experience ? 'Have they tried gymnastics?' : gymnasticsRouting?.track === 'mommy-me' ? 'Is your child potty trained?' : 'Let’s find their starting point.'
    : step === 'classes' ? isEvaluation ? 'Choose your private evaluation.' : 'Pick a day to try it.'
    : step === 'review' ? isEvaluation ? 'Ready to book their evaluation?' : 'Ready to give it a try?'
    : confirmed ? isEvaluation ? 'Their evaluation is booked.' : 'Their first day is booked.' : isEvaluation ? 'Reserve their evaluation.' : 'Make it their first day.'

  return <div className="np-trial-flow">
    <div className="np-trial-topline"><p className="np-eyebrow">{isEvaluation ? 'FIND THEIR LEVEL. ON US.' : 'THEIR FIRST CLASS. ON US.'}</p><span className="np-trial-price-badge">{isEvaluation ? '$0 evaluation' : '$0 trial'}</span></div>
    <ol className="np-trial-steps" aria-label="Free trial signup progress">{STEP_LABELS.map((label, index) =>
      <li key={label} aria-current={index === activeStep ? 'step' : undefined} className={index <= activeStep ? 'is-active' : ''}><span>{index < activeStep ? <Check size={12} /> : index + 1}</span>{isEvaluation && index === 2 ? 'Evaluation' : label}</li>,
    )}</ol>
    {step !== 'program' && step !== 'registration' && <button className="np-trial-back" onClick={back}><ArrowLeft size={16} />{step === 'age' ? 'Change program' : step === 'qualification' ? 'Change age' : step === 'classes' ? 'Change your answers' : 'Choose another class'}</button>}
    <h2 ref={headingRef} tabIndex={-1} id="np-trial-title">{title}</h2>

    {step === 'program' && <>
      <p className="np-trial-intro">Choose the program your child would like to try. We’ll help you find the right class.</p>
      <div className="np-trial-programs">{PROGRAMS.map(option => <button key={option.id} onClick={() => chooseProgram(option.id)}>
        <img src={option.image} alt="" width="900" height="675" />
        <span className="np-trial-program-copy"><strong>{option.name}</strong><span>{option.description}</span><span className="np-trial-program-action">Choose {option.name}<ArrowUpRight size={18} /></span></span>
      </button>)}</div>
      <p className="np-trial-footnote">One free trial per athlete. A parent or legal guardian completes registration and waivers before the class is confirmed.</p>
    </>}

    {step === 'age' && <>
      <p className="np-trial-intro"><strong>{programName}</strong> · Find a class that fits their age.</p>
      <form className="np-trial-age-form" onSubmit={submitAge}>
        <label htmlFor="np-trial-age">Your child’s age</label>
        <div className="np-trial-age-input"><input id="np-trial-age" type="number" inputMode="numeric" min="1" max="17" step="1" required value={ageInput} onChange={event => { setAgeInput(event.target.value); setError('') }} aria-describedby="np-trial-age-help" autoComplete="off" placeholder="e.g. 10" /><span>years old</span></div>
        <p id="np-trial-age-help">Enter the age your child will be on the day they attend. {program === 'fit-flip' ? `We offer ${FIT_AND_FLIP_AGE_GROUPS}. ` : ''} We’ll confirm eligibility using their date of birth at registration.</p>
        {error && <p className="np-trial-error" role="alert">{error}</p>}
        <button className="np-button" type="submit">Find available classes <ArrowRight size={18} /></button>
      </form>
    </>}

    {(step === 'program' || step === 'age') && (
      <p className="np-trial-footnote">
        Age 18 or older?{' '}
        <Link
          className="font-semibold underline underline-offset-4"
          to="/adult-gymnastics#adult-availability"
          onClick={onDone}
          data-analytics-cta="read_adult_first_visit"
          data-analytics-section="trial"
        >
          See Typhoons adult gymnastics trials
        </Link>.
      </p>
    )}

    {step === 'qualification' && <>
      <p className="np-trial-intro"><strong>Gymnastics</strong> · Age {age}</p>
      {!gymnasticsAnswers.experience ? <>
        <p className="np-trial-review-help">Has your child trained in gymnastics before? We offer a private evaluation only to athletes who already have gymnastics experience.</p>
        <div className="np-trial-answer-options">
          <button onClick={() => chooseGymnasticsExperience(false)}><strong>New to gymnastics</strong><span>Find an age-appropriate free trial class.</span><ArrowRight size={19} /></button>
          <button onClick={() => chooseGymnasticsExperience(true)}><strong>Has gymnastics experience</strong><span>Book a free private 30-minute evaluation, 1:1 with a coach, to find the right class.</span><ArrowRight size={19} /></button>
        </div>
      </> : gymnasticsRouting?.track === 'mommy-me' ? <>
        <p className="np-trial-review-help">Mommy & Me athletes must be potty trained to join a trial class.</p>
        <div className="np-trial-answer-options">
          <button onClick={() => chooseGymnasticsPath({ gymnasticsTrack: 'mommy-me', pottyTrained: true, experience: 'none' })}><strong>Yes, potty trained</strong><span>See available Mommy & Me classes.</span><ArrowRight size={19} /></button>
          <button aria-pressed={pottyNotReady} onClick={() => setPottyNotReady(true)}><strong>Not yet</strong><span>Talk with our team about the next step.</span><ArrowRight size={19} /></button>
        </div>
        {pottyNotReady && <div className="np-trial-empty" role="status"><h3>A little more time to get ready.</h3><p>Potty training is required before booking Mommy & Me. We’d be happy to help you plan their first class when they’re ready.</p><a className="np-button" href={`tel:${TEAM_PHONE_E164}`}>Call {TEAM_PHONE} <ArrowUpRight size={17} /></a></div>}
      </> : <div className="np-trial-empty"><h3>Let’s choose the right class together.</h3><p>{gymnasticsRouting?.reason || 'Our team can help find the right gymnastics starting point for this age.'}</p><a className="np-button" href={`tel:${TEAM_PHONE_E164}`}>Call for placement <ArrowUpRight size={17} /></a><span>{TEAM_PHONE}</span></div>}
    </>}

    {step === 'classes' && <>
      <div className="np-trial-results-heading"><p className="np-trial-intro"><strong>{programName}</strong> · Age {age}{availability?.ageBand && <> · Ages {availability.ageBand.min}–{availability.ageBand.max} group</>}</p><button className="np-trial-refresh" aria-label="Refresh class availability" disabled={loading} onClick={() => setRefresh(value => value + 1)}><RefreshCw size={17} /></button></div>
      {isEvaluation && <div className="np-trial-placement-note"><p>We offer experienced gymnasts a free private 30-minute evaluation, 1:1 with a coach, to assess their skills and recommend the right class. Choose an available evaluation time below. Each time is reserved for one athlete.</p><a href={`tel:${TEAM_PHONE_E164}`}>Questions about placement? Call {TEAM_PHONE}<ArrowUpRight size={16} /></a></div>}
      {loading ? <div className="np-trial-loading" role="status"><LoaderCircle size={27} /><p>Finding their next opportunity…</p></div> : error ? <div className="np-trial-empty"><p className="np-trial-error" role="alert">{error}</p><button className="np-button" onClick={() => setRefresh(value => value + 1)}>Try again <RefreshCw size={16} /></button></div> : sessions.length === 0 ? (
        <div className="np-trial-empty">
          <CalendarDays size={30} />
          <h3>{isEvaluation ? 'No evaluation times available right now.' : 'No trial dates available right now.'}</h3>
          <p>
            {isEvaluation ? 'There are no published private evaluation openings for this age right now. Contact us to arrange a placement evaluation.' : program === 'fit-flip' && age !== null && (age < (januarySchedule ? 7 : 8) || age > 15)
              ? `We offer ${FIT_AND_FLIP_AGE_GROUPS}. Our team can help find an option for your athlete.`
              : `There aren’t any published ${programName} trial dates for this age in the current schedule. Contact us and we’ll help you find their starting point.`}
          </p>
          {availability && program === 'fit-flip' && age !== null && age >= 6 && age <= 17 && (age < (januarySchedule ? 7 : 8) || age > 15) && (
            <p>
              Gymnastics classes for ages 6–17 teach floor-tumbling skills. Beginners can look for Tornadoes; athletes with gymnastics experience can book a free private evaluation.{' '}
              <Link
                className="font-semibold underline underline-offset-4"
                to="/gymnastics#choose-a-class"
                onClick={onDone}
                data-analytics-cta="read_gymnastics_placement"
                data-analytics-section="trial"
              >
                Find a gymnastics starting class
              </Link>.
            </p>
          )}
          <a className="np-button" href={`mailto:${TEAM_EMAIL}?subject=${encodeURIComponent(`${programName} free trial for age ${age}`)}`}>
            {isEvaluation ? 'Ask about an evaluation' : 'Ask about a trial'} <ArrowUpRight size={17} />
          </a>
          <a className="np-trial-phone" href={`tel:${TEAM_PHONE_E164}`}>{TEAM_PHONE}</a>
        </div>
      ) : <>
        {offeredClasses.length > 1 && <label className="np-trial-class-filter">Class<select value={classFilter} onChange={event => { setClassFilter(event.target.value); setDayFilter(null); setVisibleCount(8) }}><option value="all">All age-appropriate classes</option>{offeredClasses.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>}
        <div className="np-trial-days" aria-label="Filter classes by day"><button ref={allDaysRef} aria-pressed={dayFilter === null} onClick={() => { setDayFilter(null); setVisibleCount(8) }}>All days</button>{days.map(day => <button key={day} aria-pressed={dayFilter === day} onClick={() => { setDayFilter(day); setVisibleCount(8) }}>{WEEKDAYS[day]}</button>)}</div>
        <p className="np-trial-availability-note">All times Eastern. Enrollment counts are current as of {loadedAt?.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' })} ET.</p>
        {!hasOpenFilteredTrials && (
          <div className="np-trial-empty">
            <p role="status">{hasOpenTrials
              ? isEvaluation ? 'No evaluation times are open with these filters. Other dates have openings.' : 'No trial spots are open with these filters. Other dates have openings.'
              : isEvaluation ? 'All published evaluation times are booked. Ask our team about the next opening, or refresh to check availability.' : 'All published trial dates are full. Ask our team about the next trial, or refresh to check for new openings.'}</p>
            {hasOpenTrials ? (
              <button type="button" className="np-button" onClick={clearTrialFilters}>{isEvaluation ? 'Show all evaluation times' : 'Show all trial dates'} <ArrowUpRight size={17} /></button>
            ) : (
              <Link className="np-button" to={CONTACT_INQUIRY_PATH} onClick={onDone}
                data-analytics-cta="ask_about_trial" data-analytics-section="trial">
                {isEvaluation ? 'Ask about another evaluation time' : 'Ask about another trial date'} <ArrowUpRight size={17} />
              </Link>
            )}
          </div>
        )}
        <div className="np-trial-sessions">{filteredSessions.slice(0, visibleCount).map(session => <button key={`${session.slotGroupId}:${session.date}:${session.startTime}`} className="np-trial-session" disabled={session.isFull} onClick={() => { trackEvent('trial_class_select', sourcePath, { properties: { program_slug: program } }); setSelected(session); setStep('review') }}>
          <span className="np-trial-session-date"><span>{WEEKDAYS[weekdayFor(session.date)]}</span><strong>{formatTrialDate(session.date)}</strong></span>
          <span className="np-trial-session-body"><strong>{session.className}</strong><span><Clock3 size={14} />{formatTrialTime(session.startTime)}–{formatTrialTime(session.endTime)}</span><span><Users size={14} />{isEvaluation ? 'Private · 1:1 with a coach' : `${session.enrolledCount} ${session.enrolledCount === 1 ? 'athlete' : 'athletes'} enrolled`}</span></span>
          <span className={`np-trial-session-places${session.isFull ? ' is-full' : ''}`}>{session.isFull ? isEvaluation ? 'Booked' : 'Class full' : `${session.spotsRemaining} ${session.spotsRemaining === 1 ? 'spot' : 'spots'} available`}{!session.isFull && <ArrowRight size={17} />}</span>
        </button>)}</div>
        {filteredSessions.length > visibleCount && <button className="np-trial-more" onClick={() => setVisibleCount(count => count + 8)}>Show more dates <ChevronDown size={17} /></button>}
        <p className="np-trial-footnote">Places are confirmed after registration and waivers are complete. Pending reservations may also use available places.</p>
      </>}
    </>}

    {step === 'review' && selected && <>
      <p className="np-trial-intro">{isEvaluation ? 'A private 30-minute evaluation with a coach to assess their skills and recommend the right class.' : 'Try the training. Meet the coaches. Find their next level.'}</p>
      <div className="np-trial-review-card"><p className="np-eyebrow">{isEvaluation ? 'YOUR PRIVATE EVALUATION' : 'YOUR FIRST CLASS'}</p><h3>{selected.className}</h3><p><CalendarDays size={18} />{formatTrialDate(selected.date, true)}</p><p><Clock3 size={18} />{formatTrialTime(selected.startTime)}–{formatTrialTime(selected.endTime)} Eastern</p><p><Users size={18} />{isEvaluation ? '1 athlete · 1:1 with a coach' : `${selected.enrolledCount} ${selected.enrolledCount === 1 ? 'athlete currently enrolled' : 'athletes currently enrolled'}`}</p><div className="np-trial-review-total"><span>{isEvaluation ? 'Free private evaluation' : 'One-time free trial'}<strong>No payment or card required.</strong></span><strong>$0</strong></div></div>
      <p className="np-trial-review-help">Would you like to sign up? Next, a parent or legal guardian will create or sign in to a family account, add the athlete’s details, and complete the required waivers.</p>
      <button className="np-button np-trial-continue" onClick={() => { trackEvent('trial_registration_start', sourcePath, { properties: { program_slug: program } }); setStep('registration') }}>{isEvaluation ? 'Book our free evaluation' : 'Yes, use our free trial'} <ArrowRight size={18} /></button>
      <p className="np-trial-footnote">Available once per athlete. We’ll check eligibility and availability before confirming. This does not enroll your child in a paid recurring program.</p>
    </>}

    {step === 'registration' && selected && program && age !== null && <NewPageTrialRegistration selection={{ program, age, slotGroupId: selected.slotGroupId, classDate: selected.date, className: selected.className, startTime: selected.startTime, endTime: selected.endTime, ...(program === 'gymnastics' ? gymnasticsAnswers : {}) }} sourcePath={sourcePath} onBack={() => setStep('classes')} onComplete={() => setConfirmed(true)} />}
    {confirmed && <button className="np-button np-trial-continue" onClick={onDone}>Back to exploring <ArrowRight size={18} /></button>}
  </div>
}
