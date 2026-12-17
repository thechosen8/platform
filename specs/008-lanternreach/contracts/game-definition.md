# Contract: Lanternreach as a GameDefinition

How `games/conquest/rules/src/game.ts` fills the engine contract. Member names follow the architecture draft's sketch; 002 is authoritative, and any difference is resolved in favour of 002 (with additive engine changes only, FR-003).

| Contract member | Lanternreach | Notes |
|---|---|---|
| `id` | `'conquest'` | internal id; the display name comes from the registry and can change without touching ids |
| `rulesVersion` | `1` = the RULES.md draft current at first publication on the platform (draft 3 today) | frozen module per version; drafts before publication are not versions |
| `seats` | `{ min: SEATS, max: SEATS }` | a guild per Reach; empty seats are bots (RULES.md) |
| `teams` | `'ffa'` | teams are a later layer |
| `optionsSchema` | empty object | no player options at v1 |
| `actionSchema` | `Orders` (`schema.ts`) | shape check only; legality is `validate` |
| `clockPresets` | `{ standard: { turnMs: PLAN_MS, bankMs: 0, incrementMs: 0 } }` | `PLAN_MS`, `FIRST_PLAN_MS` exported from the rules package, mirrored from RULES.md |
| `setup(cfg, rng)` | `createMatch(rng.int(2 ** 32), DEFAULT_PARAMS)` with the version's own `DEFAULT_PARAMS` | the map seed comes from the engine RNG; the engine seed itself never enters state; no other lever values are reachable (data-model RuleParams) |
| `decision(s)` | `null` if `isOver(s)`; else `{ seats: all, resolveWhen: 'all', revisable: true, turnMs: s.tide === 0 ? FIRST_PLAN_MS : PLAN_MS }` | early end when every human has locked in is the host's rule for bot seats submitting instantly |
| `validate(view, seat, orders)` | `validateOrders(view, seat, orders)` mapped to `{ ok }` or `{ ok: false, code }` | never throws (fuzz-tested) |
| `resolve(s, batch, rng)` | `resolveTide(s, ordersBySeat)` with missing seats as empty orders; events wrapped `{ to: 'all', data }` | `rng` unused (resolution has no randomness); after every `tidesPerBell(params)`-th Tide the events include the Bell with its Toll entries, and the next Tide's `tideStart` carries incomes (with a Tailwind part only when that option is on) |
| `seatLeft(s, seat, how)` | `{ state: s, events: [] }` | the guild stays on the map and is played by a bot; placement of the leaver is the host's job |
| `defaultAction(view, seat)` | `null` (pass) | the host's autopilot runs the `balanced` bot instead of passing (research R2) |
| `view(s, viewer)` | `s` | no secrets in state; pending orders are held by the host |
| `outcome(s)` | `null` until over; then `{ placements: ranking(s).map(({seat, place}) => ({seat, place})), reason: 'tides-complete' }` | ties share a place. Not used when no human controls any seat: the host ends the match at once and places the humans by leave order, later leavers above earlier ones; the match keeps its rated status (002/004/005) |
| `facts(s, o)` | `LanternreachFacts` per seat (data-model.md) | pure, from `tally` and Bells |
| `bots` | `{ expander, balanced, cautious }` each `{ label, strength, decide: (view, seat, rng) => decideOrders(view, seat, name, rng) }` | seat-filling personalities only; the ladder bots `strong` and `weak` and the `turtle` are not registered (spec FR-023) |
| `decisionAgreement` (optional, additive; 007 contract) | `(view, seat, orders, rng) → { agreement, size }`: runs the strong ladder bot (`decideBotOrders(view, seat, 'strong', rng)`) on `view` with the platform-supplied `rng`, compares its orders with `orders` (see data-model.md DecisionAgreement), `size` = owned shards plus orders given | pure; called by the platform's worker only after the match has ended, on views rebuilt from the replay; the strong bot is never registered as a seat bot |

## Properties the wrapper must pass (shared kit from 002)

1. Determinism: same engine seed and actions → same state hash, on Bun and Node.
2. Round-trip: JSON round-trip of state at any step deep-equals; resuming from a snapshot equals continuous play.
3. Non-interference: two host states that differ only in another seat's pending orders, or in the engine seed with the same map seed, give byte-identical views and events for every seat and spectators.
4. Robustness: fuzzed orders never make `validate` throw.
5. Termination: random and bot play end after `matchTides(params)` resolutions (`TIDES` while the `tidesPerBell` option is absent).
5a. Rules-text agreement: under the version's `DEFAULT_PARAMS`, Dim shards score no Glow but count toward income, every lit owned shard pays the Toll after a Bell scores, no guild receives Tailwind income, and every Bell has the same weight (RULES.md draft 3). A separate test switches the options on (`catchUpIncome`, `finalBellMultiplier`, `tidesPerBell`, `bellWeights`) and checks they behave as RULES.md describes them, so a possible casual mode stays correct.
6. Placements: a valid ranking with ties.
7. Bots: never produce orders that `validate` rejects.

## Registry entry

```ts
{ gameId: 'conquest', rulesVersion: 1, definition: lanternreachV1, ui: () => import('@chosen8/conquest-ui'),
  badges: conquestBadges, displayName: 'Lanternreach', pools: ['conquest:ffa:standard'] }
```

`displayName` is the working title and is replaced if the trademark check (FR-037) requires it.
