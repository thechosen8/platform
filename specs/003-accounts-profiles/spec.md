# Feature Specification: Accounts and Public Profiles

**Feature Branch**: `003-accounts-profiles` (feature folder only; no git branch was created for this spec)

**Created**: 2026-12-17

**Status**: Draft

**Input**: User description: "Milestone M2: email and password, Google and Discord sign-in, guest sessions that upgrade keeping the same identity, handles, server-rendered public profiles, email verification and password reset, account deletion and data export."

## User Scenarios & Testing *(mandatory)*

The actors are **visitors** (not signed in), **guests** (playing without an account), **players** (with an account), and **anyone on the web** reading a public profile. Depends on 001 (stack, migrations).

### User Story 1 - Play as a guest without signing up (Priority: P1)

A visitor who wants to play is given a guest identity at once, with no form to fill in: a generated guest handle and a generated avatar. The guest identity survives page reloads and browser restarts on the same device. Guests can play unrated (live play arrives in 004) but cannot appear on leaderboards or use free-text chat.

**Why this priority**: Most visitors decide whether to stay within their first minute. Letting them play before asking for anything is the biggest lever on whether the platform fills 8-seat tables.

**Independent Test**: Open the site in a fresh browser, choose to play, and confirm a guest identity with a handle and avatar exists; reload and restart the browser and confirm it is the same identity.

**Acceptance Scenarios**:

1. **Given** a visitor with no session, **When** they choose to play, **Then** they get a guest identity with a generated handle and avatar within 3 seconds, without entering anything.
2. **Given** a guest, **When** they close and reopen the browser on the same device within 30 days, **Then** they are still the same guest.
3. **Given** a network address that has created 3 guest identities in the last hour, **When** a 4th is requested from it, **Then** the request is refused with a message to try later or sign up.
4. **Given** a guest, **When** they look at their identity, **Then** it is clearly marked as a guest and offers to save progress by creating an account.

---

### User Story 2 - Create an account with email and password (Priority: P2)

A visitor creates an account with an email address, a password and a handle, accepting the terms and privacy policy. The platform sends a verification email; following its link verifies the address. The player can sign in and out, and can reset a forgotten password through an emailed link. Only verified accounts can play rated games later (005).

**Why this priority**: The base account type every other feature relies on, and the only one that does not depend on an outside sign-in provider.

**Independent Test**: Register, receive and follow the verification email, sign out, sign in, request a password reset, set a new password, and sign in with it.

**Acceptance Scenarios**:

1. **Given** a visitor on the sign-up page, **When** they submit a valid email, a password of at least 8 characters, an available handle and accept the terms, **Then** an account is created and a verification email is sent; nobody is signed in by the sign-up, and the person signs in afterwards with the password, so the answer is the same for a new address and a registered one (FR-010; decided by Mihailo on 2026-12-18).
2. **Given** an unverified account, **When** the player follows the verification link within 24 hours, **Then** the account is marked verified; **When** the link is older than 24 hours or already used, **Then** it is refused with an offer to send a new one.
3. **Given** a sign-up or reset request for an email address, **When** the platform responds, **Then** the response is the same whether or not that address already has an account.
4. **Given** a player who requests a password reset, **When** they follow the emailed link within 1 hour and set a new password, **Then** the new password works, the link cannot be used again, and all their other sessions are signed out.
5. **Given** 5 failed sign-in attempts from one network address within a minute, or 5 for one account from one network address, or 20 for one account from all addresses, **When** another attempt is made in that minute, **Then** it is refused until the minute has passed (FR-011).

---

### User Story 3 - A guest saves their progress by creating an account (Priority: P3)

A guest who has been playing creates an account (with email and password, or with Google or Discord once Story 5 exists) and keeps the same identity: everything recorded against the guest, such as matches played, stays theirs, and they choose a permanent handle.

**Why this priority**: This is the milestone's acceptance check and the bridge between Story 1 and lasting players. It needs Stories 1 and 2.

**Independent Test**: As a guest, create some identity-linked record (in this milestone, a profile setting; once 004 exists, a finished match), upgrade with email and password, and confirm the identity's id and records are unchanged.

**Acceptance Scenarios**:

1. **Given** a guest with recorded activity, **When** they complete sign-up from the guest session, **Then** the resulting account has the same identity (same internal id) and all recorded activity is still attached.
2. **Given** a guest upgrading, **When** they choose a handle, **Then** the generated guest handle is replaced by the chosen one and the guest marker is removed.
3. **Given** a guest upgrading with an email or social account that already belongs to an existing account, **When** they submit, **Then** the upgrade is refused with an explanation that the address or provider account already has an account, and nothing is merged. Attempts are limited to 5 a minute per guest and per network address, and refusals to 20 an hour per network address (decided by Mihailo on 2026-12-18 to keep it as built).

---

### User Story 4 - Every player has a public profile page (Priority: P4)

Every account has a public page at an address built from its handle, showing the handle, optional display name, avatar, join date and verified status, with room for ratings, history and badges that later features add. The page is complete when JavaScript is turned off and when read by search engines and link previews. A player can change their display name, and their handle at most once every 30 days.

**Why this priority**: Part of the milestone's acceptance check ("a profile renders with JavaScript off") and the anchor for ratings, history and badges later.

**Independent Test**: With JavaScript disabled, open a player's profile address and confirm all profile content is present; change the display name and see it on the page.

**Acceptance Scenarios**:

1. **Given** a player with handle `lumen_fox`, **When** anyone opens the profile address for `Lumen_Fox` (different letter case), **Then** they see that player's profile.
2. **Given** JavaScript is disabled in the browser, **When** the profile page loads, **Then** handle, display name, avatar, join date and verified status are all visible.
3. **Given** a handle that does not exist or belongs to a guest or a deleted account, **When** its profile address is opened, **Then** a "not found" page with the right status is shown.
4. **Given** a player who changed their handle less than 30 days ago, **When** they try to change it again, **Then** they are told the date from which they can.
5. **Given** a handle on the reserved list (for example `admin`, `support`, `chosen8`) or one already taken in any letter case, **When** someone tries to take it, **Then** it is refused.

---

### User Story 5 - Sign in with Google or Discord (Priority: P5)

A visitor signs up or signs in with their Google or Discord account instead of a password. A player with an existing account can link Google or Discord to it from their settings and sign in with either afterwards. Accounts created this way count as verified.

**Why this priority**: Reduces sign-up friction, especially for the gaming audience on Discord, but email and password already give a complete account system.

**Independent Test**: Sign up with each provider, sign out, sign in again with the same provider; link the other provider to an email account and sign in with it.

**Acceptance Scenarios**:

1. **Given** a visitor, **When** they sign in with Google or Discord for the first time, **Then** an account is created, marked verified, and they are asked to choose a handle before continuing.
2. **Given** a provider account whose email matches an existing platform account, **When** the visitor signs in with that provider without being signed in, **Then** no automatic linking happens; they are told to sign in to the existing account and link the provider from settings.
3. **Given** a player with two sign-in methods, **When** they remove one, **Then** it is removed; **When** they try to remove their only remaining method, **Then** it is refused.
4. **Given** the provider refuses or the visitor cancels, **When** they return to the platform, **Then** they see a clear message and are not signed in.

---

### User Story 6 - Delete my account and take my data with me (Priority: P6)

A player downloads a copy of all personal data the platform holds about them in a machine-readable file. A player can delete their account after confirming with their password or sign-in provider: their personal data is removed, they are signed out everywhere, their profile disappears, and their past match results remain only under an anonymous placeholder so other players' results and ratings stay intact.

**Why this priority**: The constitution requires both before public launch (principle VIII), and privacy law expects them. They are last because nothing public launches at this milestone.

**Independent Test**: Export data for an account with known contents and check every item is present; delete the account and check that sign-in fails, the profile is gone, and no personal field remains in the live data.

**Acceptance Scenarios**:

1. **Given** a player, **When** they request a data export, **Then** they receive a file containing their account data, profile, sign-in methods (without secrets), active sessions and every other personal record other features have registered for export.
2. **Given** a player who confirms deletion, **When** deletion completes, **Then** they are signed out on every device, their email, sign-in methods, display name and avatar are removed, their profile returns "not found", and their handle cannot be taken by anyone for 90 days.
3. **Given** a deleted player who had finished matches, **When** another player views one of those matches, **Then** the deleted player appears as an anonymous placeholder and the match's results are unchanged.
4. **Given** a deletion request, **When** the player has not re-confirmed their password or provider sign-in in the last 5 minutes, **Then** they are asked to before deletion proceeds.

---

### Edge Cases

- Two people choose the same handle at the same moment: one succeeds, the other is told it was just taken.
- Handles that differ only in letter case, or that look alike through Unicode tricks: handles are limited to ASCII letters, digits, `_` and `-`, so Unicode look-alikes cannot occur; case-insensitive uniqueness prevents the rest.
- Handles that differ only by look-alike ASCII characters (`Alice` and `AIice`, `adm1n` and `admin`, `rnod` and `mod`) count as the same handle: a small fixed folding set (for example `I`, `l` and `1`; `O` and `0`; `rn` and `m`) is applied when checking whether a handle is taken, reserved or held (FR-020). Decided by Mihailo on 2026-12-18; it ships before the first real accounts exist.
- A guest clears browser storage: the guest identity is lost (there is no way to recover it); the guest prompt explains this before they play.
- A guest inactive for 90 days: the guest identity is deleted; their match results stay under an anonymous placeholder.
- A guest chooses a handle while upgrading: this is their first choice of handle, so the 30-day limit on changes (FR-021) starts only with a later change. An account can never take a handle that starts with `guest-` (engineering, 2026-12-17).
- Verification email never arrives: the player can request a new one at most once per minute; the latest link invalidates earlier ones.
- A player changes their email address: the change asks for the current password; the new address must be verified before it replaces the old one; the old address is notified of the change, and the notice shows the new address masked (for example `j***@e***.com`), not in full (both decided by Mihailo on 2026-12-18).
- A provider returns no email address (possible with Discord): the account is still created, verified by the provider; password reset is unavailable until an email is added and verified.
- A session cookie is stolen: the player can sign out all other sessions from settings; password reset does this automatically.
- Deletion requested while the player is in a running match (once 004 exists): the seat is handed to a bot as a forfeit and deletion proceeds.
- A password change, a reset, or "sign out other devices" also ends every pending email link of the account, the verification link included; the user asks for a new one (at most one a minute). Two reset requests at the same moment may both stay valid; both go to the same mailbox and the account limit of 3 an hour bounds them (rulings on PR #38, 2026-12-17).

## Requirements *(mandatory)*

### Functional Requirements

**Guests**

- **FR-001**: The platform MUST create a guest identity, with a generated guest handle and a generated avatar, on a visitor's first action that needs an identity, without asking for any input.
- **FR-002**: A guest identity MUST persist on the same device for at least 30 days after its last use.
- **FR-003**: Guest creation MUST be limited to 3 per network address per hour.
- **FR-004**: Guests MUST be marked as guests wherever their identity is shown, MUST NOT have a public profile, MUST NOT be eligible for rated play, and MUST NOT be able to send free-text chat.
- **FR-005**: Guest identities unused for 90 days MUST be deleted, keeping their match results under an anonymous placeholder.

**Accounts and sign-in**

- **FR-006**: Visitors MUST be able to create an account with email, password and handle, after accepting the current terms and privacy policy; the accepted versions and time MUST be recorded.
- **FR-007**: Passwords MUST be at least 8 and at most 128 characters, with no other composition rules, and MUST be stored only as a slow, salted hash.
- **FR-008**: The platform MUST send a verification email on sign-up and on email change; verification links MUST expire after 24 hours, be single-use, and be invalidated by a newer link. Resending MUST be limited to once per minute.
- **FR-009**: Players MUST be able to reset a forgotten password through an emailed single-use link that expires after 1 hour; a successful reset MUST end all other sessions, and so MUST every password change (decided by Mihailo on 2026-12-18).
- **FR-010**: Responses to sign-up, sign-in and reset requests MUST NOT reveal whether an email address has an account. A sign-up signs nobody in. A sign-up with a registered address mails that address's owner a notice, at most once an hour per address. Sign-up is limited to 5 an hour per network address; reset requests to 5 an hour per network address and 3 an hour per account (all decided by Mihailo on 2026-12-18, as built). A guest saving progress is the one exception: FR-019 tells the guest that the address has an account.
- **FR-011**: Failed sign-in attempts MUST be limited to 5 a minute from each network address, 5 a minute for each account from each network address, and 20 a minute for each account from all addresses together, so that a stranger alone cannot lock someone out of their account. Decided by Mihailo on 2026-12-18, replacing 5 a minute for the account in all.
- **FR-011a**: While the store that counts these limits is down, guest creation, sign-in, saving a guest's progress and resending mail MUST be refused rather than allowed uncounted (decided by Mihailo on 2026-12-18, as built).
- **FR-012**: Visitors MUST be able to sign up and sign in with Google and with Discord; accounts created this way MUST be marked verified.
- **FR-013**: The platform MUST NOT link a provider account to an existing account automatically; linking MUST happen only from the signed-in account's settings.
- **FR-014**: Players MUST be able to list, add and remove sign-in methods; removing the last remaining method MUST be refused.
- **FR-015**: Sessions MUST last 30 days from last use (guest sessions 90 days, so that a guest stays reachable until FR-005 removes it; engineering, 2026-12-17); players MUST be able to sign out, and to sign out all other sessions.
- **FR-016**: In the browser, sign-in state MUST be kept in a cookie that page scripts cannot read and that is sent only over HTTPS to the platform's own origin.
- **FR-017**: Rated play MUST require a verified account (verified email, or sign-in through Google or Discord) (constitution VIII); this feature records verification status for 005 to enforce.

**Guest upgrade**

- **FR-018**: A guest MUST be able to create an account by any sign-up method from within the guest session, keeping the same identity and every record attached to it.
- **FR-019**: An upgrade that would use an email or provider account already belonging to another account MUST be refused without merging anything.

**Handles and profiles**

- **FR-020**: Handles MUST be 3-20 characters of ASCII letters, digits, `_` and `-`, start with a letter, be unique regardless of letter case and of look-alike characters, and not be on a reserved list maintained by the platform. Look-alikes are folded by a small fixed set (for example `I`, `l` and `1`; `O` and `0`; `rn` and `m`) before a handle is checked against taken, reserved and held handles (decided by Mihailo on 2026-12-18; it must ship before the first real accounts exist).
- **FR-021**: Handles MUST be changeable at most once every 30 days; a handle released by a change or by account deletion MUST NOT be available to others for 90 days.
- **FR-022**: Each account MUST have a public profile page at an address containing its handle, matched regardless of letter case, showing handle, optional display name (1-32 characters), generated avatar, join date and verified status.
- **FR-023**: Profile pages MUST be complete without JavaScript, MUST include a page title and description for search engines and link previews, and MUST return a "not found" status for unknown, guest or deleted handles.
- **FR-024**: Avatars MUST be generated from the identity, look the same on every visit, be distinguishable by shape or letter and not by colour alone (constitution VIII), and MUST NOT be uploadable at launch.
- **FR-025**: The profile page MUST have defined places that later features fill (ratings, match history, badges) without changing this feature's content.

**Data rights**

- **FR-026**: Players MUST be able to download a machine-readable file with all personal data the platform holds about them; every feature that stores personal data MUST register what it adds to the export.
- **FR-027**: Players MUST be able to delete their account after re-confirming their password or provider sign-in within the last 5 minutes.
- **FR-028**: Deletion MUST end all sessions immediately, remove email, password hash, sign-in methods, display name and profile at once, and replace the player in match results with an anonymous placeholder that keeps results and rating history intact (constitution V).
- **FR-029**: The platform MUST have a privacy policy page and a terms page, readable without JavaScript and linked from sign-up and from every page footer.
- **FR-030**: Account creation MUST be limited to people of at least 16 (decided by Mihailo on 2026-12-18). Sign-up asks for an "I am at least 16" confirmation and stores when it was given; no birth date is asked for or stored.

**Email**

- **FR-031**: Verification, password reset and email-change notices MUST be sent through a transactional email service; delivery failures MUST be logged and the player MUST be able to request a resend.

**Native-app readiness**

- **FR-032**: Signing in and holding a session MUST also work for a client that runs from another origin (a later native client, whether a rewrite in another framework or a shell around the web interface) by presenting a session token instead of a cookie; the cookie rule in FR-016 applies to the browser. Reason: native clients cannot rely on same-origin cookies.
- **FR-033**: The identity model MUST accept an additional sign-in provider without changes to identities, profiles or other features. When a store app is made (not in this milestone), Sign in with Apple MUST be offered alongside the other third-party sign-ins and account deletion MUST be reachable inside the app, as the Apple store rules require.

### Key Entities *(include if feature involves data)*

- **Identity (user)**: one person on the platform, guest or account; the stable id everything else refers to; kept through a guest upgrade.
- **Sign-in method**: a password credential or a link to a Google or Discord account; an identity has zero (guest) or more.
- **Session**: one signed-in device; expiry, last use, coarse device description.
- **Verification token**: a single-use link for email verification, email change or password reset, with expiry.
- **Profile**: public face of an identity: handle, display name, avatar seed, join date, guest flag, verified flag, last handle change, accepted terms and privacy versions.
- **Reserved or held handle**: a handle nobody may take, permanently (reserved list) or until a date (released handles).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001** (milestone M2 acceptance check, part 1): A guest who upgrades to an account keeps the same identity, and 100% of records attached to the guest are attached to the account afterwards.
- **SC-002** (milestone M2 acceptance check, part 2): A public profile page shows all of its content with JavaScript disabled.
- **SC-003**: A visitor becomes a guest able to play in under 3 seconds, with zero form fields.
- **SC-004**: A new player completes email sign-up and verification in under 3 minutes.
- **SC-005**: 95% of verification and reset emails arrive within 1 minute.
- **SC-006**: Profile pages are fully readable within 1 second on a typical mobile connection.
- **SC-007**: A data export contains 100% of the personal fields listed in the data model, checked by an automated test.
- **SC-008**: After deletion, no personal field of the deleted player remains in the live database (checked by an automated test), and every match result they took part in is unchanged.
- **SC-009**: Sign-up, sign-in, reset and verification pages are fully usable by keyboard alone.

## Assumptions

- Ratings, match history and badges on the profile are added by later milestones (005, 006); this feature only reserves their place.
- Country, profile text and uploaded avatars are out of scope at launch (personal data kept to the minimum).
- Deletion is immediate rather than after a grace period; database backups containing the deleted data age out under 001's retention (at most about 5 weeks). The privacy policy states this.
- The text of the privacy policy and the terms is written by the owner (ideally with legal review) before public launch; this feature delivers the pages and their links with placeholder text.
- The transactional email provider is chosen by the owner before deployment; the feature works with any provider that offers standard sending.
- A guest's identity is tied to the device's stored cookie; there is no recovery for a lost guest.
- The reviewed plan's build-order table lists account deletion under the hardening milestone (M6). This feature delivers deletion and export as part of accounts; 007 (M6) hardens them (rate limits, abuse checks) rather than building them.
