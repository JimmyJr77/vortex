import rateLimit from 'express-rate-limit'
import {applyExistingAccountCredit} from './existingAccountCredit.js'
import { requireAdminFacilityScope } from './adminFacilityScope.js'
import {
  previewBillingPayerRequest, sendBillingPayerRequest, authenticateBillingPayerRequest,
  loadBillingPayerRequest, completeBillingPayerProfile, billingPayerRequestCard,
  billingPayerRequestCheckout, confirmBillingPayerRequestPayment,
} from './billingPayerRequests.js'

export function registerBillingPayerRequestRoutes(app,pool,{jwtSecret,requirePermission,dependencies={}}) {
  const scope=req=>({familyId:Number(req.params.familyId),facilityId:requireAdminFacilityScope({facilityId:req.platformAuth?.user?.facility_id})})
  const handle=run=>async(req,res)=>{
    res.setHeader('Cache-Control','no-store, max-age=0')
    res.setHeader('Referrer-Policy','no-referrer')
    try {
      if(req.params.requestId&&!/^[1-9][0-9]{0,14}$/.test(req.params.requestId))return res.status(400).json({success:false,message:'Invalid billing request.'})
      res.json({success:true,data:await run(req)})
    } catch(e){
      const status=e.statusCode??(e.code==='23505'?409:500)
      if(status>=500)console.error('[billing-payer-request]',e.code||e.name)
      res.status(status).json({success:false,message:status===500?'Unable to complete this billing request. Please try again.':e.message})
    }
  }
  app.get('/api/admin/customer-billing/families/:familyId/payer-request-preview',
    ...requirePermission(pool,jwtSecret,'billing.manage'),handle(req=>previewBillingPayerRequest(pool,scope(req),dependencies)))
  app.post('/api/admin/customer-billing/families/:familyId/payer-requests',
    ...requirePermission(pool,jwtSecret,'billing.manage'),handle(req=>sendBillingPayerRequest(pool,{
      ...scope(req),...req.body,actorUserId:req.platformAuth?.user?.id,requestKey:req.get('Idempotency-Key'),
      // Scope always comes from authenticated server context.
      ...scope(req),
    },dependencies)))
  app.post('/api/admin/customer-billing/families/:familyId/apply-existing-credit',
    ...requirePermission(pool,jwtSecret,'billing.manage'),handle(req=>applyExistingAccountCredit(pool,{
      ...req.body,...scope(req),actorUserId:req.platformAuth?.user?.id,requestKey:req.get('Idempotency-Key'),
    },dependencies)))
  const loginLimiter=rateLimit({windowMs:15*60*1000,max:20,standardHeaders:true,legacyHeaders:false,
    message:{success:false,message:'Too many temporary sign-in attempts. Try again in 15 minutes.'}})
  const sessionLimiter=rateLimit({windowMs:15*60*1000,max:120,standardHeaders:true,legacyHeaders:false})
  const auth=req=>({requestId:Number(req.params.requestId),sessionToken:String(req.get('Authorization')||'').replace(/^Bearer /,'')})
  app.post('/api/billing/payer-requests/:requestId/authenticate',loginLimiter,handle(req=>authenticateBillingPayerRequest(pool,{...req.body,requestId:Number(req.params.requestId)})))
  app.get('/api/billing/payer-requests/:requestId',sessionLimiter,handle(req=>loadBillingPayerRequest(pool,auth(req),dependencies)))
  app.post('/api/billing/payer-requests/:requestId/profile',sessionLimiter,handle(req=>completeBillingPayerProfile(pool,auth(req),req.body||{})))
  app.post('/api/billing/payer-requests/:requestId/card',sessionLimiter,handle(req=>billingPayerRequestCard(pool,auth(req),req.body||{},dependencies)))
  app.post('/api/billing/payer-requests/:requestId/checkout',sessionLimiter,handle(req=>billingPayerRequestCheckout(pool,auth(req),req.body||{},dependencies)))
  app.post('/api/billing/payer-requests/:requestId/confirm-payment',sessionLimiter,handle(req=>confirmBillingPayerRequestPayment(pool,auth(req),dependencies)))
}
