# Quickstart: Accounts and Public Profiles

**Feature**: 003-accounts-profiles | **Date**: 2026-12-17

Validation guide for milestone M2. Sections B and C are the acceptance check (spec SC-001, SC-002). Routes are in [contracts/http-api.md](./contracts/http-api.md).

## A. Prerequisites

- 001 complete; the development Compose stack with Mailpit (`docker compose -f deploy/compose.yaml -f deploy/compose.dev.yaml up -d`).
- Google and Discord OAuth test applications with redirect URLs for the development origin; client ids and secrets in `deploy/.env` (never committed).
- Check free RAM before starting Playwright; run it with one worker.

## B. Guest upgrade keeps the identity (acceptance, part 1)

```bash
bun run test --filter @chosen8/platform -- auth/guest-upgrade
```

Expected: the integration test creates a guest, attaches a record to its id, upgrades with email and password, and asserts `GET /api/me` returns the same `userId`, `isGuest: false`, and the record is still attached. Repeat with Google and Discord through Playwright against the providers' test accounts (manual if the providers block automation).

Manual check in a browser: open the site, choose Play, note the guest handle; open Settings, create an account; `GET /api/me` shows the same `userId`.

## C. Profile renders without JavaScript (acceptance, part 2)

```bash
bunx playwright test apps/web/tests/profile-nojs.spec.ts --workers=1
```

Expected: with JavaScript disabled, `/u/<handle>` shows handle, display name, avatar, join date and verified status; `/u/<HANDLE in other case>` redirects to the canonical handle; an unknown handle returns 404.

Also: `curl -s https://<domain>/u/<handle> | grep -E '<title>|og:title'` shows the handle.

## D. Email flows

1. Sign up with a new email; open Mailpit at `http://localhost:8025`; follow the verification link; `/api/me` shows `emailVerified: true`.
2. Request a password reset; follow the link; set a new password; a second browser's session is signed out.
3. Sign up with an existing email: the response looks the same as for a new one.

## E. Limits and handles

- Create 4 guests from one address within an hour: the 4th is refused.
- Fail sign-in 6 times within a minute: the 6th is refused.
- Try handles `admin`, `ab`, `9lives`, and an existing handle in different case: all refused with the right reason.
- Change handle twice in a row: the second is refused with the allowed date.

## F. Export and deletion

1. Export: the JSON file has `account`, `profile`, `signInMethods`, `sessions`, and no password hash or provider token.
2. Delete (after re-entering the password): sign-in fails, `/u/<handle>` returns 404, the handle cannot be claimed, and the automated test `privacy/deletion` confirms no personal field remains.

## G. Clean up

Stop the development stack and remove its volumes; delete test OAuth sessions and Mailpit data.
