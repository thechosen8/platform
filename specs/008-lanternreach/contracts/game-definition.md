# Contract: Lanternreach as a GameDefinition

How `games/conquest/rules/src/game.ts` fills the engine contract. Member names follow 002's [engine contract](../../002-engine-core/contracts/engine-contract.md) version 1, which is authoritative; any difference is resolved in favour of 002 (with additive engine changes only, FR-003).

| Contract member | Lanternreach | Notes |
|---|---|---|
| `id` | `'conquest'` | internal id; the display name comes from the registry and can change without touching ids |
| `rulesVersion` | `1` = the RULES.md draft current at first publication on the platform (draft 3 today) | frozen module per version; drafts before publication are not versions |
| `seats` | `{ min: SEATS, max: SEATS }` | a guild per Reach; empty seats are bots (RULES.md) |
| `teams` | `'ffa'` | teams are a later layer |
| `optionsSchema` | empty object | no player options at v1 |
| `actionSchema` | `Orders` (written by hand in `game.ts`) | shape check only; legality is `validate` |
| `clockPresets` | `{ standard: { turnMs: PLAN_MS, firstTurnMs: FIRST_PLAN_MS, bankMs: 0, incrementMs: 0 } }` | `PLAN_MS`, `FIRST_PLAN_MS` exported from the rules package, mirrored from RULES.md. The longer first planning time comes from the clock's `firstTurnMs`, which the host gives each seat for its first decision on the clock, that is Tide 1 |
| `maxSteps` | `matchTides(params)` for the version's `DEFAULT_PARAMS` | one step per Tide |
| `setup(input)` | `createMatch(input.publicRng.int(2 ** 32), DEFAULT_PARAMS)` with the version's own `DEFAULT_PARAMS` | the map is public, so its seed comes from the public random source; `secretRng` is not used (the base game has no hidden draws); the match seed never enters state; no other lever values are reachable (data-model RuleParams) |
| `decision(s)` | `null` if `isOver(s)`; else `{ seats: all, resolveWhen: 'all', revisable: true }` | no `turnMs`: it would override the clock's `firstTurnMs`. Early end when every human has locked in needs no rule: bot seats answer at once |
| `validate(view, seat, orders)` | `validateOrders(view, seat, orders)` mapped to `{ ok: true }` or `{ ok: false, code, detail }` | the failing `order` and the `message` go into `detail`; never throws (fuzz-tested) |
| `resolve(s, batch, rng)` | `resolveTide(s, ordersBySeat)` with missing seats as empty orders; events wrapped `{ to: 'all', data }` | `rng` unused (resolution has no randomness); after every `tidesPerBell(params)`-th Tide the events include the Bell with its Toll entries, and the next Tide's `tideStart` carries incomes (with a Tailwind part only when that option is on) |
| `defaultAction(view, seat)` | `null` (pass) | only the fallback when a bot fails: the guild does nothing this Tide. A player who runs out of time is played by the stand-in bot `balanced` in that same Tide and until they take the seat back (spec FR-007, research R2) |
| `view(s, viewer)` | `s` | no secrets in state; pending orders are held by the host |
| `outcome(s)` | `{ placements: ranking(s).map(({seat, place}) => ({seat, place})), reason: isOver(s) ? 'tides-complete' : 'unfinished' }` | works on every state, as the contract requires: `ranking` already works mid-match. Ties share a place. The host also calls it at the match cap and when no human controls any seat; it then moves the seats whose players left below the others by leave step (002 host contract, section 9). The match keeps its rated status (005) |
| `facts(s, o)` | `LanternreachFacts` per seat (data-model.md) | pure, from `tally` and Bells; `o` holds the final placements after the host's leaver rule |

There is no member for a seat whose player left: the engine contract has no such hook. The guild stays on the map and the stand-in bot plays it; placing the leaver is the host's job.

## Properties the wrapper must pass (shared kit from 002)

1. Determinism: same match seed and actions → same state hash, on Bun and Node.
2. Round-trip: JSON round-trip of state at any step deep-equals, also with object keys reordered; resuming from a snapshot equals continuous play.
3. Non-interference: the state hides nothing, so `hiddenVariant` returns `null`. That pending orders stay hidden from other seats is a property of the host, tested once in 002 for every game.
3a. Public-seed independence: `publicParts` returns the map from the view; with the public seed fixed and the match seed varied, it is identical.
4. Robustness: fuzzed orders never make `validate` throw.
5. Termination: random and bot play end after `matchTides(params)` resolutions (`TIDES` while the `tidesPerBell` option is absent).
5a. Rules-text agreement: under the version's `DEFAULT_PARAMS`, Dim shards score no Glow but count toward income, every lit owned shard pays the Toll after a Bell scores, no guild receives Tailwind income, and every Bell has the same weight (RULES.md draft 3). A separate test switches the options on (`catchUpIncome`, `finalBellMultiplier`, `tidesPerBell`, `bellWeights`) and checks they behave as RULES.md describes them, so a possible casual mode stays correct.
6. Placements: a valid ranking with ties.
7. Bots: never produce orders that `validate` rejects.

## Registry entry

The engine's `GameEntry` joins the definition with its bots; the platform registry adds its own fields beside it.

```ts
{ gameId: 'conquest', rulesVersion: 1,
  // GameEntry (002)
  definition: lanternreachV1,
  bots: { expander, balanced, cautious },   // each a BotDefinition: { label, strength, decide: (view, seat, rng, budgetMs) => decideOrders(view, seat, name, rng) }
  standInBot: 'balanced',
  decisionAgreement,                         // optional, additive; 007 contract
  // platform fields
  ui: () => import('@chosen8/conquest-ui'),
  badges: conquestBadges, displayName: 'Lanternreach', pools: ['conquest:ffa:standard'] }
```

- The entry is for players: it names no `audience`, or `'players'` (002 engine contract, `GameEntry.audience`). The prototype `('conquest-prototype', 1)` that 002 registered for tools is removed when this entry lands; its id is never reused.
- `bots` holds the seat-filling personalities only; the ladder bots `strong` and `weak` and the `turtle` are not registered (spec FR-023).
- `decisionAgreement(view, seat, orders, rng) → { agreement, size }` runs the strong ladder bot (`decideBotOrders(view, seat, 'strong', rng)`) on `view` with the platform-supplied `rng`, compares its orders with `orders` (see data-model.md DecisionAgreement), and sets `size` to owned shards plus orders given. It is pure, lives in the bots package, and is called by the platform's worker only after the match has ended, on views rebuilt from the replay. It belongs on the entry, not on the definition, because it runs a bot (002 engine contract, section 13).

`displayName` is the working title and is replaced if the trademark check (FR-037) requires it.
