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
| Every interactive element ≥ 44 × 44 px at 360 px width, no overlaps | automated measurement script over all shards and controls |
| Map is one tab stop; arrow keys move along links | Playwright keyboard-only full match |
| Every order possible by keyboard | same |
| `reducedMotion` → still frames with captions, no travelling or pulsing | Playwright with `reducedMotion: 'reduce'`, screenshot review, no running CSS animations |
| Guild shown by sigil + name + colour | visual review in greyscale; screen-reader text names the guild |
| Shard text for assistive technology: owner, sparks, links, pending orders, Dim | accessibility tree snapshot test |
| Tablet and desktop: the map fills the available area and the space between shards grows with it; phone portrait unchanged (FR-018b) | screenshots at phone portrait, tablet and desktop sizes; measured minimum distance between shard centres grows with the map area; the 360 px tap-target check still passes |
| Every rule number and option shown comes from `view.params` (FR-018c) | render test with non-default `RuleParams` (other planning time, costs, `tidesPerBell`, `bellWeights`, `catchUpIncome`): every shown number follows the params; a source search finds no rule number in interface text |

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
