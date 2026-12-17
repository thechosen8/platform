# @chosen8/engine-testkit

The shared property kit for games built on the engine contract (spec 002, FR-029 and FR-030). Development only: nothing here ships.

A game runs it from its own test suite:

```ts
import { runGameProperties } from '@chosen8/engine-testkit';

const report = await runGameProperties(entry, testing, { seed, tables, command: 'bun run --filter <package> test' });
```

`entry` is the game's `GameEntry` (definition, bots, stand-in), `testing` its `GameTesting` hooks, `seed` a stated run seed of 64 hex characters and `tables` the tables to play. Since an entry is rules plus bots, the call belongs in the game's bots package (refbid: `games/refbid/bots/test/properties.test.ts`).

## What it checks

For each table and match seed the kit plays one match through the real match host with the entry's bots, and checks:

| Property | What it says of the game |
|---|---|
| `determinism` | the same seed and table give the same match, whatever the clock and `Math.random` say |
| `roundTrip` | everything is plain JSON, and the match is the same when options, states and step records are stored and read back with their keys in another order |
| `resume` | a match restarted from a snapshot and its later records ends as the match played straight through |
| `termination` | the match ends within `maxSteps` steps, and no rules function fails on the way |
| `placements` | `outcome` gives a valid ranking on every state |
| `validate` | `validate`, `defaultAction` and the schemas never throw, and a default action is one `validate` accepts |
| `bots` | every bot of the entry plays, and none fails or gives an answer the game refuses |
| `frozenArguments` | no rules function changes an argument |
| `nonInterference` | no viewer can tell a state from its hidden variant, by its view, the decision or what the next step sends it |
| `publicSeed` | what `setup` shows from public randomness depends on the public seed alone |

The report counts what was looked at (`checked`, `variants`, `throughNextStep`, `publicParts`, `defaultActions`, `bots`). Assert in the game's suite that they are above zero: a hook that answers `null` everywhere checks nothing.

## What it does not check

**Non-interference does not vary the actions of a step.** It resolves the same recorded batch on a state and on its hidden variant, so the two differ in hidden state only. An event that gives away an action of its own step to someone who must not learn it (a bid laid face down, sent to everyone) is the same on both sides and passes every property. The hook for this, `GameTesting.hiddenBatch`, is in the contract and not yet used by the kit (tasks T052).

Until then, **a game whose actions stay hidden after they resolve needs a test of its own with a scripted seat**: play a match with `playMatch` and `scripts`, and read with `messagesFor` what that seat, another seat and the spectator were sent. Refbid's is in `games/refbid/bots/test/properties.test.ts` ("the card event reaches the bidder alone").

A run needs at least as many seats as the entry has bots, or the bots property fails for the bot that never sat.

## Reproducing a failure

A failure names the game, the table, the match seed and the step, and prints a line that checks that case alone, for a POSIX shell and for PowerShell:

```
CHOSEN8_KIT_REPLAY=<property>:<table index>:<seed> <test command>
$env:CHOSEN8_KIT_REPLAY='<property>:<table index>:<seed>'; <test command>; Remove-Item Env:CHOSEN8_KIT_REPLAY
```

The kit reads no clock and draws every random choice from the run seed, so the case plays exactly as it failed.

## Also here

- `playMatch`, `resumeMatch`, `messagesFor` (`src/driver.ts`): one match through the host in memory, with simulated time; a seat can be played by a script.
- `canonicalJson`, `stateHash` (`src/canonical-hash.ts`): canonical JSON and its SHA-256, the same on Bun and on Node. Anything that is not plain JSON, or that `JSON.stringify` would drop, is refused with its path.

The decisions behind all of this are in `specs/002-engine-core/research.md`, R13.
