import FamilyEnrollmentCheckout from './FamilyEnrollmentCheckout'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, CheckCircle, LayoutGrid, Loader2, Search, ShoppingCart } from 'lucide-react'
import type { PublicProgramOffered } from '../../utils/publicClassesApi'
import {
  CLASS_SKILL_LEVEL_FILTER_OPTIONS,
  formatSkillLevel,
  type ClassSkillLevelFilter,
} from '../../utils/classDisplayUtils'
import {
  enabledBasePricingOptions,
  formatProgramPricingOptionLabel,
  type ProgramPricingOptionKey,
} from '../../utils/programPricingOptions'
import {
  maxEnabledWeeklySlots,
  onlyFlatOneXWeeklyTier,
  programUsesWeeklyTierPricing,
  weeklyTierExceedsMaxMessage,
  weeklyTierForSlotCount,
  weeklyTierTotalDollars,
} from '../../utils/weeklyTierPricing'
import type { MultiClassPassPackage } from '../../utils/multiClassPassPackages'
import {
  fetchSignupOrderPreview,
  loginSchedulingAuthFromMemberSession,
  submitSchedulingSignupBatch,
  createEnrollmentCheckoutSession,
  enrollmentDueNowCents,
  enrollmentNeedsPayment,
  storePendingEnrollmentId,
  fetchAnnualMembershipOffer,
  createAnnualMembershipCheckoutSession,
  previewAnnualMembershipCheckout,
  type AnnualMembershipOffer,
  type AnnualMembershipPreview,
  type SignupOrderPreview,
} from '../../utils/schedulingApi'
import { flushEvents, trackEvent } from '../../utils/analyticsClient'
import { getGaClientId, getGaSessionId } from '../../utils/googleAnalytics'
import {
  slotOptionKey,
  type SignupClassCatalog,
} from '../signup/signupEnrollmentUtils'
import ScheduleOptionCheckboxGrid from '../signup/ScheduleOptionCheckboxGrid'
import { groupScheduleOptions } from '../signup/scheduleOptionGrouping'
import OrderPricingSummary from '../pricing/OrderPricingSummary'
import type { MemberEnrollmentRow } from './MemberEnrollmentsPanel'
import EnrollmentStartDateField from '../enroll/EnrollmentStartDateField'
import { dateInputValue, formatDateShort } from '../../utils/dateUtils'
import {
  loadMemberEnrollmentDraft,
  memberEnrollmentDraftKey,
  saveMemberEnrollmentDraft,
  type MemberEnrollmentCartItem as CartItem,
  type MemberEnrollmentDraft,
} from '../../utils/memberEnrollmentDrafts'

export interface EnrollableMember {
  id: number
  label: string
}

interface Props {
  apiUrl: string
  memberToken: string
  stripeEnabled?: boolean
  programs: PublicProgramOffered[]
  members: EnrollableMember[]
  defaultMemberId: number
  invitedEnrollment?: {
    memberId: number
    programsId: number
    classEventId: number
    enrollmentStartDate: string | null
  }
  enrollments: MemberEnrollmentRow[]
  onEnrolled: () => void
}

type CatalogState = SignupClassCatalog | 'loading' | 'error'

const UNSPECIFIED_SPORT = '__unspecified_sport__'
const MEMBERSHIP_SPORT = 'Membership'
const ANNUAL_MEMBERSHIP_PROGRAM_FILTER = '__annual_membership__'

function formatMoney(amount: number) {
  return `$${amount.toFixed(2)}`
}

function formatMembershipDate(value: string | null | undefined) {
  if (!value) return null
  const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (match) {
    return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).toLocaleDateString()
  }
  return new Date(value).toLocaleDateString()
}

function classMatchesLevelFilter(skillLevel: string | null, levelFilter: ClassSkillLevelFilter): boolean {
  if (levelFilter === 'all') return true
  return skillLevel == null || skillLevel === levelFilter
}

export default function MemberClassesOfferedEnroll(props: Props) {
  const [selectedMemberId, setSelectedMemberId] = useState(() => props.invitedEnrollment?.memberId
    || props.members.find((member) =>
      loadMemberEnrollmentDraft(memberEnrollmentDraftKey(props.defaultMemberId, member.id)).cart.length > 0,
    )?.id
    || Number(props.defaultMemberId))
  const [familyCheckout, setFamilyCheckout] = useState(() => ['checkout', 'cancelled'].includes(new URLSearchParams(window.location.search).get('enrollment') || ''))
  const [familyDone, setFamilyDone] = useState(false)
  const [drafts, setDrafts] = useState<Record<number, MemberEnrollmentDraft>>({})
  const rememberDraft = useCallback((memberId: number, draft: MemberEnrollmentDraft) => {
    setDrafts((current) => ({ ...current, [memberId]: draft }))
  }, [])
  const memberId = props.members.some((member) => Number(member.id) === selectedMemberId)
    ? selectedMemberId
    : Number(props.defaultMemberId)
  const pendingMembers = props.members.filter((member) => (
    drafts[member.id] ?? loadMemberEnrollmentDraft(memberEnrollmentDraftKey(props.defaultMemberId, member.id))
  ).cart.length > 0)

  const familyOrders = useMemo(() => props.members.map(member => ({ member,
    draft: drafts[member.id] ?? loadMemberEnrollmentDraft(memberEnrollmentDraftKey(props.defaultMemberId, member.id)),
  })).map(order => ({ ...order, draft: { ...order.draft, cart: order.draft.cart.filter(item => !props.enrollments.some(row =>
    row.status === 'confirmed' && Number(row.member_id) === order.member.id && Number(row.form_id) === item.formId
      && Number(row.slot_group_id) === item.slotGroupId && Number(row.time_slot_id) === item.timeSlotId)) } }))
    .filter(order => order.draft.cart.length), [props.members, props.defaultMemberId, props.enrollments, drafts])
  if (familyDone) return <div role="status" className="py-8 text-center">Your family’s enrollment is confirmed.</div>
  if (familyCheckout && familyOrders.length) return <FamilyEnrollmentCheckout
    accountMemberId={props.defaultMemberId} memberToken={props.memberToken} stripeEnabled={props.stripeEnabled ?? false} programs={props.programs} orders={familyOrders}
    onEdit={id => { setSelectedMemberId(id); setFamilyCheckout(false) }}
    onComplete={() => {
      for (const order of familyOrders) saveMemberEnrollmentDraft(memberEnrollmentDraftKey(props.defaultMemberId, order.member.id), { ...order.draft, cart: [] })
      setDrafts({}); setFamilyDone(true); props.onEnrolled()
    }} />
  return (
    <AthleteEnrollment
      key={`${props.defaultMemberId}:${memberId}`}
      {...props}
      selectedMemberId={memberId}
      initialDraft={drafts[memberId]}
      onSelectMember={setSelectedMemberId}
      onDraftChange={rememberDraft}
      pendingMembers={pendingMembers}
      onFamilyCheckout={() => setFamilyCheckout(true)}
    />
  )
}

interface AthleteEnrollmentProps extends Props {
  onFamilyCheckout: () => void
  selectedMemberId: number
  initialDraft?: MemberEnrollmentDraft
  onSelectMember: (memberId: number) => void
  onDraftChange: (memberId: number, draft: MemberEnrollmentDraft) => void
  pendingMembers: EnrollableMember[]
}

function AthleteEnrollment({
  apiUrl,
  memberToken,
  stripeEnabled = false,
  programs,
  members,
  defaultMemberId,
  enrollments,
  onEnrolled,
  selectedMemberId,
  initialDraft,
  invitedEnrollment,
  onSelectMember,
  onDraftChange,
  pendingMembers,
  onFamilyCheckout,
}: AthleteEnrollmentProps) {
  // Remounting this panel on athlete changes isolates all state and in-flight
  // requests. Drafts remain owned by their athlete, including across checkout.
  const draftKey = memberEnrollmentDraftKey(defaultMemberId, selectedMemberId)
  const [savedDraft] = useState(() => initialDraft ?? loadMemberEnrollmentDraft(draftKey))
  const [catalogs, setCatalogs] = useState<Record<number, CatalogState>>({})
  const [cart, setCart] = useState<CartItem[]>(savedDraft.cart)
  const [view, setView] = useState<'browse' | 'checkout' | 'done'>('browse')

  const [preview, setPreview] = useState<SignupOrderPreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [previewAttempt, setPreviewAttempt] = useState(0)

  const [promoInput, setPromoInput] = useState('')
  const [promoCodes, setPromoCodes] = useState<string[]>(savedDraft.promoCodes)

  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [doneCount, setDoneCount] = useState(0)

  const [selectedPricingByProgram, setSelectedPricingByProgram] = useState<
    Record<number, ProgramPricingOptionKey>
  >(savedDraft.selectedPricingByProgram)
  const [membershipOffer, setMembershipOffer] = useState<AnnualMembershipOffer | null>(null)
  const [membershipLoading, setMembershipLoading] = useState(false)
  const [membershipCheckoutLoading, setMembershipCheckoutLoading] = useState(false)
  const [membershipError, setMembershipError] = useState<string | null>(null)
  const [membershipPromoCode, setMembershipPromoCode] = useState('')
  const [membershipPreview, setMembershipPreview] = useState<AnnualMembershipPreview | null>(null)
  const [membershipPromoLoading, setMembershipPromoLoading] = useState(false)
  const [searchQuery, setSearchQuery] = useState(() => programs
    .find((program) => program.id === invitedEnrollment?.programsId)?.classes
    .find((classItem) => classItem.id === invitedEnrollment?.classEventId)?.displayName ?? '')
  const [sportFilter, setSportFilter] = useState<string>('all')
  const [programFilter, setProgramFilter] = useState<number | typeof ANNUAL_MEMBERSHIP_PROGRAM_FILTER | 'all'>(
    programs.find((program) => program.id === invitedEnrollment?.programsId)?.id ?? 'all',
  )
  const [levelFilter, setLevelFilter] = useState<ClassSkillLevelFilter>('all')
  const [enrollmentStartDate, setEnrollmentStartDate] = useState(() => savedDraft.enrollmentStartDate || (
    !invitedEnrollment?.memberId || selectedMemberId === invitedEnrollment.memberId
      ? dateInputValue(invitedEnrollment?.enrollmentStartDate)
      : ''
  ))
  const [startDateError, setStartDateError] = useState<string | null>(null)
  const startDateInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const draft = { cart, enrollmentStartDate, selectedPricingByProgram, promoCodes }
    saveMemberEnrollmentDraft(draftKey, draft)
    onDraftChange(selectedMemberId, draft)
  }, [cart, enrollmentStartDate, selectedPricingByProgram, promoCodes, draftKey, selectedMemberId, onDraftChange])

  const classesWithForm = useMemo(() => {
    const out: Array<{
      classEventId: number
      formId: number
      programsId: number
      label: string
      description: string | null
      skillLevel: string | null
      programName: string
    }> = []
    for (const program of programs) {
      for (const cls of program.classes) {
        if (cls.formId != null) {
          out.push({
            classEventId: cls.id,
            formId: cls.formId,
            programsId: program.id,
            label: cls.displayName,
            description: cls.description,
            skillLevel: cls.skillLevel,
            programName: program.displayName,
          })
        }
      }
    }
    return out
  }, [programs])

  const sportOptions = useMemo(() => {
    const names = new Set<string>([MEMBERSHIP_SPORT])
    let hasUnspecified = false
    for (const program of programs) {
      if (program.primarySportName) names.add(program.primarySportName)
      else hasUnspecified = true
    }
    return {
      named: [...names].sort((a, b) => {
        if (a === MEMBERSHIP_SPORT) return -1
        if (b === MEMBERSHIP_SPORT) return 1
        return a.localeCompare(b)
      }),
      hasUnspecified,
    }
  }, [programs])

  const showMembershipCard = useMemo(() => {
    if (membershipOffer && !membershipOffer.available && !membershipOffer.active) return false
    if (sportFilter !== 'all' && sportFilter !== MEMBERSHIP_SPORT) return false
    if (programFilter !== 'all' && programFilter !== ANNUAL_MEMBERSHIP_PROGRAM_FILTER) return false
    if (levelFilter !== 'all') return false
    const q = searchQuery.trim().toLowerCase()
    if (!q) return true
    const haystack = `${MEMBERSHIP_SPORT} annual membership ${membershipOffer?.fee?.name ?? ''} ${
      membershipOffer?.programName ?? ''
    }`.toLowerCase()
    return haystack.includes(q) || q.includes('member') || q.includes('annual')
  }, [membershipOffer, sportFilter, programFilter, levelFilter, searchQuery])

  const filteredProgramSections = useMemo(() => {
    if (sportFilter === MEMBERSHIP_SPORT || programFilter === ANNUAL_MEMBERSHIP_PROGRAM_FILTER) {
      return []
    }
    const q = searchQuery.trim().toLowerCase()
    const sections: Array<{
      program: PublicProgramOffered
      programClasses: typeof classesWithForm
    }> = []

    for (const program of programs) {
      if (programFilter !== 'all' && program.id !== programFilter) continue

      const sportKey = program.primarySportName ?? UNSPECIFIED_SPORT
      if (sportFilter !== 'all') {
        if (sportFilter === UNSPECIFIED_SPORT && program.primarySportName) continue
        if (sportFilter !== UNSPECIFIED_SPORT && sportKey !== sportFilter) continue
      }

      const programClasses = classesWithForm
        .filter((c) => c.programsId === program.id)
        .filter((c) => classMatchesLevelFilter(c.skillLevel, levelFilter))
        .filter((c) => {
          if (!q) return true
          const haystack = [
            c.label,
            c.description ?? '',
            c.programName,
            c.skillLevel ?? '',
            program.primarySportName ?? '',
          ]
            .join(' ')
            .toLowerCase()
          return haystack.includes(q)
        })


      if (programClasses.length === 0) continue
      sections.push({ program, programClasses })
    }

    return sections
  }, [programs, classesWithForm, searchQuery, sportFilter, programFilter, levelFilter])

  useEffect(() => {
    let cancelled = false
    setMembershipLoading(true)
    setMembershipError(null)
    setMembershipPromoCode('')
    setMembershipPreview(null)
    void fetchAnnualMembershipOffer(memberToken, selectedMemberId)
      .then((offer) => {
        if (!cancelled) setMembershipOffer(offer)
      })
      .catch((err) => {
        if (!cancelled) {
          setMembershipOffer(null)
          setMembershipError(err?.message || 'Failed to load membership offer.')
        }
      })
      .finally(() => {
        if (!cancelled) setMembershipLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [memberToken, selectedMemberId])

  useEffect(() => {
    if (!membershipOffer || membershipOffer.active || !membershipOffer.available) {
      setMembershipPreview(null)
      setMembershipPromoLoading(false)
      return
    }
    let cancelled = false
    setMembershipPromoLoading(true)
    const timer = window.setTimeout(() => {
      void previewAnnualMembershipCheckout(memberToken, {
        memberId: selectedMemberId,
        promoCode: membershipPromoCode.trim() || undefined,
      })
        .then((result) => {
          if (!cancelled) setMembershipPreview(result)
        })
        .catch((err) => {
          if (!cancelled) {
            setMembershipPreview(null)
            setMembershipError(err instanceof Error ? err.message : 'Failed to validate membership discount code.')
          }
        })
        .finally(() => {
          if (!cancelled) setMembershipPromoLoading(false)
        })
    }, 250)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [memberToken, membershipOffer, membershipPromoCode, selectedMemberId])

  const membershipPreviewLine = membershipPreview?.athletes.find(
    (athlete) => athlete.memberId === selectedMemberId,
  )

  const purchaseAnnualMembership = async () => {
    if (!stripeEnabled || membershipOffer?.active) return
    setMembershipCheckoutLoading(true)
    setMembershipError(null)
    try {
      const session = await createAnnualMembershipCheckoutSession(memberToken, {
        memberId: selectedMemberId,
        promoCode: membershipPromoCode.trim() || undefined,
      })
      if (session.free) {
        setMembershipOffer((current) => current ? { ...current, active: true } : current)
        setMembershipPreview(null)
        return
      }
      if (!session?.url) throw new Error('Checkout did not return a payment link.')
      window.location.href = session.url
    } catch (err) {
      setMembershipError(err instanceof Error ? err.message : 'Failed to start membership checkout.')
      setMembershipCheckoutLoading(false)
    }
  }

  const loadCatalog = useCallback(
    async (classEventId: number) => {
      setCatalogs((prev) => {
        if (prev[classEventId]) return prev
        return { ...prev, [classEventId]: 'loading' }
      })
      try {
        const res = await fetch(`${apiUrl}/api/signup/catalog/classes/${classEventId}/offerings`)
        const data = await res.json()
        if (!res.ok || !data.success) throw new Error(data.message || 'Failed to load')
        const pack: SignupClassCatalog = data.data ?? { formId: null, offerings: [], scheduleOptions: [] }
        setCatalogs((prev) => ({
          ...prev,
          [classEventId]: {
            formId: pack.formId ?? null,
            offerings: pack.offerings ?? [],
            scheduleOptions: pack.scheduleOptions ?? [],
            priceLabel: pack.priceLabel ?? null,
            classActiveDates: pack.classActiveDates ?? null,
          },
        }))
      } catch {
        setCatalogs((prev) => ({ ...prev, [classEventId]: 'error' }))
      }
    },
    [apiUrl],
  )

  useEffect(() => {
    for (const cls of classesWithForm) {
      if (!catalogs[cls.classEventId]) void loadCatalog(cls.classEventId)
    }
  }, [classesWithForm, catalogs, loadCatalog])

  const memberEnrollmentRows = useMemo(
    () =>
      enrollments.filter(
        (row) =>
          Number(row.member_id) === Number(selectedMemberId) &&
          row.source === 'scheduling' &&
          ['confirmed', 'active', 'requested', 'waitlisted', 'paused'].includes(row.status) &&
          row.form_id != null,
      ),
    [enrollments, selectedMemberId],
  )

  const existingSlotsByProgram = useMemo(() => {
    const formToProgram = new Map(classesWithForm.map((c) => [c.formId, c.programsId]))
    const counts = new Map<number, number>()
    for (const row of memberEnrollmentRows) {
      const programsId = row.form_id != null ? formToProgram.get(row.form_id) : undefined
      if (programsId != null) {
        counts.set(programsId, (counts.get(programsId) ?? 0) + 1)
      }
    }
    return counts
  }, [memberEnrollmentRows, classesWithForm])

  const countProgramSlotsInCart = (programsId: number) =>
    cart.filter((c) => c.lineType === 'slot' && c.programsId === programsId).length

  const programSlotLimitMessage = (program: PublicProgramOffered): string | null => {
    if (!programUsesWeeklyTierPricing(program)) return null
    const max = maxEnabledWeeklySlots(program.pricingCostOptions ?? [])
    const total = (existingSlotsByProgram.get(program.id) ?? 0) + countProgramSlotsInCart(program.id)
    if (total >= max) return weeklyTierExceedsMaxMessage(max)
    return null
  }

  // Only the specific day/time already enrolled should be locked — not every
  // slot under the same offering/class (siblings of an enrolled Monday slot
  // must stay selectable).
  const disabledSlotKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const row of memberEnrollmentRows) {
      if (row.slot_group_id == null || row.time_slot_id == null) continue
      keys.add(slotOptionKey(Number(row.slot_group_id), Number(row.time_slot_id)))
    }
    return [...keys]
  }, [memberEnrollmentRows])

  useEffect(() => {
    if (disabledSlotKeys.length === 0) return
    setCart((prev) =>
      prev.filter((item) => {
        if (item.lineType === 'multi_class_pass') return true
        if (item.slotGroupId == null || item.timeSlotId == null) return true
        const key = slotOptionKey(item.slotGroupId, item.timeSlotId)
        return !disabledSlotKeys.includes(key)
      }),
    )
  }, [selectedMemberId, disabledSlotKeys])

  const toggleSlot = (
    classEventId: number,
    formId: number,
    classLabel: string,
    key: string,
    checked: boolean,
  ) => {
    const cartKey = `${classEventId}:${key}`
    if (!checked) {
      setCart((prev) => prev.filter((c) => c.cartKey !== cartKey))
      return
    }
    if (disabledSlotKeys.includes(key)) return
    const catalog = catalogs[classEventId]
    if (!catalog || catalog === 'loading' || catalog === 'error') return
    const opt = catalog.scheduleOptions.find(
      (o) => slotOptionKey(o.slotGroupId, o.timeSlotId) === key,
    )
    if (!opt) return
    const programsId = classesWithForm.find((c) => c.classEventId === classEventId)?.programsId
    const program = programsId != null ? programs.find((p) => p.id === programsId) : undefined
    if (program && programUsesWeeklyTierPricing(program)) {
      const max = maxEnabledWeeklySlots(program.pricingCostOptions ?? [])
      const existing = existingSlotsByProgram.get(program.id) ?? 0
      const inCart = countProgramSlotsInCart(program.id)
      if (existing + inCart >= max) {
        return
      }
    }
    setCart((prev) => [
      ...prev,
      {
        cartKey,
        lineType: 'slot',
        classEventId,
        formId,
        slotGroupId: opt.slotGroupId,
        timeSlotId: opt.timeSlotId,
        classLabel,
        scheduleLabel: opt.scheduleLabel,
        priceLabel: opt.priceLabel,
        programsId: classesWithForm.find((c) => c.classEventId === classEventId)?.programsId,
      },
    ])
  }

  const togglePassPackage = (
    program: PublicProgramOffered,
    pkg: MultiClassPassPackage,
    checked: boolean,
  ) => {
    const cartKey = `pass:${program.id}:${pkg.id}`
    if (!checked) {
      setCart((prev) => prev.filter((c) => c.cartKey !== cartKey))
      return
    }
    setCart((prev) => [
      ...prev.filter((c) => !(c.lineType === 'multi_class_pass' && c.programsId === program.id)),
      {
        cartKey,
        lineType: 'multi_class_pass',
        programsId: program.id,
        programName: program.displayName,
        packageId: pkg.id,
        packageLabel: pkg.label,
        priceLabel: `$${(pkg.priceCents / 100).toFixed(2)}`,
      },
    ])
  }

  const buildPreviewSignups = useCallback(() => {
    return cart.map((c) => {
      if (c.lineType === 'multi_class_pass') {
        return {
          lineType: 'multi_class_pass' as const,
          programsId: c.programsId!,
          packageId: c.packageId!,
        }
      }
      const pricingKey =
        c.programsId != null && !programUsesWeeklyTierPricing(
          programs.find((p) => p.id === c.programsId) ?? {},
        )
          ? selectedPricingByProgram[c.programsId]
          : undefined
      return {
        lineType: 'slot' as const,
        formId: c.formId!,
        slotGroupId: c.slotGroupId!,
        timeSlotId: c.timeSlotId!,
        selectedPricingOptionKey: pricingKey,
        useMultiClassPass: true,
        enrollmentStartDate: c.enrollmentStartDate || enrollmentStartDate,
      }
    })
  }, [cart, enrollmentStartDate, selectedPricingByProgram, programs])

  const selectedMember =
    members.find((m) => Number(m.id) === Number(selectedMemberId)) ?? members[0]

  const goToCheckout = () => {
    if (cart.length === 0) return
    if (cart.some((item) => item.lineType === 'slot') && !enrollmentStartDate) {
      setStartDateError('Select an enrollment start date before continuing.')
      startDateInputRef.current?.focus()
      return
    }
    onFamilyCheckout()
  }

  // Any change invalidates the old quote. Only the latest request can publish
  // its result, so slow pricing responses cannot price a different selection.
  useEffect(() => {
    let cancelled = false
    setPreview(null)
    setPreviewError(null)
    if (view === 'done' || cart.length === 0 || (cart.some((item) => item.lineType === 'slot') && !enrollmentStartDate)) {
      setPreviewLoading(false)
      return
    }
    setPreviewLoading(true)
    const timer = window.setTimeout(async () => {
      try {
        const firstForm = cart.find((item) => item.lineType === 'slot' && item.formId != null)?.formId
          ?? classesWithForm[0]?.formId
        if (firstForm == null) throw new Error('Select a class or pass to continue')
        const session = await loginSchedulingAuthFromMemberSession(firstForm, memberToken, selectedMemberId)
        if (cancelled) return
        const result = await fetchSignupOrderPreview({
          formId: firstForm,
          signupAuthToken: session.signupAuthToken,
          signups: buildPreviewSignups(),
          promoCodes,
        })
        if (!cancelled) setPreview(result)
      } catch (err) {
        if (!cancelled) setPreviewError(err instanceof Error ? err.message : 'Failed to load pricing')
      } finally {
        if (!cancelled) setPreviewLoading(false)
      }
    }, view === 'checkout' ? 0 : 350)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [view, cart, enrollmentStartDate, memberToken, selectedMemberId, buildPreviewSignups, classesWithForm, promoCodes, previewAttempt])

  const applyPromo = () => {
    const code = promoInput.trim()
    if (code && !promoCodes.includes(code)) setPromoCodes([...promoCodes, code])
    setPromoInput('')
  }

  const removePromo = (code: string) => {
    setPromoCodes(promoCodes.filter((item) => item !== code))
  }

  const promoCodeSection = (
    <div className="rounded-xl border border-gray-200 px-4 py-3 space-y-2">
      <label className="block text-xs font-semibold text-gray-600">Discount / promo code</label>
      <p className="text-xs text-gray-500">
        Membership discount codes are applied here when annual membership is included in this order.
      </p>
      <div className="flex gap-2">
        <input
          type="text"
          value={promoInput}
          onChange={(e) => setPromoInput(e.target.value)}
          placeholder="Enter discount code"
          className="h-9 flex-1 rounded-lg border border-gray-300 px-3 text-sm"
        />
        <button
          type="button"
          onClick={applyPromo}
          className="h-9 rounded-lg border border-gray-300 px-3 text-sm font-semibold text-gray-700 hover:bg-gray-50"
        >
          Apply
        </button>
      </div>
      {promoCodes.length > 0 && (
        <div className="flex flex-wrap gap-2 pt-1">
          {promoCodes.map((code) => (
            <span
              key={code}
              className="inline-flex items-center gap-1 rounded-full bg-green-50 px-2.5 py-1 text-xs font-semibold text-green-800"
            >
              {code}
              <button type="button" onClick={() => removePromo(code)} className="text-green-700">
                ×
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  )

  const confirmEnrollment = async () => {
    if (submitting || cart.length === 0 || !preview || previewLoading || previewError) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      const slotItems = cart.filter((c) => c.lineType === 'slot')
      const passItems = cart.filter((c) => c.lineType === 'multi_class_pass')
      const byForm = new Map<number, CartItem[]>()
      for (const item of slotItems) {
        if (item.formId == null) continue
        const list = byForm.get(item.formId) ?? []
        list.push(item)
        byForm.set(item.formId, list)
      }
      let total = 0
      const firstFormId =
        slotItems[0]?.formId ?? classesWithForm.find((c) => c.programsId === passItems[0]?.programsId)?.formId
      if (firstFormId == null) throw new Error('Missing enrollment context')

      const session = await loginSchedulingAuthFromMemberSession(
        firstFormId,
        memberToken,
        selectedMemberId,
      )

      const allSignups = buildPreviewSignups()
      const batchPayload = {
        signups: allSignups,
        responses: {},
        signupAuthToken: session.signupAuthToken,
        promoCodes,
      }

      if (enrollmentNeedsPayment(preview)) {
        if (!stripeEnabled) throw new Error('Online payments are unavailable. Your selections are saved; please try again later.')
        const checkout = await createEnrollmentCheckoutSession(memberToken, {
          ...batchPayload,
          analytics: { gaClientId: getGaClientId(), gaSessionId: getGaSessionId() },
        })
        if (checkout.url) {
          if (checkout.pendingEnrollmentId != null) {
            storePendingEnrollmentId(checkout.pendingEnrollmentId)
          }
          trackEvent('begin_checkout', window.location.pathname, {
            properties: {
              value: enrollmentDueNowCents(preview) / 100,
              currency: 'USD',
              item_count: cart.length,
              checkout_type: 'enrollment',
            },
          })
          // Flush before leaving for Stripe so the event is not lost.
          void flushEvents({ useBeacon: true })
          // Keep class selections if Checkout is cancelled. Fulfilled slots
          // are removed when the refreshed enrollments arrive after payment.
          saveMemberEnrollmentDraft(draftKey, {
            cart: cart.filter((item) => item.lineType === 'slot'),
            enrollmentStartDate, selectedPricingByProgram, promoCodes,
          })
          window.location.href = checkout.url
          return
        }
        if (checkout.requiresReview || checkout.status === 'quarantined') {
          throw new Error(
            'Your payment was received, but enrollment needs staff review. Do not submit another payment.',
          )
        }
        if (checkout.alreadyCompleted || ['completed', 'already_completed'].includes(String(checkout.status))) {
          setDoneCount(cart.length)
          setCart([])
          setPreview(null)
          setPromoCodes([])
          setEnrollmentStartDate('')
          setView('done')
          onEnrolled()
          return
        }
        if (!checkout.skipCheckout || !checkout.preview?.hasPricing || enrollmentNeedsPayment(checkout.preview)) {
          throw new Error('Unable to start payment checkout. Your selections are saved.')
        }
        setPreview(checkout.preview)
        setSubmitError('The amount due changed. Review the updated price before confirming enrollment.')
        return
      }

      const result = await submitSchedulingSignupBatch(batchPayload)
      if (result.signups.some(signup => signup.status === 'confirmed')) {
        trackEvent('enrollment_confirmed', '/enroll', { properties: { method: 'account', checkout_type: 'enrollment' } })
      }
      total += result.signups.length
      setDoneCount(total)
      setCart([])
      setPreview(null)
      setPromoCodes([])
      setEnrollmentStartDate('')
      setView('done')
      onEnrolled()
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Failed to complete enrollment')
    } finally {
      setSubmitting(false)
    }
  }

  if (view === 'done') {
    return (
      <div className="text-center py-12">
        <CheckCircle className="w-12 h-12 text-green-600 mx-auto mb-3" />
        <h3 className="text-lg font-bold text-gray-900">Enrollment complete</h3>
        <p className="text-gray-600 mt-1">
          {doneCount} {doneCount === 1 ? 'class' : 'classes'} added for{' '}
          <span className="font-semibold">{selectedMember?.label}</span>. The charges have posted to
          your family account.
        </p>
        <button
          type="button"
          onClick={() => {
            const next = pendingMembers.find((member) => member.id !== selectedMemberId)
              ?? members.find((member) => member.id !== selectedMemberId)
            if (next) onSelectMember(Number(next.id))
            else setView('browse')
          }}
          className="mt-5 inline-flex items-center gap-2 rounded-lg bg-vortex-red px-4 py-2 text-sm font-semibold text-white"
        >
          {members.length > 1 ? 'Enroll another athlete' : 'Back to classes'}
        </button>
      </div>
    )
  }

  if (view === 'checkout') {
    return (
      <div className="space-y-5">
        <button
          type="button"
          onClick={() => setView('browse')}
          disabled={submitting}
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-gray-600 hover:text-gray-900"
        >
          <ArrowLeft className="w-4 h-4" /> Back to class selection
        </button>

        <div className="rounded-xl border border-gray-200 bg-gray-50 px-4 py-3">
          <p className="text-sm text-gray-600">Enrolling</p>
          <p className="text-base font-semibold text-gray-900">{selectedMember?.label}</p>
          {cart.filter((item) => item.lineType === 'slot').map((item) => (
            <p key={item.cartKey} className="mt-1 text-sm text-gray-600">
              {item.classLabel}: starts {formatDateShort(item.enrollmentStartDate || enrollmentStartDate)}
            </p>
          ))}
        </div>

        {!preview || previewLoading ? (
          <div>
            <h3 className="text-sm font-semibold text-gray-900 mb-2">Selected items ({cart.length})</h3>
            <ul className="space-y-2">
              {cart.map((item) => (
                <li
                  key={item.cartKey}
                  className="flex items-start justify-between gap-3 rounded-lg border border-gray-100 bg-white px-3 py-2 text-sm"
                >
                  <div className="min-w-0">
                    {item.lineType === 'multi_class_pass' ? (
                      <>
                        <p className="font-semibold text-gray-900">{item.packageLabel}</p>
                        <p className="text-gray-600">{item.programName} · Multi-class package</p>
                      </>
                    ) : (
                      <p className="font-semibold text-gray-900 leading-snug">
                        {[item.classLabel, item.scheduleLabel].filter(Boolean).join(' · ')}
                      </p>
                    )}
                  </div>
                  {item.priceLabel && (
                    <span className="shrink-0 text-xs font-semibold text-vortex-red">{item.priceLabel}</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {previewLoading && (
          <div className="flex items-center gap-2 text-gray-600 text-sm">
            <Loader2 className="w-4 h-4 animate-spin" /> Calculating your pricing…
          </div>
        )}
        {previewError && (
          <div className="space-y-2 text-sm text-red-600" role="alert">
            <p>{previewError}</p>
            <button type="button" onClick={() => setPreviewAttempt((attempt) => attempt + 1)} className="font-semibold underline">
              Retry pricing
            </button>
          </div>
        )}
        {preview && !previewLoading ? (
          <>
            <OrderPricingSummary preview={preview} promoCodeSection={promoCodeSection} />
            {!preview.hasPricing && (preview.passPurchases?.length ?? 0) === 0 && (
              <p className="text-sm text-amber-800">
                Pricing is not configured for the selected class yet. Contact the front desk to confirm
                your rate before completing enrollment.
              </p>
            )}
          </>
        ) : (
          promoCodeSection
        )}

        {submitError && <div className="text-sm text-red-600">{submitError}</div>}

        <button
          type="button"
          onClick={confirmEnrollment}
          disabled={submitting || cart.length === 0 || !preview || previewLoading || Boolean(previewError)}
          className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-vortex-red px-4 py-3 text-sm font-bold text-white disabled:opacity-60 sm:w-auto"
        >
          {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
          {preview && enrollmentNeedsPayment(preview)
            ? stripeEnabled ? 'Confirm & pay' : 'Payment unavailable'
            : 'Confirm enrollment'}
        </button>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="portal-panel rounded-xl border border-gray-200 bg-gray-50 px-4 py-4 md:px-5 md:py-5 space-y-4">
        <div className="portal-panel-header">
          <h2 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <LayoutGrid className="w-7 h-7 text-vortex-red" />
            Classes Offered
          </h2>
          <p className="text-gray-600 text-sm mt-1">
            Browse the classes offered at your facility and sign up. Availability is managed through
            your facility&apos;s classes and schedule.
          </p>
        </div>
        <div>
          <label htmlFor="enroll-athlete" className="block text-xs font-semibold text-gray-600 mb-1">Enroll athlete</label>
          <select
            id="enroll-athlete"
            value={selectedMemberId}
            onChange={(e) => onSelectMember(Number(e.target.value))}
            className="w-full sm:w-72 h-10 rounded-lg border border-gray-300 px-3 text-sm bg-white"
          >
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
          <p className="mt-2 text-sm text-gray-600">
            Choose classes for each athlete. Your selections stay saved when you switch athletes.
            Select <strong>Enroll</strong> to review and pay for everyone together.
          </p>
          {pendingMembers.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2" aria-label="Athletes with selected classes">
              {pendingMembers.map((member) => (
                <button
                  key={member.id}
                  type="button"
                  aria-pressed={Number(member.id) === selectedMemberId}
                  onClick={() => onSelectMember(Number(member.id))}
                  className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-semibold text-gray-700"
                >
                  {member.label} — review selections
                </button>
              ))}
            </div>
          )}
        </div>
        <EnrollmentStartDateField
          id="member-enrollment-start-date"
          value={enrollmentStartDate}
          onChange={(value) => {
            setEnrollmentStartDate(value)
            setCart((items) => items.map((item) => ({ ...item, enrollmentStartDate: undefined })))
            if (value) setStartDateError(null)
          }}
          error={startDateError}
          inputRef={startDateInputRef}
          className="max-w-sm"
        />
      </div>

      {(classesWithForm.length > 0 || showMembershipCard) && (
        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search classes…"
              className="h-10 w-full rounded-lg border border-gray-300 bg-white pl-9 pr-3 text-sm"
            />
          </div>
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <label className="flex flex-col gap-1 min-w-[10rem] flex-1 sm:max-w-[14rem]">
              <span className="text-xs font-semibold text-gray-600">Sport</span>
              <select
                value={sportFilter}
                onChange={(e) => {
                  const next = e.target.value
                  setSportFilter(next)
                  if (next !== MEMBERSHIP_SPORT && programFilter === ANNUAL_MEMBERSHIP_PROGRAM_FILTER) {
                    setProgramFilter('all')
                  }
                  if (next === MEMBERSHIP_SPORT) setProgramFilter(ANNUAL_MEMBERSHIP_PROGRAM_FILTER)
                }}
                className="h-10 rounded-lg border border-gray-300 bg-white px-3 text-sm"
              >
                <option value="all">All sports</option>
                {sportOptions.named.map((sport) => (
                  <option key={sport} value={sport}>
                    {sport}
                  </option>
                ))}
                {sportOptions.hasUnspecified && (
                  <option value={UNSPECIFIED_SPORT}>Unspecified sport</option>
                )}
              </select>
            </label>
            <label className="flex flex-col gap-1 min-w-[10rem] flex-1 sm:max-w-[14rem]">
              <span className="text-xs font-semibold text-gray-600">Program</span>
              <select
                value={programFilter === 'all' ? 'all' : String(programFilter)}
                onChange={(e) => {
                  const value = e.target.value
                  if (value === 'all') setProgramFilter('all')
                  else if (value === ANNUAL_MEMBERSHIP_PROGRAM_FILTER) {
                    setProgramFilter(ANNUAL_MEMBERSHIP_PROGRAM_FILTER)
                    setSportFilter(MEMBERSHIP_SPORT)
                  } else setProgramFilter(Number(value))
                }}
                className="h-10 rounded-lg border border-gray-300 bg-white px-3 text-sm"
              >
                <option value="all">All programs</option>
                <option value={ANNUAL_MEMBERSHIP_PROGRAM_FILTER}>Annual Membership</option>
                {programs.map((program) => (
                  <option key={program.id} value={program.id}>
                    {program.displayName}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 min-w-[10rem] flex-1 sm:max-w-[14rem]">
              <span className="text-xs font-semibold text-gray-600">Experience level</span>
              <select
                value={levelFilter}
                onChange={(e) => setLevelFilter(e.target.value as ClassSkillLevelFilter)}
                className="h-10 rounded-lg border border-gray-300 bg-white px-3 text-sm"
              >
                {CLASS_SKILL_LEVEL_FILTER_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      )}

      {classesWithForm.length === 0 && !showMembershipCard && (
        <p className="text-sm text-gray-500">No classes are available to enroll in right now.</p>
      )}

      {classesWithForm.length > 0 &&
        filteredProgramSections.length === 0 &&
        !showMembershipCard && (
          <p className="text-sm text-gray-500">No classes match your search or filters.</p>
        )}

      {showMembershipCard && (
        <div
          className={`rounded-xl border border-vortex-red bg-white p-4 md:p-5 space-y-3 shadow-sm ${
            membershipOffer?.active ? 'opacity-60' : ''
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">
                {MEMBERSHIP_SPORT}
              </p>
              <h3 className="text-lg font-bold text-gray-900">Annual Membership</h3>
              <p className="text-sm text-gray-600 mt-1 max-w-2xl">
                Facility access membership valid for 1 year from purchase. Renews annually through
                Stripe. Required for member pricing and annual drop-in credits — not a class
                enrollment.
              </p>
            </div>
            <div className="text-right">
              <p className="text-xl font-bold text-gray-900">
                {membershipLoading
                  ? '…'
                  : formatMoney((membershipPreviewLine?.netCents ?? membershipOffer?.amountCents ?? 0) / 100)}
                <span className="text-sm font-semibold text-gray-500">/yr</span>
              </p>
              {membershipPreviewLine && membershipPreviewLine.discountCents > 0 ? (
                <p className="text-xs font-semibold text-green-700 mt-1">
                  {formatMoney(membershipPreviewLine.discountCents / 100)} discount applied
                </p>
              ) : null}
              {membershipOffer?.active && membershipOffer.renewsOn ? (
                <p className="text-xs text-gray-500 mt-1">
                  Active · renews {formatMembershipDate(membershipOffer.renewsOn)}
                </p>
              ) : null}
            </div>
          </div>
          {membershipError ? <p className="text-sm text-red-600">{membershipError}</p> : null}
          {!membershipOffer?.active && membershipOffer?.available && (
            <div className="max-w-md">
              <label className="block text-sm font-semibold text-gray-800" htmlFor="annual-membership-discount-code">
                Membership discount code <span className="font-normal text-gray-500">(optional)</span>
              </label>
              <input
                id="annual-membership-discount-code"
                type="text"
                value={membershipPromoCode}
                onChange={(event) => {
                  setMembershipPromoCode(event.target.value.toUpperCase())
                  setMembershipError(null)
                }}
                placeholder="Enter membership discount code"
                disabled={membershipLoading || membershipCheckoutLoading}
                className="mt-1 h-10 w-full rounded-lg border border-gray-300 px-3 text-sm uppercase"
              />
              {membershipPromoLoading ? (
                <p className="mt-1 text-xs text-gray-500">Checking membership discount…</p>
              ) : null}
              {membershipPreviewLine?.promoError ? (
                <p className="mt-1 text-xs text-red-600">{membershipPreviewLine.promoError}</p>
              ) : null}
              {membershipPreviewLine?.waived ? (
                <p className="mt-1 text-xs text-green-700">
                  This code covers the full annual membership. No payment will be required.
                </p>
              ) : null}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={
                !stripeEnabled ||
                membershipLoading ||
                membershipCheckoutLoading ||
                Boolean(membershipOffer?.active) ||
                !membershipOffer?.available ||
                Boolean(membershipPreviewLine?.promoError)
              }
              onClick={() => void purchaseAnnualMembership()}
              className="inline-flex items-center gap-2 rounded-lg bg-vortex-red px-4 py-2.5 text-sm font-bold text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              {membershipCheckoutLoading
                ? 'Starting checkout…'
                : membershipOffer?.active
                  ? 'Membership active'
                  : membershipPreviewLine?.waived
                    ? 'Activate free annual membership'
                    : 'Purchase annual membership'}
            </button>
            {!stripeEnabled ? (
              <span className="text-xs text-gray-500">Online payments are not enabled yet.</span>
            ) : null}
          </div>
        </div>
      )}

      {filteredProgramSections.map(({ program, programClasses }) => {
        const usesWeeklyTiers = programUsesWeeklyTierPricing(program)
        const nonWeeklyPricingOptions = enabledBasePricingOptions(
          program.pricingCostOptions ?? [],
        ).filter((o) => !o.key.startsWith('monthly_'))
        const passPackages = (program.multiClassPassPackages ?? []).filter((p) => p.enabled)

        const maxWeeklySlots = usesWeeklyTiers
          ? maxEnabledWeeklySlots(program.pricingCostOptions ?? [])
          : 0
        const flatOneXOnly =
          usesWeeklyTiers && onlyFlatOneXWeeklyTier(program.pricingCostOptions ?? [])
        const programSlotTotal =
          (existingSlotsByProgram.get(program.id) ?? 0) + countProgramSlotsInCart(program.id)
        const weeklyTier =
          usesWeeklyTiers && programSlotTotal > 0
            ? weeklyTierForSlotCount(programSlotTotal, program.pricingCostOptions ?? [])
            : null
        const weeklyTotalMonthly =
          usesWeeklyTiers && programSlotTotal > 0
            ? weeklyTierTotalDollars(programSlotTotal, program.pricingCostOptions ?? [])
            : null
        const limitMsg = programSlotLimitMessage(program)

        return (
          <div
            key={program.id}
            className="rounded-xl border border-vortex-red bg-white p-4 md:p-5 space-y-4 shadow-sm"
          >
            <div>
              <h2 className="text-lg font-bold text-vortex-red">{program.displayName}</h2>
              {program.description && (
                <p className="text-sm text-gray-600 mt-1">{program.description}</p>
              )}
              {usesWeeklyTiers && !flatOneXOnly && (
                <p className="text-sm text-gray-600 mt-2">
                  {weeklyTotalMonthly != null && weeklyTier ? (
                    <>
                      Estimated monthly total:{' '}
                      <span className="font-semibold text-gray-900">
                        ${weeklyTotalMonthly.toFixed(2)}/mo
                      </span>{' '}
                      <span className="text-gray-500">
                        ({weeklyTier.slotCount}{' '}
                        {weeklyTier.slotCount === 1 ? 'class' : 'classes'})
                      </span>
                    </>
                  ) : (
                    <>Select up to {maxWeeklySlots} class slots for this program.</>
                  )}
                </p>
              )}
              {limitMsg && programSlotTotal >= maxWeeklySlots && (
                <p className="text-sm text-amber-700 mt-1">{limitMsg}</p>
              )}
            </div>

            {passPackages.length > 0 && (
              <div className="rounded-xl border border-gray-100 bg-gray-50 p-4 space-y-3">
                <h3 className="text-sm font-bold text-gray-900">Multi-class packages</h3>
                <p className="text-xs text-gray-500">
                  Prepaid class credits for {program.displayName}. Select one package to add to your
                  enrollment.
                </p>
                <ul className="space-y-2">
                  {passPackages.map((pkg) => {
                    const cartKey = `pass:${program.id}:${pkg.id}`
                    const checked = cart.some((c) => c.cartKey === cartKey)
                    return (
                      <li
                        key={pkg.id}
                        className="flex flex-wrap items-center gap-3 rounded-lg border border-gray-100 bg-white px-3 py-2"
                      >
                        <label className="inline-flex items-center gap-2 flex-1 min-w-[12rem] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => togglePassPackage(program, pkg, e.target.checked)}
                            className="h-4 w-4 rounded border-gray-300 text-vortex-red focus:ring-vortex-red"
                          />
                          <span className="text-sm font-medium text-gray-900">{pkg.label}</span>
                          <span className="text-sm text-gray-600">
                            ({pkg.classCount} {pkg.classCount === 1 ? 'class' : 'classes'})
                          </span>
                        </label>
                        <span className="text-sm font-semibold text-vortex-red">
                          ${(pkg.priceCents / 100).toFixed(2)}
                        </span>
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}

            {nonWeeklyPricingOptions.length > 1 && (
              <div className="rounded-xl border border-gray-100 bg-gray-50 p-4">
                <label className="block text-xs font-semibold text-gray-600 mb-1">
                  Pricing option for {program.displayName}
                </label>
                <select
                  value={selectedPricingByProgram[program.id] ?? nonWeeklyPricingOptions[0]?.key ?? ''}
                  onChange={(e) =>
                    setSelectedPricingByProgram((prev) => ({
                      ...prev,
                      [program.id]: e.target.value as ProgramPricingOptionKey,
                    }))
                  }
                  className="w-full sm:w-96 h-10 rounded-lg border border-gray-300 px-3 text-sm bg-white"
                >
                  {nonWeeklyPricingOptions.map((opt) => (
                    <option key={opt.key} value={opt.key}>
                      {formatProgramPricingOptionLabel(opt)}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {programClasses.map((cls) => {
              const catalog = catalogs[cls.classEventId]
              const selectedKeysForClass = cart
                .filter((c) => c.classEventId === cls.classEventId && c.lineType === 'slot')
                .map((c) => slotOptionKey(c.slotGroupId!, c.timeSlotId!))
              return (
                <div
                  key={cls.classEventId}
                  className="rounded-xl border border-gray-100 bg-gray-50 p-4 space-y-3"
                >
                  <div>
                    <h3 className="text-base font-bold text-gray-900">{cls.label}</h3>
                    {cls.skillLevel && (
                      <p className="text-xs text-gray-500 mt-0.5">
                        Level: {formatSkillLevel(cls.skillLevel)}
                      </p>
                    )}
                    {cls.description && (
                      <p className="text-sm text-gray-600 mt-1">{cls.description}</p>
                    )}
                  </div>

                  {catalog === 'loading' && (
                    <p className="text-sm text-gray-500">Loading schedule…</p>
                  )}
                  {catalog === 'error' && (
                    <p className="text-sm text-red-600">Could not load this class&apos;s schedule.</p>
                  )}
                  {catalog && catalog !== 'loading' && catalog !== 'error' && (
                    <>
                      {catalog.classActiveDates && (
                        <p className="text-sm text-gray-700">
                          Class active dates:{' '}
                          <span className="font-medium">{catalog.classActiveDates}</span>
                        </p>
                      )}
                      {catalog.scheduleOptions.length > 0 ? (
                        <ScheduleOptionCheckboxGrid
                          groups={groupScheduleOptions(catalog.scheduleOptions)}
                          selectedSlotKeys={selectedKeysForClass}
                          disabledSlotKeys={disabledSlotKeys}
                          onToggle={(key, checked) =>
                            toggleSlot(cls.classEventId, cls.formId, cls.label, key, checked)
                          }
                        />
                      ) : (
                        <p className="text-sm text-gray-500">
                          No schedule options are open for this class yet.
                        </p>
                      )}
                    </>
                  )}
                </div>
              )
            })}
          </div>
        )
      })}

      <div className="sticky bottom-0 -mx-4 md:-mx-6 border-t border-gray-200 bg-white px-4 md:px-6 py-3 flex items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-4 min-w-0">
          <span className="text-sm text-gray-600">
            {cart.length} {cart.length === 1 ? 'item' : 'items'} selected for {selectedMember?.label}
          </span>
          {cart.length > 0 && (
            <div className="text-sm">
              {previewLoading ? (
                <span className="inline-flex items-center gap-1.5 text-gray-500">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Calculating total…
                </span>
              ) : previewError ? (
                <span className="text-amber-700">Pricing unavailable</span>
              ) : preview &&
                (preview.hasPricing || (preview.passPurchases?.length ?? 0) > 0) ? (
                <span>
                  <span className="text-gray-600">New monthly total: </span>
                  <span className="font-bold text-gray-900">
                    {formatMoney(preview.estimatedMonthlyTotal)}/mo
                  </span>
                </span>
              ) : preview ? (
                <span className="text-gray-500">Pricing not configured</span>
              ) : null}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={goToCheckout}
          disabled={cart.length === 0}
          className="inline-flex items-center gap-2 rounded-lg bg-vortex-red px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50"
        >
          <ShoppingCart className="w-4 h-4" />
          Enroll ({cart.length})
        </button>
      </div>
    </div>
  )
}
