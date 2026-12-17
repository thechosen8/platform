# Contract: Accounts and Profiles HTTP Interface

**Feature**: 003-accounts-profiles | **Date**: 2026-12-17

All routes are on the platform's single origin (001). Requests and responses are JSON unless stated; every payload is checked by a Zod schema at the edge. In the browser, authentication is the session cookie (`HttpOnly`, `Secure`, `SameSite=Lax`, origin-only). A client on another origin (a later native client) presents the session token as a bearer token instead (spec FR-032, research R10). Mutating requests require the `Origin` header to be the platform's origin or another origin on the configured allow-list.

## 1. Authentication routes (provided by the library)

Mounted at `/api/auth/*`. Exact paths are the library's and are confirmed at install time; the flows this feature uses:

| Flow | Notes |
|---|---|
| Sign up with email | Body includes email, password, handle, `termsVersion`, `privacyVersion`, `ageConfirmed`. A hook creates or updates the `profiles` row in the same transaction. Response does not reveal whether the email existed (FR-010). |
| Sign in with email | Rate-limited (FR-011). Generic error on failure. |
| Sign in anonymously (guest) | Rate-limited per IP (FR-003). Creates `user` + `profiles(is_guest)`. |
| Social sign-in (Google, Discord) | Redirect flow; callback under `/api/auth/callback/*`. New users are sent to `/welcome` to pick a handle. |
| Link social account | Only while signed in (FR-013). |
| Unlink account | Refused if it is the last method (FR-014). |
| Verify email / resend | Single-use token; resend limited to 1/min. |
| Change email | Only while signed in. Sends a verification link to the new address and a notice to the old one; the address changes only when the new one is verified (FR-008). |
| Request / complete password reset | Single-use token, 1 h; completion revokes other sessions. |
| Sign out / revoke other sessions / list sessions | |

Guest upgrade = any sign-up or social sign-in performed while the guest session is active; the library's anonymous-link hook keeps the same identity (research R1).

## 2. Platform routes

| Method and path | Auth | Request | Response |
|---|---|---|---|
| `GET /api/me` | any session | — | `200 { userId, handle, displayName, isGuest, emailVerified, verified, avatarSeed, createdAt, handleChangeAllowedAt }`; `401` without session. |
| `GET /api/handles/:handle/available` | none | — | `200 { available: boolean, reason?: 'taken' \| 'reserved' \| 'held' \| 'invalid' }`. Rate-limited. |
| `PATCH /api/me/profile` | account | `{ handle?, displayName? }` | `200` updated profile; `409 HANDLE_TAKEN`; `422 HANDLE_INVALID`; `429 HANDLE_CHANGE_TOO_SOON { allowedAt }`. |
| `GET /api/profiles/:handle` | none | — | `200 { handle, displayName, avatarSeed, createdAt, verified, sections: {} }` (sections filled by later features); `404` for unknown, guest or deleted. Case-insensitive; `canonicalHandle` returned for redirects. |
| `GET /api/me/export` | account, recent re-auth not required | — | `200` `application/json` attachment `chosen8-export-<date>.json`: `{ exportedAt, userId, sections: { account, profile, signInMethods, sessions, ... } }`. |
| `POST /api/me/delete` | account, re-auth within 5 min | `{ confirm: "DELETE" }` | `204`; all sessions revoked; `403 REAUTH_REQUIRED` if re-auth is older than 5 min. |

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
