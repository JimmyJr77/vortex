/** Bumped when backend behavior changes — visible on GET /api/health and admin email status. */
export const API_BUILD_ID = 'unpaid-checkout-recovery-2026-12-24'

/** Advertised on GET /api/health → apiFeatures for frontend capability checks. */
export const API_FEATURES = {
  programPricingCostOptions: true,
  multiClassPassPackages: true,
  evergreenOfferings: true,
  memberEnrollments: true,
  needsEngineTemplates: true,
  needsEngineRequirements: true,
  gymnasticsEvaluationList: true,
}
