# Lanternreach balance report: draft3-acceptance-seed2027

- Rules: draft 3 of games/conquest/RULES.md, the base game (DEFAULT_PARAMS)
- Seed: 2027
- Matches: mixed 10000, eight balanced 5000, turtle 10000, handicap 5000, one strong among seven standard 10000, one weak among seven standard 10000, forced Adrift with 2 hunters 2000, forced Adrift with 4 hunters 2000, mixed-skill field 10000
- Command: `node tools/sim/run.ts --matches 10000 --seed 2027 --strong-matches 10000 --hunt-matches 2000 --skill-matches 10000 --report draft3-acceptance-seed2027`
- Rule parameters: `{"baseIncome":4,"incomeDivisor":3,"reachIncomeBonus":1,"heartringIncomeBonus":1,"catchUpIncome":0,"braceCost":1,"shardGlow":1,"heartringGlowBonus":1,"reachGlowBonus":3,"finalBellMultiplier":1,"bellTollFrom":1,"bellTollAmount":1,"unlit":"glow","havenStartSparks":5,"neutralReachSparks":1,"neutralHeartringSparks":3}`
- Seat-filling personalities (bot-only numbers depend on them): `{"expander":{"name":"expander","neutralMargin":0,"playerMargin":1,"attackPlayers":true,"guard":0.6,"defenseShare":0.2,"maxBraces":0,"braceRatio":2,"wGlow":1,"wIncome":1,"wReach":1.2,"wHeart":1,"wAggression":1.1,"wLit":0.5},"balanced":{"name":"balanced","neutralMargin":1,"playerMargin":2,"attackPlayers":true,"guard":1,"defenseShare":0.4,"maxBraces":1,"braceRatio":1.2,"wGlow":1,"wIncome":0.8,"wReach":1,"wHeart":1.2,"wAggression":1,"wLit":1},"cautious":{"name":"cautious","neutralMargin":1,"playerMargin":3,"attackPlayers":true,"guard":1,"defenseShare":0.7,"maxBraces":2,"braceRatio":1.1,"wGlow":1,"wIncome":0.6,"wReach":1.3,"wHeart":0.8,"wAggression":0.8,"wLit":1}}`

## FR-027 targets

| FR-027 target | Measured | Matches | Result |
|---|---|---|---|
| Win rate of every seat within 12.5% ± 1.5 points (all-standard) | 12.21% to 13.09% | 10000 | pass |
| The defensive (brace-only) bot wins under 5% | 0.00% | 10000 | pass |
| One strong bot among seven standard: wins at least 25% | 33.46% | 10000 | pass |
| One strong bot among seven standard: average place 3.5 or better | 3.00 | 10000 | pass |
| One weak bot among seven standard: average place 6.5 or worse | 7.92 | 10000 | pass |
| Rank correlation, Bell 2 standing to final: at least 0.2 | 0.114 | 10000 | FAIL |
| Rank correlation, Bell 4 standing to final: 0.4 to 0.75 | 0.562 | 10000 | pass |
| The leader changes in the last Tide in at most 25% of matches | 21.32% | 10000 | pass |
| At least 20% of the bottom half at Bell 4 finish in the top half | 28.64% | 10000 | pass |
| Average final Glow of 1st place at most 3.0 times that of 8th | 2.03 | 10000 | pass |
| At least 3 shards change owner per Tide | 4.97 | 10000 | pass |
| At most 5% of owned shards at 0 sparks when any Bell scores | 0.71% (highest Bell) | 10000 | pass |
| At most 30% of owned shards at the cap when any Bell scores | 15.65% (highest Bell) | 10000 | pass |

1 of 13 targets FAIL.

## Measures

```text
Lanternreach sim, seed 2027, params: unlit=glow income=4+floor(shards/3)+1/Reach+1/Heartring tailwind=0 toll>=1 final=x1 tidesPerBell=2
[mixed bots] 10000 matches
  Win rate per seat      S0  12.3% S1  12.5% S2  12.6% S3  13.1% S4  12.5% S5  12.5% S6  12.2% S7  12.4%
  Win rate per bot       balanced  11.4%  cautious  12.7%  expander  13.4% (per seat played)
  Avg place per bot      balanced 4.57  cautious 4.39  expander 4.53
  Avg final Glow by place 1:82.5 2:75.2 3:70.7 4:66.4 5:61.5 6:55.7 7:48.9 8:40.6   1st:8th 2.03
  Shared places: any place shared in 0.4% of matches, 1st place shared in 0.00%
  Adrift: matches   0.7%, re-entered  72.2% of 72 guilds
  Rule 8 per match 5.58; saved <=2-spark shard from 2+ attackers 1.603 per match
  Lead change in Tide 16  21.3%; leader changes across Bells 2.26 per match
  Shards changing owner 4.97 per Tide
  Owned shards at 0 / at 8 when the Bell scores: Bell 4 0.67% / 4.24%   Bell 8 0.69% / 15.65%   (max over Bells: at 0 0.71%, at 8 15.65%)
  Owned shards at 8 when Bells 1-8 score, %: 0.0 0.0 1.0 4.2 6.9 9.8 12.7 15.7
  Owned shards at 0 right after the toll of Bells 1-8, %: 37.7 44.6 45.9 40.8 38.5 36.2 33.9 32.0   (per guild: 1.44 2.25 2.55 2.35 2.27 2.15 2.02 1.91)
  Owned shards taken by another guild, by sparks when the Tide was planned: in the Tide after a Bell, 11.2% of those at 0 and 3.0% of lit ones; in other Tides, 19.4% of those at 0 and 5.4% of lit ones
  Avg sparks per owned shard at Bells 1-8: 1.73 1.84 2.00 2.24 2.49 2.73 2.96 3.18
  Guild-Tides with no useful move (no drift and income left unspent): 0.10%
  Guild-Tides using all 4 Drift/Brace orders, by quarter of the match: 0.0% 0.0% 0.1% 0.1%   (orders used on average: 1.13 0.90 0.99 0.99)
  The same in the last quarter, per bot: balanced 0.1%  cautious 0.1%  expander 0.0%
  Spark flow per match: income 822, kindled 797, lost in combat 437, Scatter 2, toll 350, on map at end 105
  Income unspent (cap) per guild per Tide, Tides 13-16: 0.01
  Comeback: bottom half at Bell 4 -> top half 28.64%; bottom three at Bell 4 -> top four 22.11%; last at Bell 4 -> top four 11.60%
  Spearman vs final: Bell 2 0.11  Bell 4 0.56
[eight balanced bots] 5000 matches
  Win rate per seat      S0  13.4% S1  13.4% S2  12.6% S3  12.8% S4  11.9% S5  11.3% S6  12.1% S7  12.4%
  Win rate per bot       balanced  12.5% (per seat played)
  Avg place per bot      balanced 4.50
  Avg final Glow by place 1:79.6 2:71.2 3:64.8 4:58.0 5:51.1 6:44.7 7:39.3 8:33.7   1st:8th 2.36
  Shared places: any place shared in 1.2% of matches, 1st place shared in 0.22%
  Adrift: matches   0.0%, re-entered 100.0% of 1 guilds
  Rule 8 per match 3.78; saved <=2-spark shard from 2+ attackers 1.053 per match
  Lead change in Tide 16  15.2%; leader changes across Bells 2.14 per match
  Shards changing owner 3.67 per Tide
  Owned shards at 0 / at 8 when the Bell scores: Bell 4 0.43% / 4.90%   Bell 8 0.52% / 25.75%   (max over Bells: at 0 0.52%, at 8 25.75%)
  Owned shards at 8 when Bells 1-8 score, %: 0.0 0.0 0.5 4.9 10.6 16.0 21.0 25.7
  Owned shards at 0 right after the toll of Bells 1-8, %: 30.1 28.8 31.0 28.3 26.5 24.2 22.5 21.9   (per guild: 1.06 1.31 1.58 1.52 1.46 1.36 1.30 1.28)
  Owned shards taken by another guild, by sparks when the Tide was planned: in the Tide after a Bell, 8.3% of those at 0 and 1.9% of lit ones; in other Tides, 29.8% of those at 0 and 3.0% of lit ones
  Avg sparks per owned shard at Bells 1-8: 1.97 2.15 2.30 2.62 3.00 3.38 3.70 3.97
  Guild-Tides with no useful move (no drift and income left unspent): 0.22%
  Guild-Tides using all 4 Drift/Brace orders, by quarter of the match: 0.0% 0.0% 0.1% 0.1%   (orders used on average: 1.10 0.85 0.94 0.93)
  The same in the last quarter, per bot: balanced 0.1%
  Spark flow per match: income 760, kindled 710, lost in combat 333, Scatter 1, toll 329, on map at end 139
  Income unspent (cap) per guild per Tide, Tides 13-16: 0.03
  Comeback: bottom half at Bell 4 -> top half 21.97%; bottom three at Bell 4 -> top four 14.90%; last at Bell 4 -> top four 6.57%
  Spearman vs final: Bell 2 0.14  Bell 4 0.70
[turtle among 7 mixed] 10000 matches: win   0.0% (fair share 12.5%), avg place 7.94, avg Glow 26.7
[handicap: balanced bot passing Tides 1-2, among 7 mixed] 5000 matches: avg place 6.49, win   1.3%, avg Glow 46.3
[one strong bot among 7 standard] 10000 matches: win  33.5%, avg place 3.00
  The strong bot when in the bottom three at Bell 4 (1264 times) it reached the top four 34.0%; when last (346 times) 21.1%
  The strong bot used all 4 Drift/Brace orders in 1.7% of its Tides in the last quarter
[one weak bot among 7 standard] 10000 matches: win   0.0%, avg place 7.92
  The weak bot when in the bottom three at Bell 4 (9985 times) it reached the top four 0.1%; when last (9854 times) 0.0%
  The weak bot used all 4 Drift/Brace orders in 0.0% of its Tides in the last quarter
[forced Adrift: one standard guild hunted by the 2 nearest guilds, 5 other standard bots] 2000 matches
  The hunted guild went Adrift in 17.9% of matches (first at Tide 9.78 on average), re-entered in 93.0% of those and ended the match Adrift in 12.6%
  The hunted guild: avg place 6.92, avg Glow 22.4, win   0.0%
  All guilds: 612 went Adrift in 784 spells; 698 Rekindle orders over 698 guild-Tides Adrift, 675 of them took a shard (96.7%); 109 guilds ended the match Adrift
[forced Adrift: one standard guild hunted by the 4 nearest guilds, 3 other standard bots] 2000 matches
  The hunted guild went Adrift in 38.0% of matches (first at Tide 10.04 on average), re-entered in 95.5% of those and ended the match Adrift in 14.1%
  The hunted guild: avg place 7.19, avg Glow 15.8, win   0.0%
  All guilds: 1961 went Adrift in 2595 spells; 2392 Rekindle orders over 2392 guild-Tides Adrift, 2341 of them took a shard (97.9%); 254 guilds ended the match Adrift
```

## Mixed-skill field (2 strong, 4 standard, 2 weak)

```text
Seats: strong, standard, weak, standard, twice around the table, moved one seat every match; the standard seats take expander, balanced and cautious in turn. 10000 matches, seed 2027. Not an FR-027 configuration.
Rank correlation with the final standing: Bell 2 0.797, Bell 4 0.886
Leader changes in the last Tide: 11.34% of matches
Bottom half at Bell 4 that finishes in the top half: 12.38%
Average place: standard 4.13, strong 2.28, weak 7.45
[mixed-skill field] 10000 matches
  Win rate per seat      S0  12.4% S1  12.8% S2  12.6% S3  12.5% S4  13.1% S5  12.2% S6  12.0% S7  12.3%
  Win rate per bot       balanced   1.2%  cautious   1.3%  expander  11.8%  strong  40.5%  weak   0.0% (per seat played)
  Avg place per bot      balanced 4.60  cautious 4.60  expander 3.20  strong 2.28  weak 7.45
  Avg final Glow by place 1:95.8 2:80.9 3:74.0 4:66.7 5:57.2 6:44.4 7:26.1 8:19.1   1st:8th 5.02
  Shared places: any place shared in 0.2% of matches, 1st place shared in 0.01%
  Adrift: matches   1.8%, re-entered  66.3% of 181 guilds
  Rule 8 per match 7.56; saved <=2-spark shard from 2+ attackers 0.834 per match
  Lead change in Tide 16  11.3%; leader changes across Bells 1.70 per match
  Shards changing owner 4.34 per Tide
  Owned shards at 0 / at 8 when the Bell scores: Bell 4 1.59% / 7.06%   Bell 8 1.95% / 13.98%   (max over Bells: at 0 1.95%, at 8 13.98%)
  Owned shards at 8 when Bells 1-8 score, %: 1.8 2.4 4.4 7.1 9.8 11.7 13.1 14.0
  Owned shards at 0 right after the toll of Bells 1-8, %: 42.0 45.6 43.4 39.7 38.2 36.7 36.0 37.7   (per guild: 1.47 2.09 2.24 2.18 2.18 2.14 2.12 2.24)
  Owned shards taken by another guild, by sparks when the Tide was planned: in the Tide after a Bell, 8.6% of those at 0 and 2.5% of lit ones; in other Tides, 14.1% of those at 0 and 4.1% of lit ones
  Avg sparks per owned shard at Bells 1-8: 1.91 2.05 2.29 2.56 2.77 2.93 3.04 3.09
  Guild-Tides with no useful move (no drift and income left unspent): 1.97%
  Guild-Tides using all 4 Drift/Brace orders, by quarter of the match: 0.0% 0.1% 0.5% 1.1%   (orders used on average: 1.09 0.95 1.08 1.15)
  The same in the last quarter, per bot: balanced 0.2%  cautious 0.2%  expander 0.1%  strong 4.0%  weak 0.0%
  Spark flow per match: income 799, kindled 754, lost in combat 401, Scatter 17, toll 331, on map at end 100
  Income unspent (cap) per guild per Tide, Tides 13-16: 0.12
  Comeback: bottom half at Bell 4 -> top half 12.38%; bottom three at Bell 4 -> top four 4.02%; last at Bell 4 -> top four 0.01%
  Spearman vs final: Bell 2 0.80  Bell 4 0.89
```
