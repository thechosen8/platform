# Lanternreach balance report: draft3-acceptance-seed2027-bots-before-retune

- Rules: draft 3 of games/conquest/RULES.md, the base game (DEFAULT_PARAMS)
- Seed: 2027
- Matches: mixed 10000, eight balanced 5000, turtle 10000, handicap 5000, one strong among seven standard 10000, one weak among seven standard 10000
- Command: `node tools/sim/run.ts --matches 10000 --seed 2027 --strong-matches 10000 --report draft3-acceptance-seed2027-bots-before-retune`
- Rule parameters: `{"baseIncome":4,"incomeDivisor":3,"reachIncomeBonus":1,"heartringIncomeBonus":1,"catchUpIncome":0,"braceCost":1,"shardGlow":1,"heartringGlowBonus":1,"reachGlowBonus":3,"finalBellMultiplier":1,"bellTollFrom":1,"bellTollAmount":1,"unlit":"glow","havenStartSparks":5,"neutralReachSparks":1,"neutralHeartringSparks":3}`
- Seat-filling personalities (bot-only numbers depend on them): `{"expander":{"name":"expander","neutralMargin":0,"playerMargin":1,"attackPlayers":true,"guard":0.6,"defenseShare":0.2,"maxBraces":0,"braceRatio":2,"wGlow":1,"wIncome":1,"wReach":1.2,"wHeart":1,"wAggression":1.1,"wLit":0.5},"balanced":{"name":"balanced","neutralMargin":1,"playerMargin":2,"attackPlayers":true,"guard":1,"defenseShare":0.4,"maxBraces":1,"braceRatio":1.2,"wGlow":1,"wIncome":0.8,"wReach":1,"wHeart":1.2,"wAggression":1,"wLit":1},"cautious":{"name":"cautious","neutralMargin":1,"playerMargin":3,"attackPlayers":true,"guard":1.3,"defenseShare":0.7,"maxBraces":2,"braceRatio":1,"wGlow":1,"wIncome":0.6,"wReach":1.3,"wHeart":0.8,"wAggression":0.8,"wLit":1}}`

## FR-027 targets

| FR-027 target | Measured | Matches | Result |
|---|---|---|---|
| Win rate of every seat within 12.5% ± 1.5 points (all-standard) | 12.11% to 13.18% | 10000 | pass |
| The defensive (brace-only) bot wins under 5% | 0.01% | 10000 | pass |
| One strong bot among seven standard: wins at least 25% | 35.70% | 10000 | pass |
| One strong bot among seven standard: average place 3.5 or better | 2.84 | 10000 | pass |
| One weak bot among seven standard: average place 6.5 or worse | 7.73 | 10000 | pass |
| Rank correlation, Bell 2 standing to final: at least 0.2 | 0.355 | 10000 | pass |
| Rank correlation, Bell 4 standing to final: 0.4 to 0.75 | 0.673 | 10000 | pass |
| The leader changes in the last Tide in at most 25% of matches | 19.43% | 10000 | pass |
| At least 20% of the bottom half at Bell 4 finish in the top half | 22.72% | 10000 | pass |
| Average final Glow of 1st place at most 3.0 times that of 8th | 2.46 | 10000 | pass |
| At least 3 shards change owner per Tide | 4.24 | 10000 | pass |
| At most 5% of owned shards at 0 sparks when any Bell scores | 1.05% (highest Bell) | 10000 | pass |
| At most 30% of owned shards at the cap when any Bell scores | 24.26% (highest Bell) | 10000 | pass |

All 13 targets pass, each on at least 10000 matches.

## Measures

```text
Lanternreach sim, seed 2027, params: unlit=glow income=4+floor(shards/3)+1/Reach+1/Heartring tailwind=0 toll>=1 final=x1 tidesPerBell=2
[mixed bots] 10000 matches
  Win rate per seat      S0  13.2% S1  12.4% S2  12.5% S3  12.1% S4  12.7% S5  12.5% S6  12.5% S7  12.1%
  Win rate per bot       balanced  14.0%  cautious   6.1%  expander  17.4% (per seat played)
  Avg place per bot      balanced 4.19  cautious 5.27  expander 4.02
  Avg final Glow by place 1:82.3 2:72.5 3:66.4 4:60.4 5:54.0 6:47.2 7:40.3 8:33.5   1st:8th 2.46
  Shared places: any place shared in 7.1% of matches, 1st place shared in 0.01%
  Adrift: matches   0.3%, re-entered  80.0% of 25 guilds
  Rule 8 per match 4.44; saved <=2-spark shard from 2+ attackers 1.199 per match
  Lead change in Tide 16  19.4%; leader changes across Bells 1.94 per match
  Shards changing owner 4.24 per Tide
  Owned shards at 0 / at 8 when the Bell scores: Bell 4 0.89% / 9.99%   Bell 8 0.98% / 24.26%   (max over Bells: at 0 1.05%, at 8 24.26%)
  Owned shards at 8 when Bells 1-8 score, %: 0.0 0.5 4.8 10.0 14.2 18.5 21.8 24.3
  Owned shards at 0 right after the toll of Bells 1-8, %: 33.4 41.8 39.8 37.3 35.9 34.2 32.0 30.4   (per guild: 1.24 2.03 2.09 2.03 2.00 1.93 1.84 1.76)
  Owned shards taken by another guild, by sparks when the Tide was planned: in the Tide after a Bell, 9.3% of those at 0 and 2.1% of lit ones; in other Tides, 15.0% of those at 0 and 4.1% of lit ones
  Avg sparks per owned shard at Bells 1-8: 1.84 2.00 2.31 2.64 2.95 3.23 3.44 3.62
  Guild-Tides with no useful move (no drift and income left unspent): 1.03%
  Guild-Tides using all 4 Drift/Brace orders, by quarter of the match: 0.0% 0.0% 0.1% 0.3%   (orders used on average: 1.11 0.95 1.09 1.14)
  The same in the last quarter, per bot: balanced 0.1%  cautious 0.8%  expander 0.0%
  Spark flow per match: income 788, kindled 737, lost in combat 368, Scatter 7, toll 333, on map at end 122
  Income unspent (cap) per guild per Tide, Tides 13-16: 0.08
  Comeback: bottom half at Bell 4 -> top half 22.72%; bottom three at Bell 4 -> top four 15.23%; last at Bell 4 -> top four 5.38%
  Spearman vs final: Bell 2 0.35  Bell 4 0.67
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
[turtle among 7 mixed] 10000 matches: win   0.0% (fair share 12.5%), avg place 7.71, avg Glow 26.5
[handicap: balanced bot passing Tides 1-2, among 7 mixed] 5000 matches: avg place 6.21, win   1.8%, avg Glow 42.7
[one strong bot among 7 standard] 10000 matches: win  35.7%, avg place 2.84
  The strong bot when in the bottom three at Bell 4 (1022 times) it reached the top four 27.6%; when last (222 times) 15.8%
  The strong bot used all 4 Drift/Brace orders in 2.0% of its Tides in the last quarter
[one weak bot among 7 standard] 10000 matches: win   0.0%, avg place 7.73
  The weak bot when in the bottom three at Bell 4 (9895 times) it reached the top four 0.7%; when last (9555 times) 0.5%
  The weak bot used all 4 Drift/Brace orders in 0.0% of its Tides in the last quarter
```
