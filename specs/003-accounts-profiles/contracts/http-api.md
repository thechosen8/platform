# Contract: Accounts and Profiles HTTP Interface

**Feature**: 003-accounts-profiles | **Date**: 2026-12-17

All routes are on the platform's single origin (001). Requests and responses are JSON unless stated; every payload is checked by a Zod schema at the edge. In the browser, authentication is the session cookie (`HttpOnly`, `Secure`, `SameSite=Lax`, origin-only). A client on another origin (a later native client) presents the session token as a bearer token instead, in the signed form the server hands out in the `set-auth-token` response header; the bare token is refused (spec FR-032, research R10, D2). Mutating requests require the `Origin` header to be the platform's origin or another origin on the configured allow-list.

How the origin rule is applied (built in PR #33):

- A request that changes something (every method but `GET`, `HEAD` and `OPTIONS`) without an `Origin` header, or with `Origin: null`, is refused with `403 ORIGIN_NOT_ALLOWED`. A `Referer` does not stand in for it.
- A request with a bearer token and an `Origin` that is not on the list is refused on every method, also on `GET`. A bearer `GET` without `Origin` is accepted: that is what a native client sends.
- Listed origins get CORS answers without credentials; no other origin is ever echoed.
- What follows for later work: a server-side call from the web app sets `Origin` itself and forwards the cookie and the client's address; a page that sets `Referrer-Policy: no-referrer` would post `Origin: null` from its forms, so no page sets it; only `https` origins can be listed, so a native shell with a scheme of its own needs a change to the list's rule; Sign in with Apple (FR-033) answers with a form post from Apple's origin and needs an exception for its callback.

Every error answer has the body `{ code, message }`, also from the library's routes: where the library gives no code, the server adds one by the status (`BAD_REQUEST`, `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `UNPROCESSABLE`, `RATE_LIMITED`, `INTERNAL`).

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

As built in wave 4 (PR #38; the reasons are in [research.md](../research.md), "Choices made while building wave 4"):

- **Every answer below `/api/auth/` carries `Cache-Control: no-store`.** A route that reads a body before the library (sign-up, sign-in, password change, reset request, setting the new password, email change) takes only `application/json`, refuses anything else with `400 BAD_REQUEST`, and hands the library a request written again from the fields it read.
- **Sign-up** (`POST /api/auth/sign-up/email`, through the platform's wrapper) signs nobody in: `200 { status: true }` with no cookie or token, for a new address and for one that has an account alike. It takes at least 400 ms. The owner of a known address is mailed a notice, at most one an hour per address. Refusals: `BAD_REQUEST`, `INVALID_EMAIL`, `PASSWORD_TOO_SHORT` and `PASSWORD_TOO_LONG` (400); `AGE_NOT_CONFIRMED`, `TERMS_NOT_ACCEPTED` and `HANDLE_INVALID` (422); `HANDLE_TAKEN` (409); `GUEST_USE_UPGRADE` (403). `GET /api/auth/sign-up/requirements` answers `{ minAge, termsVersion, privacyVersion }`.
- **Email links are the platform's own**: single use, 24 h, stored as a SHA-256, a newer one ending the older. `POST /api/auth/verify-email { token }` answers `{ status: true, kind: "verify" | "change" }` or `400 INVALID_TOKEN` (one answer for unknown, used, expired, superseded and another identity's). A `GET` confirms nothing. `POST /api/auth/send-verification-email` needs a session and shares the one-a-minute limit with email change.
- **Email change**: `POST /api/auth/change-email { newEmail, currentPassword }` with a session. It answers `200` no sooner than 400 ms, also for an address another account has (whose owner gets nothing). Refusals: `INVALID_PASSWORD` (400, counted in the account's sign-in bucket; also every answer for an account without a password), `EMAIL_UNCHANGED` and `INVALID_EMAIL` (400), `GUEST_USE_UPGRADE` (403). It ends the account's reset links; it does not end sessions.
- **Password reset**: the request is answered the same for every address, no sooner than 400 ms; the token comes in the body only (`GET /api/auth/reset-password/:token` answers 404). Links last 1 h, and a newer one ends the older ones (two at the very same moment may both stay valid). A reset ends every session, signs nobody in, and ends the account's email links.
- **Password change** always ends the other sessions. Wrong attempts count in the account's sign-in bucket. With "sign out other devices" and "sign out everywhere", it also ends the account's email links after the library's `200`; a failure of that clean-up is logged and retried once, and never costs the answer or its cookie.
- **Closed**: the library's `/list-sessions` and `/revoke-session` (404); a device sees its sessions through `GET /api/me/sessions`.

The library's own delete routes (`/delete-user`, `/delete-anonymous-user`) are switched off; deletion is `POST /api/me/delete` (research D3).

Also closed, answering `404 NOT_FOUND`: `/get-access-token`, `/refresh-token`, `/account-info` (the platform keeps no provider tokens), `/verify-password` and `/update-user` (nobody sets `user.name` or `user.image`).

Refusals the platform adds to the library's routes (reviews of PR #33 and PR #35):

| Code | Status | When |
|---|---|---|
| `ID_TOKEN_NOT_SUPPORTED` | 400 | `/sign-in/social` or `/link-social` with an `idToken` in the body. Sign-in by a provider's id token is off until a native client needs it; that form of the link skipped the check of whose address it is. |
| `INVALID_EMAIL` | 400 | Sign-up with an address at the placeholder domain. |
| `ALREADY_SIGNED_IN` | 409 | `/sign-in/anonymous` from a request that already has a session, a guest's or an account's, by cookie or by token. |
| `GUEST_USE_UPGRADE` | 403 | Sign-up, or a provider sign-in asking for a new account, from a guest session, by cookie or by token. |
| `CLIENT_ADDRESS_MISSING` | 400 | `/sign-in/anonymous` from a request for which the server knows no single client address. Such a request is neither counted in a bucket shared by all of them nor let through uncounted. |
| `RATE_LIMITED` | 429 | `/sign-in/anonymous` beyond 3 guests an hour from one client address (FR-003). The answer carries `Retry-After` in whole seconds, at least 1. |
| `UNAVAILABLE` | 503 | `/sign-in/anonymous` while the limit cannot be counted, because Redis is down or slow (research D8). |
| `RATE_LIMITED` | 429 | Wave 4 (PR #38), each with `Retry-After`: sign-in past 5 failed attempts a minute per client address or per account (the account keyed by its id, or the address in lower case when no account has it; only failed attempts stay counted, and the right password is refused the same way past the limit); password change and email change share the account's sign-in bucket; sign-up past 5 accepted sign-ups an hour per client address (refused sign-ups are given back); reset requests past 5 an hour per client address. Past 3 reset requests an hour for one account, the answer is the usual `200` and nothing is mailed. |
| `UNAVAILABLE` | 503 | Sign-in, sign-up, reset requests, email change, password change and resending the verification mail while their limits cannot be counted; nothing changes. With Redis down no account can be created (D8). |
| `INVALID_PASSWORD` | 400 | `/change-email` with a wrong `currentPassword`, or for an account without a password. |
| `INVALID_TOKEN` | 400 | `/verify-email` with a token that is unknown, used, expired, superseded or another identity's. |
| `REAUTH_REQUIRED` | 403 | `/link-social` from an account's session created more than 5 minutes ago (review of PR #50): linking a sign-in method is as sensitive as deleting the account, so it needs the same fresh sign-in (research D3). A guest's link, which is its upgrade, is exempt. |

On `/sign-in/anonymous` they are checked in this order: `ALREADY_SIGNED_IN` (which spends nothing of the limit), `CLIENT_ADDRESS_MISSING`, `UNAVAILABLE`, `RATE_LIMITED`. A refused request creates nothing, and a sign-in that fails after the limit was spent is rolled back whole: no user, no profile, no session, and no session cookie or token on the answer.

**Guest upgrade** changes the guest's own identity in place (research D1). With email and password it is `POST /api/me/upgrade` (section 2). With Google or Discord it is the link route above, called from the guest session; afterwards the guest is sent to `/welcome` to pick a handle. An email or provider account that already belongs to another identity refuses the upgrade and nothing is merged (FR-019). A guest who signs in to an existing account is not upgraded: the session moves to that account and the guest identity is left behind.

## 2. Platform routes

| Method and path | Auth | Request | Response |
|---|---|---|---|
| `GET /api/me` | any session | — | `200 { userId, handle, displayName, isGuest, emailVerified, verified, avatarSeed, createdAt, handleChangeAllowedAt }`; `401` without session. `handle` is null for an identity without a profile yet (an account between a provider sign-up and choosing its handle, T036); a guest always has one. `displayName` is null until one is set. Never the address. `Cache-Control: no-store`. |
| `GET /api/me/account` | any session | — | `200 { email, emailVerified }`; `email` is `null` for a guest and for an account whose address is a placeholder. |
| `GET /api/me/sessions` | any session | — | `200 { sessions: [{ current, createdAt, lastUsedAt, ipAddress, userAgent }] }`, this device first, without tokens or ids; sessions run out or idle beyond 30 days (D6) are left out. |
| `GET /api/handles/:handle/available` | none | — | `200 { available: boolean, reason?: 'taken' \| 'reserved' \| 'held' \| 'invalid' }`. Handles are public by design; the limit, 30 a minute per client address with or without a session, protects the server's load: `429 RATE_LIMITED` with `Retry-After`, `503 UNAVAILABLE` while it cannot be counted. |
| `POST /api/me/upgrade` | guest | `{ email, password, handle, termsVersion, privacyVersion, ageConfirmed }` | `200` the same body as `GET /api/me`, with the same `userId` and `isGuest: false`; a verification mail is sent after the commit. The guest's session is replaced: the answer carries a new session for the same identity (a cookie, or `set-auth-token` when the request used a bearer token), and every other session of the identity ends. `409 UPGRADE_CONFLICT` when the email belongs to another identity; `409 HANDLE_TAKEN`; `422 HANDLE_INVALID`; `403 NOT_A_GUEST` for an account. Limited to 5 attempts a minute per guest and per client address, and 20 refused attempts an hour per client address (only a success is given back): `429 RATE_LIMITED` with `Retry-After`, `503 UNAVAILABLE` while it cannot be counted. `Cache-Control: no-store`. |
| `PATCH /api/me/profile` | account | `{ handle?, displayName? }` (`displayName: null` clears it; `''` is refused) | `200` the same body as `GET /api/me`; `409 HANDLE_TAKEN`; `422 HANDLE_INVALID`; `422 DISPLAY_NAME_INVALID`; `429 HANDLE_CHANGE_TOO_SOON { allowedAt }`; `403 GUEST_USE_UPGRADE` for a guest. Limited to 10 a minute per account whatever the answer: `429 RATE_LIMITED` with `Retry-After`, `503 UNAVAILABLE` while it cannot be counted. |
| `GET /api/profiles/:handle` | none | — | `200 { handle, displayName, avatarSeed, createdAt, verified, sections: {} }` (sections filled by later features); `404` for unknown, guest or deleted. Case-insensitive; `canonicalHandle` returned for redirects. |
| `GET /api/me/export` | account, recent re-auth not required | — | `200` `application/json` attachment `chosen8-export-<date>.json`: `{ exportedAt, userId, sections: { account, profile, signInMethods, sessions, ... } }`, read by the session's own user id only. `403 GUEST_USE_UPGRADE` for a guest. Limited to 10 an hour per account: `429 RATE_LIMITED` with `Retry-After`, `503 UNAVAILABLE` while it cannot be counted. `Cache-Control: no-store`. |
| `POST /api/me/delete` | account, signed in within the last 5 min | `{ confirm: "DELETE" }` | `204`; the identity becomes a tombstone, all sessions end, the answer expires this browser's session cookies, and the platform's open match sockets for the identity close with 1008 (as built in PR #50). `400 BAD_REQUEST` without the confirmation; `403 GUEST_USE_UPGRADE` for a guest; `403 REAUTH_REQUIRED` when the session was created more than 5 minutes ago (signing in again, by password or provider, makes a new session; research D3); `500 INTERNAL` when a later feature's deletion hook fails, and then nothing is deleted. No session can be created for a tombstone, even one racing the deletion. `Cache-Control: no-store`. |

Error body for all routes: `{ code: string, message: string }`. Codes are stable; messages may change.

## 3. Web pages (server-rendered)

| Path | Content |
|---|---|
| `/signup`, `/signin`, `/reset`, `/reset/[token]`, `/verify/[token]` | Forms that work without JavaScript (progressive enhancement). |
| `/welcome` | Choose handle after social sign-up or guest upgrade. The note that a guest's progress was saved shows once, right after the upgrade and to that account only (a one-time `HttpOnly` cookie on `/welcome`). |
| `/settings/account` | Email, password, sign-in methods, sessions, export, delete. |
| `/settings/profile` | Handle and display name. |
| `/u/[handle]` | Public profile; 301 to canonical case; 404 otherwise. Includes `<title>`, meta description, Open Graph tags. Every answer under `/u/`, the 301 and the 404 included, is `Cache-Control: no-store` (`private, no-store` for a request with a cookie), so a browser never keeps a redirect between two letter cases of a handle (ruling on PR #47). |
| `/privacy`, `/terms` | Static pages, linked from sign-up and every footer. |
