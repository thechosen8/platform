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

## Install-time answers (T004, 2026-12-17)

Read from the installed packages, not from memory. Paths are inside the installed package: `better-auth` is `packages/platform/node_modules/better-auth/` (version 1.7.30), `@better-auth/core` is its dependency of the same version (under `node_modules/.bun/`), `nodemailer` is `packages/platform/node_modules/nodemailer/` (version 10.6.7). Line numbers are those of the installed files.

Three answers change what later tasks must do. They are marked **Changes a later task**. The lead's decisions on them are in "Decisions from the install-time answers" below, and `data-model.md`, the contract and the task list follow those decisions (2026-12-17).

### A1. Anonymous plugin and its link hook (R1)

- **Name**: `anonymous`, imported from `better-auth/plugins/anonymous` (plugin id `"anonymous"`). It adds `POST /sign-in/anonymous` and `POST /delete-anonymous-user`, and the user field `isAnonymous` (boolean, not settable by the client). Source: `dist/plugins/anonymous/index.mjs` lines 63-66, `dist/plugins/anonymous/schema.mjs`.
- **Hook**: the option `onLinkAccount({ anonymousUser, newUser, ctx })` (`dist/plugins/anonymous/types.d.mts`). It runs in an after-hook of every `/sign-in*`, `/sign-up*`, `/callback*` and `/verify-email*` response that sets a session cookie while the request carried an anonymous session (`index.mjs` lines 170-200).
- **Linking does not keep the id.** A sign-up or sign-in made in a guest session creates or signs in a **different** user row; the hook gets both, and then the plugin **deletes the anonymous user** (`index.mjs` lines 202-206) unless `disableDeleteAnonymousUser` is set. The hook is not in a transaction with the sign-up.
- **Changes a later task (T007, T043, T041; contract section 1 "Guest upgrade")**: SC-001 and T041 require the same `userId` after the upgrade, so moving records to the new id in the hook does not meet them. The plan's fallback applies: upgrade the anonymous user row in place. What the installed library offers for that, to be proven by the T007 spike:
  - Email and password: a platform upgrade route that, for the guest's own session, sets the email on the existing `user` row, clears `isAnonymous` and creates the credential account for the same user id. The library's server-only `setPassword` does the last step (`dist/api/routes/update-user.mjs` lines 193-222: it calls `internalAdapter.linkAccount({ userId, providerId: "credential", accountId: userId, password })` when the user has no credential account). The library's own `/sign-up/email` must not be the upgrade path.
  - Google and Discord: `POST /link-social` in the guest session links the provider account to the current user, so the id stays (`dist/api/routes/account.mjs` lines 212-225). It refuses when the provider's email differs from the user's email unless `account.accountLinking.allowDifferentEmails` is true (line 219), and a guest's email is a placeholder (A6), so the upgrade needs either that option or the email set first. `isAnonymous` is not cleared by linking; the platform clears it.
  - A plain `/sign-in/social` in a guest session would create a second user and delete the guest. The pages must send a guest through the link route instead, and `onLinkAccount` should refuse (throw) as a safety net so a guest is never silently replaced.

### A2. Bearer-token plugin (R10)

- **Exists**: `bearer`, from `better-auth/plugins/bearer`. It turns `Authorization: Bearer <token>` into the session cookie for the request and returns a new session's token in the `set-auth-token` response header (`dist/plugins/bearer/index.mjs` lines 23-45 and 49-66). No platform token endpoint is needed (the fallback in R10 is dropped).
- **Use `bearer({ requireSignature: true })`** (T008, T012). Without it the plugin accepts the raw session token and signs it itself (line 36), so the value stored in `session.token` (A5) would be a working credential on its own. With it, only the signed form (`<token>.<HMAC>`, as in the cookie and the `set-auth-token` header) is accepted, which needs the server's secret.

### A3. Delete-user hook (R7)

- **There are hooks, but no soft delete.** `user.deleteUser` has `enabled`, `beforeDelete(user, request)`, `afterDelete(user, request)` and `sendDeleteAccountVerification` (`@better-auth/core` `dist/types/init-options.d.mts`, the `deleteUser` block, lines 910-946). The endpoint `POST /delete-user` then removes the `user` row itself (`dist/api/routes/update-user.mjs` lines 228-237: `internalAdapter.deleteUser(user.id)` and an error if the row still exists).
- **Consequence for T062, T063**: the tombstone in R7 cannot be done through the library's endpoint. Leave `user.deleteUser.enabled` unset (the endpoint then refuses) and run the deletion transaction from the platform's own `POST /api/me/delete`, as the contract already has it. This is the R7 decision; the alternative in R7 ("use it as the entry point") is ruled out.
- **Re-authentication (FR-027)**: the library's notion of a fresh session is `session.freshAge` measured from the session's `createdAt` (`update-user.mjs` lines 345-348; default 1 day, `init-options.d.mts` line 1075). A 5-minute rule built on it means "signed in again within 5 minutes"; T063 decides whether to use `freshAge` or its own check.

### A4. Built-in rate limiter (R8)

- **It keys on the client address and the path only**: `createRateLimitKey(ip, path)` (`dist/api/rate-limiter/index.mjs` line 248). `customRules` can change the window and the maximum per path, also by a function of the request (line 269), but not the key. It cannot limit per account.
- **Decision (as R8 expected)**: the platform's Redis buckets (T015) carry the per-account limits and the guest limit.
- **To handle in T008, T037**: the built-in limiter is on by default in production only (`dist/context/create-context.mjs` line 173), stores in memory unless told otherwise, and has its own rule of 3 requests per 10 seconds for every `/sign-in*` and `/sign-up*` path (`rate-limiter/index.mjs` lines 305-312). That is stricter in a burst than FR-011's 5 per minute and differs between development and production. Either switch it off (`rateLimit.enabled: false`) and rely on the platform's buckets, or set `customRules` for those paths to FR-011's numbers. Tests must run with the same setting as production.
- The address comes from `advanced.ipAddress.ipAddressHeaders` (default `x-forwarded-for`) and `trustedProxies` (`init-options.d.mts` lines 240-281); behind Caddy these must be set, or every request shares one bucket (`rate-limiter/index.mjs` lines 242-248).

### A5. Session token hashing (data-model.md `session.token`)

- **Not hashed, and there is no option for it.** `createSession` stores `token: generateId(32)` as it is (`dist/db/internal-adapter.mjs` line 343) and `findSession(token)` looks the row up by that value (line 392). The cookie holds `<token>.<HMAC-SHA-256 signature>` made with the server's secret.
- **Consequence**: `session.token` holds the plain token (data-model.md says "hashed if the library supports it": it does not). A read of the database alone does not give a usable cookie, because the signature needs the secret; that holds for bearer tokens only with `requireSignature: true` (A2). Session tokens stay out of the export (T057 already says so) and out of logs.

### A6. `user.email` nullability (data-model.md `user.email`)

- **It may not be null.** The library's schema has `email` as required and unique (`@better-auth/core` `dist/db/get-tables.mjs` lines 160-166; `dist/db/schema/user.mjs`: `email: z.string()`), and `name` as required too.
- Guests get a placeholder address: `<random id>@anonymous.placeholder.invalid`, or one from the plugin's `generateRandomEmail` or `emailDomainName` options (`dist/plugins/anonymous/index.mjs` lines 48-60; `@better-auth/core` `dist/utils/email.mjs`). The `.invalid` domain can never receive mail.
- A provider sign-in without an email is refused with `email_not_found` (`dist/api/routes/callback.mjs` lines 137-139) unless the provider's `mapProfileToUser` supplies one.
- **Changes a later task (T009, T054, T062, T061, T026; data-model.md `user.email`, `user.name`)**: the columns stay `NOT NULL`. Where the data model says "null" (guests, a provider without email, after deletion) the row holds a placeholder at `placeholder.invalid` instead: the plugin's for guests, one from `mapProfileToUser` for a Discord account without email (spec edge case), and a per-user one written by the deletion transaction (unique, so it cannot be the same for every tombstone). `name` becomes an empty string where the model says null. One platform helper decides "is this a placeholder", and `GET /api/me`, the export and the mailer treat a placeholder as "no email": nothing is ever sent to it, and it is never shown.

### A7. SMTP on Bun (R5)

- **Nodemailer 10.6.7 works on both runtimes for plain SMTP.** Run on 2026-12-17 against Mailpit v1.35.1 on a loopback port: `verify()` and `sendMail()` with a text and an HTML part were accepted (`250`) and the message was found through Mailpit's API, on Node 24.22.1 and on Bun 1.4.5; a refused connection rejected with `ESOCKET` on both instead of hanging. The package ships its own type declarations (`dist/esm/nodemailer.d.ts`), has no dependencies and is licensed MIT-0 (`package.json`).
- **Not checked here**: STARTTLS and implicit TLS (port 465) with authentication, which need a server with a certificate. T017 checks them against the provider the owner chooses, on both runtimes. The fallback in R5 (the provider's HTTP API through `fetch`) is not needed so far.

### Also found (not asked by T004, noted for the tasks that need it)

- **FR-013, no automatic linking (T054)**: implicit linking on a matching verified email is on by default; `account.accountLinking.disableImplicitLinking: true` turns it off (`@better-auth/core` `dist/types/init-options.d.mts` lines 1095-1105, `disableImplicitLinking`).
- **FR-007 (T035)**: password length defaults are 8 and 128, and hashing is scrypt with a salt (`dist/crypto/password.mjs`).
- **FR-015 (T008)**: `session.expiresIn` is one number for all sessions (default 7 days), and a refresh extends by the same number (`dist/api/routes/session.mjs` line 202). 30 days for accounts and 90 for guests therefore needs more than configuration; T008 works out how (for example the longer lifetime in the library and the platform's session middleware ending account sessions unused for 30 days).

## Decisions from the install-time answers (lead, 2026-12-17)

These settle what A1 to A7 left open. The data model, the contract and the task list are written to match. Each library fact below was read in the installed 1.7.30 packages.

### D1. A guest is upgraded in place, and the library never deletes a guest

Proven as decided by the T007 spike: see "The spike on D1 (T007)" below, and "After the review of PR #33" for the id-token form of the link, which is switched off.

- **The upgrade changes the guest's own `user` row.** No second user is made and nothing is moved, so SC-001 holds by construction (R1's "upgrade the row in place").
  - Email and password: the platform route `POST /api/me/upgrade` (guest session only). It sets the email on the guest's row, clears `is_anonymous`, makes the credential account for the same user id with the library's server-side `setPassword` (A1), sets the chosen handle and the terms fields on the `profiles` row and clears `is_guest`, then sends the verification mail. The T007 spike proves these steps run in one transaction, or names the step that cannot and how a failure after it is undone.
  - Google and Discord: `POST /api/auth/link-social` from the guest session, with `account.accountLinking.allowDifferentEmails: true` because a guest's address is a placeholder (D5). After the link the platform clears `is_anonymous` and `is_guest`, and takes the provider's verified address for the user when no other user has it. When another user has it, the upgrade is refused (FR-019) and the link is not kept; the spike finds the hook that can refuse before the link is written.
- **Nothing in a guest session can create a second user.** The anonymous plugin runs with `disableDeleteAnonymousUser: true` (`dist/plugins/anonymous/types.d.mts` line 42): it then never deletes the guest after a sign-in (`index.mjs` line 204) and its `POST /delete-anonymous-user` refuses (line 141). Google and Discord are configured with `disableImplicitSignUp: true` (`@better-auth/core` `dist/oauth2/oauth-provider.d.mts` line 245), so a social sign-in creates a user only when called with `requestSignUp: true` (`dist/api/routes/sign-in.mjs` line 199, `callback.mjs` line 153); the sign-in and sign-up pages send that flag for a visitor who has no session, so a visitor's first provider sign-in still creates the account from either page, and they never send it from a guest session. A before-hook refuses `/sign-up/email` and any social sign-in with `requestSignUp: true` when the request carries a guest session, with the code `GUEST_USE_UPGRADE`.
- **A guest may still sign in to an account they already have.** The session then belongs to that account. The guest row is left as it is, nothing is merged (spec Story 3, scenario 3), and the guest is removed by the expiry job when it has gone unused for 90 days (FR-005), through the same tombstone as every deletion. The sign-in page tells a guest that the guest's progress stays behind.
- **Why the guest is never hard-deleted**: later features reference `user.id` from match records. The library's delete removes the row; only the platform's tombstone (R7) keeps those records intact (constitution V).

### D2. Bearer tokens are accepted only in their signed form

`bearer({ requireSignature: true })` (A2). T018 has the negative test: the bare value of `session.token` sent as a bearer token is refused.

### D3. Deletion is the platform's, and re-authentication is a new session

- `user.deleteUser.enabled` stays unset, so the library's `POST /delete-user` refuses (A3). `POST /api/me/delete` runs the tombstone transaction (R7).
- **FR-027**: "re-confirmed within the last 5 minutes" means the session was created within the last 5 minutes. Entering the password again, or going through the provider again, signs in and makes a new session, so one rule covers every sign-in method. The platform checks the session's creation time itself. The library's `session.freshAge` is one number that its own routes also use (A3), so it is left at its default.

### D4. One rate limiter: the platform's

The library's built-in limiter is switched off (`rateLimit.enabled: false`). It keys on address and path only, keeps its counts in the memory of one process, runs in production only and has its own stricter rule for sign-in (A4). The platform's Redis buckets (T015) carry every limit of this feature, so development, tests and production behave the same and a restart does not reset a count. The client address is read in one place, from the header the proxy sets, and the library is given the same setting (`advanced.ipAddress`) so that `session.ip_address` is the player's address and not the proxy's.

### D5. "No email" is a placeholder address, never null

`user.email` and `user.name` stay `NOT NULL` (A6). A user without an address holds `<something unique>@placeholder.invalid` or a subdomain of it: the plugin's for a guest, one from `mapProfileToUser` for a Discord account without an email, and `deleted-<user id>@placeholder.invalid` written by the deletion transaction, which also frees the real address for a later sign-up. `name` is an empty string where the model said null. One helper, `isPlaceholderEmail` in `packages/platform/src/auth/placeholder.ts`, is the only place that knows the form. A placeholder counts as "no email" everywhere: nothing is sent to it, it is never shown, the export gives `email: null`, and password reset is unavailable (spec edge case).

### D6. Session lifetimes (FR-015)

The library has one lifetime for all sessions ("Also found", above). It is set to 90 days, the guest's, with the refresh interval (`session.updateAge`) at one day. The platform's session middleware ends an account's session when its last refresh is more than 30 days old, and treats it as signed out. A session of an account therefore lasts between 30 and 31 days from its last use, and a guest's 90.

### D7. Other settings T008 and T054 carry

- `account.accountLinking.disableImplicitLinking: true` (FR-013).
- Session tokens are stored as they are (A5): they stay out of the export and out of every log line, and D2 keeps a database read from being enough for a bearer client.
- Telemetry: the library's own telemetry is off by default in this version (`@better-auth/core` `dist/types/init-options.d.mts`, `telemetry.enabled`, default false; `@better-auth/telemetry` `dist/index.mjs` sends only when it is enabled and an endpoint is set). The configuration leaves `telemetry` unset, and no deployment file sets `BETTER_AUTH_TELEMETRY` or `BETTER_AUTH_TELEMETRY_ENDPOINT`. A test asserts that the configuration object has no `telemetry.enabled: true`.
- `drizzle-orm` is pinned in `packages/db` and in `packages/platform`; a version change moves both in one PR.

### D8. Open with the owner (issue #8)

- Whether the notice to the old address on an email change shows the new address in full. Built in wave 1: in full.
- Whether handles that differ only by look-alike characters count as the same, for reserved names and between players. Built in wave 1: not folded; separators and trailing digits are already covered for names someone could pose as.
- A refused upgrade (FR-019) tells a guest that an address already has an account, which FR-010 forbids for sign-up. Until decided: the refusal stays, as Story 3 scenario 3 asks, and upgrade attempts are limited like sign-in attempts (5 per minute per guest and per address).
- Whether five wrong passwords a minute may lock sign-in to an account for everyone (FR-011 as written), which lets one person keep another from signing in on a new device. Recommended: 5 a minute for each account from each address and 20 a minute for the account in all. Until decided: as specified.
- Whether guest creation, sign-in, saving progress and resending mail are refused while Redis is down. Built in wave 2: refused, because the limiter cannot count; recommended to keep.

## Choices made while building wave 1 (2026-12-17)

- **Versions** (each the registry's `latest` on 2026-12-17, pinned exactly): `better-auth` 1.7.30 (its Drizzle adapter, the anonymous and bearer plugins and the Google and Discord providers are inside it or its own dependencies; nothing else to install), `nodemailer` 10.6.7, `zod` 4.6.7 (the version the server already pins; Better Auth asks for `^4.6.6`), `@playwright/test` 1.66.0 (the version of `playwright-core` that `apps/demo` pins).
- **`drizzle-orm` 0.45.4 in `packages/platform`**: the Drizzle adapter (`better-auth/adapters/drizzle`) needs it as a peer (`^0.45.2 || >=1.0.0-rc.1 <2.0.0`). 0.45.4 is the version 001's `packages/db` pins; the two must stay the same version, or the adapter and the schema would use two copies of the library.
- **Playwright without a browser download**: `apps/web/playwright.config.ts` drives an installed browser by channel (Edge on Windows, as `apps/demo` does; Chrome elsewhere, which GitHub's Ubuntu runners have), one worker. Nothing in CI installs a browser; the job that will run these tests needs none either.
- **`packages/ui-kit` is plain TypeScript for now** (checked by `tsc`, tested by Vitest). When it gets its first Svelte component it moves to `svelte-check`, as `games/conquest/ui` is.

### Configuration and development mail (T005, T006)

- **Variable names**: `AUTH_SECRET`, `ALLOWED_ORIGINS`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM`, `MIN_ACCOUNT_AGE`, `TERMS_VERSION`, `PRIVACY_VERSION`.
- **Required at startup**: `AUTH_SECRET` (at least 32 characters, the length below which the library warns; a value that is blank or contains `change-me` is refused, and the example file leaves it empty so a copied file cannot start the stack), `ALLOWED_ORIGINS`, `SMTP_HOST` and `MAIL_FROM`. Accounts do not work without any of them, and 001's rule is to stop at startup with the variable's name rather than fail later. The secret is passed to the library explicitly (T008) under our own name, not read by it from the environment.
- **Pairs**: a provider's id and secret, and the SMTP user and password, are set together or not at all; the half that is missing is the one named. A provider is offered only when its pair is set, which is what makes another provider configuration only (FR-033).
- **`ALLOWED_ORIGINS`** is a comma-separated list of exact `https` origins as a browser sends them (no path, no trailing slash, lower case, no wildcard), because they are compared with the `Origin` header as strings. Plain `http` is accepted only for `localhost`, `127.0.0.1` and `[::1]`, for development and tests. Origins with another scheme, which a shell around the web interface may send, are refused for now; accepting them is an additive change for the task that builds that client (R10).
- **Not decided here**: the server also needs the site's public address for links in mail and for provider redirect addresses. T006 does not list a variable for it; T008 either takes the first entry of `ALLOWED_ORIGINS` or adds one variable.
- **`SMTP_SECURE`** is `true` for TLS from the first byte (port 465) and `false` (default, port 587) for a connection that is upgraded when the server offers it.
- **`SMTP_HOST`** is a host name (letters, digits, `-`, `_` and dots; `_` because Compose service names may have one) or an IP address, never an address with a scheme, login, port or path. **`MAIL_FROM`** is one bare address, or a plain display name and one bare address in angle brackets; comments, quotes, groups, control characters and invisible format characters are refused. The address rule is the one of `isOneAddress` in `packages/platform/src/mail/mailer.ts`, repeated in `env.ts` because the server does not depend on `packages/platform` yet; T008 adds that dependency and can import it.
- **Numbers are digits only** (`SMTP_PORT`, `MIN_ACCOUNT_AGE`): no sign, `0x`, exponent or spaces.
- **`MIN_ACCOUNT_AGE`** is a whole number from 1 to 120, default 16 (R9). The bounds only catch typing mistakes; the number itself is the owner's decision (FR-030).
- **`TERMS_VERSION` and `PRIVACY_VERSION`** default to `draft-1`, which names the placeholder texts of T039. The owner changes them with the texts.
- **An optional variable set to an empty string counts as unset**, because Compose passes unset variables that way.
- **The stack**: `deploy/compose.yaml` hands the new variables to the server, so the required ones are required there too, and the nightly smoke test sets made-up values for them.
- **Mailpit**: `axllent/mailpit:v1.35.1` (the latest release, 2026-12-13) in `deploy/compose.dev.yaml`, messages in memory only. Two ports, both on the loopback address: 8025 for the inbox page and its API (quickstart D, and tests read mail through it), 1025 for SMTP from a server run outside the stack and from integration tests. The overlay also sets the server's SMTP variables to Mailpit, so with the overlay no mail leaves the machine whatever `deploy/.env` holds.

### Handle rules (T013)

- **Reserved names are compared on a skeleton of the handle** (review rounds 1 and 2): lower case with `_` and `-` removed. The list is kept as skeletons in two groups:
  - **names someone could pose as** (`RESERVED_IMPERSONATION`): the platform and the game (`chosen8`, `thechosen8`, `lanternreach`, `conquest`, `platform`, `official`, `system`, `server`, `service`), staff and roles (`admin` to `noreply`), and the identities the system itself shows (`bot`, `bots`, `deleted`, `deletedplayer`). Refused as the exact skeleton and as the skeleton without its trailing digits (`admin1`, `mod_2`, `bot7`);
  - **routes and generic words** (`RESERVED_GENERIC`: `api`, `settings`, `lobby`, `game`, `user`, `player`, `team`, `anonymous`, `all`, `none` and the like): refused only as the exact skeleton, so `player1`, `user42` and `game5` are ordinary handles.
  Besides the list, a handle is refused when its skeleton contains the platform's or the game's name anywhere (`chosen8`, `thechosen8`, `lanternreach`), or starts with `guest` (so `Guest_abc123`, `guestabc123` and also `guestbook` are refused: an account never looks like a guest). Look-alike characters (`adm1n`, `Adrnin`) are not folded; that is with the owner (issue #8). Words that merely contain a listed name stay free (`administrate`, `apiary`, `mod_fan`, `conquestador`).
- **A hold has an owner** (review round 1; FR-021 "not available to others"): `HandleHold.releasedBy` is the user id for a handle released by a change and null for one released by a deletion (`handle_holds.released_by`). `isHandleHeld(hold, now, askingUserId)` is false for the identity that released the handle by a change, and true for everyone else, including a visitor without an identity, until `heldUntil`. A deleted account's handle is held for everyone. "Taken" still wins over the hold. An invalid date throws instead of reading as "not held".
- **Guest handles use the 32 characters `0-9` and `a-z` without `i`, `l`, `o`, `u`**: no two look alike, and fewer words appear by accident. R2 says "base32" without naming an alphabet. The random part comes from Web Crypto, which Node and Bun both have as a global.
- **The reason order is invalid, reserved, taken, held**, the first that applies.
- **The 30-day limit on changes** (FR-021) is not part of T013; it belongs to T049 with `profiles.handle_changed_at`.

### Avatar (T014)

- **The middle 4 by 4 cells stay clear** so the letter always stands on the plain background; the pattern is the ring around it, 24 free cells mirrored left to right (about 16 million shapes). A pattern with fewer than 4 of the 24 set is inverted, so there is always a shape.
- **Hash**: FNV-1a over the seed's UTF-16 code units with a final mix, written out in `packages/ui-kit/src/avatar/hash.ts` with integer arithmetic only, so server and browser agree. Not a security function.
- **Palette**: 12 entries of background, pattern and letter colour. The tests compute the WCAG 2 contrast ratio of each entry: at least 4.5 for the letter and 3 for the pattern against the background.
- **The letter is 28 units high in the 40-unit clear square** (review round 1; it was 36): the widest bold capitals are about as wide as the font size, so at least 4 units stay free on each side and the letter cannot touch the pattern. The picture stays a pure function of seed and handle, and the contrast ratios, which do not depend on size, are unchanged.
- **Only one checked character of the handle reaches the markup**: its first character when it is an ASCII letter, in upper case, otherwise `?`. Every guest therefore shows `G`; guests differ by pattern, and are marked as guests by the interface (FR-004).
- **Accessible name**: hidden from assistive technology unless a label is passed, since the handle is normally written next to the avatar.

### Mail (T016)

- **A recipient is one bare address** (review round 1): one `@`, and none of the characters that let an address header carry more (spaces, `,` `;` `:` `<>` `()` `[]` `"` `\`), no control and no invisible format characters. The mailer hands it to Nodemailer as `{ name: '', address }` (`MimeNodeAddress` in `nodemailer/dist/esm/mime-node/index.d.ts`), which the library takes as it is instead of parsing a string. The email-change notice refuses a new address that does not pass the same rule.
- **Entries of `@chosen8/platform`**: the root exports the handle rules only and reaches no other package, so a page can import it; mail is `@chosen8/platform/mail`; the recording mailer for tests is `@chosen8/platform/testing`. `packages/platform/test/entry.test.ts` walks the imports of the root entry and fails if they reach `nodemailer`.
- **`Mailer.send` rejects when the server did not accept the message**; logging the failure is the SMTP implementation's part (T017, FR-031).
- **The development mailer is plain SMTP to Mailpit** through Nodemailer, without TLS or login, checked on Node and Bun against Mailpit v1.35.1. `createRecordingMailer` (in the testing entry) keeps messages in memory for unit tests.
- **Templates build both parts from the same blocks.** Subjects are fixed strings. In the HTML part everything is escaped; in both parts control characters in a handle become spaces and invisible format characters (bidi overrides, zero-width characters) are removed; a link must be a whole `http` or `https` address or the template throws.
- **The email-change notice to the old address shows the new address in full and carries no link.** Whether it should show the address or hide part of it is the owner's to confirm.
- **Lifetimes named in the texts** (24 hours, 1 hour) are constants beside the templates; T035 sets the library's token lifetimes to the same numbers.

## Choices made while building wave 2 (2026-12-17)

### The schema and its migration (T009, T010)

- **The library's tables are written by hand, to the output of its own generator, and checked by a test.** The command-line tool is a separate package that is not installed, and it was not run. The Drizzle generator it calls ships inside the installed adapter (`@better-auth/drizzle-adapter` 1.7.30, `dist/generate-drizzle-schema-*.mjs`); it was run once from the installed package, with the anonymous and bearer plugins, to see its output for PostgreSQL, and `packages/db/src/schema/auth.ts` follows that output: the property names are the library's field names (that is how its adapter addresses a column, `dist/index.mjs`), the database names their snake_case forms, the same defaults, references (`ON DELETE CASCADE` from `session` and `account` to `user`) and index names (`session_userId_idx`, `account_userId_idx`, `verification_identifier_idx`). The generator's relations block is left out: it is written for Drizzle 1.x (`defineRelationsPart`), and this repository pins 0.45.4.
- **Four differences from the generator, all on purpose** (the fourth is the email check below): every timestamp is `timestamptz` (data-model.md; the generator writes `timestamp`), `user.deleted_at` is added (R7, D3), and `account` has a unique index on `(provider_id, account_id)` (data-model.md "unique per provider"; the library looks an account up by that pair and has no index of its own for it, so without the index two requests at the same moment could link one provider account to two identities, which FR-019 forbids).
- **`deleted_at` is not declared to the library** (`user.additionalFields`). It is the platform's column: the library never reads or writes it, and it is not part of the user a session returns.
- **The parity test** is `packages/platform/test/auth/schema-parity.test.ts`. It asks the installed library for its tables (`getAuthTables` from `better-auth/db`, with the plugins of T008's configuration) and compares every table and field with the Drizzle tables: the property name, the column type, null rule, uniqueness, reference with its delete rule, and index. Anything in our tables that the library does not report must be on the test's short list (`user.deletedAt`, the unique index above, and the check that `user.email` is in lower case). It lives in `packages/platform` because the library is installed there; `packages/platform` therefore links `packages/db` (a workspace link, `0.1.0`, as the other packages write theirs), which T008 needs anyway.
- **One migration, `0001_accounts`**, generated by `bun run db:generate --name accounts` from the schema entry `packages/db/src/schema/index.ts`. `packages/db/src/schema.ts` is gone, as T009 says; the package's `./schema` entry points at the new index.
- **`profiles.user_id` and `handle_holds.released_by` reference `user` without a cascade.** A `user` row is never removed (a deletion makes a tombstone and removes the profile itself, R7), so a delete that reaches a user who still has a profile is a mistake, and the database refuses it instead of dropping the profile quietly. The library's own tables keep the cascade the library expects.
- **Checks in the database, each a rule the data model states**: the handle format of FR-020 (`profiles_handle_format`, the same expression as `HANDLE_PATTERN` in `packages/platform`); a display name of 1 to 32 characters (`profiles_display_name_length`; trimming and the character rules stay in the platform); a hold's handle in lower case (`handle_holds_handle_lower_case`); and a hold's reason and owner together: `changed` with an identity, or `deleted` without one (`handle_holds_reason_owner`). The reserved list and the holds themselves are not database rules; the platform checks them.
- **`user.email` is stored in lower case only** (`user_email_lower_case`, from the review of PR #31). The library lower-cases every address it writes and looks a user up by the lower-case form (`dist/db/internal-adapter.mjs` lines 174 and 193, `dist/api/routes/sign-in.mjs` line 320), so an address stored with a capital letter could not sign in and would leave the same address free for a second user (FR-019). The check holds the platform's own writes to the library's rule: the guest upgrade (T043) and `mapProfileToUser` (T054) lower-case the address before writing it, and **the deletion placeholder (T062) is `deleted-<user id in lower case>@placeholder.invalid`**, because the library's user ids contain capital letters. Each of those writes has a test.
- **The handle check and `HANDLE_PATTERN` are tied by a test** (`schema-parity.test.ts`): the expression of `profiles_handle_format` must be the handle column matched against `HANDLE_PATTERN.source`, so changing one without the other fails.
- **`profiles.is_guest` and `profiles.avatar_seed` have no default**, so whoever writes a profile says which it is; `last_seen_at` and `created_at` default to now.
- **Proven on PostgreSQL 17** (`packages/db/test/accounts-schema.int.test.ts`): the migration from an empty database, and on top of a database that has only `0000_init`; a second run applies nothing; and the refusals: a handle that differs only in letter case (on insert and on change), a profile without a user, a second profile for one user, a malformed handle, removing a user who has a profile, two users with one email, an email with a capital letter (on insert and on change), a session or sign-in method without a user, two sessions with one token, one provider account for two users, and each hold rule.

### The spike on D1 (T007): every part can be done as decided

`packages/platform/test/auth/anonymous-link.spike.test.ts`, 16 tests against PostgreSQL with the configuration of `createAuth`. Paths are inside the installed `better-auth` 1.7.30 (`dist/`).

- **(a) The upgrade with email and password runs in one transaction, `setPassword` included.** The library is given a database handle that follows the platform's transaction: `createDatabase` in `packages/db/src/client.ts` returns `db`, which resolves every call to the transaction open in the current asynchronous context (Node's `AsyncLocalStorage`, also in Bun) or to the pool, and `transaction(run)`, which opens one. Inside `database.transaction(...)` the platform's own updates (the email, `is_anonymous`) and the library's `auth.api.setPassword` (server-side only, `better-auth/api`) write through the same transaction. No library internals are used. Shown by: the three steps keep `user.id` and commit together; when a later step throws, the credential account that `setPassword` wrote is gone and the guest is as before (the roll-back test); an address that belongs to another user is refused by the database's unique index and nothing of the guest changes; and, as the reason the handle is needed, outside a transaction `setPassword` writes at once. `packages/db/test/client.int.test.ts` covers the handle itself (commit, roll-back, a transaction the library starts joins the open one as a savepoint, two concurrent transactions stay apart).
- **(b) `/link-social` from a guest session keeps `user.id`, and the hook that refuses before the write is `user.validateUserInfo`.** The callback calls `assertValidUserInfo` with `source.action: 'link-account'` (`oauth2/link-account.mjs` line 49; the function is `utils/validate-user-info.mjs` line 24) before it writes the account (`createAccount`, line 88). Returning `false`, or throwing an `APIError`, stops the link with nothing written. `createUserInfoGate` in `packages/platform/src/auth/guards.ts` refuses with `UPGRADE_CONFLICT` when the user is a guest and the provider's address belongs to another user. The library itself refuses a provider account that another user already has (`account_already_linked_to_different_user`) and a provider address the provider has not verified (`unable_to_link_account`). After a link the two guest flags are still set: clearing them, and taking the provider's address, is T043's part.
- **(c) With `disableDeleteAnonymousUser: true` a guest who signs in to an existing account, by password or by provider, leaves the guest row in place**, unchanged, and no second user is made. `/delete-user` and `/delete-anonymous-user` remove nothing.
- **(d) A before-hook refuses account creation in a guest session.** `refuseAccountCreationByGuest` (`guards.ts`, `hooks.before`) answers `403 GUEST_USE_UPGRADE` to `/sign-up/email` and to `/sign-in/social` with `requestSignUp: true`, and no user is made. A guest's social sign-in without the flag makes no user either (`disableImplicitSignUp`; the library answers `signup_disabled`).
- **One gap the task did not name, closed the same way.** A social sign-up started without a session and finished (the provider's callback) in a browser that has become a guest in between is not seen by the before-hook, which looks at the first request. The library asks `validateUserInfo` with `source.action: 'create-user'` before it writes any user (`db/internal-adapter.mjs` lines 195 to 215), and the gate refuses it when the request carries a guest session.
- **A visitor without a session can still create an account both ways** (checked, so the refusals do not catch too much).

### The library's configuration (T008)

- **The site's public address is the first entry of `ALLOWED_ORIGINS`** (the question T006 left open). No new variable; `secure` cookies follow its scheme, so plain `http` on this machine in development and tests gets cookies without `Secure` and every `https` deployment gets them with it (`__Secure-` prefix by the library).
- **The 30-day end of an account's session is measured from `session.updated_at`**, not from `expires_at`: a session made with "do not remember me" expires after one day by the library's own rule (`api/routes/session.mjs` lines 53 and 172), so `expires_at` minus 90 days is not always the last refresh. The library sets `updated_at` at each refresh. `resolveSession` in `packages/platform/src/auth/session.ts` first reads the session with `disableRefresh`, ends an account's session that is too old, and only then lets the library refresh; the other order would renew a 31-day-old session instead of ending it.
- **A guest has an empty name.** The plugin names every guest "Anonymous" (`plugins/anonymous/index.mjs` line 85, also when `generateName` returns an empty string), so `databaseHooks.user.create.before` sets `name` to `''` for a guest (data-model.md).
- **The library's logger is cut down** (`packages/platform/src/auth/log.ts`): level `warn`, one JSON line with the message text cut to 300 characters and, of each error, its name and code only. At level `info` the library writes addresses into the log (`Sign-up attempt for existing email: …`).
- **The client address**: `advanced.ipAddress.ipAddressHeaders: ['x-forwarded-for']` and no `trustedProxies`. The library then takes the header only when it holds exactly one address (`@better-auth/core` `dist/utils/ip.mjs`, `getIPFromHeader`) and stores it normalised (`normalizeIP`): an IPv4 address as it is, an IPv4 address written inside IPv6 (`::ffff:203.0.113.7`) as that IPv4 address, any other IPv6 address as its /64 network in eight groups of four lower-case hex digits. The proxy must replace the header with the address it saw and not append to what the client sent; Caddy does so for a client that is not a trusted proxy. The server's own reader (`clientAddress` in `apps/server/src/middleware/session.ts`) gives the same form, and `apps/server/test/auth/session.int.test.ts` compares it with what the library stored in `session.ip_address` for IPv4, mapped and IPv6 values. Two differences, both harmless: the library maps the hex form of a mapped address only when written in lower case (its comparison with `ffff` is case-sensitive; an upper-case one lands under an all-zero /64), where the server maps both; and with no usable address the library stores an empty string (or `127.0.0.1` when `NODE_ENV` is `test` or `development`, or `TEST` is set), where the server's reader gives null. A route that limits by address must decide what a null address means (T024, T037).
- **A provider is configured only when both its values are set**, each with `disableImplicitSignUp: true`.
- **Placeholder addresses** (`packages/platform/src/auth/placeholder.ts`): `isPlaceholderEmail` is true for `placeholder.invalid` and every subdomain of it; `placeholderEmail('provider' | 'deleted', id)` gives `<kind>-<id in lower case>@placeholder.invalid`. The guest's is the plugin's `<id>@anonymous.placeholder.invalid`, which the library writes in lower case.
- **`user.name` is always empty and `user.image` always null** (review of PR #33, finding 15). `databaseHooks.user` sets them on every create and on every update that names them, whatever a sign-up body, a provider's profile or the anonymous plugin sends, and `/update-user` is closed. The display name is `profiles.display_name`; the avatar is drawn from a seed. The library accepts an empty `name` on every path tried (email sign-up, guest, provider sign-up and link).

### Rate limits (T015)

- **"N per window" is kept strictly.** A bucket holds `limit` tokens and each token comes back one window after it was taken, so no window of that length ever holds more than `limit` allowed takes (FR-003's 3 per hour, FR-011's 5 per minute). A bucket that refills at a steady rate, the usual meaning of "token bucket" in R8, would allow up to twice the limit across a window boundary; the spec's wording decided.
- **In Redis a bucket is a sorted set of the takes still inside the window**, and one Lua script does a take, so it is atomic across server processes. The key expires one window after the last take.
- **The window runs on the clock of Redis** (finding 10): the script reads `TIME` unless it is handed a time, and a running server hands it none, so server processes whose clocks differ share one window. Only tests pass a time (the limiter's `now` option).
- **A take from several buckets spends in all of them or in none** (finding 12): `takeAll` is one script call that first looks at every bucket and spends only when each has a token. A caller refused by address therefore cannot use up an account's tokens, which would have locked the owner out.
- **A take is bounded in time** (finding 9): after `DEFAULT_STORE_TIMEOUT_MS` (one second, an option of the limiter) it gives up and fails closed, whatever the Redis client's own retry settings are. A take that reaches Redis after the limiter gave up still counts.
- **Keys carry no address or account name**: `c8:rl:<limit name>:<HMAC-SHA-256 of the subject>` (review of PR #33, finding 11). A plain hash of an IPv4 address or a known email can be found again by hashing guesses, so the limiter takes a key of at least 32 bytes as an argument. The server derives it from `AUTH_SECRET` with HKDF-SHA-256 and a fixed label (`deriveRateLimitKey` in `apps/server/src/ratelimit.ts`); the secret itself is never passed. The subject is hashed as given: writing an email in lower case is the caller's part (T037).
- **When the store cannot be reached the limiter throws `RateLimitUnavailableError` and allows nothing** (fail closed); the route that uses it answers with an error. The error carries no cause.
- **The limits are configuration** (`DEFAULT_LIMITS`, each overridable when the limiter is made): guest creation 3 per hour, sign-in 5 per minute, verification resend 1 per minute, upgrade 5 per minute. T024, T037 and T043 apply them; this wave builds the limiter and connects it to no route.
- **One contract for both stores**: `bucketStoreContract` (`@chosen8/platform/testing`) runs against the memory store in the unit test and against Redis in `apps/server/test/ratelimit-redis.int.test.ts`, where `ioredis` is installed. `packages/platform` does not depend on `ioredis`: the store takes any client with `eval`.

### The SMTP mailer (T017)

- **The connection is encrypted before anything is sent** (review of PR #33, finding 5: a mail with a reset link is as much worth reading as a login). `SMTP_SECURE=true`: TLS from the first byte. Otherwise `requireTLS: true`, with which Nodemailer gives up when the server offers no STARTTLS or the upgrade fails. Certificates are always checked and TLS below 1.2 is refused. `SMTP_REQUIRE_TLS=false` (only `true` or `false`; default `true`) lets a connection without a login stay in clear, for a mail server without TLS on the same machine or network; together with a login it is refused at start (`env.ts`) and by the mailer itself. `deploy/compose.dev.yaml` sets it for Mailpit. `deploy/compose.yaml` does not pass the variable on, so the production stack cannot switch the rule off without a change to that file.
- **Which mailer runs** (`createMailerForEnvironment`): the development mailer only when `NODE_ENV` is exactly `development` or `test` and neither a login nor `SMTP_SECURE` is set. Anything else, an unset or misspelt `NODE_ENV` included, gets the SMTP mailer. The server image sets `NODE_ENV=production`. The development mailer does not look at `SMTP_REQUIRE_TLS`: it is plain SMTP by design. The server reads `NODE_ENV` in `env.ts` and logs the choice at start (`mailer_selected`).
- **A failed delivery** is logged as one line (`mail_delivery_failed` with the library's error code, the server's reply code and the SMTP command) and rejects with `MailDeliveryError`, which carries the code only. The library's message and the server's reply text are dropped, because they can hold the recipient.
- **A7, checked on both runtimes.** `packages/platform/test/mail/smtp.wire.test.ts` runs the mailer in a Node process and in a Bun process against a mail server of the test's own that records every command and whether the connection was encrypted at that moment (it runs in CI, no container needed): against a server without STARTTLS nothing is sent, with a login (no `AUTH` line leaves) and without one (no `MAIL` line leaves), unless `requireTls: false` is set without a login; with STARTTLS only `EHLO` and `STARTTLS` are in clear; with TLS from the first byte everything is encrypted; a certificate that was not named as trusted is refused before the login; a wrong password is refused and not logged. `smtp.int.test.ts` does the delivery and the wrong password against Mailpit v1.35.1 started with a certificate and a login, once with STARTTLS required and once with TLS required. It ran green on Node 24 and Bun 1.4.5 on 2026-12-17 and is skipped unless its variables are set (the file's header names them); CI has no such mail server.
- **`trustedCertificate`** (a PEM text) exists as an option of the mailer for a mail server with its own authority; no environment variable sets it yet.

### The server's session layer (T012, T018)

- **Order for every `/api` route except `/api/health`**: cross-origin headers, the origin check, the session, then the route. The library's routes at `/api/auth/*` are behind all three.
- **The origin check**: a request whose method is not `GET`, `HEAD` or `OPTIONS` must carry an `Origin` equal, as a string, to an entry of `ALLOWED_ORIGINS`; a missing header is refused (`403 ORIGIN_NOT_ALLOWED`). A request with an `Authorization` header and an `Origin` outside the list is refused whatever its method. A client that is not a browser sends the `Origin` it was allow-listed with on mutating requests. A provider that returns by `POST` (Sign in with Apple's `form_post`) would be refused by this rule and needs an exception when it is added (FR-033).
- **Another allow-listed origin can read answers and send the token header** (CORS for the allow-list, `set-auth-token` exposed, credentials not allowed), so the cookie is never shared with another origin and a page there uses the bearer token.
- **The session middleware runs on the library's routes too**, so an account's session past 30 days is ended before the library's own `get-session` could renew it. On the library's routes it does not refresh (the library does), so an answer that signs out is not followed by a new cookie.
- **Error body**: `{ code, message }` from `apps/server/src/errors.ts`, with `UNAUTHENTICATED` (401), `ORIGIN_NOT_ALLOWED` (403), `NOT_FOUND` (404) and `INTERNAL` (500, logged with the error's name only). The library answers most of its errors in that shape, but not all (review of PR #33, finding 14): some `400` answers have a message only, and a closed or unknown route (`404`) and an internal error (`500`) have no JSON body. The mount (`withErrorBody`) gives such an answer a `code` by its status (`BAD_REQUEST`, `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `UNPROCESSABLE`, `RATE_LIMITED`, `INTERNAL`) and a message when it had none, and keeps its headers.
- **An error the library does not handle is thrown to the server** (finding 2): `onAPIError: { throw: true }`. Without it the router under the library prints the whole error with `console.error` (`better-call` 1.4.6 `dist/router.mjs` line 94), and a database error carries the SQL text, its parameters and the database's address. Thrown, it reaches `app.onError`, which logs the error's name and answers `INTERNAL`. An `APIError` is still answered by the library as before (`dist/api/index.mjs` lines 198 to 200 and the router's `isAPIError` branch). Checked with the database down, on both runtimes.
- **`GET /api/me` is a first part**: T018 needs it, so it exists and answers `{ userId, isGuest, emailVerified, createdAt }` from the session, or 401. The profile fields of the contract are T026's.
- **`createApp` now needs the accounts parts** (`auth`, `db`, the allow-list) and chains its routes, so its return type is the `AppType` of the typed client.

### The typed client (T011)

- `createApiClient(baseUrl, { fetch?, token? })` in `packages/api-client` is `hc<AppType>` with an optional bearer token read on every request. The type comes from `apps/server/src/app.ts` by one type-only relative import, the form the boundary rule's own fixture uses; no workspace link to the server is needed.
- `packages/api-client` depends on `hono` at the server's exact version (`hc` is a runtime import). The two move together.

### After the review of PR #33, round 1 (2026-12-17)

- **Id-token sign-in is off until a native client needs it** (finding 1, belongs to D1). On the id-token form of `/link-social` the library writes the link without asking `validateUserInfo` (`dist/api/routes/account.mjs` lines 165 to 232), so a guest with a valid Google id token for someone else's address could link that Google account to the guest. Two things close it, each tested alone: every provider carries `disableIdTokenSignIn: true`, with which the library refuses a client's id token on `/sign-in/social` and on `/link-social` (`@better-auth/core` `dist/oauth2/verify-id-token.mjs` lines 71 and 87, called from `routes/sign-in.mjs` line 161 and `routes/account.mjs` line 171); and the before-hook answers `400 ID_TOKEN_NOT_SUPPORTED` to a body with `idToken` on either route. The tests (`packages/platform/test/auth/boundaries.int.test.ts`) give the library a made-up, unsigned token and, where it must count as valid, set the provider's own `verifyIdToken` option to answer true; one test without either protection shows the link is then written. Nothing reaches Google. When a native client needs id tokens (T054), the link route needs its own check of the address first.
- **A before-hook does not see a bearer token's session by itself.** Every before-hook is handed the request as it arrived; what the bearer plugin's hook changes reaches only the route (`dist/api/dispatch.mjs`, `runBeforeHooks` and lines 231 to 241), and the configuration's own `hooks.before` runs before the plugins' (`getHooks`). The refusals in `guards.ts` therefore read a signed bearer token themselves (`sessionOfRequest`: the token is put where the cookie would be, in a copy of the headers, and read by the library's session reader, which checks the signature). Without that a guest who presents the session as a token was a visitor to the hook. Found while fixing finding 16; tested for sign-up, provider sign-up and guest sign-in.
- **Sign-up refuses a placeholder address** (finding 3): `400 INVALID_EMAIL` for `placeholder.invalid` and its subdomains. The upgrade and the email change refuse it in T043 and T035.
- **No provider token is stored** (finding 4): `databaseHooks.account` empties `access_token`, `refresh_token`, `id_token` and their two expiry times on every create and update. The library has no setting for it; a provider is used to sign in and for nothing else. The columns stay, because they are the library's.
- **Closed routes** (findings 4, 6), by the library's `disabledPaths` (`dist/api/index.mjs` lines 169 to 171): `/get-access-token`, `/refresh-token`, `/account-info`, `/verify-password`, `/update-user`. They answer `404 NOT_FOUND` in the shared body. The other routes of the library run without a limit until T024, T035 and T037; no public address before then.
- **`/sign-in/anonymous` is refused for a request that has a session** (finding 16), a guest's or an account's, by cookie or token: `409 ALREADY_SIGNED_IN`, no cookie is changed and no user is made.
- **What a client can still read that is not a credential** (finding 17): `/get-session` and `/list-sessions` return the guest's placeholder address and the bare `session.token`. Neither opens anything: the bare token is refused as a cookie and as a bearer token (D2), and a placeholder is "no email" everywhere (D5). Clients read `GET /api/me`, which returns neither.
- **Consequences of refusing a missing `Origin`** (finding 18), for later tasks:
  - A server-side call from the web app to the server (a form action, a load function) is not a browser request: it must set `Origin` to the web origin itself, and forward the player's cookie and the client address header.
  - A page served with `Referrer-Policy: no-referrer` posts `Origin: null`, which is refused. The web app must not set that policy on pages with forms; `strict-origin-when-cross-origin` keeps `Origin`.
  - `env.ts` accepts only `https` origins (and `http` on this machine) in `ALLOWED_ORIGINS`, so a native shell with a scheme of its own cannot be listed yet; accepting it is a change to `env.ts` for the task that builds that client.
- **Limits of the transaction handle** (finding 8), also in the doc comment of `packages/db/src/client.ts`: nested transactions inside one transaction are started one after the other, never in parallel, or a write is lost without an error; everything started inside a transaction is awaited before it returns; and the library is never given `advanced.backgroundTasks`, whose deferred work would outlive the transaction. The library's after-hooks run before the platform's outer transaction commits, so mail is sent after the outer commit (T043).
- **The server checks its environment before it loads its libraries** (finding 7): `main.ts` imports the authentication library, the database client and the mail library only after `loadEnv()`. A start that fails on the environment takes about 0.4 s on Node instead of over 2 s.
- **Tests that were missing** (finding 19): the spike now runs against `buildAuthOptions`, so its cases (b) and (d) exercise the real hook and gate; the 30 days are pinned as a number; `app.onError` is tested to log the name and not the message.

## Choices made while building wave 3 (2026-12-17)

### A guest and its profile are one transaction (T023)

- **What the library does** (read in the installed 1.7.30): `/sign-in/anonymous` calls `createUser` and then `createSession` with no transaction of its own (`dist/plugins/anonymous/index.mjs` lines 83 to 104), and a `databaseHooks.user.create.after` hook runs at once when the library has no transaction open (`queueAfterTransactionHook`, `@better-auth/core` `dist/context/transaction.mjs`). So the after-hook alone would write the profile after the user row had already been committed.
- **How it is one transaction** (`packages/platform/src/auth/guest.ts`):
  1. `guestSignInInOneTransaction` wraps the library's request handler; `createAuth` applies it. A guest sign-in (a `POST` to `/api/auth/sign-in/anonymous`) runs inside one platform transaction, opened on the database handle that follows a transaction through `AsyncLocalStorage`. The library was given that handle, so its `user` and `session` rows are written in the transaction.
  2. The `user.create.after` hook writes the `profiles` row right after the `user` row, in the same transaction.
  3. The transaction commits only when the library answered with success and the hook has written the profile. An error answer, a thrown error or a missing profile rolls back user, profile and session together, and the answer that leaves carries no session cookie.
  4. The `user.create.before` hook refuses to create a guest when that transaction is not open, so a direct `auth.api.signInAnonymous` call, or a route added later, cannot make a guest without a profile.
- **A handle that is taken is tried again**, up to 5 handles (`GUEST_HANDLE_ATTEMPTS`), each insert in a savepoint of its own so the refused row does not end the transaction. Only a violation of the unique index on `lower(handle)` is retried; any other failure fails the sign-in. After 5 taken handles the sign-in fails as a whole (`GuestHandleUnavailableError`, answered as `INTERNAL`). With about a thousand million handles, five in a row are taken only when something else is wrong.
- **`last_seen_at` and `created_at` are the database's `now()`**, the clock the hourly comparison of T025 also uses. `avatar_seed` is the user id.
- **The handle source can be replaced in the configuration** (`AuthConfig.generateGuestHandle`), which is how the test forces a collision. The server does not set it.
- **A configuration built without `createAuth`** (the spike, the test helper's altered configurations) must wrap its handler the same way, or guest sign-in is refused; both do.

### The guest limit (T024)

- **Where**: `apps/server/src/routes/auth.ts`, before the library's handler is called. `isGuestSignIn` (one function in `packages/platform`) decides both which requests are counted and which requests run in the guest transaction, so a request that can create a guest is always a counted one. A path with a trailing slash counts too.
- **Order**: origin check and session (the middleware), then: a request that has a session is answered `409 ALREADY_SIGNED_IN` by the route itself and spends no token; a request without a client address is answered `400 CLIENT_ADDRESS_MISSING`; then one token of the address's bucket is taken; then the library runs. A token is spent also when the creation fails afterwards.
- **Three codes the server now answers with**, all in the shared body. They are not in `contracts/http-api.md` yet (the contract is the lead's):
  - `CLIENT_ADDRESS_MISSING` (400): the proxy's header is not exactly one address. In the deployed stack Caddy always sets it, so this is a request that did not come through the proxy, or a misconfigured one.
  - `RATE_LIMITED` (429) with `Retry-After` in seconds, and for a guest the message "Too many guests from this network. Try again later, or create an account." (Story 1 scenario 3).
  - `UNAVAILABLE` (503): the limiter could not count (Redis down or slower than a second). One log line, `rate_limit_unavailable`, with the limit's name and nothing else.
- **The limiter has its own Redis connection** (`main.ts`), with the offline queue off: a command sent while Redis is away fails at once, instead of running later and spending a token for a request that was already refused. The client reconnects by itself.

### Last seen (T025)

- **Two guards** (`packages/platform/src/auth/last-seen.ts`, called by the session middleware for every request that has a session, the library's routes included):
  - the server process remembers when it last looked for each session (10,000 sessions at most, the oldest forgotten first) and inside the hour after that sends nothing for that session;
  - when it does look, it is one `UPDATE` with the condition that the stored time is more than an hour old, on the database's clock. So several sessions of one identity, several processes and a restart still write the row at most once an hour.
- **Consequence**: `last_seen_at` can be up to two hours behind the last request. The 90 days of FR-005 do not notice.
- **A failure is logged** (`last_seen_failed` with the error's name) and does not fail the request.
- **The queries live in `packages/platform`**, not in the middleware file the task names: `apps/server` does not depend on `drizzle-orm`, and adding it would change the lockfile. The middleware calls the tracker. The same holds for the profile read of `GET /api/me` (`readOwnIdentity`).

### `GET /api/me` (T026)

- **Fields as in the contract**, with these readings where the contract gives a name only:
  - `handle` and `displayName` are `null` for an identity without a profile. Today that is every account made by the library's sign-up, until T036 writes the profile with the user; later it is an account between a provider sign-up and `/welcome`.
  - `avatarSeed` is the profile's, or the user id while there is no profile (the same value a profile starts with).
  - `createdAt` is the profile's (the join date), or the user's while there is no profile.
  - `emailVerified` is false while the address is a placeholder; `verified` is "an account, not a guest, whose address the library holds as verified" (FR-017). The two differ only for a provider account without an address (T054).
  - `handleChangeAllowedAt` is `null` when the handle has never been changed, otherwise 30 days after the change.
- **`Cache-Control: no-store`** on every answer of the route, so nothing between the server and the player keeps one identity's answer for another request.

### The web app (T027, T022)

- **SvelteKit 3.5.3 is what is installed**: `Handle` comes from `@sveltejs/kit/hooks`, and `$lib` is gone in favour of subpath imports, which would need an `imports` entry in the manifest. The few imports are relative instead.
- **Two workspace links in `apps/web`** (asked first, approved by the lead): `@chosen8/ui-kit` for the avatar and `@chosen8/api-client` for the typed call to `GET /api/me`. They are dev dependencies like everything else of the web app, so the Node adapter bundles them and the image needs no `node_modules`. `bun.lock` gained those two lines and nothing else.
- **Who is signed in is asked once per page request**, in `hooks.server.ts`, and only when the request has a cookie at all. The server's renewed cookie line (once a day) is passed on to the browser unchanged; otherwise the browser's cookie would run out 90 days after the guest was made although the session lives on.
- **Server-side calls** (`src/lib/server/api.ts`) set `Origin` to the app's own origin, forward the request's `Cookie` header and the client address (`event.getClientAddress()`) as `X-Forwarded-For`, and nothing else. Without an address the header is left out and the server refuses.
- **Play as a guest is a form post to `POST /play/guest`**, a server route of the web app that asks the server for the guest, hands the server's `Set-Cookie` lines to the browser exactly as written, and redirects to `/` (303). A route, not a form action, because a route can pass the cookie lines on untouched. A refusal redirects to `/?guest=limit|unavailable|failed`; the page shows a fixed text for those three keys and nothing for any other value.
- **The save-progress link points to `/signup`**, which is T044's (a guest's sign-up form is the upgrade). Until then it is a 404.
- **Styling**: the web app had none. The header and the button got a few scoped rules (system font, a 48 px target, the guest marker as outlined text); no colours, tokens or fonts were introduced.
- **An empty icon link in `app.html`**, so the browser does not ask for `/favicon.ico` and log a 404, which the page-flow test counts as a console error.
- **The stack's settings for the web service** (`deploy/compose.yaml`): `API_URL`, and the Node adapter's `ADDRESS_HEADER`, `XFF_DEPTH`, `PROTOCOL_HEADER` and `HOST_HEADER`, so the app knows the client address and its public origin from Caddy. Not run in this wave: no image was built.
- **Playwright starts its own stack** (`apps/web/tests/stack.ts`, the config's `globalSetup`): a scratch database with the migrations, the server on Node, and the built web app behind the Node adapter, on free loopback ports. It needs `DATABASE_URL` and `REDIS_URL` like the integration tests; `PLAYWRIGHT_BASE_URL` tests a running stack instead. Each test sends a client address of its own, because the guest limit is per address. The browser is the installed one (Edge on Windows, Chrome elsewhere), as wave 1 decided; nothing was downloaded.
- **Not in CI yet**: no job runs `test:e2e`. The `integration` job already has PostgreSQL, Redis, Bun, Node and (on GitHub's Ubuntu image) Chrome, so one more step there, `bun run --filter @chosen8/web test:e2e` with the job's `DATABASE_URL` and `REDIS_URL`, would run it; the workflow file was not changed in this wave.
