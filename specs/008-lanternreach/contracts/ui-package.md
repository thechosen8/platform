# Contract: `games/conquest/ui` package

The board and game panels, used by the platform match screen (`apps/web`, through the registry's `ui` loader) and by the stand-alone demo (`apps/demo`). Imports allowed: the conquest rules package, `packages/ui-kit`, engine types (dependency rule from 001). No network, no clock reads except animation frames, no access to anything outside its props.

## Main component

```ts
// games/conquest/ui/src/index.ts
export { default as GameUi } from './GameUi.svelte';

interface GameUiProps {
  view: LanternreachView;            // current state as this viewer may see it
  seat: number | null;               // null for spectators and replays
  phase: 'planning' | 'playback' | 'bell' | 'ended';
  events: TideEvent[] | null;        // the last resolved Tide's events, for playback
  lockedSeats: number[];             // who has locked in (never what)
  draft: Orders;                     // this seat's current orders (host-restored after reconnect)
  deadlineAt: number | null;         // absolute ms; the platform's clock offset already applied
  names: { seat: number; label: string; isBot: boolean }[];
  reducedMotion: boolean;            // from prefers-reduced-motion, overridable in settings
  onDraftChange(orders: Orders): void;     // every edit; the host validates and stores it
  onLockIn(orders: Orders): void;
  onUnlock(): void;
}
```

The component never resolves a Tide itself; it calls `validateOrders` for immediate feedback (same code as the server) and animates the events it receives.

## Accessibility obligations (bound to spec FR-013 to FR-019)

| Obligation | How it is checked |
|---|---|
| Every interactive element ≥ 44 × 44 px at 360 px width, no overlaps | automated measurement script over all shards and controls, with a Kindle, a Drift and a Brace planned (`apps/demo/scripts/measure-targets.ts`). The battle chips on the map are measured but not yet judged (20.7 and 26.3 px tall); T037 replaces them and closes that |
| Map is one tab stop; arrow keys move along links: to the linked shard closest to the arrow's direction within 60 degrees, else to the nearest shard that way; any shard is reached from any other in at most 12 presses (SC-006; worst case found: 8) | unit tests on a hand-made geometry and over fixed seeds; Playwright keyboard-only full match |
| Every order possible by keyboard | same |
| `reducedMotion` → still frames with captions, no travelling or pulsing | Playwright with `reducedMotion: 'reduce'`, screenshot review, no running CSS animations |
| Guild shown by sigil + name + colour | visual review in greyscale; screen-reader text names the guild |
| Shard text for assistive technology: owner, sparks, links, pending orders, Dim | accessibility tree snapshot test |
| Tablet and desktop: the map fills the available area and the space between shards grows with it; phone portrait unchanged (FR-018b) | screenshots at phone portrait, tablet and desktop sizes; measured minimum distance between shard centres grows with the map area; the 360 px tap-target check still passes |
| Every rule number and option shown comes from `view.params` (FR-018c) | render test with non-default `RuleParams` (other planning time, costs, `tidesPerBell`, `bellWeights`, `catchUpIncome`): every shown number follows the params; a source search finds no rule number in interface text |

## Board, keyboard and session surface (as built in wave A2, #24)

Besides `GameUi`, the package exports what the demo's match screen and its tests use. The platform's match screen uses the same names.

| Where | Name | What it is |
|---|---|---|
| `Board.svelte` props | `onshortcut(action, shardId)` | A letter shortcut pressed on the focused shard: `K` Kindle, `D` Drift, `B` Brace, `R` Rekindle, Escape cancel. The board decides nothing; the host carries the effect out |
| `Board.svelte` props | `rekindle` | The shard a Rekindle is planned on, so its label says "rekindling here" |
| `Board.svelte` DOM | `data-rekindle`, `.heart-zoom[data-zoomed]`, `.guild-name[data-guild-name]` | Hooks for the browser checks: the planned Rekindle, the phone's Heartring zoom (a tap on the free circle inside the Heartring, or the corner button), the guild names on the rim of each Reach |
| `keyboard.ts` | `boardKeyCommand`, `BoardKeyCommand`, `BoardShortcut` | A key press on the board as a command; keys with Ctrl, Meta or Alt are left to the browser |
| `keyboard.ts` | `nextShardInDirection`, `linkedNeighbourInDirection`, `arrowPressBound` | Where an arrow takes the focus, and the largest number of presses between any two shards of a geometry |
| `keyboard.ts` | `boardShortcutEffect(ctx, action, id)`, `ShortcutContext`, `ShortcutEffect` | What a letter shortcut does, decided from the match state alone: Kindle and Brace act on the focused shard when it is the player's, else on the selected one; Drift acts like Enter but never deselects; Rekindle only while Adrift and only where the rules allow |
| `geometry.ts` | `DIRECTIONS`, `BoardGeom.centreR` | The four arrow directions as vectors; the radius of the free circle inside the Heartring |
| `describe.ts` | `ShardPendingOrders.kindleIncluded`, `ShardPendingOrders.rekindle` | For the shard's label: the sparks passed already contain the planned Kindle (said once, with its total); a Rekindle is planned here |
| `rulesText.ts` | `rekindleSparks(params)`, `tailwindReason(amount)` | Rule numbers in interface text, from the match's params |

The demo's session (`apps/demo/src/game/session.svelte.ts`, not part of the package) has `reduced`, `canStep` and `nextStep()`: under reduced motion no timer advances the playback, the Bell's score or the Toll, and "Next step" walks through them; the speed buttons are hidden. The demo reads `?seed=<n>` and marks the match with `data-seed`, so a failing browser run can be repeated.

## Rules shown, not re-implemented (spec FR-018, FR-018a, FR-018c; RULES.md draft 3)

| Rule | Shown as | Data used |
|---|---|---|
| Dim shards score no Glow | a "scores nothing" mark on Dim shards during planning; lost Glow explained after a Bell | `ShardState.sparks`, `BellScore.dimShards`, `BellScore.unlitReaches` |
| Toll | a playback step after the Bell score, each paying shard marked, shards left Dim called out; listed in the Tide summary | `BellEvent.toll` (`BellTollEntry.lost`, `dimmed`) |
| Tailwind (rule option, off in draft 3) | only when `view.params.catchUpIncome > 0`: its own line in the income display with the reason | `incomeBreakdownOf(view, seat)`, `isBehind(view, seat)` |
| Bell weights (rule option, equal in draft 3) | only when a Bell's weight differs from the others: the weight on that Bell in the Bell track | `bellMultiplier(view.params, bell)` |
| Match length and Bell timing | the Bell track and Tide counter | `matchTides(view.params)`, `tidesPerBell(view.params)`, `bellAfterTide(view.params, tide)` |

The interface calls these rules functions; it never computes Glow, Toll or income itself, and it never uses the `TIDES` or other rule constants for what it shows.

## Stand-alone use (demo)

`apps/demo` keeps its local match loop (`session.svelte.ts`), runs bots in the browser, and renders `GameUi` with the same props. `apps/demo/scripts/verify.ts` remains the demo's full-match check and must pass after the move.
