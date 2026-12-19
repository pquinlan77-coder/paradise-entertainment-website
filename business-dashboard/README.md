# Migraine SITREP private business dashboard

This is a **deployment-ready starter**, not an already deployed login portal. Public website remains on GitHub Pages. Cloudflare Workers + Cloudflare Access host and secure this separate dashboard.

## Security model
- The Worker **fails closed** unless Cloudflare Access authenticated the request. Configure **Worker-level Access for all production and preview hostnames** in Cloudflare Workers & Pages → Worker → Access → Protect this Worker behind Access. Restrict authentication to the single permitted email, with MFA.
- The Worker checks the signed-in email against `ALLOWED_EMAIL` on every request. Never store App Store API keys, Google JSON credentials, or vendor numbers in this public repository or in browser JavaScript.
- API requests and HTML responses are private/no-store; no health, migraine episode, or patient data flows through the dashboard.
- Change the `ALLOWED_EMAIL` account in `wrangler.jsonc` only if authorized. Use least-privilege provider access.

## Deploy
1. Create a Cloudflare account and connect this dashboard to a Cloudflare Worker (separate from GitHub Pages). In this folder run `npm install` and `npx wrangler login` then `npm run deploy` (requires Node.js).
2. **Immediately enable Cloudflare Access at Worker level for production + previews** and restrict login to your email. The code refuses unauthenticated requests in the meantime. Do not disable the Access policy.
3. Optionally route `dashboard.paradiseentertainmentnwfl.com` to the Worker **after** the domain is configured with Cloudflare and the Access policy is enforced. No public DNS or website navbar changes are made by this project.
4. Enable the Google Analytics Data API on a Google Cloud project; create a service account. Grant its service account email **Viewer** to GA4 property **571027697** (in GA4 Property Access Management). Then set its full JSON credential using `npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON`. JSON should be pasted into the secret prompt, never committed.
5. In App Store Connect, an authorized Account Holder/Admin can issue a role-scoped App Store Connect API key with access to Sales reports. Collect the **Issuer ID**, **Key ID**, **Vendor Number**, and the original downloaded .p8 key securely. Set each separately with `npx wrangler secret put APPLE_ISSUER_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`, `APPLE_VENDOR_NUMBER`. Never share the private key in chat or GitHub.
6. Open the Access-protected dashboard and verify actual GA4 and Apple daily results. Apple daily reports can be delayed. App Store units and estimated proceeds differ from payouts; proceeds with multiple currencies are **not summed into one currency**.

## Included in version 1
- Last seven complete days: GA4 active users, page views, traffic sources, top pages, click event counts.
- App Store Connect daily Sales Summary (two days prior): app-specific units and proceeds per currency, only when the API is configured and the report exists.
- Clear disconnected/error states; no made-up numbers; secure access enforcement.

## Limitations
- Needs Cloudflare deployment, configured Cloudflare Access, service account permission, and Apple credentials before live reporting works.
- Google Analytics website measurements are consent-dependent. An ATM QR scan isn't automatically a unique visitor; CTA click isn't an Apple purchase.
- Apple financial figures in this first version are **daily report estimates**, not bank deposits or monthly revenue forecasts.
- For Facebook campaign attribution, links must actually reach a GA4-tagged page and users must allow analytics; direct-to-App-Store redirects should be measured separately with Apple's campaign tokens.

Official docs: https://developers.cloudflare.com/workers/configuration/cloudflare-access/ | https://developers.google.com/analytics/devguides/reporting/data/v1 | https://developer.apple.com/documentation/AppStoreConnectAPI/GET-v1-salesReports
