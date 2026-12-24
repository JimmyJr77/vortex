import { registerLeadPipelineRoutes, pipelineInquiries } from './leadPipeline.js'
import { registerLeadSalesBoardRoutes } from './leadSalesBoard.js'
import { registerLeadMailboxRoutes } from './leadMailbox.js'
import { loadEnrollmentOrder, saveEnrollmentOrder } from '../programs/enrollmentOrder.js'
import { saveClassSetupDropIns } from '../programs/classSetupDropIns.js'
import { januaryReview, moveJanuary } from '../scheduling/januaryTransition.js'
import { loadScheduleExport, scheduleExportPdf } from './scheduleExport.js'
import { changeLeadLifecycle } from './leadLifecycle.js'
import { classRoster } from './classRoster.js'
import { saveClass,saveClassPrice } from './classPricing.js'
import rateLimit from 'express-rate-limit'
import { createLeadInvitation, updateLeadInvitation, deliverLeadInvitation, openLeadRegistration, completeLeadRegistration, bookLeadInvitationTrial, leadRegistrationCatalog, invitationSummary } from './leadRegistration.js'
import { createCanonicalAdminAuth,canonicalAdminPermission } from '../platform/canonicalAdminAuth.js'
import { listAccountDirectory } from '../accounts/accountDirectory.js'
import { createSchedulingHandlers } from '../scheduling/handlers.js'
import { handler,id,inputError } from './common.js'
import { createLead,saveLead,leadNotes,convertLead,createScopedMember } from './leads.js'
import { loadLeadTrialBooking, bookLeadTrialForStaff } from './leadTrialBooking.js'
import { listClasses,classDetail,memberDetail } from './reads.js'
import { schedulingScopeMiddleware } from './scope.js'
import { listFamilies, loadFamilyWorkspace } from './familyWorkspace.js'
import { familyRequests, prepareFamilyRequest, sendFamilyRequest, enrollmentFamily } from './familyEnrollmentRequests.js'
import { updateAdminCustomerBillingAccount } from '../billing/customerBillingAdminOperations.js'
import { loadEnrollmentTrend } from './enrollmentTrend.js'
import { loadLeadConversionTrend } from './leadConversionTrend.js'
import { saveMarketingSpend } from './marketingSpend.js'
import { loadBillingDashboard } from './billingDashboard.js'
import { familyNotes } from './accountNotes.js'
import { timesheetOptions,listTimesheets,changeTimesheet } from './timesheets.js'
import { weeklyTimesheets,saveWeeklyHours,assignTime } from './weeklyTimesheets.js'
import { listCrm, loadCrmDetail } from './crm.js'
import { readCrmLifecycleOutcomes, saveCrmTrialAttendance } from './crmLifecycle.js'
import {
  loadCrmCommunications, registerCrmFollowUpPublicRoutes, reviewCrmFollowUp,
  saveCrmEmailPreference, sendCrmFollowUp,
} from './crmFollowUp.js'
import { inquiryMemberMatchJoin } from './inquiryMemberMatch.js'
import { downloadJobApplicationResume, getJobApplication, listJobApplications, recordEmailedApplication, setApplicationCacheControl, updateJobApplication } from './jobApplications.js'
import { createDashboardCache, invalidateDashboardOnWrite } from './dashboardCache.js'
export { registerLegacySchedulingScopeGuards } from './scope.js'

export function permissionMiddleware(pool,permission) {
  return async(req,res,next)=>{
    try {
      if(!req.canonicalAccess?.portalAccess.admin) return res.status(403).json({success:false,message:'Admin Portal access required.'})
      const permissions=Array.isArray(permission)?permission:[permission]
      req.newAdminPermissions ||= new Map()
      for(const key of permissions) {
        if(!req.newAdminPermissions.has(key)) req.newAdminPermissions.set(key,canonicalAdminPermission(pool,req.canonicalAccess.userId,key))
        if(!await req.newAdminPermissions.get(key)) return res.status(403).json({success:false,message:`Missing permission: ${key}`})
      }
      id(req.canonicalAccess.facilityId,'facility')
      next()
    }catch(error){res.status(error.statusCode||500).json({success:false,message:'Unable to authorize this request.'})}
  }
}

export function registerNewAdminRoutes(app,pool,{jwtSecret}) {
  const base='/api/admin/new-admin',auth=createCanonicalAdminAuth(pool,jwtSecret)
  registerCrmFollowUpPublicRoutes(app, pool)
  const summaries = createDashboardCache()
  app.use('/api', invalidateDashboardOnWrite(summaries))
  const summary = (req, section, filters, load) => summaries.read(id(req.canonicalAccess.facilityId, 'facility'), [section, filters], async () => {
    const started = performance.now()
    try { return await load() }
    finally {
      console.info('[dashboard-read]', { section, facilityId: req.canonicalAccess.facilityId,
        durationMs: Math.round(performance.now() - started), waitingCount: pool.waitingCount, totalCount: pool.totalCount })
    }
  }, { refresh: req.query.refresh === '1' })
  const privateSummary = (_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next() }
  app.use([`${base}/lead-conversion-trend`, `${base}/enrollment-trend`, `${base}/billing-dashboard`], privateSummary)
  app.use(base,(req,res,next)=>req.canonicalAccess?next():auth(req,res,next))
  const allow=permission=>permissionMiddleware(pool,permission)
  const facility=req=>req.canonicalAccess.facilityId
  registerLeadPipelineRoutes(app,pool,{allow})
  registerLeadSalesBoardRoutes(app,pool,{allow})
  registerLeadMailboxRoutes(app,pool,{allow})
  app.get(`${base}/enroll-order`,allow('classes.manage'),handler(req=>loadEnrollmentOrder(pool,facility(req))))
  app.put(`${base}/enroll-order`,allow('classes.manage'),handler(req=>saveEnrollmentOrder(pool,facility(req),req.body)))
  app.get(`${base}/timesheets/options`,allow([]),handler(req=>timesheetOptions(pool,req.canonicalAccess)))
  app.get(`${base}/timesheets/week`,allow([]),handler(req=>weeklyTimesheets(pool,req.canonicalAccess,req.query)))
  app.put(`${base}/timesheets/week`,allow([]),handler(req=>saveWeeklyHours(pool,req.canonicalAccess,req.body)))
  app.post(`${base}/timesheets/assignments`,allow([]),handler(req=>assignTime(pool,req.canonicalAccess,req.body)))
  app.delete(`${base}/timesheets/assignments/:id`,allow([]),handler(req=>assignTime(pool,req.canonicalAccess,req.body,req.params.id)))
  app.get(`${base}/timesheets`,allow([]),handler(req=>listTimesheets(pool,req.canonicalAccess,req.query)))
  app.post(`${base}/timesheets`,allow([]),handler(req=>changeTimesheet(pool,req.canonicalAccess,'create',null,req.body)))
  app.post(`${base}/timesheets/clock-in`,allow([]),handler(req=>changeTimesheet(pool,req.canonicalAccess,'clock_in',null)))
  app.post(`${base}/timesheets/:id/clock-out`,allow([]),handler(req=>changeTimesheet(pool,req.canonicalAccess,'clock_out',req.params.id,req.body)))
  app.patch(`${base}/timesheets/:id`,allow([]),handler(req=>changeTimesheet(pool,req.canonicalAccess,'edit',req.params.id,req.body)))
  app.delete(`${base}/timesheets/:id`,allow([]),handler(req=>changeTimesheet(pool,req.canonicalAccess,'remove',req.params.id,req.body)))
  const workspace = async (req, target) => loadFamilyWorkspace(pool, {
    facilityId: facility(req), ...target,
    canViewBilling: await canonicalAdminPermission(pool, req.canonicalAccess.userId, 'billing.view'),
  })
  app.get(`${base}/lead-conversion-trend`,allow('members.view'),handler(req=>summary(req, 'leads',
    [req.query.start, req.query.end, req.query.interval], () => loadLeadConversionTrend(pool,facility(req),req.query))))
  app.get(`${base}/enrollment-trend`,allow('members.view'),handler(async req=>{
    const canViewFinancial = await canonicalAdminPermission(pool,req.canonicalAccess.userId,'billing.view')
    const canEditMarketing = canViewFinancial && await canonicalAdminPermission(pool,req.canonicalAccess.userId,'marketing.manage')
    const data = await summary(req, 'enrollment', [canViewFinancial, req.query.start, req.query.end],
      () => loadEnrollmentTrend(pool,facility(req),new Date(),{canViewFinancial,start:req.query.start,end:req.query.end}))
    return { ...data, permissions: {canViewFinancial,canEditMarketing} }
  }))
  app.put(`${base}/marketing-spend/:month`,allow(['members.view','billing.view','marketing.manage']),
    handler(req=>saveMarketingSpend(pool,facility(req),req.canonicalAccess.userId,req.params.month,req.body)))
  app.get(`${base}/billing-dashboard`,allow('billing.view'),handler(req=>summary(req, 'billing', [], () => loadBillingDashboard(pool,facility(req)))))
  app.get(`${base}/families`,allow('members.view'),handler(req=>listFamilies(pool,facility(req),req.query)))
  app.get(`${base}/families/:id/workspace`,allow('members.view'),handler(req=>workspace(req,{familyId:req.params.id})))
  app.get(`${base}/families/:id/enrollment-requests`,allow('members.view'),handler(req=>familyRequests(pool,facility(req),req.params.id)))
  app.post(`${base}/families/:id/enrollment-requests`,allow(['members.edit','scheduling.manage']),handler(req=>prepareFamilyRequest(pool,{
    facilityId:facility(req),familyId:req.params.id,actorUserId:req.canonicalAccess.userId,selection:req.body?.selection })))
  app.post(`${base}/families/:id/enrollment-requests/:requestId/send`,allow(['members.edit','scheduling.manage']),handler(req=>sendFamilyRequest(pool,{
    facilityId:facility(req),familyId:req.params.id,requestId:req.params.requestId,recipientMemberId:req.body?.recipientMemberId,revision:req.body?.revision })))
  app.put(`${base}/families/:id/payer`,allow('family_billing.manage'),handler(async req=>{
    const data = await enrollmentFamily(pool,req.params.id,facility(req),id(req.body?.payerMemberId))
    const parent = data.people.find(p=>p.id===Number(req.body.payerMemberId))
    return updateAdminCustomerBillingAccount(pool,{familyId:req.params.id,facilityId:facility(req),actorUserId:req.canonicalAccess.userId,
      input:{payerMemberId:parent.id,billingEmail:parent.email,billingPhone:parent.phone}})
  }))
  app.get(`${base}/families/:id/history`,allow('members.view'),handler(req=>workspace(req,{familyId:req.params.id,historyCursor:req.query.cursor || null})))
  app.get(`${base}/families/:id/notes`,allow('members.view'),handler(req=>familyNotes(pool,facility(req),req.params.id)))
  app.get(`${base}/members/:id/workspace`,allow('members.view'),handler(req=>workspace(req,{memberId:req.params.id})))
  // Retain the old lead screen's full array contract and existing edit handlers,
  // but apply the same facility boundary and permissions used by New Admin.
  app.get('/api/admin/registrations',allow('members.view'),handler(async req=>{
    const result=await pool.query(`SELECT r.*, inquiry_contact.member_id AS matched_member_id
      FROM registrations r ${inquiryMemberMatchJoin('r.facility_id', 'r.email')}
      WHERE r.facility_id=$1 AND r.archived IS NOT TRUE
      AND COALESCE(r.converted_member_id, r.member_id) IS NULL ORDER BY r.created_at DESC,r.id DESC`,[facility(req)])
    return result.rows
  }))
  const legacyLeadGuard=async(req,res,next)=>{
    try {
      const result=await pool.query('SELECT id FROM registrations WHERE id=$1 AND facility_id=$2',[id(req.params.id),facility(req)])
      if(!result.rows[0]) return res.status(404).json({success:false,message:'Lead not found.'})
      next()
    }catch(error){res.status(error.statusCode||500).json({success:false,message:'Unable to verify lead access.'})}
  }
  app.put('/api/admin/registrations/:id',allow('members.edit'),legacyLeadGuard,(_req,_res,next)=>next())
  app.delete('/api/admin/registrations/:id',allow('accounts.lifecycle'),legacyLeadGuard,(_req,_res,next)=>next())
  app.get(`${base}/members`,allow('members.view'),handler(req=>listAccountDirectory(pool,{facilityId:facility(req),query:req.query})))
  app.get(`${base}/members/:id`,allow('members.view'),handler(req=>memberDetail(pool,facility(req),req.params.id,req.query)))
  app.post(`${base}/members`,allow('members.edit'),handler(async req=>{
    const client=await pool.connect()
    try{await client.query('BEGIN');const result=await createScopedMember(client,facility(req),req.body);await client.query('COMMIT');return result}
    catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
  }))
  app.get(`${base}/leads`,allow('members.view'),handler(req=>pipelineInquiries(pool,facility(req),req.query)))
  app.get(`${base}/job-applications`,allow('admin_access.manage'),setApplicationCacheControl,
    handler(req=>listJobApplications(pool,facility(req),req.query)))
  app.post(`${base}/job-applications`,allow('admin_access.manage'),setApplicationCacheControl,
    handler(req=>recordEmailedApplication(pool,facility(req),req.body,id(req.canonicalAccess.userId,'user'))))
  app.get(`${base}/job-applications/:id`,allow('admin_access.manage'),setApplicationCacheControl,
    handler(req=>getJobApplication(pool,facility(req),req.params.id)))
  app.get(`${base}/job-applications/:id/resume`,allow('admin_access.manage'),setApplicationCacheControl,
    handler((req,res)=>downloadJobApplicationResume(pool,facility(req),req.params.id,res)))
  app.patch(`${base}/job-applications/:id`,allow('admin_access.manage'),setApplicationCacheControl,
    handler(req=>updateJobApplication(pool,facility(req),req.params.id,req.body)))
  app.get(`${base}/crm`,allow('members.view'),handler(req=>listCrm(pool,facility(req),req.query)))
  const manageCrmEmail = allow(['members.view', 'members.edit', 'marketing.manage'])
  const crmEmailActor = req => ({ facilityId: facility(req), userId: req.canonicalAccess.userId })
  const crmEmailTarget = req => ({ ...crmEmailActor(req), kind: req.params.kind, id: req.params.id })
  app.get(`${base}/crm/:kind/:id/communications`, allow('members.view'), privateSummary,
    handler(async req => {
      const target = crmEmailTarget(req)
      const data = await loadCrmCommunications(pool, target)
      const sendTimes = data.history.flatMap(email => email.variant && email.sentAt ? [new Date(email.sentAt).toISOString()] : []).sort()
      if (!sendTimes.length) return data
      const scope = data.familyId == null ? { kind: target.kind, recordId: id(target.id) }
        : { kind: 'family', recordId: data.familyId }
      const [outcomes, location] = await Promise.all([
        readCrmLifecycleOutcomes(pool, { facilityId: target.facilityId, ...scope, after: sendTimes[0] }),
        pool.query("SELECT COALESCE(NULLIF(timezone,''),'America/New_York') AS timezone FROM facility WHERE id=$1", [target.facilityId]),
      ])
      return { ...data, outcomes, outcomeTimeZone: location.rows[0]?.timezone ?? 'America/New_York' }
    }))
  app.patch(`${base}/crm/:kind/:id/communications`, manageCrmEmail, privateSummary,
    handler(req => saveCrmEmailPreference(pool, {
      ...crmEmailTarget(req), email: req.body?.email, status: req.body?.status, evidence: req.body?.evidence,
    })))
  app.post(`${base}/crm/follow-up/review`, manageCrmEmail, privateSummary,
    handler(req => reviewCrmFollowUp(pool, {
      ...crmEmailActor(req), targets: req.body?.targets, leadIds: req.body?.leadIds, variant: req.body?.variant,
    })))
  app.post(`${base}/crm/follow-up/send`, manageCrmEmail, privateSummary,
    handler(req => sendCrmFollowUp(pool, { ...crmEmailActor(req), reviewId: req.body?.reviewId })))
  app.patch(`${base}/crm/trials/:bookingId/attendance`, allow(['members.view', 'members.edit', 'scheduling.manage']), privateSummary,
    handler(req => saveCrmTrialAttendance(pool, { ...crmEmailActor(req), bookingId: req.params.bookingId })))
  app.get(`${base}/crm/:kind/:id`,allow('members.view'),handler(req=>loadCrmDetail(pool,facility(req),req.params.kind,req.params.id,req.query)))
  app.post(`${base}/leads`,allow('members.edit'),handler(req=>createLead(pool,facility(req),req.body,{userId:req.canonicalAccess.userId})))
  app.patch(`${base}/leads/:id`,allow('members.edit'),handler(req=>saveLead(pool,facility(req),req.params.id,req.body,req)))
  app.patch(`${base}/leads/:id/archive`,allow('accounts.lifecycle'),handler(req=>{
    if (typeof req.body?.archived !== 'boolean') throw inputError('archived must be a boolean.')
    return changeLeadLifecycle(pool,facility(req),req.params.id,req.body.archived?'archive':'restore')
  }))
  // Preserve the old soft-delete contract for existing callers.
  app.delete(`${base}/leads/:id`,allow('accounts.lifecycle'),handler(req=>changeLeadLifecycle(pool,facility(req),req.params.id,'archive')))
  app.delete(`${base}/leads/:id/permanent`,allow('accounts.lifecycle'),handler(req=>changeLeadLifecycle(pool,facility(req),req.params.id,'delete')))
  app.get(`${base}/leads/:id/notes`,allow('members.view'),handler(req=>leadNotes(pool,facility(req),req.params.id)))
  app.get(`${base}/leads/:id/trial-booking`,allow('members.edit'),allow('scheduling.manage'),
    handler(req=>loadLeadTrialBooking(pool,facility(req),req.params.id)))
  app.post(`${base}/leads/:id/trial-booking`,allow('members.edit'),allow('scheduling.manage'),
    handler(req=>bookLeadTrialForStaff(pool,{facilityId:facility(req),leadId:req.params.id,body:req.body})))
  app.post(`${base}/leads/:id/convert`,allow('members.edit'),handler(async req=>{
    if (req.body?.mode === 'invite' || req.body?.mode === 'trial') {
      if ((req.body.selections || []).some(item=>item.kind==='reserved') && !await canonicalAdminPermission(pool,req.canonicalAccess.userId,'scheduling.manage')) throw inputError('Scheduling permission is required to reserve a class.',403)
      return createLeadInvitation(pool,{facilityId:facility(req),leadId:req.params.id,userId:req.canonicalAccess.userId,body:req.body})
    }
    return convertLead(pool,{facilityId:facility(req),leadId:req.params.id,userId:req.canonicalAccess.userId,body:req.body})
  }))
  app.post(`${base}/leads/:id/trial`,allow('members.edit'),handler(req=>createLeadInvitation(pool,{
    facilityId:facility(req),leadId:req.params.id,userId:req.canonicalAccess.userId,body:{...req.body,mode:'trial'},
  })))
  app.get(`${base}/lead-registration/catalog`,allow('members.edit'),handler(req=>leadRegistrationCatalog(pool,facility(req))))
  app.get(`${base}/lead-registration/:id`,allow('members.edit'),handler(async req=>{
    const row=(await pool.query("SELECT * FROM account_invite WHERE id=$1 AND facility_id=$2 AND invite_type='lead_registration'",[id(req.params.id),facility(req)])).rows[0]
    if(!row) throw inputError('Invitation not found.',404)
    return invitationSummary(row)
  }))
  app.post(`${base}/lead-registration/:id/send`,allow('members.edit'),handler(req=>deliverLeadInvitation(pool,{facilityId:facility(req),inviteId:req.params.id,resend:true})))
  app.patch(`${base}/lead-registration/:id`,allow('members.edit'),handler(async req=>updateLeadInvitation(pool,{
    facilityId:facility(req),inviteId:req.params.id,body:req.body,
    canReserve:await canonicalAdminPermission(pool,req.canonicalAccess.userId,'scheduling.manage'),
  })))
  const invitationLoginLimit=rateLimit({windowMs:15*60*1000,max:20,standardHeaders:true,legacyHeaders:false,message:{success:false,message:'Too many sign-in attempts. Please try again later.'}})
  app.post('/api/signup/lead/:id/session',invitationLoginLimit,handler(req=>openLeadRegistration(pool,req.params.id,req.body)))
  app.post('/api/signup/lead/:id/complete',invitationLoginLimit,handler(req=>completeLeadRegistration(pool,req.params.id,req.body,{ip:req.ip,userAgent:req.get('user-agent')})))
  app.post('/api/signup/lead/:id/trial',invitationLoginLimit,handler(req=>bookLeadInvitationTrial(pool,req.params.id,req.body)))
  app.get(`${base}/january-schedule`,privateSummary,allow(['classes.view','members.view']),handler(req=>januaryReview(pool,facility(req))))
  app.post(`${base}/january-schedule/:id/move`,privateSummary,
    allow(['classes.view','members.view','members.edit','scheduling.manage']),schedulingScopeMiddleware(pool,'signup'),
    handler(req=>moveJanuary(pool,req.canonicalAccess,req.params.id,req.body)))
  app.get(`${base}/classes/schedule.pdf`,allow('classes.view'),handler(async (req,res)=>{
    const data=await loadScheduleExport(pool,facility(req))
    const pdf=await scheduleExportPdf(data)
    res.set({'Content-Type':'application/pdf','Content-Disposition':`attachment; filename="vortex-class-schedule-${data.asOf}.pdf"`,'Access-Control-Expose-Headers':'Content-Disposition','Cache-Control':'no-store'}).send(pdf)
  }))
  app.get(`${base}/classes`,allow('classes.view'),handler(req=>listClasses(pool,facility(req),req.query,{includeArchived:req.query.includeArchived==='true'})))
  app.get(`${base}/pricing/classes`,allow('pricing.view'),handler(async req=>{
    const result=await listClasses(pool,facility(req),req.query)
    return {...result,rows:result.rows.map(({id,formId,programsId,name,programName,isActive,monthlyPriceCents,costAmountCents,costUnit})=>({id,formId,programsId,name,programName,isActive,monthlyPriceCents,costAmountCents,costUnit}))}
  }))
  app.patch(`${base}/pricing/classes/:id`,allow('pricing.manage'),handler(req=>saveClassPrice(pool,facility(req),req.params.id,req.body)))
  app.get(`${base}/pricing/assignments`,allow('pricing.view'),handler(async req=>(await pool.query(`
    SELECT b.benefit_id AS "ruleId",b.scope_level AS "scopeLevel",b.scope_ref_id AS "scopeRefId",
      CASE WHEN b.scope_level='program' THEN p.display_name ELSE f.title END AS name
    FROM pricing_benefit_selection b
    LEFT JOIN programs p ON b.scope_level='program' AND p.id=b.scope_ref_id
    LEFT JOIN scheduling_form f ON b.scope_level='class' AND f.id=b.scope_ref_id
    LEFT JOIN program c ON c.id=f.program_id
    WHERE b.benefit_type='discount_rule' AND (p.facility_id=$1 OR c.facility_id=$1)
    ORDER BY b.scope_level,b.scope_ref_id,b.benefit_id`,[facility(req)])).rows.map(row=>({...row,ruleId:Number(row.ruleId),scopeRefId:Number(row.scopeRefId)}))))
  app.get(`${base}/classes/:id`,allow(['classes.view','members.view']),handler(req=>classDetail(pool,facility(req),req.params.id,req.query)))
  app.post(`${base}/classes`,allow('classes.manage'),handler(req=>saveClass(pool,facility(req),null,req.body)))
  app.put(`${base}/classes/:id`,allow('classes.manage'),handler(req=>saveClass(pool,facility(req),req.params.id,req.body)))
  app.patch(`${base}/classes/:id/drop-ins`,allow('classes.manage'),handler(req=>saveClassSetupDropIns(pool,facility(req),req.params.id,req.body)))
  app.get(`${base}/classes/:id/roster`,allow(['classes.view','members.view']),handler(req=>classRoster(pool,facility(req),req.params.id,req.query)))
  const scheduling=createSchedulingHandlers(pool)
  app.post(`${base}/enrollments`,allow(['members.edit','scheduling.manage']),schedulingScopeMiddleware(pool,'create'),scheduling.adminCreateSignup)
  app.patch(`${base}/enrollments/:id`,allow(['members.edit','scheduling.manage']),schedulingScopeMiddleware(pool,'signup'),scheduling.updateSignupStatus)
  app.patch(`${base}/groups/:id`,allow('scheduling.manage'),schedulingScopeMiddleware(pool,'group'),scheduling.updateSlotGroupMax)
}
