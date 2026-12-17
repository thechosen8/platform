# Tide Readability Usability Check Protocol (T040 / SC-007)

**Status:** Protocol and busy-Tide fixtures ready (`tools/sim/conquest/busy-tides.ts`, seed `2027`). Human sessions with at least 6 participants have not been run yet (`T040` remains open).

## Goal (Spec SC-007)

Show recorded busy Tides (including at least one Bell Tide with a Toll and shards left Dim) to at least **6 players** and verify that at least **80%** of answers correctly identify:
1. Who owns each of three marked shards after the Tide, and why (battle strength, Footing, Brace, or tie).
2. Which of the player's shards paid the Toll and which went Dim (0 sparks, scoring nothing at the next Bell).
3. Where sparks were lost to Scatter (if applicable).

## Fixtures

Generate the deterministic busy-Tide set with `extractBusyTides(2027, 30, 5)` from `tools/sim/conquest/busy-tides.ts`:
- 4 highest-battle-count Tides across mixed-personality bot matches.
- 1 busy Bell + Toll Tide with multiple shards left Dim.

## Recording Table (to be filled during sessions)

| Participant | Device (desktop / phone) | Shard ownership & reason (correct / 3) | Toll & Dim identification (correct / 2) | Notes / friction observed |
|---|---|---|---|---|
| P1 | | | | |
| P2 | | | | |
| P3 | | | | |
| P4 | | | | |
| P5 | | | | |
| P6 | | | | |

## Fixes Applied After Sessions

*(Record any UI/copy adjustments made after reviewing the 6+ sessions.)*
