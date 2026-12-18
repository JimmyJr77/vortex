# Vortex follow-up newsletters

Open `preview.html` to switch between the post-inquiry and post-trial versions and desktop/mobile layouts. Every program description, schedule, tuition amount, discount tier, and pricing example supplied in the request is included. Fit & Flip remains ages 7+, with no January note.

## Subjects

- Post inquiry: **Welcome to Vortex | Find your athlete’s next step**
- Post trial: **Thanks for trying Vortex | Let’s keep the progress going**

## Files

- `post-inquiry-email.html`: newsletter for families who have inquired; primary action books a free trial.
- `post-trial-email.html`: newsletter for families who have attended a trial; primary action enrolls.
- `post-inquiry-email.txt` and `post-trial-email.txt`: editable plain-text versions.
- `vortex-info-packet.pdf`: two-page web copy of the supplied Illustrator flyer. Text remains vector. Background images are compressed for download. The original `.ai` file is untouched.
- `assets/`: logo, enrollment QR code, and the supplied wordmark artwork.

## Hosting and sending

The HTML uses publicly hosted HTTPS assets on `email-assets.vortexathletics.com`. The flyer, logo, and QR image were uploaded to a dedicated Cloudflare R2 bucket named `vortex-email-assets`. Each URL includes a content hash for durable caching. The PDF download includes an attachment filename. `hosting.json` records exact URLs, SHA-256 checksums, public response status, and verification times. Existing website pages and deployment were not changed.

The HTML is an email template, not a sent message. It uses tables, inline styles, mobile styles, and an Outlook width fallback. Browser previews were checked; delivery through an email provider and rendering in actual Gmail, Outlook, and Apple Mail clients have not been tested. Import the appropriate HTML into the sending platform; include its native recipient-specific unsubscribe/preferences footer for campaign sending.

## What the campaign tags track

Website links use source `vortex_follow_up`, medium `email`, and separate campaigns `post_inquiry_follow_up` and `post_trial_follow_up`. Link placement is recorded in `utm_content`. These labels contain no recipient information. The existing website analytics and acquisition code capture campaign attribution when analytics consent is enabled. Reports can distinguish traffic and attributed trial or paid-class-checkout outcomes between the two email versions, subject to consent and the site’s session attribution limits.

Campaign tags do not identify who was sent an email, prove delivery, identify an individual click, or automatically mark a specific recipient as converted. Direct PDF requests and scans of the original enrollment QR code do not pass through the website analytics flow. The QR still opens the original generic enrollment URL.

For individual sending history, the next application feature should record a recipient-specific send, its template version and provider message ID, exact timestamp and sender, delivery status, tracked-link events, and confirmed booking/enrollment outcomes. Provider callbacks and recipient-specific opaque link tokens are required for automatic status updates. Never put names or email addresses in tracking URLs.

All ages, prices, and schedules follow the user’s supplied packet. As requested, Fit & Flip is ages 7+ and there is no January note.
