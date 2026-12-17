<!--
Sync Impact Report
- Version change: 1.0.1 → 1.0.2 (PATCH, approved by the owner 2026-12-17): Development Workflow
  lets the lead commit documentation and spec changes directly to main.
- Version change: 1.0.0 → 1.0.1 (PATCH, approved by the owner 2026-12-17): Development Workflow
  clarifies that the engine contract and match state machine are owned by the lead and written on
  its side, rather than by the lead session itself. No principle changed.
- Earlier: (template) → 1.0.0
- Principles added: I. Pure, Deterministic Rules; II. Server Authority, Per-Player Views;
  III. The Engine Knows No Game; IV. Proven by Tests and Simulation;
  V. Settled Once, Recomputable Forever; VI. Original Work Only;
  VII. Small, Portable, Explicit; VIII. Players First
- Sections added: Technology and Constraints; Development Workflow; Governance
- Sections removed: none
- Templates checked: .specify/templates/plan-template.md (Constitution Check gate, no change needed),
  spec-template.md (no change needed), tasks-template.md (no change needed)
- Deferred items: none
-->

# CHOSEN8 Platform Constitution

CHOSEN8 is a browser game platform where every table seats up to eight players, built on a
reusable game engine. Its first game is Lanternreach (working title).

## Core Principles

### I. Pure, Deterministic Rules (NON-NEGOTIABLE)

Game rules MUST be pure functions of state, actions and a seed. Rules code MUST NOT perform I/O,
read a clock, call `Math.random`, or touch globals. Game state MUST be plain JSON, so cloning and a
JSON round-trip are lossless. The same rules code MUST run on the server, in bots, in replays and
in the client.

Rationale: one implementation of the rules is the only way to make replays, bots, previews and
dispute resolution agree with what the server decided.

### II. Server Authority, Per-Player Views

The server is the only authority on match state. Every action MUST be validated against the
acting player's own view before it is applied. Only the output of a game's `view` function may
leave a match room: players, spectators and bots never receive full state while a match runs, and
the seed stays secret until the match ends. Every game MUST pass a non-interference test: two
states that differ only in another seat's secrets produce identical views and events.

Rationale: in hidden-information games for eight players, one leak ruins the match for seven
people, and it cannot be patched in the client.

### III. The Engine Knows No Game

Engine and platform packages MUST NOT import any game. A game's rules package may import only the
engine contract. These import rules MUST be enforced in CI. Adding a game MUST require only a new
game folder and one registry entry. The engine contract supports, from its first version,
sequential and simultaneous turns, hidden information, clocks, 2-8 seats, teams or free-for-all,
ranked placements with ties, bots and spectators. Changes to the contract MUST be additive and
MUST be proven against the reference game before any real game depends on them.

Rationale: the platform is the product; each game is a tenant. A contract bent around one game
will not fit the next.

### IV. Proven by Tests and Simulation

Every rule of a game MUST have a focused test. Every game MUST pass the shared property tests:
determinism, lossless round-trip, termination, valid placements, non-interference, and bots that
never produce an invalid action. A tuning number may change only with simulation evidence, and the
evidence is recorded with the change. A milestone is done when its acceptance check has been run
for real, not when the code is written.

Rationale: balance and correctness of a simultaneous eight-player game cannot be judged by
reading the code.

### V. Settled Once, Recomputable Forever

Every resolved step MUST be durably written before it is broadcast. Match settlement MUST be
idempotent: retries and crashes produce exactly one result and one rating change per player.
Ratings, badges and leaderboards MUST be recomputable from stored match results. Every finished
match MUST be replayable, so every published rules version stays frozen and loadable.

Rationale: a rating system is only trusted while its history can be checked and repaired.

### VI. Original Work Only

Games MUST be original: no names, maps, artwork, piece designs, terminology or rules text of an
existing game. Names, metadata, keywords and advertising MUST NOT use another party's trademark,
including comparisons to named games. Each game keeps its own glossary and uses it consistently.
Names MUST be checked for trademark conflicts before public launch.

Rationale: mechanics are free to use; expression and marks are not. Staying original is cheaper
than a dispute.

### VII. Small, Portable, Explicit

All code is strict TypeScript. Server code MUST run on both Bun and Node, with runtime-specific
code confined to one adapter. The system MUST run on one small VPS with Docker Compose and MUST NOT
depend on a single vendor's proprietary runtime. Dependencies are kept few and pinned; their
versions are confirmed at install time, not from memory. Nothing is built that a spec does not ask
for, and any added complexity MUST be justified in the plan's Complexity Tracking table.

Rationale: a small team keeps a platform alive only if it stays understandable and cheap to move.

### VIII. Players First

Identity in the interface MUST never depend on colour alone. Interactive elements MUST be operable
by keyboard, tap targets MUST be at least 44 px on phones, and `prefers-reduced-motion` MUST be
honoured. Rated play requires a verified account; guests play unrated. Public chat MUST NOT ship
before blocking, reporting and moderation exist. Personal data is kept to the minimum, and account
deletion and data export MUST exist before public launch. No player is ever eliminated from a
match with nothing left to do.

Rationale: the platform lives on people returning, and they return to places that are fair,
usable and safe.

## Technology and Constraints

- **Languages and runtimes:** TypeScript (strict). Bun in production with Node as the maintained
  fallback. One monorepo with workspaces.
- **Server:** Hono for HTTP and WebSockets, PostgreSQL as the source of truth through Drizzle ORM,
  Redis for pub/sub, presence, queues and rate limits, Better Auth for accounts and sessions.
- **Web:** SvelteKit (Svelte 5), server-rendered public pages, game boards in SVG.
- **Ratings:** the `openskill` library for multiplayer results, shown as one Elo-style number.
- **Deployment:** Docker Compose on the owner's VPS: reverse proxy, web, server, worker,
  PostgreSQL, Redis. Nightly database backups with a tested restore.
- **Repository layout:** `apps/` (server, worker, web, demo), `packages/` (engine, protocol, db,
  platform, api-client, ui-kit, games-registry), `games/<game>/{rules,bots,ui}`, `tools/`,
  `specs/`.
- **Development machine:** shared and memory-constrained. At most two heavy jobs at once; test
  runners limited to two workers; scratch files, containers and processes are removed after use.

## Development Workflow

- Work follows Spec Kit: constitution, then per feature a specification, a plan and tasks under
  `specs/NNN-name/`. Game rules live in each game's `RULES.md`, which is the source of truth for
  rule numbers; specs refer to it and do not duplicate the numbers.
- The engine contract and the match state machine are owned by the lead: written on its side
  and reviewed by it, never handed to a contributor. Other work may be delegated to agents, and every delegated result is reviewed
  before it is used.
- Every plan MUST pass the Constitution Check before implementation starts and again before the
  feature is called done.
- After the initial commit, changes land through a branch and a pull request, except that the
  lead may commit documentation and spec changes directly to `main`. Only code that
  passes tests and typecheck is committed. Secrets are never committed.

## Governance

This constitution takes precedence over other project documents. Amendments are made by editing
this file with an updated Sync Impact Report, and need the owner's approval. Versioning is
semantic: MAJOR for removing or redefining a principle, MINOR for adding a principle or section,
PATCH for clarifications. Every plan's Constitution Check and every review MUST verify compliance,
and any deviation MUST be recorded and justified in the plan.

**Version**: 1.0.2 | **Ratified**: 2026-12-17 | **Last Amended**: 2026-12-17
