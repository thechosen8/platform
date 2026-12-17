# Contract: Accounts and Profiles HTTP Interface

**Feature**: 003-accounts-profiles | **Date**: 2026-12-17

All routes are on the platform's single origin (001). Requests and responses are JSON unless stated; every payload is checked by a Zod schema at the edge. In the browser, authentication is the session cookie (`HttpOnly`, `Secure`, `SameSite=Lax`, origin-only). A client on another origin (a later native client) presents the session token as a bearer token instead, in the signed form the server hands out in the `set-auth-token` response header; the bare token is refused (spec FR-032, research R10, D2). Mutating requests require the `Origin` header to be the platform's origin or another origin on the configured allow-list.

## 1. Authentication routes (provided by the library)

Mounted at `/api/auth/*`. Paths are the library's (Better Auth 1.7.30; research "Install-time answers"); the flows this feature uses:

| Flow | Notes |
|---|---|
| Sign up with email | Body includes email, password, handle, `termsVersion`, `privacyVersion`, `ageConfirmed`. A hook creates the `profiles` row in the same transaction. Response does not reveal whether the email existed (FR-010). Refused with `GUEST_USE_UPGRADE` in a guest session. |
| Sign in with email | Rate-limited (FR-011). Generic error on failure. |
| Sign in anonymously (guest) | Rate-limited per IP (FR-003). Creates `user` + `profiles(is_guest)`. |
| Social sign-in (Google, Discord) | Redirect flow; callback under `/api/auth/callback/*`. A new user is created only when the request carries `requestSignUp: true`, which the sign-in and sign-up pages send for a visitor without a session; the new user is sent to `/welcome` to pick a handle. In a guest session the flag is refused with `GUEST_USE_UPGRADE`, so a guest's provider sign-in can only reach an existing account. |
| Link social account | Only while signed in (FR-013). From a guest session this is the upgrade by Google or Discord (below). |
| Unlink account | Refused if it is the last method (FR-014). |
| Verify email / resend | Single-use token; resend limited to 1/min. |
| Change email | Only while signed in. Sends a verification link to the new address and a notice to the old one; the address changes only when the new one is verified (FR-008). |
| Request / complete password reset | Single-use token, 1 h; completion revokes other sessions. |
| Sign out / revoke other sessions / list sessions | |

The library's own delete routes (`/delete-user`, `/delete-anonymous-user`) are switched off; deletion is `POST /api/me/delete` (research D3).

**Guest upgrade** changes the guest's own identity in place (research D1). With email and password it is `POST /api/me/upgrade` (section 2). With Google or Discord it is the link route above, called from the guest session; afterwards the guest is sent to `/welcome` to pick a handle. An email or provider account that already belongs to another identity refuses the upgrade and nothing is merged (FR-019). A guest who signs in to an existing account is not upgraded: the session moves to that account and the guest identity is left behind.

## 2. Platform routes

| Method and path | Auth | Request | Response |
|---|---|---|---|
| `GET /api/me` | any session | — | `200 { userId, handle, displayName, isGuest, emailVerified, verified, avatarSeed, createdAt, handleChangeAllowedAt }`; `401` without session. |
| `GET /api/handles/:handle/available` | none | — | `200 { available: boolean, reason?: 'taken' \| 'reserved' \| 'held' \| 'invalid' }`. Rate-limited. |
| `POST /api/me/upgrade` | guest | `{ email, password, handle, termsVersion, privacyVersion, ageConfirmed }` | `200` the same body as `GET /api/me`, with the same `userId` and `isGuest: false`; a verification mail is sent. `409 UPGRADE_CONFLICT` when the email belongs to another identity; `409 HANDLE_TAKEN`; `422 HANDLE_INVALID`; `403 NOT_A_GUEST` for an account. Rate-limited like sign-in. |
| `PATCH /api/me/profile` | account | `{ handle?, displayName? }` | `200` updated profile; `409 HANDLE_TAKEN`; `422 HANDLE_INVALID`; `429 HANDLE_CHANGE_TOO_SOON { allowedAt }`. |
| `GET /api/profiles/:handle` | none | — | `200 { handle, displayName, avatarSeed, createdAt, verified, sections: {} }` (sections filled by later features); `404` for unknown, guest or deleted. Case-insensitive; `canonicalHandle` returned for redirects. |
| `GET /api/me/export` | account, recent re-auth not required | — | `200` `application/json` attachment `chosen8-export-<date>.json`: `{ exportedAt, userId, sections: { account, profile, signInMethods, sessions, ... } }`. |
| `POST /api/me/delete` | account, signed in within the last 5 min | `{ confirm: "DELETE" }` | `204`; all sessions revoked; `403 REAUTH_REQUIRED` when the session was created more than 5 minutes ago (signing in again, by password or provider, makes a new session; research D3). |

Error body for all routes: `{ code: string, message: string }`. Codes are stable; messages may change.

## 3. Web pages (server-rendered)

| Path | Content |
|---|---|
| `/signup`, `/signin`, `/reset`, `/reset/[token]`, `/verify/[token]` | Forms that work without JavaScript (progressive enhancement). |
| `/welcome` | Choose handle after social sign-up or guest upgrade. |
| `/settings/account` | Email, password, sign-in methods, sessions, export, delete. |
| `/settings/profile` | Handle and display name. |
| `/u/[handle]` | Public profile; 301 to canonical case; 404 otherwise. Includes `<title>`, meta description, Open Graph tags. |
| `/privacy`, `/terms` | Static pages, linked from sign-up and every footer. |
