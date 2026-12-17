# @chosen8/engine-testkit

The shared property kit for games built on the engine contract (spec 002, FR-029 and FR-030). Development only: nothing here ships.

A game runs it from its own test suite:

```ts
import { runGameProperties } from '@chosen8/engine-testkit';

const report = await runGameProperties(entry, testing, { seed, command: 'bun run --filter <package> test' });
```

`entry` is the game's `GameEntry` (definition, bots, stand-in), `testing` its `GameTesting` hooks and `seed` a stated run seed of 64 hex characters. The kit plays the game's own tables, `GameTesting.tables` (the engine's `TestTable`: a label, the options and each seat's team); a config can name others with `tables`. Since an entry is rules plus bots, the call belongs in the game's bots package (refbid: `games/refbid/bots/test/properties.test.ts`).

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
| `nonInterference` | no viewer can tell a state from its hidden variant, or the batch of a step from another the game calls hidden, by its view, the decision or what the step sends it |
| `publicSeed` | what `setup` shows from public randomness depends on the public seed alone |

The report counts what was looked at (`checked`, `variants`, `throughNextStep`, `hiddenBatches`, `publicParts`, `defaultActions`, `bots`). Assert in the game's suite that they are above zero: a hook that answers `null` everywhere checks nothing.

## Non-interference: hidden state and hidden actions

Non-interference has two halves, each fed by a hook of the game (engine contract, section 6, rule 2).

**Hidden state: `hiddenVariant`.** For every state of the match and every viewer (each seat and the spectator) the game gives another state that viewer must not be able to tell from the real one, three times. The viewer's view and the open decision must be the same for both. When the variant says `throughNextStep` and the recorded batch is legal in both, the same batch is resolved on both, and the events sent to the viewer, its view after the step and the next decision must be the same too.

**Hidden actions: `hiddenBatch`.** The first half resolves the same batch on both sides, so it cannot see what a step's own actions give away: an event that names a bid laid face down, sent to everyone, is the same on both sides. A game whose actions stay hidden after they resolve therefore also gives `hiddenBatch`. For every step of the match and every viewer the game is asked, three times, for another batch that viewer must not be able to tell from the one the match resolved, or `null` when the viewer may tell every other batch apart (it acted itself, or the step reveals its actions). What the hook gives must have the same seats in the same order as the real batch, every action legal on the acting seat's own view (the action schema, then `validate`) and at least one action different; anything else fails the property with a message that names `hiddenBatch`. Both batches are then resolved on the same state, and the events sent to the viewer, its view after the step and the decision after the step must be the same. The report counts these as `hiddenBatches`.

`hiddenBatch` compares the step it varies and nothing after it: the other batch is resolved once, and the match is not played on from there. A hidden action that is kept back in its own step and given away by a later one (a bid that the event of the next bid names) is the same on both sides of this comparison. It is found by the first half, and only when `hiddenVariant` varies what the action left in the state (refbid: another seat's face-down bid) and says that the difference stays hidden through the next step. A game that hides actions needs both hooks.

A game whose steps reveal their actions (every bid of a round turned up at once) leaves `hiddenBatch` out; nothing is asked of it then. A game whose state hides nothing from anyone (every view is the whole state) leaves `hiddenVariant` out as well, which the kit takes exactly as a hook that answers `null` everywhere: the property passes with 0 variants counted.

## What it does not check

**What the hooks do not offer is not compared.** A hook that answers `null` where something is hidden, or that only ever varies one kind of secret, leaves the rest unchecked; the counts in the report show how much was compared, not whether the hook covers everything the game hides. For something a hook cannot express, write a test with a scripted seat: play a match with `playMatch` and `scripts`, and read with `messagesFor` what that seat, another seat and the spectator were sent. Refbid keeps one in `games/refbid/bots/test/properties.test.ts` ("the card event reaches the bidder alone"), next to the kit's own check of the same thing.

**That submissions stay hidden until they resolve** is a property of the host, tested once in the engine for every game.

A run needs at least as many seats as the entry has bots, or the bots property fails for the bot that never sat.

## Reproducing a failure

A failure names the game, the table, the match seed and the step, and prints a line that checks that case alone, for a POSIX shell and for PowerShell:

```
CHOSEN8_KIT_REPLAY=<property>:<table index>:<seed> <test command>
$env:CHOSEN8_KIT_REPLAY='<property>:<table index>:<seed>'; <test command>; Remove-Item Env:CHOSEN8_KIT_REPLAY
```

The kit reads no clock and draws every random choice from the run seed, so the case plays exactly as it failed.

## Also here

- `playMatch`, `resumeMatch`, `messagesFor` (`src/driver.ts`): one match through the host in memory, with simulated time; a seat can be played by a script. The config's settings start from the engine's `DEFAULT_HOST_SETTINGS`, the game state inside a host state is read with `hostGameState`, and what made the host abort a match is taken from the `abort` effect's `fault`.
- `checkMatchProperties` (`src/properties.ts`): the same properties on one match with a given match seed. The simulator (`tools/sim/match.ts`) calls it for every match of a run.
- `goldenOf`, `goldenText`, `checkGolden` (`src/golden.ts`): golden replays (engine contract, section 9). A recorded match: its config and the version's `maxSteps` for it; before the first step and after every step the hash of the state, one hash over every viewer's view (each seat in order, then the spectator) and the hash of the decision; the hash of every step's events; its outcome and its facts. The check replays it through `initialState` and `applyStep` and names the first difference, for a view or a decision with the first step after which it shows. So a golden replay holds `setup`, `resolve`, `view`, `decision`, `maxSteps`, `outcome` and `facts` for the match it records. It does not hold `validate` or `defaultAction`: a replay hands the rules the actions that were accepted and never asks which others would have been, so a change to either of them alters no golden file. The file has a format number (`golden: 1`). The simulator writes them (`--golden <dir>`); a game keeps a few for each published rules version and checks them in its rules tests (refbid: `games/refbid/rules/test/golden.test.ts`).
- `canonicalJson`, `stateHash` (`src/canonical-hash.ts`): canonical JSON and its SHA-256, the same on Bun and on Node. Anything that is not plain JSON, or that `JSON.stringify` would drop, is refused with its path.

The decisions behind all of this are in `specs/002-engine-core/research.md`, R13.
