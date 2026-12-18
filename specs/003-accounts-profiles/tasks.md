---

description: "Task list for 003-accounts-profiles"
---

# Tasks: Accounts and Public Profiles

**Input**: Design documents from `/specs/003-accounts-profiles/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/http-api.md, quickstart.md. Feature 001 as listed under "Cross-feature dependencies" below. Feature 002 is not needed.

**Tests**: Included. The constitution (principle IV) requires tests, and AGENTS.md requires a negative test for every trust boundary: what a guest, another user or a signed-out visitor must not see or do.

**Organization**: Tasks are grouped by user story so each story can be implemented and tested on its own.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (US1-US6)
- **⚑ Ask first**: the task changes a file listed under "Ask first" in AGENTS.md (lockfile or workspaces, a migration or the shared schema, a spec's `contracts/`). Ask on the feature's issue first, and land these tasks in their own PR so the lead reviews them alone.
- Paths are relative to the repository root, following plan.md

## Cross-feature dependencies

| 003 needs | From | Needed by |
|---|---|---|
| Bun workspaces covering `packages/*`, shared TypeScript config, Vitest with two workers, root scripts | 001 Phase 1-2 and US1 (T001-T022) | Every task |
| Boundary check (so `api-client` keeps its single type-only import of server routes) | 001 US2 | T011 onward |
| Server skeleton with runtime adapters, `env.ts` fail-fast, health route | 001 Phase 2 (T010-T015) | T008, T012 onward |
| Compose stack with PostgreSQL and Redis, and CI service containers for integration tests | 001 US3 (T028-T037) and US1 (T020) | Every integration test; T005 (Mailpit) extends the Compose files |
| Versioned migrations and `packages/db` | 001 US4 (T038-T043) | T009, T010 and every task that touches the database |
| Backups | 001 US5 | Nothing in 003 (only the privacy policy text refers to backup retention) |
| Engine, contract or simulator | 002 | Nothing |

- **Before 001 is finished**: once 001 US1 (workspaces and test runner) is merged, the pure-logic tasks T013 (handle rules), T014 (avatar generator) and T016 (mail templates and dev mailer interface) can start. All other tasks need 001 US3 and US4 as well.
- **Shared with 004**: `packages/platform`, `packages/ui-kit` and `packages/api-client` are first created here (T001). If 004 starts first and creates them, skip T001's creation and add to them.
- **Later features**: the profile `sections` (T048) are filled by 005 and 006. Deletion while in a running match (spec edge case) is completed by 004 subscribing to the hook from T066.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Packages, dependencies, development mail server and configuration.

- [x] T001 ⚑ Ask first. Create `packages/platform/package.json`, `packages/api-client/package.json` and `packages/ui-kit/package.json` with `tsconfig.json` files extending `packages/config/tsconfig.base.json` (plan.md "Source Code")
- [x] T002 ⚑ Ask first. Add Better Auth (Drizzle adapter, anonymous plugin, Google and Discord providers), an SMTP client, and Zod to the packages that need them, at exact versions confirmed at install time; update `bun.lock` (research R1, R5)
- [x] T003 ⚑ Ask first. Add Playwright to `apps/web` as a dev dependency with a config limited to one worker in `apps/web/playwright.config.ts`; update `bun.lock`
- [x] T004 Confirm at install time, and record the answers in `specs/003-accounts-profiles/research.md`: the anonymous plugin's name and link hook (R1), the bearer-token plugin (R10), the delete-user hook (R7), whether the built-in rate limiter can key on IP and account (R8), session token hashing (data-model.md `session.token`), whether `user.email` may be null (data-model.md `user.email`), SMTP on Bun (R5)
- [x] T005 [P] Add a Mailpit service for development in `deploy/compose.dev.yaml`
- [x] T006 Add the new variables (auth secret, `ALLOWED_ORIGINS`, Google and Discord client ids and secrets, SMTP settings, `MIN_ACCOUNT_AGE` defaulting to `16`, current `TERMS_VERSION` and `PRIVACY_VERSION`) to `apps/server/src/env.ts` and `deploy/.env.example`; secrets never committed (spec FR-030 default, research R9)

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: The identity guarantee check, the schema, the auth core, sessions, handles, mail and rate limits that every story uses.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete

- [x] T007 Spike test for the in-place guest upgrade (research.md D1; T004 found that the library's own link creates a second user and deletes the guest, so that path is not used) in `packages/platform/test/auth/anonymous-link.spike.test.ts`: (a) on the guest's own row, setting the email, clearing `isAnonymous` and creating the credential account with the server-side `setPassword` keeps `user.id`, and the steps run in one transaction or the spike names the step that cannot and how a failure after it is undone; (b) `/link-social` from a guest session keeps `user.id`, and the spike finds the hook that can refuse the link before it is written when the provider's email belongs to another user; (c) with `disableDeleteAnonymousUser: true` a sign-in to an existing account from a guest session leaves the guest row in place; (d) a before-hook can refuse `/sign-up/email` and a social sign-in with `requestSignUp: true` in a guest session. Record the outcome in `specs/003-accounts-profiles/research.md` D1. Main risk for SC-001; do this first
- [x] T008 Configure Better Auth (Drizzle adapter, email and password, anonymous plugin, cookie `HttpOnly`/`Secure`/`SameSite=Lax`, one session lifetime of 90 days refreshed once a day, with the 30 days of an account applied by the session middleware (research.md D6; built so in PR #33), trusted origins from `ALLOWED_ORIGINS`) in `packages/platform/src/auth/index.ts` (spec FR-015, FR-016; contracts/http-api.md header) Settings from research.md "Decisions from the install-time answers": the anonymous plugin with `disableDeleteAnonymousUser: true` and the before-hook that refuses account creation in a guest session with `GUEST_USE_UPGRADE` (D1); `bearer({ requireSignature: true })` (D2); `user.deleteUser` left off (D3); `rateLimit.enabled: false` and the client-address setting behind the proxy (D4); `isPlaceholderEmail` in `packages/platform/src/auth/placeholder.ts` and the guest placeholder domain (D5); one session lifetime of 90 days with a one-day refresh, the 30-day end of an account's session being the middleware's in T012 (D6); `account.accountLinking.disableImplicitLinking: true` and `allowDifferentEmails: true`, `telemetry` left unset with a test that it is not enabled (D7). `drizzle-orm` here and in `packages/db` stay the same version
- [x] T009 ⚑ Ask first. Generate the Better Auth tables with its CLI and add `deleted_at` to `user` in `packages/db/src/schema/auth.ts` (data-model.md `user.deleted_at`, `session.expires_at`, `account.provider_id`, `account.account_id`, `account.password`). If 001 left a single `packages/db/src/schema.ts`, turn it into `packages/db/src/schema/index.ts` re-exporting both files `user.email` and `user.name` stay `NOT NULL` as the library generates them (research.md D5)
- [x] T010 ⚑ Ask first. Add `profiles` and `handle_holds` with the unique index on `lower(handle)` in `packages/db/src/schema/profiles.ts` (data-model.md `profiles.handle`, `profiles.display_name`, `profiles.avatar_seed`, `profiles.is_guest`, `profiles.handle_changed_at`, `profiles.terms_version`, `profiles.privacy_version`, `profiles.terms_accepted_at`, `profiles.age_confirmed_at`, `profiles.last_seen_at`, `profiles.created_at`, `handle_holds.handle_lower`, `handle_holds.held_until`, `handle_holds.reason`, `handle_holds.released_by`); generate one migration for T009 and T010 together in `packages/db/drizzle/`
- [x] T011 [P] Typed API client `hc<AppType>()` with the single type-only import of the server's route types in `packages/api-client/src/index.ts`
- [x] T012 Mount `/api/auth/*` in `apps/server/src/routes/auth.ts`; session middleware that accepts the cookie, or a bearer token from a client on another allow-listed origin, and rejects mutating requests whose `Origin` is not on the allow-list, in `apps/server/src/middleware/session.ts`; shared error body `{ code, message }` in `apps/server/src/errors.ts` (spec FR-016, FR-032; research R10) The middleware ends an account's session whose last refresh is more than 30 days old and leaves a guest's for 90 (research.md D6), and reads the client address in one place from the proxy's header (D4)
- [x] T013 [P] Handle rules: format, reserved list (which includes every handle starting with `guest-`, so an account can never look like a guest), held-handle check, guest handle generator `guest-` + 6 base32 characters in `packages/platform/src/handles/{validate,reserved,holds,guest}.ts` (spec FR-020, FR-021; research R2, R3; data-model.md `profiles.handle`)
- [x] T014 [P] Deterministic SVG avatar (8×8 mirrored glyph plus the handle's first letter, contrast-checked palette) in `packages/ui-kit/src/avatar/` with a unit test that the same seed gives the same SVG and that it contains a letter, not only colour (spec FR-024; research R4)
- [x] T015 [P] Redis token buckets with configurable limits in `packages/platform/src/ratelimit.ts` and a unit test against a fake store (research R8)
- [x] T016 [P] `Mailer` interface, development implementation and plain-text plus HTML templates (verify, reset, email-change notice) in `packages/platform/src/mail/` (research R5)
- [x] T017 SMTP implementation selected by environment in `packages/platform/src/mail/smtp.ts`, with delivery failures logged (spec FR-031). From the review of PR #30: when a login is configured the connection must be encrypted before it is sent (implicit TLS, or STARTTLS required and not merely used when offered), with a test against a server that offers no STARTTLS; the development mailer can never be selected in production, with a negative test; STARTTLS and port 465 with authentication are checked on both runtimes (research A7)
- [x] T018 Integration tests for T012: a request without a session gets `401` from `GET /api/me`; a mutating request with an `Origin` outside the allow-list is rejected; a bearer token for a valid session works from an allow-listed other origin; an expired or revoked token is rejected, in `apps/server/test/auth/session.int.test.ts` (spec FR-016, FR-032) Also: the bare value of `session.token` sent as a bearer token is refused, only the signed form works (research.md D2); an account's session last refreshed 31 days ago is refused and a guest's is not (D6); `POST /api/auth/delete-user` and `POST /api/auth/delete-anonymous-user` remove nothing (D3, D1)

**Checkpoint**: The schema is migrated, `/api/auth/*` answers, and the guest-upgrade approach is proven.

---

## Phase 3: User Story 1 - Play as a guest without signing up (Priority: P1) 🎯 MVP

**Goal**: One click gives a guest identity with a generated handle and avatar that survives reloads and browser restarts.

**Independent Test**: Spec Story 1: fresh browser → Play → guest identity; reload and restart → same identity.

### Tests for User Story 1

- [x] T019 [P] [US1] Integration test: anonymous sign-in creates `user` and `profiles` with `is_guest = true` and a valid guest handle; `GET /api/me` returns `isGuest: true`; the cookie keeps the same identity on a later request, in `apps/server/test/auth/guest.int.test.ts` (spec FR-001, FR-002)
- [x] T020 [P] [US1] Integration test: the 4th guest from one address within an hour is refused, in `apps/server/test/auth/guest-limit.int.test.ts` (spec FR-003)
- [x] T021 [P] [US1] Negative tests: a guest gets `404` from `GET /api/profiles/<guest handle>`, cannot `PATCH /api/me/profile`, and `GET /api/me` for one guest never returns another identity's data, in `apps/server/test/auth/guest-boundaries.int.test.ts` (spec FR-004)
- [x] T022 [US1] Playwright: fresh context → Play → identity badge shows the guest marker and the save-progress prompt; reload and a new page in the same context keep the identity; under 3 s from click to identity, in `apps/web/tests/accounts/guest.spec.ts` (spec SC-003)

### Implementation for User Story 1

- [x] T023 [US1] Anonymous sign-in hook that creates the `profiles` row with a generated guest handle, `avatar_seed = user_id` and `last_seen_at` in `packages/platform/src/auth/guest.ts` (data-model.md `profiles.is_guest`, `profiles.avatar_seed`, `profiles.last_seen_at`)
- [x] T024 [US1] Apply the guest-creation limit (3 per address per hour) to anonymous sign-in in `apps/server/src/routes/auth.ts` (spec FR-003) The limit is a platform bucket (T015); the library's own limiter is off (research.md D4). From the review of PR #33: until T024, T035 and T037 are merged the library's routes under `/api/auth` have no limit at all and sign-up tells whether an address has an account, so the stack is not put on a public address before then (M2). The bucket is keyed by the address as `clientAddress` returns it, already normalised (IPv4-mapped forms as IPv4, IPv6 by its /64). `clientAddress` gives null when the proxy's header is not exactly one address; a request without an address is refused, never counted in a bucket shared by all such requests and never let through uncounted
- [x] T025 [US1] Update `profiles.last_seen_at` at most once per hour per session in `apps/server/src/middleware/session.ts` (data-model.md `profiles.last_seen_at`)
- [x] T026 [US1] `GET /api/me` in `apps/server/src/routes/me.ts` (contracts/http-api.md section 2) A placeholder address is never returned (research.md D5)
- [x] T027 [US1] Play-as-guest entry on the home page and an identity badge with guest marker, avatar and save-progress prompt in `apps/web/src/routes/+page.svelte` and `apps/web/src/routes/+layout.svelte` (spec Story 1 scenarios 1 and 4)

**Checkpoint**: Guests exist and persist. This is the MVP.

---

## Phase 4: User Story 2 - Create an account with email and password (Priority: P2)

**Goal**: Sign-up with terms and age confirmation, email verification, sign-in and sign-out, password reset, session management.

**Independent Test**: Spec Story 2 and quickstart section D.

### Tests for User Story 2

- [x] T028 [P] [US2] Integration test: sign-up with valid email, password, handle, terms and age confirmation creates the account and `profiles` with `terms_version`, `privacy_version`, `terms_accepted_at`, `age_confirmed_at`; missing age confirmation (with `MIN_ACCOUNT_AGE` from config) or terms is refused; passwords of 7 and 129 characters are refused, 8 and 128 accepted, in `apps/server/test/auth/signup.int.test.ts` (spec FR-006, FR-007, FR-030 default)
- [x] T029 [P] [US2] Integration test against Mailpit: a verification email is sent; the link verifies once; a reused, a 24-hour-old, and an earlier link after a newer one are refused; a second resend within a minute is refused, in `apps/server/test/auth/verify.int.test.ts` (spec FR-008)
- [x] T030 [P] [US2] Integration test: password reset link works once within 1 hour, an older link is refused, a successful reset ends all other sessions, in `apps/server/test/auth/reset.int.test.ts` (spec FR-009)
- [x] T031 [P] [US2] Negative tests: sign-up and reset requests for an existing and a new email give identical responses (status, body, and no measurable timing branch beyond noise); the 6th failed sign-in within a minute per account and per address is refused; one user's verification or reset token cannot verify or reset another account, in `apps/server/test/auth/enumeration-and-limits.int.test.ts` (spec FR-010, FR-011)
- [x] T032 [P] [US2] Integration test: email change sends a verification to the new address and a notice to the old one, and the address changes only after verification, in `apps/server/test/auth/email-change.int.test.ts` (spec edge case, FR-008)
- [x] T033 [P] [US2] Integration test: sign out ends the current session; "sign out other sessions" ends all others; a signed-out cookie gets `401`, in `apps/server/test/auth/sessions.int.test.ts` (spec FR-015)
- [x] T034 [US2] Playwright: sign-up, sign-in, reset and verify pages work with JavaScript disabled and by keyboard alone, in `apps/web/tests/accounts/email-flows.spec.ts` (spec SC-009; contracts/http-api.md section 3)

### Implementation for User Story 2

- [x] T035 [US2] Email and password settings (length 8-128, verification on sign-up and email change with 24 h single-use links, reset with 1 h links revoking other sessions, generic errors) in `packages/platform/src/auth/index.ts` (spec FR-007 to FR-010). From the review of PR #33: an address at the placeholder domain is refused on email change as it is on sign-up (`isPlaceholderEmail`), with a test (M3); sign-up for an address that has an account answers like one for a new address (today the library answers `422 USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL`)
- [x] T036 [US2] Sign-up hook that validates the handle (T013), requires terms and age confirmation against `MIN_ACCOUNT_AGE`, and writes `profiles` in the same transaction, in `packages/platform/src/auth/signup.ts` (data-model.md `profiles.terms_version`, `profiles.privacy_version`, `profiles.terms_accepted_at`, `profiles.age_confirmed_at`)
- [x] T037 [US2] Sign-in limits (5 per minute per account and per address) and resend limit (1 per minute) in `apps/server/src/routes/auth.ts` (spec FR-011, FR-008) Both are platform buckets (T015), keyed by account and by address; the library's own limiter is off, so tests and production run the same limits (research.md D4). From the review of PR #33: the account bucket is keyed by the user id or the address in lower case, never by the address as typed (`Victim@x` and `victim@x` are one account); `/change-password` gets the same per-account limit on wrong current passwords; see T024 for what must not be public before these limits exist, and for a request without a client address
- [x] T038 [P] [US2] Pages `/signup`, `/signin`, `/reset`, `/reset/[token]`, `/verify/[token]` with progressive enhancement in `apps/web/src/routes/{signup,signin,reset,verify}/`
- [x] T039 [P] [US2] Privacy and terms pages with placeholder text marked for the owner, linked from sign-up and from the footer in `apps/web/src/routes/privacy/`, `apps/web/src/routes/terms/` and `apps/web/src/routes/+layout.svelte` (spec FR-029)
- [x] T040 [US2] Account settings: change email, change password, session list with sign out others, in `apps/web/src/routes/settings/account/`

**Checkpoint**: Email accounts work end to end, independently of guests.

---

## Phase 5: User Story 3 - A guest saves their progress by creating an account (Priority: P3)

**Goal**: Upgrade keeps the same identity and everything attached to it (milestone acceptance, part 1).

**Independent Test**: Quickstart section B.

### Tests for User Story 3

- [x] T041 [P] [US3] Integration test (acceptance SC-001): create a guest, attach records to its id (its `profiles` row and a session; plus a test-only table with a foreign key to `user.id` created in the test database, standing in for later features' records), upgrade with email and password through `POST /api/me/upgrade`, assert the same `userId`, `isGuest: false`, the chosen handle, and every record still attached, while the session is replaced: the guest's sessions end, its cookie and token stop working, and a new session of the same user id is answered (review of PR #47, finding 2), in `packages/platform/test/auth/guest-upgrade.int.test.ts` (spec FR-018)
- [x] T042 [P] [US3] Negative test: upgrading with an email that belongs to another account is refused and neither identity changes, in `packages/platform/test/auth/guest-upgrade-conflict.int.test.ts` (spec FR-019) Also: `/sign-up/email` and a social sign-in with `requestSignUp: true` in a guest session are refused with `GUEST_USE_UPGRADE` and create no user; a guest who signs in to an existing account leaves the guest's `user` and `profiles` rows unchanged and nothing of the guest's is attached to the account; the 6th upgrade attempt within a minute is refused (research.md D1, D8)

### Implementation for User Story 3

- [x] T043 [US3] In-place upgrade (research.md D1, proven by T007) in `packages/platform/src/auth/upgrade.ts` and `POST /api/me/upgrade` in `apps/server/src/routes/me.ts` (contracts/http-api.md section 2): on the guest's own rows, replace the placeholder email, clear `user.is_anonymous` and `profiles.is_guest`, create the credential account, set the chosen handle and terms fields, leave `profiles.handle_changed_at` unset (the handle chosen at upgrade is a first choice, not a change; spec edge case), send the verification mail; refuse an email that belongs to another identity with `409 UPGRADE_CONFLICT` without merging; limit attempts like sign-in. Finishing an upgrade by Google or Discord after `/link-social` moved to T054 while building wave 5 (it needs the providers, which T054 configures). From the review of PR #33: an address at the placeholder domain is refused (`isPlaceholderEmail`), with a test (M3); the library's after-hooks run when its own savepoint ends, before the outer transaction commits, so the verification mail is sent after the outer commit and never from inside it (L14)
- [x] T044 [US3] Save-progress flow from the guest session (sign-up form pre-filled for upgrade) and `/welcome` for choosing a handle, in `apps/web/src/routes/signup/` and `apps/web/src/routes/welcome/` A guest's "create account" goes to the upgrade form and a guest's provider button to the link route, never to the plain sign-up; the sign-in page tells a guest that signing in to an existing account leaves the guest's progress behind (research.md D1)

**Checkpoint**: Acceptance part 1 passes.

---

## Phase 6: User Story 4 - Every player has a public profile page (Priority: P4)

**Goal**: Server-rendered profile at `/u/<handle>` that works without JavaScript (milestone acceptance, part 2); handle and display-name changes.

**Independent Test**: Quickstart sections C and E.

### Tests for User Story 4

- [x] T045 [P] [US4] Integration tests: `GET /api/profiles/:handle` is case-insensitive and returns `canonicalHandle`; returns `404` for unknown, guest and deleted handles; the response contains only `handle`, `displayName`, `avatarSeed`, `createdAt`, `verified`, `sections` and never email, `is_anonymous`, `last_seen_at`, terms or age fields, in `apps/server/test/profiles/get.int.test.ts` (spec FR-022, FR-023)
- [x] T046 [P] [US4] Integration tests: handle change refused within 30 days with `allowedAt`; released handle held 90 days; reserved, invalid and taken-in-other-case handles refused; two concurrent claims of one handle give one success and one `HANDLE_TAKEN`; display name trimmed, 1-32 characters, control characters refused; a signed-out visitor and a guest cannot `PATCH /api/me/profile`; a body naming another `userId` changes only the caller's profile, in `apps/server/test/profiles/update.int.test.ts` (spec FR-020, FR-021)
- [x] T047 [US4] Playwright (acceptance SC-002): with JavaScript disabled `/u/<handle>` shows handle, display name, avatar, join date and verified status, with `<title>` and Open Graph tags; other-case URL redirects (301); unknown handle shows a 404 page, in `apps/web/tests/accounts/profile-nojs.spec.ts`

### Implementation for User Story 4

- [x] T048 [US4] `GET /api/profiles/:handle` with an explicit field allow-list and an empty `sections` object for later features, and `GET /api/handles/:handle/available` with a rate limit taken from configuration, in `apps/server/src/routes/profiles.ts` (contracts/http-api.md section 2; spec FR-025)
- [x] T049 [US4] `PATCH /api/me/profile` with the 30-day rule and a `handle_holds` row on change that records who released the handle, in `apps/server/src/routes/me.ts`; the previous owner may take their held handle back, nobody else may (spec FR-021 "not available to others"), with a negative test for another identity (data-model.md `profiles.handle_changed_at`, `handle_holds.held_until`, `handle_holds.reason`, `handle_holds.released_by`)
- [x] T050 [P] [US4] Server-rendered profile page with meta tags, canonical redirect and 404, in `apps/web/src/routes/u/[handle]/+page.server.ts` and `+page.svelte` (research R6)
- [x] T051 [P] [US4] Profile settings page (handle, display name, next allowed change date) in `apps/web/src/routes/settings/profile/`

**Checkpoint**: Acceptance part 2 passes.

---

## Phase 7: User Story 5 - Sign in with Google or Discord (Priority: P5)

**Goal**: Provider sign-up and sign-in, explicit linking, unlinking with the last-method guard.

**Independent Test**: Spec Story 5; real providers checked by hand per quickstart section B.

### Tests for User Story 5

- [ ] T052 [P] [US5] Integration tests with the providers' token and user-info endpoints stubbed (stub method chosen at install time and recorded in research.md): first provider sign-in creates a verified account and sends the user to `/welcome`; a provider without email still creates an account; guest upgrade through a provider keeps the id, in `apps/server/test/auth/social.int.test.ts` (spec FR-012, FR-018) The upgrade through a provider is `/link-social` from the guest session; a visitor's first provider sign-in carries `requestSignUp: true` (research.md D1)
- [ ] T053 [P] [US5] Negative tests: a provider account whose email matches an existing account does not link automatically; linking without a session is refused; a provider account already linked to user A cannot be linked to user B; removing the last sign-in method is refused; a cancelled or refused provider flow leaves the visitor signed out with a message, in `apps/server/test/auth/social-boundaries.int.test.ts` (spec FR-013, FR-014, FR-019) Also: a provider sign-in without `requestSignUp` for an unknown provider account creates no user; a guest's upgrade through a provider whose email belongs to another account is refused and the link is not kept (FR-019)

### Implementation for User Story 5

- [ ] T054 [US5] Google and Discord providers, verified-on-creation, no automatic linking, provider list built from configuration so another provider is configuration only, in `packages/platform/src/auth/providers.ts` (spec FR-012, FR-013, FR-033) Each provider has `disableImplicitSignUp: true`, and `mapProfileToUser` gives a Discord account without an email a placeholder address (research.md D1, D5). From the review of PR #33: sign-in and linking by a provider's id token stay off (`disableIdTokenSignIn`; that path of `/link-social` skips `validateUserInfo`), and the provider's access, refresh and id tokens are not stored (H1, M4; research.md). Moved here from T043 while building wave 5: finish a guest's upgrade by Google or Discord after `/link-social`, in `packages/platform/src/auth/upgrade.ts` beside the email upgrade: clear `user.is_anonymous` and `profiles.is_guest`, take the provider's verified address when no other user has it and refuse otherwise without keeping the link (FR-019), leave `handle_changed_at` unset so `/welcome` lets the new account choose its first handle (data-model.md "State transitions"). From the review of PR #47: an account without a `profiles` row (a provider sign-up before it chose a handle) gets `404` on `PATCH /api/me/profile`, so its first handle choice on `/welcome` creates its `profiles` row, with the terms and age fields, rather than going through `PATCH`
- [ ] T055 [US5] Last-method guard on unlink in `packages/platform/src/auth/providers.ts` (spec FR-014)
- [ ] T056 [P] [US5] Provider buttons on sign-in and sign-up, link and unlink in account settings, error message after a cancelled flow, in `apps/web/src/routes/{signin,signup}/` and `apps/web/src/routes/settings/account/` The buttons send `requestSignUp: true` only for a visitor without a session (research.md D1)

**Checkpoint**: All sign-in methods work.

---

## Phase 8: User Story 6 - Delete my account and take my data with me (Priority: P6)

**Goal**: Data export, account deletion with tombstone, and guest expiry.

**Independent Test**: Quickstart section F.

### Tests for User Story 6

- [x] T057 [P] [US6] Integration test (SC-007): the export contains every field named in data-model.md "Exports registry" for `account`, `profile`, `signInMethods`, `sessions`; contains no password hash, provider token or session token; contains only the caller's data, in `apps/server/test/privacy/export.int.test.ts` (spec FR-026)
- [x] T058 [P] [US6] Integration test (SC-008): after deletion, sign-in fails, all sessions are revoked, the profile returns `404`, the handle is held for 90 days, the `user` row remains as a tombstone with a placeholder email (`deleted-<user id>@placeholder.invalid`), an empty name and `deleted_at` set, the real address can be used for a new sign-up, rows in the test-only table from T041 still reference it, and a scan of every column of every 003 table finds no personal value of the deleted user, in `apps/server/test/privacy/deletion.int.test.ts` (spec FR-028)
- [x] T059 [P] [US6] Negative tests: deletion without re-authentication in the last 5 minutes gets `403 REAUTH_REQUIRED`; a signed-out visitor gets `401` on export and delete; a guest is refused on export and delete (contracts/http-api.md: account only); a request cannot delete or export another user, in `apps/server/test/privacy/boundaries.int.test.ts` (spec FR-027)
- [x] T060 [P] [US6] Integration test: a guest unused for 90 days is tombstoned by the expiry job, a guest used 89 days ago is not, in `apps/server/test/privacy/guest-expiry.int.test.ts` (spec FR-005)

### Implementation for User Story 6

- [x] T061 [P] [US6] Exporters registry and the four 003 exporters in `packages/platform/src/privacy/exporters.ts` (data-model.md "Exports registry") `account.email` is null when the stored address is a placeholder (research.md D5)
- [x] T062 [US6] Deletion transaction (delete sessions, accounts and verification rows; set `user.email` to `deleted-<user id in lower case>@placeholder.invalid` (the column takes lower case only) and `user.name` to an empty string, set `user.deleted_at`; delete `profiles`; insert `handle_holds` with reason `deleted`) in `packages/platform/src/privacy/delete.ts`. The library's delete route is not used: it removes the row (research R7, A3, D3; data-model.md `user.deleted_at`, `handle_holds.reason`) The tombstoned user id is never shown again: any later view that names the identity (profile, match history, leaderboards) shows a deleted player (ruling on PR #47, 2026-12-17).
- [x] T063 [US6] `GET /api/me/export` and `POST /api/me/delete` with the 5-minute re-authentication rule, checked by the platform as "this session was created within the last 5 minutes" (research.md D3) in `apps/server/src/routes/me.ts` (contracts/http-api.md section 2). From the review of PR #48: after a deletion the route calls live play's `sessionsEnded(userId)`, so the account's match sockets close with 1008.
- [x] T064 [US6] Guest expiry job reusing T062 for guests whose `last_seen_at` is older than 90 days; choose `apps/server/src/jobs/guest-expiry.ts` or `apps/worker` (plan leaves this open) and record the choice in `specs/003-accounts-profiles/research.md` (spec FR-005) An abandoned guest (one whose owner signed in to an existing account) is removed by this job like any other unused guest (research.md D1)
- [x] T065 [P] [US6] Export and delete controls with re-authentication prompt in `apps/web/src/routes/settings/account/`
- [x] T066 [US6] Deletion hooks registry (`onUserDeleted` callbacks run before the transaction) in `packages/platform/src/privacy/hooks.ts`, so 004 can forfeit a running seat (spec edge case "Deletion requested while the player is in a running match")

**Checkpoint**: All six stories work independently.

---

## Phase 9: Polish & Cross-Cutting Concerns

- [ ] T067 ⚑ Ask first. Add 003's environment variables to the table in `specs/001-foundation/contracts/operations.md` section 2 (the lead adds the variables of T006 when wave 1 merges, since some are required from then on; this task checks the table against the final `env.ts`)
- [ ] T068 When the owner answers spec FR-030 (minimum age), record the dated decision in `specs/003-accounts-profiles/spec.md` FR-030 and research R9, set the `MIN_ACCOUNT_AGE` default in `apps/server/src/env.ts`, and adjust the sign-up wording; no other code change is expected. Until then the default `16` applies and this task is not a blocker. Mihailo decided 16 on 2026-12-18, recorded in spec FR-030 and research R9; the `MIN_ACCOUNT_AGE` default is already `16`, so what is left is to check the sign-up page's wording against FR-030
- [ ] T069 [P] Timing checks: guest under 3 s (SC-003), email sign-up and verification under 3 minutes (SC-004), profile readable within 1 s on a throttled mobile profile (SC-006), recorded in the milestone PR
- [ ] T070 Measure email delivery (95% within 1 minute, SC-005) against the provider the owner chooses; blocked on that choice (research R5)
- [ ] T071 Run quickstart sections B-F for real and record the acceptance check (SC-001, SC-002) in the milestone PR
- [ ] T072 Re-run the plan's Constitution Check and update `specs/003-accounts-profiles/plan.md` if anything changed
- [ ] T073 Stop the development stack, remove its volumes, Mailpit data and test OAuth sessions

---

## Phase 10: Owner decisions of 2026-12-18

**Goal**: Build the three decisions of Mihailo of 2026-12-18 (issue #8, research.md D8) that change code already built: look-alike handles fold together, the email-change notice masks the new address, and a stranger alone cannot lock an account by wrong passwords.

**Wave**: one wave, listed by the lead on [#8](https://github.com/thechosen8/platform/issues/8), in one PR of its own (T074 changes a migration and T076 the sign-in limits, so the lead reviews the PR alone). T074 must merge before the first real accounts exist.

- [ ] T074 ⚑ Ask first. Fold look-alike characters in handles (spec FR-020, edge case "look-alike ASCII characters"; research.md D8). Add `handleFoldKey(handle)` beside `handleKey` in `packages/platform/src/handles/format.ts`: lower case, then a small fixed folding set (`i`, `l`, `1` to one character; `o` and `0` to one; `rn` to `m`; `vv` to `w`), written out in one table and recorded in `specs/003-accounts-profiles/research.md`; any further pair the implementer proposes is named in the PR for the lead to accept. Use it wherever a handle is checked as taken, reserved or held: `handleSkeleton` and `isReservedHandle` in `packages/platform/src/handles/reserved.ts` (fold the reserved lists the same way, and strip trailing digits before folding so `admin1` and `adm1n` are both still refused), `decideHandleClaim` in `packages/platform/src/handles/validate.ts`, holds in `packages/platform/src/handles/holds.ts`, the claims in `packages/platform/src/auth/handle-claim.ts`, `packages/platform/src/profiles/update.ts` and `packages/platform/src/privacy/delete.ts`. In the database, uniqueness moves to the folded key so two claims at the same moment cannot both pass: a folded column on `profiles` (a generated column or one the platform writes; record the choice in research.md) with a unique index, and the hold keyed by the folded handle, in `packages/db/src/schema/profiles.ts`, with one migration in `packages/db/drizzle/` and a test that ties the SQL folding to `handleFoldKey`, as `schema-parity.test.ts` ties `HANDLE_PATTERN`. There are no real accounts yet, so the migration needs no merging rule: it refuses to proceed, naming how many profiles collide (no handle or address in the message), if two existing handles or two holds fold to the same key. Tests: `packages/platform/test/handles/validate.test.ts`, `reserved.test.ts` and `holds.test.ts` (`AIice` is taken when `Alice` exists, `adm1n`, `Adrnin` and `rnod` are reserved, a held `lumen_fox` also holds `Iumen_fox` for everyone but the one who released it, a handle that folds to no other stays free), `packages/db/test/accounts-schema.int.test.ts` (the index refuses `AIice` beside `Alice`, also inserted at the same moment; the migration stops on a colliding pair), and `apps/server/test/profiles/update.int.test.ts` (a change to a look-alike of another player's handle answers `HANDLE_TAKEN`)
- [ ] T075 [P] Show the new address masked in the email-change notice to the old address (research.md D8; spec edge case "A player changes their email address"): `newAddressInNotice` in `packages/platform/src/mail/templates.ts` keeps the first character of the local part and of the domain's first label, replaces the rest of each with `***`, and keeps the top-level domain (`jane@example.com` gives `j***@e***.com`), in both the text and the HTML part. Tests in `packages/platform/test/mail/templates.test.ts` (the masked form for short and long parts and for a domain with several labels; the full new address appears in neither part) and, where it reads the notice, `apps/server/test/auth/email-change.int.test.ts`
- [ ] T076 [P] ⚑ Ask first; touches the rate-limit logic, the lead's to review. Wrong-password limits (spec FR-011, Story 2 scenario 5; research.md D8): failed attempts are limited to 5 a minute per client address (`signIn`, unchanged), 5 a minute per account from each client address (`signInAccountFromAddress`), and 20 a minute per account in all (`signInAccount`, from 5), in `DEFAULT_LIMITS` in `packages/platform/src/ratelimit.ts`, with its comment brought up to date. Check that the routes in `apps/server/src/routes/auth.ts` that take only `signInAccount` (a wrong current password on a password change and on an email change) also take `signInAccountFromAddress`, so 5 wrong passwords from one address still stop that address; update research.md "Sign-in limits" and `specs/003-accounts-profiles/contracts/http-api.md` where they name the numbers. Tests in `packages/platform/test/ratelimit.test.ts` and `apps/server/test/auth/enumeration-and-limits.int.test.ts`: the 6th failed attempt on one account from one address is refused; from a second address the same account can still be tried; the 21st failed attempt on one account across addresses in a minute is refused, the right password included; a password change and an email change count in the same buckets

**Checkpoint**: The three decisions are built; handles are folded before any real account exists.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: needs 001 US1 (workspaces). T001-T003 are ⚑ and go in one small PR first.
- **Foundational (Phase 2)**: needs Setup, plus 001 US3 (PostgreSQL, Redis) and US4 (migrations). T009 and T010 are ⚑ and go in their own PR. T007 runs before T043 is designed. Blocks all stories.
- **US1 (Phase 3)**: after Phase 2.
- **US2 (Phase 4)**: after Phase 2; independent of US1.
- **US3 (Phase 5)**: needs US1 (guests) and US2 (sign-up).
- **US4 (Phase 6)**: after Phase 2; its tests need an account, created through US2's sign-up or a fixture.
- **US5 (Phase 7)**: after Phase 2; its guest-upgrade test needs US3.
- **US6 (Phase 8)**: after Phase 2; T058 reuses the test-only table from T041 (US3).
- **Polish (Phase 9)**: after all stories, except T068 (whenever the owner answers) and T070 (when the provider is chosen).
- **Owner decisions (Phase 10)**: after Phase 8; independent of wave 6 (US5) except that T074 and wave 6's `/welcome` handle choice both reach the handle claim, so whichever merges second takes the other in. T074 must merge before the first real accounts exist (before the run on the real server opens sign-up to anyone).

### Within Each User Story

- Tests first, failing before implementation.
- Server routes before the pages that call them.
- T012 and T025 both edit `apps/server/src/middleware/session.ts`; T024, T037 and T076 all edit `apps/server/src/routes/auth.ts`; T026, T049 and T063 all edit `apps/server/src/routes/me.ts`; `apps/web/src/routes/settings/account/` is edited by T040, T056 and T065. Do these in order, not in parallel.

### Parallel Opportunities

- T005 with T006; T011, T013, T014, T015, T016 after T008.
- Within each story, the test tasks marked [P].
- US1, US2, US4 and US6 can proceed in parallel after Phase 2 if the shared files above are sequenced.
- Keep at most two heavy jobs (integration suites, Playwright, Compose stacks) at once on the development machine; Playwright with one worker.

---

## Parallel Example: User Story 2

```bash
Task: "Integration test for sign-up in apps/server/test/auth/signup.int.test.ts"
Task: "Integration test for verification in apps/server/test/auth/verify.int.test.ts"
Task: "Integration test for reset in apps/server/test/auth/reset.int.test.ts"
Task: "Negative tests for enumeration and limits in apps/server/test/auth/enumeration-and-limits.int.test.ts"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Phase 1 and Phase 2 (including the T007 spike).
2. Phase 3 (US1): guests.
3. Stop and validate with spec Story 1.

### Incremental Delivery

1. US1 → guests can play once 004 exists.
2. US2 → email accounts.
3. US3 → acceptance part 1.
4. US4 → acceptance part 2; the milestone check (T071) can run here.
5. US5 → social sign-in.
6. US6 → export, deletion and guest expiry (needed before public launch, constitution VIII).

---

## Notes

- [P] tasks touch different files and have no dependencies on unfinished tasks.
- ⚑ tasks go in their own PR, reviewed by the lead alone (AGENTS.md "Ask first").
- PRs follow AGENTS.md: never one per task; tick tasks in this file in the same PR.
- Use made-up fixtures only; never real emails, tokens or addresses in tests or PRs.
