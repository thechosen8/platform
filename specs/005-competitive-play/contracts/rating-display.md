# Contract: Rating Display Mapping

Pure functions in `packages/platform/src/ratings/display.ts`, pinned per `algo_version`. The web, the API and settlement all use these functions; nothing else computes a shown rating.

```ts
interface AlgoVersion {
  id: string;            // e.g. 'wl-pl-1'
  model: 'plackett-luce' | string;   // openskill model name, confirmed at install
  mu0: number;           // model default mu (25 at the time of writing)
  sigma0: number;        // model default sigma (25/3 at the time of writing)
  base: 1500;            // shown rating of mu0
  scale: 40;             // shown points per unit of mu
  sigmaProvisional: number;   // σ_prov, from tools/sim/ratings/CALIBRATION.md
  minGamesLeaderboard: number; // from the same calibration (starting value 10)
  activityDays: number;  // starting value 30
}

shown(mu, v)           = Math.round(v.base + v.scale * (mu - v.mu0))
provisional(sigma, v)  = sigma > v.sigmaProvisional
ordinal(mu, sigma)     = mu - 3 * sigma
shownChange(before, after) = after.display - before.display   // computed from stored integers
```

## Presentation rules

| Case | Text shown | Accessible text |
|---|---|---|
| Established | `1634` | "Rating 1634" |
| Provisional | `1500?` | "Rating 1500, provisional" |
| Change | `+14` / `−9` / `±0` | "Rating up 14" / "down 9" / "unchanged" |
| Frozen (007) | `1634` with a lock symbol | "Rating 1634, frozen" |
| Unrated (guest, casual) | `—` | "Unrated" |

Gains and losses are shown with sign and word, never with colour alone (principle VIII).

## Leaderboard eligibility

`provisional = false AND games >= minGamesLeaderboard AND last_played_at > now() − activityDays`. Order: `ordinal DESC, display DESC, user_id` (default, FR-031 option B) or `display DESC, ordinal DESC, user_id` (option A).

## Changing the mapping

Any change to `scale`, `base`, the model or its parameters creates a new `AlgoVersion` and requires a recompute (FR-023). Changing only `sigmaProvisional`, `minGamesLeaderboard` or `activityDays` creates a new version without a recompute (they do not affect `mu`/`sigma`), and the calibration evidence is committed with it.

## Tests that bind this contract

- `shown(mu0) === 1500`; monotonic in `mu`; rounding at .5 is `Math.round`.
- A fresh rating is provisional under every calibrated version.
- Table of `(mu, sigma)` → expected text for each presentation case.
