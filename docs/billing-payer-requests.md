# Payer setup and payment requests

Account Billing & Enrollments → **Send billing request** previews the current family payer and their member email. Staff select months, classes/fees, and individual unpaid bills, edit the requested amount (including a partial payment), and edit an optional message before confirming the send. Changing the selection recalculates the amount; staff can then lower it. The message and saved bill descriptions appear in both the email and the authenticated payer page. The request works for an existing family member who has never signed in; it uses that member and family without creating another family or enrolling anyone again.

The email contains a seven-day setup link, login identifier, and temporary password. This temporary password belongs to the request, not to the portal account. Sending does not replace an existing password, create a charge, reserve a payment, or call Stripe. A successful resend with a new request key revokes older incomplete requests. Repeating the same send key does not send another email.

The payer signs in once to a request-scoped two-hour session, selects a permanent username and password, reviews family information, and completes missing information. The server checks the current family and payer on every action. The payer can correct their own profile and children for whom they have recorded legal authority; other adults are shown for review and must correct their own records. Existing birth dates require staff correction. Family details and the password update commit together. Staff/disabled identities cannot be reset through this public flow.

The payer then explicitly authorizes card storage, completes Stripe's card-only setup, returns to review the current amount, and confirms payment. Card setup uses the existing payer-revision receipts so delayed webhooks cannot undo a payer change. Only that request's successful setup may advance its own revision. The request is also checked before a revoked setup may change the default card.

Payment uses the existing canonical reserved balance Checkout service or the existing monthly invoice. Customized requests retain their selected charge IDs and original maximum amount. The payable amount is re-read before Checkout and can decrease as bills are paid, credited, or reserved; it never expands to unrelated bills or above the original request. Partial payments reserve and settle only the selected bills in service-date order, leaving their unpaid remainder owed. Existing invoice-owned bills and active payment reservations are excluded from custom selections; these must be paid or resolved through their existing collection flow. Household credit also caps the requested amount. Requests issued before customization was added retain their original balance/invoice behavior. An unfinished request can reopen its reserved Checkout without advertising a false zero balance. Stripe server responses verify the stored payment object, customer, currency, and amount before showing payment received; URL parameters never establish payment. Existing webhooks and reconciliation remain responsible for settling the canonical ledger and delivering receipts.

The public route is `/billing/request`. It bypasses automatic staff/member portal redirection, disables public page analytics, and sets no-index and no-referrer metadata. Setup and payment APIs require the request's scoped credential; it is not a normal Member Portal or staff token. Authentication is rate limited. Secrets are never returned to the staff UI or written to billing activity. The email is classified as both financial and account-security-sensitive mail, with billing replies routed to the monitored billing mailbox.

## Deployment

Apply `893_billing_payer_requests.sql` and `894_billing_payer_request_selection.sql` (included in the deploy application migration list) before deploying the new backend and frontend. These create the request table, bind optional setup receipts to their originating request, and persist the selected bill descriptions and admin message. Migration 894 is additive and leaves existing requests with a NULL selection for compatibility. It depends on the existing `890_family_enrollment_requests.sql` payer revision/card setup contract. The feature uses existing Stripe, SMTP, application URL, and invitation encryption settings; no new credentials are needed.

No production request or email was sent during implementation.

## Verification

- PostgreSQL: `BILLING_TURNOVER_TEST_DATABASE_URL=postgresql://localhost/vortex_billing_test node --test backend/billing/__tests__/billingPayerRequests.postgres.test.js`
- Browser/API/database rehearsal with injected email and Stripe: `BILLING_TURNOVER_TEST_DATABASE_URL=postgresql://localhost/vortex_billing_test npx playwright test tests/e2e/billing-payer-request.spec.ts --workers=1`
- Staff preview: `npx playwright test tests/e2e/customer-billing.spec.ts --grep 'staff preview' --workers=1`
- Existing family card provider regression: `NEW_ADMIN_TEST_DATABASE_URL=postgresql://localhost/vortex_new_admin_dev node --test backend/newAdmin/__tests__/familyEnrollmentRequests.postgres.test.js`

Database tests create and remove disposable local schemas. No customer is contacted or charged by these checks.
