# Contract: Game Definition (engine contract)

**Feature**: 002-engine-core | **Date**: 2026-12-17

**Status: draft v0, reviewed.** The TypeScript below is the contract from the architecture draft, copied unchanged, followed by the review notes. **The project lead writes the final contract at implementation time** (constitution, Development Workflow: "The engine contract and the match state machine are written by the lead session itself"). This draft is the starting point, not a commitment: names, signatures and the review proposals may all change. What is fixed is the list of capabilities in spec FR-001 and FR-002, and that later changes must be additive (constitution III).

Lives in `packages/engine/src/contract.ts`. The engine package has no third-party dependencies.

## Draft v0 (from the architecture draft)

```ts
export type Seat = number;                                  // 0..7
export type Viewer = Seat | 'spectator' | 'omniscient';     // 'omniscient' = post-game replay only
export interface Rng { next(): number; int(n: number): number; shuffle<T>(a: readonly T[]): T[] }

export interface Decision {
  seats: Seat[];              // sequential: [current]. simultaneous: all live seats
  resolveWhen: 'all' | 'any'; // 'any' leaves room for reaction windows (e.g. a Mau-Mau call)
  revisable: boolean;         // simultaneous orders can be changed until everyone is locked or time runs out
  turnMs?: number;            // per-decision override of the preset
}
export interface Outcome {
  placements: { seat: Seat; place: number }[];  // 1-based, ties share a place (1,2,2,4); teammates share a place
  reason: string;
}
export interface GameEvent<E = unknown> { to: 'all' | Seat[]; data: E }  // filtered by audience

export interface GameDefinition<S, A, V, O = {}, F = {}> {
  id: string; rulesVersion: number;               // published versions are frozen modules
  seats: { min: number; max: number }; teams: 'ffa' | 'teams' | 'both';
  optionsSchema: StandardSchemaV1<O>; actionSchema: StandardSchemaV1<A>;  // types-only dep; zod 4 implements it
  clockPresets: Record<string, ClockSpec>;
  setup(cfg: { seats: { seat: Seat; team: number | null }[]; options: O }, rng: Rng): S;
  decision(s: S): Decision | null;                // null means terminal
  validate(view: V, seat: Seat, a: A): { ok: true } | { ok: false; code: string };  // decided on the VIEW
  resolve(s: S, batch: readonly { seat: Seat; action: A }[], rng: Rng): { state: S; events: GameEvent[] };
  seatLeft(s: S, seat: Seat, how: 'resigned' | 'forfeited'): { state: S; events: GameEvent[] };
  defaultAction(view: V, seat: Seat): A | null;   // used on timeout; null means "pass"
  view(s: S, viewer: Viewer): V;
  outcome(s: S): Outcome | null;
  facts?(s: S, o: Outcome): Record<Seat, F>;      // feeds badges and collusion stats
  bots: Record<string, { label: string; strength: number;
    decide(view: V, seat: Seat, rng: Rng, budgetMs: number): A }>;
}
export interface ClockSpec { turnMs: number; bankMs: number; incrementMs: number; matchCapMs?: number }
```

Rules for game authors (from the draft, unchanged):

- State is plain JSON (no `Map`, `Date` or class instances), so `structuredClone` and a JSON round trip are lossless.
- No `Date.now` and no `Math.random`. Randomness comes from the `Rng` the engine passes in.
- Legality is a function of the acting seat's own view. This stops "illegal because of something you cannot see" leaks, and lets the client reuse `validate` for previews.

## How one contract covers every turn style

| Turn style | `decision(s)` returns | What the host does |
|---|---|---|
| Sequential (chess-like, the reference game's sequential variant) | `{ seats: [current], resolveWhen: 'all', revisable: false }` | Waits for that one seat, then calls `resolve` with a batch of one. |
| Simultaneous (Lanternreach, the reference game's sealed variant) | `{ seats: [all live seats], resolveWhen: 'all', revisable: true }` | Holds submissions hidden; tells others only *who* has submitted; resolves once every listed seat has submitted or the deadline passes, with a batch of up to 8. |
| Reaction window (card games) | `{ seats: [eligible seats], resolveWhen: 'any', revisable: false, turnMs: short }` | Resolves on the first valid action; later arrivals are rejected as stale. On timeout, resolves with whatever default actions exist (usually none, so an empty batch). |
| Mixed (one seat acts, others may interrupt) | Alternate decisions: the main move, then a short `'any'` window | The game state records which kind of decision is open; `decision(s)` simply returns the next one. |

**Card-game reaction windows, worked example (Mau-Mau-style "last card" call).** After seat 2 plays and is left with one card, the game's state marks an open call window. `decision(s)` returns `{ seats: [0..n-1], resolveWhen: 'any', revisable: false, turnMs: 3000 }`. Valid actions in this window are `call` (only seat 2) and `challenge` (any other seat). The first valid action to reach the host closes the window and is resolved as a batch of one; any other seat's action for that step is answered `STALE_STEP`. If the window times out, the batch is empty and the game resolves "no call, no challenge" by its own rules. Because the resolved batch is stored with the step, replays reproduce whichever action actually arrived first; determinism is over (seed, recorded batches), not over network timing.

## Review notes (proposals for the lead; not yet adopted)

Each note is additive to the draft unless stated.

1. **No third-party type dependency.** The draft takes `StandardSchemaV1` from a package. The engine must have no dependencies (spec SC-008). The Standard Schema interface is small and designed to be copied; copy the type into `packages/engine/src/standard-schema.ts`. Zod (used by protocol and games) still satisfies it structurally.
2. **Engine owns randomness.** Add `rngFor(matchSeed: string, step: number): Rng` to the engine. The match seed is a 256-bit value generated by the server from a cryptographic source, stored as hex. The generator must meet spec FR-005, which a 32-bit generator such as mulberry32 does not: a player who sees three or four revealed cards could brute-force 2^32 states and predict the rest of a shuffled deck. See research R3.
3. **Batch order is fixed.** For `resolveWhen: 'all'` the host sorts the batch by seat before calling `resolve`, so arrival order can never change a simultaneous result. For `'any'` the batch has one entry.
4. **Passing.** A seat whose `defaultAction` returns `null`, or who is asked in an `'any'` window and does nothing, is absent from the batch. `resolve` can compare the batch with `decision(s).seats` to see who passed.
5. **Reaction windows never count as missed.** Decisions with `resolveWhen: 'any'` do not increase a seat's missed count and do not trigger autopilot or forfeit.
6. **Leaving reasons.** Extend `seatLeft`'s `how` to `'resigned' | 'forfeited' | 'noShow'` (review correction: a seat that never makes a first move is replaced by a bot instead of aborting the match).
7. **Match cap needs an adjudicator.** `ClockSpec.matchCapMs` says "the game adjudicates", but the draft has no function for it. Add `adjudicate?(s: S): Outcome`, required when any clock preset sets `matchCapMs`.
8. **Termination bound.** The property kit needs a step limit to call a match non-terminating. Add `maxSteps(cfg): number`.
9. **First-decision time.** Add optional `ClockSpec.firstTurnMs` so the no-show deadline can be longer than a normal turn (players are still loading the page).
10. **`resolve` must accept any batch of individually validated actions** without throwing, including combinations that conflict (two seats bidding the same card value, two forces entering one territory). Conflicts are game rules, not errors.
11. **Bots are synchronous with an advisory budget.** `decide` stays synchronous; the host measures the time and applies spec FR-026 when it is exceeded. Heavier bots run off the main loop in 004; the contract does not change for that.
12. **Non-interference needs a test hook.** To build "two states that differ only in seat B's secrets", the property kit needs each game to supply `perturbSecrets(s, seat, rng): S` in its test exports (not in the runtime definition). The kit then compares every other seat's views and events byte for byte.
13. **Rules version lookup.** The registry key is `(id, rulesVersion)`. A published version is a frozen module that is never edited; a rules change publishes a new version (constitution V).
14. **Public and secret seeds (accepted in review; spec FR-005a).** Anything a game shows to players must never be derivable back to the match seed. The engine derives a public seed one-way from the match seed (`publicSeedFor(matchSeed)`, the same cryptographic generator under a separate domain label) and passes it to `setup` as `cfg.publicSeed` together with `publicRng = rngFor(publicSeed, 0)`. Games generate public content (maps, starting layouts) only from `publicRng`; secret draws (shuffled decks, hidden assignments) come only from the `rng` argument. Games must not derive public content from the secret source. The public seed may be shown to players. Found when 008 noticed that Lanternreach generated its public map from the match seed, so a player could recover the seed from the map.
    - **Property kit check (concrete)**: a game whose view has publicly generated parts exports `publicParts(view): unknown` in its test exports. The kit runs `setup` twice with the same public seed and two different match seeds and asserts `publicParts(view(s, 'spectator'))` is identical. This catches public content drawn from the secret source.
    - **Review item for game authors (not mechanically checkable)**: no public content may be computed from secret draws in a way that reveals more than the draw itself (for example showing a value that encodes the generator's state); every `seed`-like value in state must be either the public seed or absent from views.

Proposed shape after notes 1-9 and 14 (illustrative only):

```ts
export interface ClockSpec { turnMs: number; bankMs: number; incrementMs: number; matchCapMs?: number; firstTurnMs?: number }
export type LeaveHow = 'resigned' | 'forfeited' | 'noShow';
export interface GameDefinition<S, A, V, O = {}, F = {}> {
  // ...draft v0 members, with:
  seatLeft(s: S, seat: Seat, how: LeaveHow): { state: S; events: GameEvent[] };
  adjudicate?(s: S): Outcome;
  maxSteps(cfg: { seats: { seat: Seat; team: number | null }[]; options: O }): number;
}
export function rngFor(matchSeed: string, step: number): Rng;
export function publicSeedFor(matchSeed: string): string;   // one-way; safe to show
// setup(cfg: { seats; options; publicSeed: string }, rng: Rng /* secret */, publicRng: Rng): S
```

## What this contract asks of the Lanternreach wrapper (spec Story 5)

The rules core in `games/conquest/rules` predates the contract. Known fit points the prototype wrapper must handle, to be confirmed while writing it:

- Fixed 8 seats: `seats: { min: 8, max: 8 }`; empty seats are filled with bots by the platform.
- Numeric seed and its own `createRng`/`hashSeed` (mulberry32): the wrapper must take randomness from the engine instead. The core generates its public map from the match seed, which would let a player recover the seed from the map; under note 14 the map must come from the public seed (`publicRng`), as 008 now specifies. The base game has no hidden random draws.
- One "tide" of simultaneous orders per decision: `{ seats: [0..7], resolveWhen: 'all', revisable: true }`, batch of up to 8 order sets passed to the core's resolution.
- No hidden state apart from unrevealed orders, which the host holds: `view(s, viewer)` can return the full public state for every viewer.
- Tuning parameters live in the state (`params`); they map to `options`.
