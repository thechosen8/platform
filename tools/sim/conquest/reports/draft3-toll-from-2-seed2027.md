# Lanternreach balance report: draft3-toll-from-2-seed2027

- Rules: draft 3 of games/conquest/RULES.md, with these parameters changed from DEFAULT_PARAMS: bellTollFrom=2
- Seed: 2027
- Matches: mixed 10000, eight balanced 5000, turtle 10000, handicap 5000, one strong among seven standard 2000, one weak among seven standard 2000
- Command: `node tools/sim/run.ts --matches 10000 --seed 2027 --strong-matches 2000 --toll-from 2 --report draft3-toll-from-2-seed2027`
- Rule parameters: `{"baseIncome":4,"incomeDivisor":3,"reachIncomeBonus":1,"heartringIncomeBonus":1,"catchUpIncome":0,"braceCost":1,"shardGlow":1,"heartringGlowBonus":1,"reachGlowBonus":3,"finalBellMultiplier":1,"bellTollFrom":2,"bellTollAmount":1,"unlit":"glow","havenStartSparks":5,"neutralReachSparks":1,"neutralHeartringSparks":3}`
- Seat-filling personalities (bot-only numbers depend on them): `{"expander":{"name":"expander","neutralMargin":0,"playerMargin":1,"attackPlayers":true,"guard":0.6,"defenseShare":0.2,"maxBraces":0,"braceRatio":2,"wGlow":1,"wIncome":1,"wReach":1.2,"wHeart":1,"wAggression":1.1,"wLit":0.5},"balanced":{"name":"balanced","neutralMargin":1,"playerMargin":2,"attackPlayers":true,"guard":1,"defenseShare":0.4,"maxBraces":1,"braceRatio":1.2,"wGlow":1,"wIncome":0.8,"wReach":1,"wHeart":1.2,"wAggression":1,"wLit":1},"cautious":{"name":"cautious","neutralMargin":1,"playerMargin":3,"attackPlayers":true,"guard":1,"defenseShare":0.7,"maxBraces":2,"braceRatio":1.1,"wGlow":1,"wIncome":0.6,"wReach":1.3,"wHeart":0.8,"wAggression":0.8,"wLit":1}}`

## FR-027 targets

| FR-027 target | Measured | Matches | Result |
|---|---|---|---|
| Win rate of every seat within 12.5% ± 1.5 points (all-standard) | 12.04% to 12.89% | 10000 | pass |
| The defensive (brace-only) bot wins under 5% | 0.00% | 10000 | pass |
| One strong bot among seven standard: wins at least 25% | 37.48% | 2000 | pass (only 2000 matches, FR-027 asks for 10000) |
| One strong bot among seven standard: average place 3.5 or better | 2.83 | 2000 | pass (only 2000 matches, FR-027 asks for 10000) |
| One weak bot among seven standard: average place 6.5 or worse | 7.97 | 2000 | pass (only 2000 matches, FR-027 asks for 10000) |
| Rank correlation, Bell 2 standing to final: at least 0.2 | 0.173 | 10000 | FAIL |
| Rank correlation, Bell 4 standing to final: 0.4 to 0.75 | 0.567 | 10000 | pass |
| The leader changes in the last Tide in at most 25% of matches | 17.96% | 10000 | pass |
| At least 20% of the bottom half at Bell 4 finish in the top half | 29.17% | 10000 | pass |
| Average final Glow of 1st place at most 3.0 times that of 8th | 2.12 | 10000 | pass |
| At least 3 shards change owner per Tide | 4.99 | 10000 | pass |
| At most 5% of owned shards at 0 sparks when any Bell scores | 0.87% (highest Bell) | 10000 | pass |
| At most 30% of owned shards at the cap when any Bell scores | 31.94% (highest Bell) | 10000 | FAIL |

2 of 13 targets FAIL.

## Measures

```text
Lanternreach sim, seed 2027, params: unlit=glow income=4+floor(shards/3)+1/Reach+1/Heartring tailwind=0 toll>=2 final=x1 tidesPerBell=2
[mixed bots] 10000 matches
  Win rate per seat      S0  12.4% S1  12.7% S2  12.0% S3  12.4% S4  12.5% S5  12.6% S6  12.9% S7  12.5%
  Win rate per bot       balanced  12.4%  cautious   9.5%  expander  15.6% (per seat played)
  Avg place per bot      balanced 4.51  cautious 4.72  expander 4.26
  Avg final Glow by place 1:86.8 2:78.0 3:72.9 4:68.0 5:62.7 6:56.6 7:49.7 8:40.9   1st:8th 2.12
  Shared places: any place shared in 1.6% of matches, 1st place shared in 0.11%
  Adrift: matches   1.0%, re-entered  76.2% of 101 guilds
  Rule 8 per match 6.88; saved <=2-spark shard from 2+ attackers 1.849 per match
  Lead change in Tide 16  18.0%; leader changes across Bells 2.07 per match
  Shards changing owner 4.99 per Tide
  Owned shards at 0 / at 8 when the Bell scores: Bell 4 0.85% / 11.13%   Bell 8 0.64% / 31.94%   (max over Bells: at 0 0.87%, at 8 31.94%)
  Owned shards at 8 when Bells 1-8 score, %: 0.0 0.4 5.7 11.1 16.4 21.8 26.9 31.9
  Owned shards at 0 right after the toll of Bells 1-8, %: 0.0 0.0 0.7 0.9 0.9 0.8 0.8 0.6   (per guild: 0.00 0.00 0.04 0.05 0.05 0.05 0.05 0.04)
  Owned shards taken by another guild, by sparks when the Tide was planned: in the Tide after a Bell, 43.5% of those at 0 and 6.3% of lit ones; in other Tides, 37.9% of those at 0 and 5.4% of lit ones
  Avg sparks per owned shard at Bells 1-8: 1.73 1.87 2.18 2.63 3.04 3.44 3.80 4.11
  Guild-Tides with no useful move (no drift and income left unspent): 0.58%
  Guild-Tides using all 4 Drift/Brace orders, by quarter of the match: 0.0% 0.1% 0.2% 0.2%   (orders used on average: 1.22 1.13 1.15 1.08)
  The same in the last quarter, per bot: balanced 0.2%  cautious 0.2%  expander 0.4%
  Spark flow per match: income 847, kindled 818, lost in combat 546, Scatter 17, toll 183, on map at end 168
  Income unspent (cap) per guild per Tide, Tides 13-16: 0.07
  Comeback: bottom half at Bell 4 -> top half 29.17%; bottom three at Bell 4 -> top four 22.14%; last at Bell 4 -> top four 10.70%
  Spearman vs final: Bell 2 0.17  Bell 4 0.57
[eight balanced bots] 5000 matches
  Win rate per seat      S0  12.0% S1  13.2% S2  11.7% S3  12.8% S4  12.8% S5  12.6% S6  12.1% S7  12.7%
  Win rate per bot       balanced  12.5% (per seat played)
  Avg place per bot      balanced 4.50
  Avg final Glow by place 1:86.0 2:76.8 3:71.2 4:65.7 5:59.6 6:53.0 7:45.5 8:37.1   1st:8th 2.32
  Shared places: any place shared in 2.6% of matches, 1st place shared in 0.20%
  Adrift: matches   0.1%, re-entered  28.6% of 7 guilds
  Rule 8 per match 7.14; saved <=2-spark shard from 2+ attackers 2.476 per match
  Lead change in Tide 16  16.2%; leader changes across Bells 2.11 per match
  Shards changing owner 4.06 per Tide
  Owned shards at 0 / at 8 when the Bell scores: Bell 4 0.88% / 12.84%   Bell 8 0.46% / 42.46%   (max over Bells: at 0 1.18%, at 8 42.46%)
  Owned shards at 8 when Bells 1-8 score, %: 0.0 0.3 5.8 12.8 20.9 28.2 35.2 42.5
  Owned shards at 0 right after the toll of Bells 1-8, %: 0.0 0.0 1.2 0.9 0.8 0.7 0.6 0.5   (per guild: 0.00 0.00 0.07 0.05 0.05 0.04 0.04 0.03)
  Owned shards taken by another guild, by sparks when the Tide was planned: in the Tide after a Bell, 31.8% of those at 0 and 4.2% of lit ones; in other Tides, 25.9% of those at 0 and 3.4% of lit ones
  Avg sparks per owned shard at Bells 1-8: 1.97 1.99 2.25 2.81 3.35 3.85 4.30 4.73
  Guild-Tides with no useful move (no drift and income left unspent): 0.73%
  Guild-Tides using all 4 Drift/Brace orders, by quarter of the match: 0.0% 0.1% 0.1% 0.1%   (orders used on average: 1.20 1.11 1.15 1.09)
  The same in the last quarter, per bot: balanced 0.1%
  Spark flow per match: income 824, kindled 774, lost in combat 466, Scatter 18, toll 191, on map at end 195
  Income unspent (cap) per guild per Tide, Tides 13-16: 0.08
  Comeback: bottom half at Bell 4 -> top half 26.59%; bottom three at Bell 4 -> top four 19.23%; last at Bell 4 -> top four 8.23%
  Spearman vs final: Bell 2 0.22  Bell 4 0.62
[turtle among 7 mixed] 10000 matches: win   0.0% (fair share 12.5%), avg place 7.92, avg Glow 27.0
[handicap: balanced bot passing Tides 1-2, among 7 mixed] 5000 matches: avg place 6.63, win   1.0%, avg Glow 46.2
[one strong bot among 7 standard] 2000 matches: win  37.5%, avg place 2.83
  The strong bot when in the bottom three at Bell 4 (277 times) it reached the top four 31.4%; when last (70 times) 30.0%
  The strong bot used all 4 Drift/Brace orders in 4.6% of its Tides in the last quarter
[one weak bot among 7 standard] 2000 matches: win   0.0%, avg place 7.97
  The weak bot when in the bottom three at Bell 4 (2000 times) it reached the top four 0.1%; when last (1980 times) 0.1%
  The weak bot used all 4 Drift/Brace orders in 0.0% of its Tides in the last quarter
```
