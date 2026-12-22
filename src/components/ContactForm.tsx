import InquirySmsConsent from './InquirySmsConsent'
import TextInput from './common/TextInput'
import { motion, AnimatePresence } from 'framer-motion'
import { X, Mail, Phone, MapPin, Send, Plus, Trash2 } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { getApiUrl } from '../utils/api'
import {
  adaptRegistrationPayloadForApi,
  getRegistrationApiCapabilities,
} from '../utils/registrationApi'
import { TEAM_EMAIL, TEAM_PHONE } from '../config/contact'
import { getInquiryAttributionPayload } from '../utils/businessAcquisition'
import { getActiveConsent } from '../utils/consent'
import { trackEvent } from '../utils/analyticsClient'
import { pushGtmEvent } from '../utils/googleAnalytics'
import { Link } from 'react-router-dom'
import { getSiteEnrollHref } from '../utils/enrollSite'
import { isCompletePhoneNumber, PHONE_FORMAT_ERROR } from '../utils/phoneUtils'
import {
  INQUIRY_INTERESTS,
  INQUIRY_CLASS_TYPES,
  SUBMITTER_ROLES,
  type InquiryCamper,
  type InquiryVariant,
  type SubmitterRole,
} from '../config/inquiryOptions'

interface ContactFormProps {
  isOpen?: boolean
  onClose?: () => void
  /** Modal heading (e.g. "Athlete Inquiry", "Gymnastics Inquiry"). */
  title?: string
  inquiryVariant?: InquiryVariant
  /** Pathname when the user opened the inquire modal. */
  inquirySource?: string
  initialMessage?: string
  /** Render inline (not as a modal) for embedding directly in a page. */
  embedded?: boolean
}

type AthleteRow = { firstName: string; lastName: string; dateOfBirth: string; gender: string }

const emptyAthlete = (): AthleteRow => ({ firstName: '', lastName: '', dateOfBirth: '', gender: '' })

const ContactForm = ({
  isOpen = false,
  onClose,
  title = 'Inquire',
  inquiryVariant = 'athletics',
  inquirySource,
  initialMessage = '',
  embedded = false,
}: ContactFormProps) => {
  const [formData, setFormData] = useState({
    firstName: '',
    lastName: '',
    email: '',
    phone: '',
  })
  // Keep edits separate when a visitor opens a different inquiry topic.
  const [messageDrafts, setMessageDrafts] = useState<Record<string, string>>({})
  const message = messageDrafts[initialMessage] ?? initialMessage
  const messageFieldId = useId()
  const [submitterRole, setSubmitterRole] = useState<SubmitterRole | ''>('')
  const [athletes, setAthletes] = useState<AthleteRow[]>([])
  const [selectedInterests, setSelectedInterests] = useState<string[]>([])
  const [selectedClassTypes, setSelectedClassTypes] = useState<string[]>([])
  const [newsletter, setNewsletter] = useState(false)
  const [supportsSmsConsent, setSupportsSmsConsent] = useState(false)
  useEffect(() => {
    let active = true
    void getRegistrationApiCapabilities().then(capabilities => {
      if (active) setSupportsSmsConsent(capabilities.inquirySmsConsent)
    })
    return () => { active = false }
  }, [])
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isSubmitted, setIsSubmitted] = useState(false)

  const leadParams = () => {
    const sourcePath = inquirySource || window.location.pathname
    return {
      form_name: 'general_inquiry',
      lead_type: 'program_inquiry',
      inquiry_variant: inquiryVariant,
      program_slug: sourcePath.split('/').filter(Boolean)[0] ?? 'home',
      source_domain: window.location.hostname,
    }
  }

  useEffect(() => {
    if (isOpen || embedded) {
      trackEvent('inquiry_form_start', inquirySource || window.location.pathname, {
        properties: { inquiry_variant: inquiryVariant },
      })
      trackEvent('form_start', inquirySource || window.location.pathname, {
        properties: leadParams(),
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, embedded, inquiryVariant, inquirySource])

  /** GA4-standard lead conversion; fires only after the backend confirms the inquiry. */
  const fireGenerateLead = (sourcePath: string) => {
    const params = leadParams()
    trackEvent('generate_lead', sourcePath, {
      properties: params,
    })
    if (getActiveConsent().analytics) {
      pushGtmEvent('vortex_generate_lead', params)
    }
  }

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    setIsSubmitting(true)
    trackEvent('inquiry_form_submit', inquirySource || window.location.pathname, {
      properties: { inquiry_variant: inquiryVariant },
    })

    if (!submitterRole) {
      alert('Please select whether you are the Athlete, Parent/Guardian, or Other.')
      setIsSubmitting(false)
      return
    }

    if (formData.firstName.trim().length < 2) {
      alert('First name must be at least 2 characters long.')
      setIsSubmitting(false)
      return
    }

    if (formData.lastName.trim().length < 2) {
      alert('Last name must be at least 2 characters long.')
      setIsSubmitting(false)
      return
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
    if (!formData.email.trim()) {
      alert('Email address is required.')
      setIsSubmitting(false)
      return
    }
    if (!emailRegex.test(formData.email.trim())) {
      alert('Please enter a valid email address.')
      setIsSubmitting(false)
      return
    }

    const phone = formData.phone
    const smsOptedIn = new FormData(e.currentTarget).get('inquirySmsConsent') === 'yes'
    if ((athletes.length > 0 || phone || smsOptedIn) && !isCompletePhoneNumber(phone)) {
      alert(PHONE_FORMAT_ERROR)
      setIsSubmitting(false)
      return
    }

    const completedAthletes: InquiryCamper[] = []
    for (let i = 0; i < athletes.length; i++) {
      const dob = athletes[i].dateOfBirth.trim()
      if (!dob || !athletes[i].gender) {
        alert(`Enter a date of birth and gender for athlete ${i + 1}.`)
        setIsSubmitting(false)
        return
      }
      completedAthletes.push({ firstName: athletes[i].firstName.trim() || undefined, lastName: athletes[i].lastName.trim() || undefined, dateOfBirth: dob, gender: athletes[i].gender })
    }

    try {
      const apiUrl = getApiUrl()

      const payload: Record<string, unknown> = {
        firstName: formData.firstName,
        lastName: formData.lastName,
        email: formData.email,
        submitterRole,
        newsletter,
      }

      if (phone) payload.phone = phone
      if (selectedInterests.length > 0) payload.interests = selectedInterests
      if (selectedClassTypes.length > 0) payload.classTypes = selectedClassTypes
      if (completedAthletes.length > 0) payload.campers = completedAthletes
      if (message) payload.message = message
      if (inquirySource) payload.inquirySource = inquirySource

      Object.assign(payload, getInquiryAttributionPayload())

      const capabilities = await getRegistrationApiCapabilities()
      const apiPayload = adaptRegistrationPayloadForApi({
        ...payload, ...(newsletter && capabilities.inquiryFollowUpConsent ? { followUpEmailConsent: true } : {}),
        ...(smsOptedIn && capabilities.inquirySmsConsent ? { inquirySmsConsent: true } : {}),
      }, capabilities.registrationInquiryOverhaul)

      const response = await fetch(`${apiUrl}/api/registrations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(apiPayload),
        signal: AbortSignal.timeout(10000),
      })

      const result = await response.json()

      if (result.success) {
        const sourcePath = inquirySource || window.location.pathname
        fireGenerateLead(sourcePath)
        if (newsletter) {
          void fetch(`${apiUrl}/api/newsletter`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: formData.email }),
            signal: AbortSignal.timeout(5000),
          }).then(async response => {
            if (response.ok && (await response.json()).success === true) {
              trackEvent('newsletter_signup', sourcePath, { properties: { form_name: 'contact' } })
            }
          }).catch(error => {
            console.error('Newsletter subscription error:', error)
          })
        }
        setIsSubmitted(true)
      } else {
        const errorMessage =
          result.errors && result.errors.length > 0
            ? `Please fix the following errors:\n${result.errors.map((err: string) => `• ${err}`).join('\n')}`
            : result.message || 'Please try again.'
        alert(`Registration failed: ${errorMessage}`)
      }
    } catch (error) {
      console.error('Registration error:', error)
      alert('Unable to confirm your submission. Please check your connection and try again.')
    } finally {
      setIsSubmitting(false)
    }
  }

  const resetForm = () => {
    setFormData({ firstName: '', lastName: '', email: '', phone: '' })
    setMessageDrafts({})
    setSubmitterRole('')
    setAthletes([])
    setSelectedInterests([])
    setSelectedClassTypes([])
    setNewsletter(true)
  }

  const handleDismiss = () => {
    if (isSubmitted) {
      resetForm()
      setIsSubmitted(false)
    }
    onClose?.()
  }

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target
    setFormData((prev) => ({
      ...prev,
      [name]: value,
    }))
  }

  const handleInterestToggle = (interest: string) => {
    setSelectedInterests((prev) =>
      prev.includes(interest) ? prev.filter((i) => i !== interest) : [...prev, interest],
    )
  }

  const handleClassTypeToggle = (classType: string) => {
    setSelectedClassTypes((prev) =>
      prev.includes(classType) ? prev.filter((t) => t !== classType) : [...prev, classType],
    )
  }

  const addAthlete = () => setAthletes((prev) => [...prev, emptyAthlete()])

  const updateAthlete = (index: number, dateOfBirth: string) => {
    setAthletes((prev) => prev.map((row, i) => (i === index ? { ...row, dateOfBirth } : row)))
  }

  const removeAthlete = (index: number) => {
    setAthletes((prev) => prev.filter((_, i) => i !== index))
  }

  const renderInterestCheckbox = (interest: string) => (
    <label
      key={interest}
      className="flex items-center space-x-3 p-3 border border-gray-200 rounded-lg hover:bg-gray-50 cursor-pointer transition-colors"
    >
      <input
        type="checkbox"
        checked={selectedInterests.includes(interest)}
        onChange={() => handleInterestToggle(interest)}
        className="w-5 h-5 accent-vortex-red cursor-pointer"
      />
      <span className="text-gray-700">{interest}</span>
    </label>
  )

  const card = (
    <motion.div
      className={`relative bg-white max-w-2xl w-full ${
        embedded
          ? 'rounded-2xl border border-gray-200 shadow-lg'
          : 'rounded-3xl max-h-[90vh] overflow-y-auto'
      }`}
      initial={embedded ? false : { scale: 0.9, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      exit={{ scale: 0.9, opacity: 0 }}
      transition={{ type: 'spring', duration: 0.5 }}
    >
      <div className="sticky top-0 bg-white border-b border-gray-200 px-8 py-6 rounded-t-3xl">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-3xl font-display font-bold text-black">{title}</h2>
            <p className="text-gray-600 mt-2">
              Let us know how we can support! Ask any questions, provide comments or feedback, tell us about your interests, and stay informed! We will reach back out to you shortly.
            </p>
          </div>
          {!embedded && (
            <button onClick={handleDismiss} className="p-2 hover:bg-gray-100 rounded-full transition-colors">
              <X className="w-6 h-6" />
            </button>
          )}
        </div>
      </div>

      <div className="p-8">
        {!isSubmitted ? (
          <form onSubmit={handleSubmit} className="space-y-6">
            <div className="flex flex-wrap items-center justify-center gap-3 rounded-lg border border-vortex-red/30 bg-vortex-red/10 px-4 py-2.5 text-center">
              <p className="text-sm text-gray-700 font-medium">If you are looking to Enroll, click here:</p>
              <Link
                to={getSiteEnrollHref()}
                className="inline-flex items-center justify-center bg-vortex-red text-white px-4 py-1.5 rounded-md font-semibold text-sm transition-colors hover:bg-red-700"
              >
                <motion.span
                  tabIndex={-1}
                  className="inline-block"
                  whileHover={{ scale: 1.03 }}
                  whileTap={{ scale: 0.97 }}
                >
                Enroll
                </motion.span>
              </Link>
            </div>

            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-3">
                Are you the Athlete, Parent/Guardian, or Other? *
              </label>
              <div className="space-y-2">
                {SUBMITTER_ROLES.map((role) => (
                  <label
                    key={role}
                    className="flex items-center space-x-3 p-3 border border-gray-200 rounded-lg hover:bg-gray-50 cursor-pointer transition-colors"
                  >
                    <input
                      type="radio"
                      name="submitterRole"
                      value={role}
                      checked={submitterRole === role}
                      onChange={() => setSubmitterRole(role)}
                      className="w-5 h-5 accent-vortex-red cursor-pointer"
                    />
                    <span className="text-gray-700">{role}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-2">First Name *</label>
                <input
                  type="text"
                  name="firstName"
                  value={formData.firstName}
                  onChange={handleChange}
                  required
                  minLength={2}
                  className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-vortex-red focus:border-transparent transition-colors"
                  placeholder="First Name"
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-2">Last Name *</label>
                <input
                  type="text"
                  name="lastName"
                  value={formData.lastName}
                  onChange={handleChange}
                  required
                  minLength={2}
                  className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-vortex-red focus:border-transparent transition-colors"
                  placeholder="Last Name"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-2">Email Address *</label>
                <input
                  type="email"
                  name="email"
                  value={formData.email}
                  onChange={handleChange}
                  required
                  className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-vortex-red focus:border-transparent transition-colors"
                  placeholder="Email Address"
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-2">Phone Number{athletes.length > 0 ? ' *' : ''}</label>
                <TextInput
                  type="tel"
                  name="phone"
                  required={athletes.length > 0}
                  value={formData.phone}
                  onChange={handleChange}
                  className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-vortex-red focus:border-transparent transition-colors"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-3">
                <label className="block text-sm font-semibold text-gray-700">Athlete Information</label>
                <button
                  type="button"
                  onClick={addAthlete}
                  className="inline-flex items-center gap-1.5 text-sm font-semibold text-vortex-red hover:text-red-700"
                >
                  <Plus className="w-4 h-4" />
                  Add athlete
                </button>
              </div>
              <p className="text-sm text-gray-500 mb-3">Adding an athlete requires a contact phone number, date of birth, and gender. Athlete names are optional.</p>
              {athletes.length === 0 ? (
                <p className="text-sm text-gray-400 italic">No athletes added yet.</p>
              ) : (
                <ul className="space-y-3">
                  {athletes.map((athlete, index) => (
                    <li
                      key={index}
                      className="flex flex-wrap items-center gap-3 p-3 border border-gray-200 rounded-lg bg-gray-50"
                    >
                      {(['firstName', 'lastName'] as const).map(key => <label key={key} className="text-sm text-gray-600">{key === 'firstName' ? 'First name (optional)' : 'Last name (optional)'}<input type="text" value={athlete[key]} aria-label={`Athlete ${index + 1} ${key === 'firstName' ? 'first name' : 'last name'}`} onChange={event => setAthletes(rows => rows.map((row, i) => i === index ? { ...row, [key]: event.target.value } : row))} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" /></label>)}
                      <label className="text-sm text-gray-600 shrink-0">DOB *</label>
                      <input
                        type="date"
                        required
                        value={athlete.dateOfBirth}
                        onChange={(e) => updateAthlete(index, e.target.value)}
                        className="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm"
                        aria-label={`Athlete ${index + 1} date of birth`}
                      />
                      <select required aria-label={`Athlete ${index + 1} gender`} value={athlete.gender} onChange={event => setAthletes(rows => rows.map((row,i) => i === index ? {...row,gender:event.target.value} : row))} className="min-w-0 rounded-lg border border-gray-300 p-2 text-sm"><option value="">Gender</option><option value="male">Male</option><option value="female">Female</option></select>
                      <button
                        type="button"
                        onClick={() => removeAthlete(index)}
                        className="p-2 text-gray-500 hover:text-vortex-red"
                        aria-label={`Remove athlete ${index + 1}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <fieldset>
              <legend className="block text-sm font-semibold text-gray-700 mb-3">Interests</legend>
              <div className="space-y-2">
                {INQUIRY_INTERESTS.map((interest) => renderInterestCheckbox(interest))}
              </div>
            </fieldset>

            <div>
              <label className="block text-sm font-semibold text-gray-700 mb-3">Class Type Interests</label>
              <div className="space-y-2">
                {INQUIRY_CLASS_TYPES.map((classType) => (
                  <label
                    key={classType}
                    className="flex items-center space-x-3 p-3 border border-gray-200 rounded-lg hover:bg-gray-50 cursor-pointer transition-colors"
                  >
                    <input
                      type="checkbox"
                      checked={selectedClassTypes.includes(classType)}
                      onChange={() => handleClassTypeToggle(classType)}
                      className="w-5 h-5 accent-vortex-red cursor-pointer"
                    />
                    <span className="text-gray-700">{classType}</span>
                  </label>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor={messageFieldId} className="block text-sm font-semibold text-gray-700 mb-2">
                Leave a comment or ask any questions
              </label>
              <textarea
                id={messageFieldId}
                name="message"
                value={message}
                onChange={event => {
                  const nextMessage = event.target.value
                  setMessageDrafts(drafts => ({ ...drafts, [initialMessage]: nextMessage }))
                }}
                rows={4}
                className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-vortex-red focus:border-transparent transition-colors resize-none"
                placeholder="Tell us about your athletic goals, experience level, or ask any questions you have..."
              />
            </div>

            <div className="flex items-center space-x-3">
              <input
                type="checkbox"
                id="newsletter"
                checked={newsletter}
                onChange={(e) => setNewsletter(e.target.checked)}
                className="w-5 h-5 accent-vortex-red cursor-pointer"
              />
              <label htmlFor="newsletter" className="text-sm text-gray-700 cursor-pointer">
                I would like to receive follow-up emails about Vortex classes, trials, and enrollment, along with Vortex Athletics news. I can unsubscribe at any time.
              </label>
            </div>

            {supportsSmsConsent && <InquirySmsConsent className="text-sm text-gray-700" />}
            <motion.button
              type="submit"
              disabled={isSubmitting}
              className="w-full btn-primary flex items-center justify-center space-x-2 disabled:opacity-50 disabled:cursor-not-allowed"
              whileHover={{ scale: isSubmitting ? 1 : 1.02 }}
              whileTap={{ scale: isSubmitting ? 1 : 0.98 }}
            >
              {isSubmitting ? (
                <>
                  <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  <span>Submitting...</span>
                </>
              ) : (
                <>
                  <Send className="w-5 h-5" />
                  <span>Submit</span>
                </>
              )}
            </motion.button>
          </form>
        ) : (
          <motion.div
            className="text-center py-12"
            initial={{ scale: 0.8, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ duration: 0.5 }}
          >
            <div className="w-20 h-20 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-6">
              <div className="w-10 h-10 bg-green-500 rounded-full flex items-center justify-center">
                <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                </svg>
              </div>
            </div>
            <h3 className="text-3xl font-display font-bold text-black mb-4">Thank You!</h3>
            <p className="text-lg text-gray-600 mb-8">
              We&apos;ve received your information and will contact you soon with updates about Vortex Athletics.
            </p>
            <motion.button
              type="button"
              onClick={handleDismiss}
              className="inline-flex items-center justify-center px-8 py-3 bg-vortex-red text-white rounded-lg font-semibold text-lg hover:bg-red-700 transition-colors"
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
            >
              Close
            </motion.button>
          </motion.div>
        )}
      </div>

      <div className="bg-gray-50 px-8 py-6 rounded-b-3xl">
        <div className="space-y-4 text-sm text-gray-600">
          <div className="flex items-center space-x-2">
            <MapPin className="w-4 h-4" />
            <span>4961 Tesla Dr Suite E, Bowie, MD 20715</span>
          </div>
          <div className="flex items-center space-x-8">
            <div className="flex items-center space-x-2">
              <Phone className="w-4 h-4" />
              <span>{TEAM_PHONE}</span>
            </div>
            <div className="flex items-center space-x-2">
              <Mail className="w-4 h-4" />
              <a href={`mailto:${TEAM_EMAIL}`} className="hover:text-vortex-red transition-colors">
                {TEAM_EMAIL}
              </a>
            </div>
          </div>
        </div>
      </div>
    </motion.div>
  )

  if (embedded) {
    return <div className="w-full flex justify-center">{card}</div>
  }

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
        >
          <motion.div
            className="absolute inset-0 bg-black/50 backdrop-blur-sm"
            onClick={isSubmitted ? undefined : handleDismiss}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          />
          {card}
        </motion.div>
      )}
    </AnimatePresence>
  )
}

export default ContactForm
