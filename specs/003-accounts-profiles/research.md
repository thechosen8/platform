# Research: Accounts and Public Profiles

**Feature**: 003-accounts-profiles | **Date**: 2026-12-17

Library names, plugin names and hooks below come from the research notes and the architecture draft and are not verified. Confirm each at install time; pin exact versions.

## R1. Authentication library

- **Decision**: Better Auth with its Drizzle adapter, mounted in the Hono server under `/api/auth/*`. Built-in email and password, email verification, password reset, social providers (Google, Discord), account linking, and an anonymous-user plugin for guests.
- **Rationale**: Named in the constitution. The research notes Lucia is deprecated (now a guide) and Auth.js is in maintenance mode. Better Auth has Hono and Drizzle adapters and a reported Bun smoke test in its CI.
- **Alternatives considered**: Write sessions ourselves (more security-sensitive code to own); Auth.js (maintenance mode).
- **Risk**: the research reports Vercel acquired Better Auth in July 2026 (unverified); watch for licence or governance changes. The library is MIT; our data stays in our database, so a migration away is a code change, not a data loss.
- **Check at install time**: the anonymous plugin's name and the hook that runs when an anonymous user links a real account (the draft calls it an "account-link callback"); whether linking keeps the anonymous user's id or creates a new user and calls the hook with both ids. **If it creates a new user, the hook must move every guest-owned record to the new id inside one transaction, or the plan must switch to upgrading the anonymous user row in place.** This is the main technical risk for SC-001 and is checked first (tasks, first story).

## R2. Guest identity

- **Decision**: A guest is a normal `user` row created by the anonymous plugin, with a `profiles` row where `is_guest = true` and a generated handle `guest-` + 6 random base32 characters. Guest creation is rate-limited per IP (3/hour) in Redis.
- **Rationale**: One identity table for guests and accounts makes "same identity after upgrade" structural: other tables reference `user.id` whatever the account type.
- **Alternatives considered**: Client-side guest ids that are swapped for a user on upgrade (every table would need a migration step at upgrade).

## R3. Handles

- **Decision**: Stored as typed (`handle`) plus a unique index on `lower(handle)`. Format `^[A-Za-z][A-Za-z0-9_-]{2,19}$`. Reserved list in `packages/platform/src/handles/reserved.ts` (platform words, staff roles, route names such as `api`, `ws`, `settings`). Released handles go into `handle_holds` with `held_until`.
- **Rationale**: ASCII-only removes Unicode look-alike attacks; the expression index enforces case-insensitive uniqueness in the database, so concurrent claims cannot both succeed.

## R4. Avatars

- **Decision**: An in-house deterministic SVG generator in `packages/ui-kit/src/avatar/` (pure function of the user id): an 8×8 mirrored glyph pattern plus the handle's first letter, colours from a fixed palette checked for contrast. No uploads.
- **Rationale**: Generated avatars at launch are a review correction; an in-house generator is small, has no licence questions for the artwork, and can follow the identity-not-by-colour rule (constitution VIII).
- **Alternatives considered**: DiceBear and similar libraries (good, but each art style has its own licence to check; more than needed); Gravatar (sends a hash of the email to a third party; against data minimisation).

## R5. Transactional email

- **Decision**: A `Mailer` interface in `packages/platform/src/mail/` with two implementations: SMTP (works with nearly every provider) and a development one that sends to a local Mailpit container in the development Compose file. Emails are plain text plus simple HTML, written in-house.
- **Rationale**: The review added a transactional email provider but did not choose one. SMTP keeps the provider swappable.
- **Open item (owner)**: choose the provider and set up the sending domain's SPF, DKIM and DMARC records before deployment. This does not block development or tests.
- **Check at install time**: the SMTP library's behaviour on Bun (for example nodemailer), or use the provider's HTTP API through `fetch` if SMTP on Bun is unreliable.

## R6. Server-rendered profiles

- **Decision**: SvelteKit route `apps/web/src/routes/u/[handle]/+page.server.ts` loads the profile through the typed API client over the internal network and renders HTML; the page works with JavaScript off and adds `<title>`, description and Open Graph tags. Non-canonical case redirects (301) to the canonical handle.
- **Rationale**: The constitution chooses SvelteKit with server-rendered public pages; M2's acceptance check requires rendering without JavaScript.

## R7. Account deletion and export

- **Decision**: Deletion runs one transaction: delete `session`, `account`, `verification` rows; null out email and name on `user` and set `deleted_at`; delete the `profiles` row; insert a `handle_holds` row for 90 days. Records owned by other features reference `user.id` and keep pointing at the tombstoned user, which displays as "deleted player". Export is a JSON file built by asking each registered exporter (`packages/platform/src/privacy/exporters.ts`) for its section; 003 registers `account`, `profile`, `signInMethods`, `sessions`.
- **Rationale**: Keeping the tombstoned `user` row keeps foreign keys and rating history intact (constitution V) while removing personal data. A registry of exporters lets later features add their data without editing this feature (FR-026).
- **Alternatives considered**: Hard-deleting the user row with cascades (would delete other players' match records); Better Auth's own delete-user endpoint alone (confirm whether it supports a soft-delete hook; if it does, use it as the entry point and run the transaction in its hook).

## R8. Rate limits

- **Decision**: Redis token buckets in `packages/platform/src/ratelimit.ts` for guest creation (3/h per IP), sign-in (5/min per IP and per account), verification resend (1/min per account). The full rate-limit set is 007.
- **Rationale**: These three protect this feature's own endpoints from launch; Better Auth's built-in limiter is used only if it can key on both IP and account (confirm at install).

## R9. Minimum age

- **Open item (owner)**: spec FR-030. Until answered, sign-up shows an "I am at least 16" confirmation (the stricter common EU threshold) and stores the confirmation time; no birth date is stored.

## R10. Native-client readiness (sessions without same-origin cookies)

- **Context**: A later native client, whether a rewrite in another framework or a shell around the web interface, cannot rely on same-origin browser cookies.
- **Decision**: Keep the cookie session for the browser and also accept the same session as a bearer token (`Authorization: Bearer <token>`) for other clients. Social sign-in from a native client goes through the system browser and returns by deep link, exchanging a one-time code for a token.
- **Options considered**: Better Auth's bearer-token plugin (reported to exist); its native/Expo client support (built for React Native; usefulness depends on the client chosen); a small platform endpoint that issues a token for the current session (fallback). Library support must be confirmed at install time.
- **Apple rules**: when a store app offers Google or Discord sign-in, Sign in with Apple is required, and account deletion must be reachable inside the app. Better Auth lists Apple as a social provider (confirm at install time). Sign-in methods are rows in `account` keyed by `provider_id`, so adding Apple needs configuration only (FR-033).
- **Origins**: the server's trusted-origins setting is an allow-list (web origin now; other client origins later), shared with 004.
