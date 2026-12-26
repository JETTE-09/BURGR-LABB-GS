# BURGR LABB customer push notifications

This Worker is an external notification boundary. It does not require Firebase Blaze, Cloud Functions, or a Firebase billing upgrade. Firebase remains the source of truth for staff identity and business records; Cloudflare D1 stores only opaque customer routing IDs, consent state, one-time pairing hashes, and an idempotent delivery outbox.

## Current implementation scope

- Staff pairing endpoint verifies the Firebase ID token through Firebase Identity Toolkit and reads the customer profile through Firestore REST using that same user token. Firestore Security Rules remain authoritative.
- Pair links contain a cryptographically random, one-time token; only its SHA-256 hash is stored in D1 and it expires after 15 minutes.
- Customer opt-in page clearly explains the purpose before asking for browser permission. It requests push permission only after a customer presses the opt-in button.
- The Worker verifies an active Web Push subscription against the OneSignal REST API before recording consent.
- The only implemented business event is a completed Sales order. The Worker independently re-reads the canonical Sales record and requires status=completed and a linked guestId; client-supplied message content is never trusted.
- A D1 unique event key prevents duplicate enqueue. OneSignal receives the same idempotency key. A scheduled Worker retries pending delivery.
- No customer name, email, phone, order amount, or message body is stored in D1. OneSignal external IDs are HMAC-derived opaque identifiers.
- Customers can revoke consent through the Worker endpoint using their claimed pairing link as a consent-management credential, even after the 15-minute opt-in window; staff cannot silently opt customers in.

## Required Cloudflare and OneSignal setup

1. Create a Cloudflare D1 database named `burgr-labb-customer-push`; replace the placeholder database_id in `wrangler.toml`.
2. Run `wrangler d1 execute burgr-labb-customer-push --file=workers/customer-push/schema.sql`.
3. Create a OneSignal Web Push app. Configure the exact Worker customer origin as the allowed site origin and use HTTPS.
4. Set the real OneSignal App ID in `wrangler.toml`.
5. Set Worker secrets (never commit these values):
   - `FIREBASE_API_KEY`: Firebase Web API key for the existing `burgr-labb-gs` project (used only to validate ID tokens with Identity Toolkit).
   - `ONESIGNAL_REST_API_KEY`: OneSignal REST API key.
   - `CUSTOMER_ID_SECRET`: random high-entropy secret used for HMAC customer identifiers.
6. Deploy the Worker to a development-only Cloudflare environment and confirm `/health` before enabling PWA calls.
7. Configure the OneSignal service worker files and exact Worker origin in OneSignal. Do not use the Firebase Hosting origin for customer subscriptions unless OneSignal has explicitly approved that origin.
8. Integrate the staff pairing endpoint into the CRM customer profile and call `/api/events/order-completed` only after the POS completion transaction has committed. Send the current Firebase ID token in the Authorization header. Never block or roll back a completed sale if notification delivery is unavailable.
9. Complete real-device opt-in, opt-out, duplicate-event, retry, and delivery tests using a consenting test customer account before marking Section 4 requirement 8 complete.

## Endpoints

- `GET /health` — service health only.
- `POST /api/pair` — authenticated staff request with `{ "guestId": "..." }`; returns a short-lived customer link.
- `GET /subscribe?token=...` — customer-facing opt-in page.
- `POST /api/claim` — validates a one-time pairing link and returns the opaque OneSignal external ID.
- `POST /api/consent` — verifies the OneSignal Web Push subscription server-side and records explicit consent.
- `POST /api/revoke` — records revocation for a still-valid pairing link.
- `POST /api/events/order-completed` — authenticated staff event request with `{ "orderId": "..." }`; re-reads the completed Sales record before enqueueing.

## Important deployment blockers

The Worker is not live until a Cloudflare account, D1 database, OneSignal app, app ID, and secrets are configured. The Worker serves the OneSignal root-scope service-worker script required for web push. The PWA event hooks and CRM pairing UI are intentionally not represented as complete in this initial backend slice. No live notifications are sent by this repository change alone. Firebase project settings, billing, Firestore rules, and production hosting are not changed by this Worker.
