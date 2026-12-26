# BURGR LABB customer push notifications

This repository contains the Cloudflare Worker that handles opt-in customer order notifications for BURGR LABB.

## Deployment and architecture

- Worker: `burgr-labb-customer-push`
- Public Worker origin: `https://burgr-labb-customer-push.jette-zuniega.workers.dev`
- Cloudflare D1 database: `burgr-labb-customer-push`
- Firebase project: `burgr-labb-gs`
- Store: `burgr-labb`
- Scheduled retry: every 5 minutes; up to 8 attempts per pending event.

The Worker is deployed. Its D1 binding, non-secret environment variables, and cron trigger are configured in `wrangler.toml`. The OneSignal REST API key, Firebase Web API key, and customer-ID HMAC secret are runtime secrets and must never be committed.

Firebase remains the source of truth for staff identity and business records. Firestore Security Rules remain authoritative. D1 stores opaque customer routing IDs, consent state, one-time pairing-token hashes, and an idempotent delivery outbox.

## Implemented safeguards and behavior

- Staff pairing verifies the Firebase ID token and reads the customer profile through Firestore REST using that same user token.
- Pair links use cryptographically random one-time tokens. Only SHA-256 hashes are stored in D1; links expire after 15 minutes.
- The customer opt-in page explains the notification purpose before requesting browser permission. Permission is requested only after the customer chooses to opt in.
- The Worker checks for an active OneSignal Web Push subscription before recording consent.
- The implemented business event is a completed Sales order. The Worker re-reads the canonical Sales record, requires `status=completed`, and requires a linked `guestId`. Client-supplied message content is not trusted.
- A unique D1 event key prevents duplicate enqueueing. A stable UUIDv5 idempotency key is sent to OneSignal.
- Pending deliveries are retried by the scheduled handler, with a maximum of 8 attempts. Retry requests reuse the same deterministic UUIDv5 OneSignal idempotency key for the logical order event.
- Successful delivery is recorded only when OneSignal returns a notification ID. An HTTP success without a notification ID is not treated as confirmed delivery.
- Customers can revoke consent through their claimed pairing link. Revocation is persisted server-side before the browser SDK is asked to opt out, all queued pending events for that customer are marked skipped, and consent is rechecked immediately before each provider send. A provider request already in flight cannot be recalled. Staff cannot silently opt customers in.
- D1 does not store customer names, email addresses, phone numbers, or order amounts. OneSignal external IDs are HMAC-derived opaque identifiers.

## Runtime secrets

Configure these secrets in the Cloudflare Worker environment. Never put their values in this repository or in GitHub workflow files.

- `FIREBASE_API_KEY` — Firebase Web API key for Identity Toolkit ID-token verification.
- `ONESIGNAL_REST_API_KEY` — OneSignal REST API key.
- `CUSTOMER_ID_SECRET` — high-entropy secret used to derive opaque customer identifiers.

The deployed Worker must have all three secrets configured. The GitHub deployment workflow also requires repository Actions secrets:

- `CLOUDFLARE_API_TOKEN` — scoped Cloudflare API token with permission to deploy Workers.
- `CLOUDFLARE_ACCOUNT_ID` — Cloudflare account ID containing the Worker and D1 database.

## Current hardening rollout status

The hardened Worker source is synchronized with the standalone deployment repository and its automated syntax/regression workflow passes. The live Worker has not yet been updated with these latest hardening changes: deployment remains intentionally manual. Run **Actions → Deploy customer push Worker → Run workflow** from the latest `main` revision in the standalone repository after reviewing the successful test workflow. The deploy workflow runs the same regression tests again before publishing. A passing test workflow alone is not proof that the live Worker has been updated.

## GitHub Actions deployment

The workflow at `.github/workflows/deploy-worker.yml` is manual-only. It deploys the Worker when an authorized maintainer runs **Actions → Deploy customer push Worker → Run workflow**. It does not automatically deploy on every commit.

Before using it, add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` under the repository's **Settings → Secrets and variables → Actions**. The workflow does not create, reset, or migrate the D1 database.

For a local deployment, run from this directory:

```sh
npx wrangler@latest deploy
```

## Endpoints

- `GET /health` — service health check.
- `POST /api/pair` — authenticated staff request with `{ "guestId": "..." }`; returns a short-lived customer link.
- `GET /subscribe?token=...` — customer-facing opt-in page.
- `POST /api/claim` — validates a pairing link and returns the opaque OneSignal external ID.
- `POST /api/consent` — verifies an active OneSignal Web Push subscription and records explicit consent.
- `POST /api/revoke` — records customer consent revocation.
- `POST /api/events/order-completed` — authenticated staff event request with `{ "orderId": "..." }`; re-reads the completed Sales record before enqueueing.

## D1 schema

The schema is in `schema.sql`. The existing deployed database is already configured in `wrangler.toml`. Do not run destructive database commands or recreate the database during routine deployment.

## Integration status and testing

The Worker backend is deployed and a real completed-order notification has been verified end to end on the consenting customer device. The D1 outbox was marked sent without an error, OneSignal reported one successful downstream delivery, and the user confirmed the notification appeared on the device. This operational test does not replace regression testing for retry, revocation, and permission-denial safeguards.

Verify with a consenting test customer account:

1. Staff pairing and one-time link expiry.
2. Customer opt-in and server-side subscription verification.
3. Completed-order event authorization and canonical Firestore status check.
4. Duplicate event handling and stable OneSignal idempotency (automated regression test).
5. Scheduled retry behavior and attempt ceiling (automated regression tests).
6. Customer revocation and suppression of queued/subsequent sends (automated regression test).
7. Browser permission denial must leave the pairing token unclaimed and must not record consent (automated regression test).

Automated hardening tests use an in-memory D1 test double and mocked provider responses; they do not connect to or write to the live D1 database, OneSignal app, or Firestore. Never use real customer data for test notifications without the customer's consent. Never block or roll back a completed sale if notification delivery is unavailable.
