# Implementation Plan: Live Play (match connection, private rooms, bots, clocks, reconnect, spectators)

**Branch**: `004-live-play` (folder only; no git branch created) | **Date**: 2026-12-17 | **Spec**: [spec.md](./spec.md)

**Note**: This plan follows the `/speckit-plan` workflow. Decisions are in [research.md](./research.md); the protocol is in [contracts/realtime-protocol.md](./contracts/realtime-protocol.md).

## Summary

Make matches playable live. The server gains a `MatchRoom` shell around 002's pure host (`startHost`, `reduceHost`, `resumeHost`, `hostSync`), a pure lobby reducer for private rooms with codes, a match WebSocket gateway on Hono (through 001's runtime adapter), write-ahead persistence of steps, leaves and snapshots in PostgreSQL, pending submissions and a room lease in Redis, and boot recovery of running matches. The protocol package defines every message with Zod. The web app gains the room, lobby and match pages, a reusable match shell in `ui-kit` (seat bar, clocks, chat panel) and the reference game's UI. Spectators get the spectator view with a configurable delay; an in-match chat channel ships as a hook. Milestone M3 is done when 8 browser sessions finish a match, a reopened tab resumes within 2 s, and a server restart mid-match resumes it, all run for real.

## Technical Context

**Language/Version**: TypeScript strict on Bun and Node 24 (server); SvelteKit with Svelte 5 (web).

**Primary Dependencies**: Hono WebSocket helpers per runtime (via 001's adapter), Drizzle ORM, `ioredis`, Zod 4 (with its JSON Schema export), SvelteKit, Playwright (tests). No new library: match ids are made in-house (R16). Versions as installed by 001 and 003.

**Storage**: PostgreSQL (`matches`, `match_seats`, `match_steps`, `match_leaves`, `match_snapshots`); Redis (room lease, pending submissions, connect tickets, rate-limit buckets).

**Testing**: Vitest (Node, two workers) for lobby reducer, room shell with fake I/O, protocol schemas; integration tests on Bun and Node with scripted WebSocket clients against PostgreSQL and Redis (8 clients play, kill a client and resync, kill the server and resume); a leak inspector that records every outgoing frame over 100 matches; Playwright with one browser, 8 contexts, one worker.

**Target Platform**: The 001 stack; current desktop and mobile browsers.

**Project Type**: Web platform (realtime server plus web client).

**Performance Goals**: Round result to all 8 players within 1 s in 95% of rounds (SC-004); resync within 2 s of page load (SC-002); clocks within 0.5 s (SC-006). The 2,000-socket load target is 007.

**Constraints**: Only `view()` output leaves a room; socket auth by cookie or session token and origin allow-list, and a language-neutral published schema for every message and payload, so a later native client of either kind can connect (FR-014, FR-014a, FR-014b, R13); step persisted before it is sent, leaves persisted at once; 16 KB inbound frame cap; single server node at launch; development machine limits (one Playwright worker, check RAM first, remove test containers afterwards).

**Scale/Scope**: About 15 message types, 4 tables, 3 web routes, one game UI.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

| # | Principle | Status | Evidence |
|---|---|---|---|
| I | Pure, Deterministic Rules | Pass | The server runs the same rules code as the simulator; the client reuses `validate` on its own view for previews (R10). |
| II | Server Authority, Per-Player Views | Pass | Every action validated on the server; only per-connection `view()` output and audience-filtered events are sent; seed revealed only at end; leak inspector over 100 matches (FR-008, FR-009, SC-005). |
| III | The Engine Knows No Game | Pass | Server and platform reach games only through `packages/games-registry`; adding a game needs its folder and one registry entry. |
| IV | Proven by Tests and Simulation | Pass | Integration tests on both runtimes; the three acceptance checks run for real (quickstart). |
| V | Settled Once, Recomputable Forever | Pass | `match_steps` insert (with every seat's ledger) before the step is sent; `match_leaves` written at once; snapshots every 25 steps; recovery from storage through `resumeHost`; replay endpoint after finish (FR-013, FR-021, R4). Settlement itself is 005. |
| VI | Original Work Only | Pass | Reference game UI and symbols are drawn in-house. |
| VII | Small, Portable, Explicit | Pass | Runtime-specific WebSocket code stays in 001's adapter; no room framework; one node at launch (R1, R3). |
| VIII | Players First | Pass | Autopilot, bot takeover and no-show handling keep tables moving; keyboard, 44 px targets, symbols with colour, reduced motion; no free-text chat for guests and none at all until the owner decides (FR-016, FR-028, FR-030). |

Post-design re-check (after Phase 1): unchanged. Chat content is gated on the spec's open question; until answered, only quick phrases ship, which keeps principle VIII satisfied either way.

Re-check when the feature was tasked (2026-12-17, lead): unchanged, against 002 as built. The protocol contract is now version 1 and carries the host's messages unchanged, so principle II rests on the host's own tests plus the leak inspector here. Principle III gained a rule: a room is made only for an entry offered to players, or for a tool entry when `ROOM_TOOL_GAMES` is set (R15), and a game's interface is reached through its own entry point of the registry (R17). Principle VI: the reference game stays a fixture and is not offered on the live site unless the owner decides otherwise.

## Project Structure

### Documentation (this feature)

```text
specs/004-live-play/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── realtime-protocol.md
└── checklists/
    └── requirements.md
```

### Source Code (repository root)

```text
packages/
  protocol/src/{match,http,errors,phrases,index}.ts   # Zod schemas for envelopes, messages and HTTP payloads
  protocol/schema/{match,http}.json         # generated JSON Schema, committed and checked (FR-014b)
  db/src/schema/matches.ts                  # matches, match_seats, match_steps, match_leaves, match_snapshots
  db/drizzle/                               # new migration
  platform/src/lobby.ts                     # pure lobby reducer
  platform/src/room-codes.ts                # code alphabet, generation
  platform/src/ids.ts                       # ULID for match ids (R16)
  games-registry/src/ui.ts                  # entry point `./ui`: game id and version to a lazy import of its interface (R17)
  ui-kit/src/match/{MatchShell,SeatBar,Clock,ChatPanel}.svelte
  ui-kit/src/match/socket.ts                # client connection: ids, resend, backoff, clock offset
games/
  refbid/ui/src/Board.svelte                # the reference game's board and controls
apps/
  server/src/match/room.ts                  # MatchRoom: input queue, effect executor
  server/src/match/directory.ts             # Redis lease, connect URL
  server/src/match/recovery.ts              # boot recovery of running matches
  server/src/match/persistence.ts           # step, leave, snapshot, seats, pending submissions
  server/src/match/spectators.ts            # held spectator messages and the released picture (R18)
  server/src/match/bots.ts                  # carries out `runBot` (R19)
  server/src/match/tickets.ts               # connect tickets in Redis (R14)
  server/src/match/manager.ts               # the rooms this process holds; creation, lookup, shutdown
  server/src/routes/rooms.ts                # POST /api/rooms, GET /api/rooms/:code
  server/src/routes/matches.ts              # connect (ticket), replay, schema documents
  server/src/ws/match-gateway.ts            # upgrade, auth, origin, frame cap, heartbeat, backpressure
  server/test/live/                         # scripted-client integration tests (both runtimes)
  web/src/routes/play/new/
  web/src/routes/r/[code]/
  web/src/routes/m/[id]/
  web/tests/live/                           # Playwright: 8 contexts, reopen tab, restart
```

**Structure Decision**: The constitution's layout. Pure logic (lobby, codes) in `packages/platform`; I/O shell in `apps/server`; reusable client parts in `packages/ui-kit`; game-specific UI in `games/refbid/ui`.

## Complexity Tracking

No constitution violations.
