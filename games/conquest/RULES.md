# Lanternreach: rules (draft 3)

Working title; name availability is unchecked. This file is the source of truth for the rules code, the bots and the demo. Every number is a starting value to be tuned by simulation.

Eight lantern guilds compete over a broken sky of floating shards. Guilds kindle sparks of light, drift them across the gaps and hold shards. At each of eight Bells every guild scores for the light it holds.

## Terms

| Term | Meaning |
|---|---|
| Shard | One space on the map |
| Reach | A home region of 5 shards; there are 8, one per seat |
| Heartring | The central ring of 8 shards |
| Haven | A guild's starting shard, the outermost shard of its Reach |
| Spark | One unit of strength |
| Tide | One round |
| Bell | A scoring moment, after every second Tide |
| Glow | Score |
| Kindle, Drift, Brace | The three orders: place, move, fortify |
| Footing | The defender's +1 |
| Dim | An owned shard with 0 sparks. It scores no Glow |
| Lit | A shard with 1 or more sparks |
| Toll | The spark every lit owned shard gives up after a Bell |
| Scatter | Sparks lost above the cap of 8 |
| Adrift | A guild that owns no shard |

## The eights

8 seats (bots fill empty ones), 8 Reaches, 8 Bells, at most 8 sparks on a shard, 8 shards in the Heartring. A match is 16 Tides.

## Map

48 shards: 8 Reaches of 5 plus the Heartring of 8. The map has 8-fold rotational symmetry: one Reach layout is built from the match seed and rotated to all eight seats, so no seat has an advantage. Shards are islands joined by links; they do not need to touch.

Baseline layout for Reach `k` (0-7), centred on angle `k × 45°`, radius as a share of the map radius:

| Shard | Radius | Angle offset |
|---|---|---|
| Haven | 0.92 | 0° |
| Left wing | 0.76 | −12° |
| Right wing | 0.76 | +12° |
| Hearth | 0.58 | 0° |
| Gate | 0.42 | 0° |
| Heartring shard `k` | 0.24 | 0° |

Links: Haven–Left wing, Haven–Right wing, Left wing–Hearth, Right wing–Hearth, Hearth–Gate, Gate–Heartring `k`, Heartring `k`–Heartring `k+1`, Right wing `k`–Left wing `k+1`, Hearth `k`–Hearth `k+1`. The seed adds small position jitter (identical in every Reach) and may add one extra link inside the Reach (Left wing–Right wing or Haven–Hearth).

Start: each guild owns its Haven with 5 sparks. Other Reach shards are neutral with 1 spark, Heartring shards neutral with 3. Neutral sparks never grow.

## A Tide

1. **Plan** (75 s; 90 s on Tide 1). Everyone gives orders in secret. The Tide ends early when every human has locked in.
2. **Resolve.** All orders resolve at once (below).
3. **Bell**, after even Tides only.

### Income

Income for the Tide = 4 + floor(shards owned ÷ 3) + 1 per complete Reach owned + 1 per Heartring shard owned. Dim shards count toward income.

Income not spent this Tide is lost.

### Orders

- **Kindle:** put 1 spark of income on a shard you own. Any number, while the shard stays at 8 or fewer.
- **Drift:** move 1 or more sparks from a shard you own to a linked shard. One Drift per origin–destination pair. A shard may be emptied (it becomes Dim). Sparks kindled this Tide may drift.
- **Brace:** fortify a shard you own for this Tide. Costs 1 spark of income. A braced shard's sparks cannot drift out.

At most 4 Drift and Brace orders combined per Tide.

## Resolution

A pure function of the state and the orders. No randomness.

1. Kindles are placed.
2. Braces are marked.
3. All Drifts leave their origins at the same time.
4. **Border clash.** When guild A drifts X→Y while guild B drifts Y→X, the smaller force is subtracted from the larger and the survivors travel on. Equal forces destroy each other.
5. **Arrival.** On each shard, each guild's arriving sparks merge into one force. The owner's arriving sparks join its garrison. Forces of different guilds never combine.
6. **Strength.** An attacking force's strength is its sparks. The defender's strength is its sparks + 1 (Footing); if braced, + 1 + ceil(sparks ÷ 2). Neutral shards defend the same way.
7. **Outcome.** The strongest force holds or takes the shard and keeps (its strength − the second strongest strength) sparks. A defender never keeps more sparks than it had.
8. **Tie at the top.** Every arriving force is destroyed and the shard does not change owner. If the owner was one of the tied forces its garrison drops to 0 (Dim); otherwise its garrison is untouched.
9. **Scatter.** Sparks above 8 on a shard are lost.

In one sentence: the biggest force takes the shard and keeps the difference over the runner-up; defenders get +1, braced defenders get +half.

## Bells and the end

At each Bell a guild scores Glow for its lit shards: 1 per shard, +1 more per Heartring shard, +3 per complete Reach whose five shards are all lit. Dim shards score nothing. Every Bell counts the same. Scored Glow can never be lost.

**Toll:** after the Bell has scored, every lit owned shard loses 1 spark, so a shard holding 1 goes Dim. Neutral shards pay no toll. The toll is the light that became Glow; it also means a larger holding costs more to keep lit.

The match ends after Tide 16. Ranking is by total Glow; ties are broken by Glow scored at Bell 8, then shards owned, then sparks on the map. Guilds still tied share the place.

## Adrift

A guild with no shards is not out. It still receives the base income of 4 and may **Rekindle**: all of it arrives as one force on any neutral shard, or on any shard of its home Reach holding 2 sparks or fewer. If no shard qualifies, the home-Reach shards with the fewest sparks qualify. Its Glow stays banked.

## Tuning record

Numbers change only with simulation evidence (`node tools/sim/run.ts`, bot-only matches; `--sweep` runs the lever grid).

**Draft 2 (2026-12-17).** Draft 1 had two problems: owned shards clustered at 0 and at 8 sparks, and early leads compounded. Changes: Dim shards score no Glow; income from territory is floor(shards ÷ 3) instead of ÷ 2; a complete Reach gives +1 income instead of +2; the Toll; the Tailwind.

| Measure (mixed bots; draft 2 over 10,000 matches, seed 2026) | Draft 1 | Draft 2 |
|---|---|---|
| Owned shards at 0 when Bell 8 scores | 31% | 0.8% |
| Owned shards at 8 when Bell 8 scores | 49% | 26% |
| Average Glow, 1st place : 8th place | 4.1 | 2.2 |
| Bottom half at Bell 4 that finishes in the top half | 17% | 34% |
| Average place of a guild that passes Tides 1-2 | 6.9 | 5.2 |
| Shards changing owner per Tide | 4.7 | 4.5 |
| Rank correlation, Bell 4 standing to final standing | 0.78 | 0.45 |
| Win rate of a bot that only braces | 0% | 0% |
| Win rate per seat (ideal 12.5%) | 11.7-13.3% | 12.1-12.8% |

Levers tested and rejected: base income 5 (worse for a guild that falls behind), base income 3 (did not reduce shards at 8), Dim shards also not counting toward income (no gain over the simpler rule), a toll that never dims a shard (weaker), no Tailwind (a guild that passes Tides 1-2 finishes about 6th).

**Draft 3 (2026-12-17).** Draft 2 forgave too much for ranked play: a clearly stronger bot won only about twice its fair share, the standing at Bell 2 did not predict the result, and the leader changed in the last Tide in a third of matches. Changes: the Tailwind (+1 income for guilds trailing the top four) is removed, and Bell 8 no longer counts double. Both remain available as parameters.

| Measure (mixed bots, 10,000 matches, seed 2027 unless noted) | Draft 2 | Draft 3 |
|---|---|---|
| One strong bot among seven standard: win rate (fair share 12.5%; 500 matches) | 24% | 35% |
| One strong bot among seven standard: average place | 3.4 | 2.9 |
| One weak bot among seven standard: average place | 7.8 | 7.8 |
| Rank correlation, Bell 2 standing to final standing | 0.06 | 0.35 |
| Rank correlation, Bell 4 standing to final standing | 0.45 | 0.67 |
| Leader changes in Tide 16 | 34% | 19% |
| Bottom half at Bell 4 that finishes in the top half | 34% | 23% |
| Average place of a guild that passes Tides 1-2 | 5.2 | 6.2 |
| Average Glow, 1st place : 8th place | 2.2 | 2.5 |
| Owned shards at 8 when Bell 8 scores | 26% | 24% |
| Shards changing owner per Tide | 4.5 | 4.2 |
| Win rate per seat (ideal 12.5%) | 12.1-12.8% | 12.1-13.2% |
| Win rate of a bot that only braces | 0% | 0% |

The skill ladder behind the first three rows: four strong bots against four standard average place 3.9 against 5.1; four standard against four weak average 2.8 against 6.2. The strong bot looks one Tide ahead and was not tuned further, so these are a floor on what skill can do.

Levers tested and rejected: three Tides per Bell (the leader almost never changes late, and half the owned shards sit at 8 again); keeping the Tailwind with equal Bells (skill stays at 22%); keeping the double Bell 8 without the Tailwind (the leader still changes in the last Tide in 31% of matches). A larger map was not needed.

**Draft 3 acceptance and bot retune (2026-12-17).** No rule or number changed. Reports: `tools/sim/conquest/reports/`, 10,000 matches per configuration, seed 2027. The seat-filling personalities were far apart, so the cautious bot was retuned (guard 1.3 to 1, brace only when outnumbered) and the report was run before and after.

| Measure (mixed bots unless noted; FR-027 target in brackets) | Bots before | Bots evened |
|---|---|---|
| Win rate per seat played: expander / balanced / cautious | 17.4% / 14.0% / 6.1% | 13.4% / 11.4% / 12.7% |
| Win rate per seat (12.5% ± 1.5) | 12.1-13.2% | 12.2-13.1% |
| Win rate of a bot that only braces (under 5%) | 0.01% | 0% |
| One strong bot among seven standard: win rate (at least 25%) | 35.7% | 33.5% |
| One strong bot among seven standard: average place (3.5 or better) | 2.84 | 3.00 |
| One weak bot among seven standard: average place (6.5 or worse) | 7.73 | 7.92 |
| Rank correlation, Bell 2 standing to final standing (at least 0.2) | 0.35 | **0.11, fails** |
| Rank correlation, Bell 4 standing to final standing (0.4 to 0.75) | 0.67 | 0.56 |
| Leader changes in Tide 16 (at most 25%) | 19.4% | 21.3% |
| Bottom half at Bell 4 that finishes in the top half (at least 20%) | 22.7% | 28.6% |
| Average Glow, 1st place : 8th place (at most 3.0) | 2.46 | 2.03 |
| Shards changing owner per Tide (at least 3) | 4.24 | 4.97 |
| Owned shards at 0 when a Bell scores, highest Bell (at most 5%) | 1.05% | 0.71% |
| Owned shards at 8 when a Bell scores, highest Bell (at most 30%) | 24.3% | 15.7% |
| Matches with any shared place / a shared 1st place | 7.1% / 0.01% | 0.4% / 0% |

The Bell 2 correlation of 0.35 came from the uneven bots: a weak personality is behind at Bell 2 and at the end. Eight identical balanced bots give 0.14 with either set. Among equally strong bots the standing after four Tides says little about the result. In a field of mixed strength (2 strong, 4 standard and 2 weak bots, seats rotated, 10,000 matches, seed 2027) it says a lot: Bell 2 correlation 0.80, Bell 4 correlation 0.89, leader changes in Tide 16 in 11.3% of matches, 12.4% of the bottom half at Bell 4 finish in the top half; average places strong 2.28, standard 4.13, weak 7.45.

Measures for the open questions, with the evened bots:

- Casual options (Tailwind +1 and a double Bell 8): Bell 2 correlation −0.06, Bell 4 correlation 0.34, leader changes in Tide 16 in 37% of matches, the strong bot wins 29% (2,000 matches). A guild last at Bell 4 reaches the top four in 22.6% of matches. The Tailwind is drawn in 36.6% of guild-Tides and the double Bell changes the winner in 22.7% of matches.
- Falling behind: a guild last at Bell 4 reaches the top four in 11.6% of matches, one of the bottom three in 22.1% (5.4% and 15.2% with the bots before). The strong bot, when in the bottom three at Bell 4, reaches the top four in 34.0%.
- Dim shards after the toll: 38% of owned shards sit at 0 right after Bell 1's toll, 46% after Bell 3 and 32% after Bell 8, about two per guild. In the Tide after a Bell another guild takes 11.2% of them, against 3.0% of lit shards. With the toll starting at 2 sparks almost none are Dim (under 1%), but owned shards at 8 rise to 31.9% at Bell 8, above the 30% target.
- Rule 8 saves a shard holding 2 sparks or fewer from two or more attackers 1.6 times a match.
- Order limit: standard bots use all 4 Drift and Brace orders in 0.1% of guild-Tides in Tides 13-16 and the strong bot in 1.7%. The bots average one order a Tide, so this does not answer the question for people.
- Adrift: a guild goes Adrift in 0.7% of mixed-bot matches. With hunters on the two nearest seats the hunted guild goes Adrift in 17.9% of matches (four hunters: 38.0%), first around Tide 10; it re-enters in 93% of those and ends the match Adrift in 12.6%. 97% of Rekindle orders take a shard.

## Open tuning questions

- Draft 3 is tuned for ranked play. Should a casual mode turn the Tailwind and the double Bell 8 back on?
- Falling behind early now costs more: a guild last at Bell 4 reaches the top four in about 5% of matches. Is that too harsh for human players?
- The bot personalities were far apart under draft 3 (the expander won 17%, the cautious one 6%) and are now evened to 11-13% each (tuning record). With even bots the standing at Bell 2 predicts the result much less (0.11). Is that target right for a field of equal strength, or should it be measured in a field of mixed strength (0.80 there)?
- Right after a Bell's toll many owned shards sit at 0 until the next Kindle: after Bell 1 nearly every guild holds two or three Dim shards. The simulator counts shards at 0 only at the moment a Bell scores, so this is not measured. A Dim shard defends with Footing alone, which rewards a raid in the Tide after a Bell. Measure it, and decide whether that opening is wanted or whether the toll should start later (`bellTollFrom`).
- How often does rule 8 let a weak shard survive two large attackers (about 1.5 times a match), and does it feel wrong?
- Is 4 Drift/Brace orders enough late in the match?
- A guild goes Adrift in under 1% of bot-only matches. A simulator scenario with hunters around one guild exercises Rekindle and re-entry (tuning record), but the Adrift rules are untested with people.

## Not in the base game

Fog of war, pacts, variant maps, teams of two. Rule options that exist as parameters but are off: the Tailwind, a double final Bell, three Tides per Bell.
