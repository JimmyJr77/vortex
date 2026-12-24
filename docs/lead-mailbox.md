# Team email in Leads and CRM

The portal uses one Gmail mailbox for one Vortex facility. No credentials are needed to review saved conversations, edit templates or manage preferences. Synchronization and Gmail sending are separately controlled. Keep both switches off during rehearsal.

## Connect the team mailbox

### One-time setup for Vortex administrators

1. In the organization's Google Cloud project, [enable the Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com). In Google Auth Platform configure the app and select an audience that permits the team account. If the project is part of the same Google Workspace organization, use the internal audience.
2. In [Google Auth Platform clients](https://console.cloud.google.com/auth/clients), create a **Web application** OAuth client. Add this exact authorized redirect URI, without a trailing slash.

   `https://vortex-backend-qybl.onrender.com/api/lead-mailbox/google/callback`

3. On the Vortex backend in Render, save the client ID and secret as `LEAD_MAIL_CLIENT_ID` and `LEAD_MAIL_CLIENT_SECRET`. Keep them in server secrets. Avoid pasting any password, refresh token or client secret into a chat, commit, ticket or portal form. Leave `LEAD_MAIL_REFRESH_TOKEN` unset for browser authorization. Redeploy the backend to load configuration changes.
4. In the admin portal, open **Leads → Inbox → Connect Google account**. Choose **team@vortexathletics.com** in the Google window and grant read and send access. Close the window after confirmation. Select **Check connection** if the inbox has not refreshed, then **Sync mailbox**.
5. Label relevant admissions conversations in Gmail with **Vortex Leads**. This includes older threads and conversations initiated entirely in Gmail. Keep unrelated mail outside the label. Use a Gmail filter for known admissions traffic if desired.

The [Google web server flow](https://developers.google.com/identity/protocols/oauth2/web-server#offline) requests offline access and only the [Gmail read and send scopes](https://developers.google.com/workspace/gmail/api/auth/scopes) `gmail.readonly` and `gmail.send`. The read scope technically permits access to all mail. Vortex limits its imports as described below. The portal checks the primary mailbox address, facility 1, and the name and ID of **Vortex Leads** (`Label_1`). If the label is deleted or renamed, restore the original label or review its binding before reconnecting. A new authorization request supersedes any previous window. Each request expires after ten minutes and can be used once.

### Backend settings

| Variable | Value |
| --- | --- |
| `LEAD_MAIL_CLIENT_ID`, `LEAD_MAIL_CLIENT_SECRET` | Google web OAuth client credentials |
| `LEAD_MAIL_OAUTH_KEY` | Optional separate secret of at least 32 bytes. Otherwise the backend derives a dedicated encryption key from its production `JWT_SECRET`. Reconnect after key rotation. |
| `LEAD_MAIL_AUTO_SYNC` | Defaults to off. Set to `true` for a background sync every two minutes |
| `LEAD_MAIL_SEND_ENABLED` | Defaults to off. Set to `true` to allow staff-reviewed sends |
| `CRM_FOLLOW_UP_API_ORIGIN` | Public HTTPS backend origin for preference links. Defaults to the production Vortex API |

Existing service-managed connections using `LEAD_MAIL_REFRESH_TOKEN` still use the explicitly configured `LEAD_MAIL_FACILITY_ID`, `LEAD_MAIL_LABEL_ID` and `LEAD_MAIL_ADDRESS`. Their credentials remain managed in Render. The portal does not replace or revoke an environment-managed token.

The existing SMTP follow-up review uses its own `CRM_FOLLOW_UP_ENABLED` setting. The overall email kill switch and lead follow-up kill switch apply to Gmail sends too.

## Initial verification

Use a controlled test address and an isolated facility. Confirm database migrations 891, 895, 898, 899 and 900 have run with their prerequisites. In **Leads → Inbox**, run **Sync mailbox** while sending is disabled. Verify that an admissions thread appears once and an unrelated thread stays out. Check Unmatched as a mailbox reviewer. Link an inquiry to its exact saved contact or verify the adult sender and create a new inquiry. This action creates no login, member, guardian rights or billing record.

After verifying the sender and audience, enable staff-reviewed sends. On the controlled thread, confirm the reply appears in Gmail Sent with the correct conversation and attachments. Reply from the test address and sync again. Confirm the incoming message appears once in the family timeline and raises a reply task. Use the footer to opt out at the test address and verify Leads, CRM and newsletter delivery agree. The older branded inquiry and trial emails remain in CRM. Review and approve each new starter draft before staff use it.

## Operational boundaries

- Mail access requires `members.view`, `members.edit` and `marketing.manage`. Unmatched review, template approval, connecting and disconnecting Gmail also require `admin_access.manage`. Read status and reply flags are shared by Vortex staff and do not change Gmail's read flags.
- Initial sync imports labeled conversations. The importer can also match previously recorded CRM sends in the team mailbox by the exact outgoing message ID and recipient. Later passes follow Gmail history for the label and already connected threads, including portal sends and replies sent directly in Gmail. A stale history cursor triggers a fresh scan. New conversations started entirely outside the portal need the admissions label. To restore missed conversations, label them and sync. Durable message identifiers prevent duplicate copies.
- Verified household ownership takes precedence when staff previously linked an inquiry elsewhere. Conflicting links pause email until reviewed. Linking correspondence never grants portal access, changes guardianship or creates a member account.
- A direct response to the latest unanswered incoming question is available to an adult contact with unknown consent. This does not opt them into follow-ups. Optional templates and new outreach require recorded permission. A preference update or new reply after review can block a send. Opt-outs and delivery suppressions apply to the individual address. Service and account notices remain separate. Vortex adds its own preferences footer to outgoing messages sent by the portal. Emails composed directly in Gmail use Gmail's signature settings.
- Unsupported or oversized attachments stay in Gmail with a notice in the portal. Supported file types are PDF, JPEG, PNG and UTF-8 plain text. The limit is three files totaling 4 MiB per message, including approved template files. The server checks signatures and names and forces download. File checks do not constitute an antivirus scan. Multi-recipient messages, drafts, trash and spam stay outside the portal.
- A sent status means the mail provider accepted the request. Review ambiguous results in Gmail Sent before sending a new message. Retry the same reviewed request using its original request ID. A new ID creates a separate send attempt.
- Disable sending immediately with `LEAD_MAIL_SEND_ENABLED=false`. Disable periodic sync separately. For a portal connection use **Disconnect Gmail** to remove the encrypted credential, cancel pending authorizations and request Google revocation. If revocation fails, remove app access in the [team Google account](https://myaccount.google.com/connections). For an environment-managed connection revoke the Google grant and remove the refresh token in Render. Existing records and consent history remain available.


## Copy team email to matched KIN contacts

Set `LEAD_KIN_MIRROR_EMAIL=true` and `LEAD_KIN_NOTE_USER_ID` to an existing KIN user in the configured location. KIN attributes automated notes to this user. The private integration needs `notes.write`, `contacts.readonly`, and `opportunities.readonly`. The email copy is attached only after the Vortex inquiry and the existing KIN contact match the same address. Lead records flow from KIN to Vortex.


## Leads texts and KIN lane order

Set `LEAD_TWILIO_FACILITY_ID` to the Vortex facility ID. Render needs `TWILIO_ACCOUNT_SID`, the Vortex SMS number in `TWILIO_FROM_NUMBER` (or a dedicated `LEAD_TWILIO_FROM_NUMBER`), and either `TWILIO_API_KEY_SID` with `TWILIO_API_KEY_SECRET` or `TWILIO_AUTH_TOKEN`. Confirm the sending number is enabled for the intended SMS traffic. The conversation history labels KIN and Twilio separately. Staff send via Twilio after confirming the recipient agreed to receive texts. Set `LEAD_KIN_MIRROR_TWILIO=true` to log new Twilio texts as notes on an existing, verified KIN contact using the same note author. This does not initiate another SMS.

To mirror lane order, configure `LEAD_KIN_LAYOUT_USER_ID` with the Vortex admin who owns the shared order and `LEAD_KIN_LAYOUT_TOKEN` with a separate private integration that has `pipelines.write`. The reorder only accepts recognized stage names in the configured Sales Pipeline. It keeps every KIN stage ID and can add a Vortex stage when it is shown for the first time. The KIN pipeline API has no visibility setting for an existing board column. Hiding one in Vortex leaves the KIN stage in place.

## Updates from the KIN sales pipeline

After migration 907 the worker reads the configured location and `LEAD_KIN_PIPELINE_ID` at startup and every five minutes. The visible sales board refreshes each minute when idle. Switch the opportunity filter from **Open opportunities** to **All opportunities** to check closed deals. The newest opportunity per contact determines the lane and status independently. Unrecognized lane names appear in **Needs Update**. The worker creates new inquiries only for open opportunities and catches up on previously linked deals in every status.

The sync uses the existing contact ID to refresh lead names, email, phone, tags, business, opportunity name, source and expected close date. It skips archived and merged registrations and avoids overwriting member profiles or matching an edited contact to a different household. A local card edit lasts until the corresponding KIN value changes. A KIN win does not create a Vortex enrollment, charge or login. A confirmed Vortex enrollment takes precedence on the board.

Set `LEAD_KIN_TRIAL_CALENDAR_IDS` to comma-separated trial and assessment calendar IDs for an exact selection. Otherwise the worker recognizes trial, free class and assessment calendar names. With calendar read access it reconciles the next 90 days directly, using the [HighLevel calendar events API](https://marketplace.gohighlevel.com/docs/ghl/calendars/get-calendar-events/). If calendars are unavailable, Vortex uses [contact appointments](https://marketplace.gohighlevel.com/docs/ghl/contacts/get-appointments-for-contact/) and identifiable events returned by [opportunity search](https://marketplace.gohighlevel.com/docs/ghl/opportunities/search-opportunities-advanced/) are available. Upcoming booked, new and confirmed appointments appear in facility time. Reschedule or cancel KIN appointments in KIN. They do not reserve seats or record attendance in Vortex.
