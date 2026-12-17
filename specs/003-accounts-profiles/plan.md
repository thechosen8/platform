# Implementation Plan: Accounts and Public Profiles

**Branch**: `003-accounts-profiles` (folder only; no git branch created) | **Date**: 2026-12-17 | **Spec**: [spec.md](./spec.md)

**Note**: This plan follows the `/speckit-plan` workflow. Decisions are in [research.md](./research.md).

## Summary

Add identity to the platform: Better Auth in the Hono server (email and password with verification and reset, Google and Discord, anonymous guests whose upgrade keeps the same user id), a `profiles` table with case-insensitive handles, generated SVG avatars, server-rendered SvelteKit pages for sign-up, settings and public profiles at `/u/<handle>`, privacy and terms pages, data export and account deletion, a swappable SMTP mailer, and per-endpoint rate limits. The first task proves the guest-upgrade identity guarantee against the installed library, because the acceptance check depends on it. Milestone M2 is done when a guest upgrades keeping the same user id and a profile renders with JavaScript off, both run for real.

## Technical Context

**Language/Version**: TypeScript strict on Bun and Node 24 (server); SvelteKit with Svelte 5 (web).

**Primary Dependencies**: Better Auth with Drizzle adapter, anonymous plugin, Google and Discord providers; Drizzle ORM; Zod; `ioredis`; an SMTP client; SvelteKit. Confirmed at install time (research.md "Install-time answers"): Better Auth 1.7.30 with its `anonymous` and `bearer` plugins, Nodemailer 10.6.7. What the installed library does differently from the draft, and how the feature is built around it, is in research.md "Decisions from the install-time answers": a guest is upgraded in place on its own row, deletion and rate limits are the platform's, and "no email" is a placeholder address.

**Storage**: PostgreSQL (`user`, `session`, `account`, `verification`, `profiles`, `handle_holds`); Redis for rate-limit buckets.

**Testing**: Vitest (Node, two workers) for unit tests; server integration tests on Bun and Node against PostgreSQL, Redis and a Mailpit container; Playwright for page flows including a JavaScript-disabled profile check.

**Target Platform**: The 001 stack; browsers (current evergreen desktop and mobile).

**Project Type**: Web platform (server API plus server-rendered web app).

**Performance Goals**: Profile page HTML served in under 300 ms at the server (supports SC-006); guest creation under 3 s end to end (SC-003).

**Constraints**: Cookie auth on one origin for the browser, no CORS; sessions also usable as a bearer token from an allow-listed other origin for a later native client, whether a rewrite or a shell around the web interface (FR-032, research R10); personal data minimal; no uploads; Bun global only in 001's adapter.

**Scale/Scope**: About 10 pages, 6 platform endpoints, 2 new tables plus the library's 4.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| # | Principle | Status | Evidence |
|---|---|---|---|
| I | Pure, Deterministic Rules | Not applicable | No game rules involved. |
| II | Server Authority, Per-Player Views | Pass | All identity decisions on the server; session cookie not readable by scripts (FR-016). |
| III | The Engine Knows No Game | Not applicable | Identity code lives in `packages/platform` and `apps/*`; no game or engine changes. |
| IV | Proven by Tests and Simulation | Pass | Integration tests on both runtimes; acceptance check run with Playwright, JavaScript disabled (quickstart). |
| V | Settled Once, Recomputable Forever | Pass | Deletion tombstones `user` instead of removing it, so match results and rating history stay intact (FR-028, R7). |
| VI | Original Work Only | Pass | Avatars generated in-house; no third-party artwork (R4). |
| VII | Small, Portable, Explicit | Pass | One auth library, SMTP keeps the email provider swappable, versions confirmed at install (R1, R5). |
| VIII | Players First | Pass | Guests unrated and without free-text chat; verified accounts for rated play; deletion and export delivered; avatars not colour-only; keyboard-operable forms (FR-004, FR-017, FR-024, FR-026 to FR-028, SC-009). |

Post-design re-check (after Phase 1): unchanged, no deviations.

## Project Structure

### Documentation (this feature)

```text
specs/003-accounts-profiles/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── http-api.md
└── checklists/
    └── requirements.md
```

### Source Code (repository root)

```text
packages/
  db/src/schema/auth.ts            # generated Better Auth tables (+ user.deleted_at)
  db/src/schema/profiles.ts        # profiles, handle_holds
  db/drizzle/                      # new migrations
  platform/src/auth/               # Better Auth configuration, hooks (profile creation, guest upgrade)
  platform/src/handles/            # validation, reserved list, holds
  platform/src/privacy/            # exporters registry, deletion transaction
  platform/src/mail/               # Mailer interface, SMTP and dev implementations, templates
  platform/src/ratelimit.ts        # Redis token buckets
  api-client/src/index.ts          # typed client (hc<AppType>), type-only import of server routes
  ui-kit/src/avatar/               # deterministic SVG avatar
apps/
  server/src/routes/auth.ts        # mounts /api/auth/*
  server/src/routes/me.ts          # /api/me, guest upgrade, profile, export, delete
  server/src/routes/profiles.ts    # /api/profiles/:handle, handle availability
  server/src/jobs/guest-expiry.ts  # or in apps/worker: deletes guests unused for 90 days
  web/src/routes/{signup,signin,reset,verify,welcome}/
  web/src/routes/settings/{account,profile}/
  web/src/routes/u/[handle]/
  web/src/routes/{privacy,terms}/
deploy/compose.dev.yaml            # adds Mailpit for development
```

**Structure Decision**: The constitution's layout. Domain logic in `packages/platform`, HTTP wiring in `apps/server`, pages in `apps/web`, avatar in `packages/ui-kit` so the game shell can reuse it.

## Complexity Tracking

No constitution violations.
