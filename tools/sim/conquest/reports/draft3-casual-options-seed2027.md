# Lanternreach balance report: draft3-casual-options-seed2027

- Rules: draft 3 of games/conquest/RULES.md, with these parameters changed from DEFAULT_PARAMS: catchUpIncome=1, finalBellMultiplier=2
- Seed: 2027
- Matches: mixed 10000, eight balanced 5000, turtle 10000, handicap 5000, one strong among seven standard 2000, one weak among seven standard 2000
- Command: `node tools/sim/run.ts --matches 10000 --seed 2027 --strong-matches 2000 --catch-up 1 --final 2 --report draft3-casual-options-seed2027`
- Rule parameters: `{"baseIncome":4,"incomeDivisor":3,"reachIncomeBonus":1,"heartringIncomeBonus":1,"catchUpIncome":1,"braceCost":1,"shardGlow":1,"heartringGlowBonus":1,"reachGlowBonus":3,"finalBellMultiplier":2,"bellTollFrom":1,"bellTollAmount":1,"unlit":"glow","havenStartSparks":5,"neutralReachSparks":1,"neutralHeartringSparks":3}`
- Seat-filling personalities (bot-only numbers depend on them): `{"expander":{"name":"expander","neutralMargin":0,"playerMargin":1,"attackPlayers":true,"guard":0.6,"defenseShare":0.2,"maxBraces":0,"braceRatio":2,"wGlow":1,"wIncome":1,"wReach":1.2,"wHeart":1,"wAggression":1.1,"wLit":0.5},"balanced":{"name":"balanced","neutralMargin":1,"playerMargin":2,"attackPlayers":true,"guard":1,"defenseShare":0.4,"maxBraces":1,"braceRatio":1.2,"wGlow":1,"wIncome":0.8,"wReach":1,"wHeart":1.2,"wAggression":1,"wLit":1},"cautious":{"name":"cautious","neutralMargin":1,"playerMargin":3,"attackPlayers":true,"guard":1,"defenseShare":0.7,"maxBraces":2,"braceRatio":1.1,"wGlow":1,"wIncome":0.6,"wReach":1.3,"wHeart":0.8,"wAggression":0.8,"wLit":1}}`

## FR-027 targets

| FR-027 target | Measured | Matches | Result |
|---|---|---|---|
| Win rate of every seat within 12.5% ± 1.5 points (all-standard) | 12.30% to 12.80% | 10000 | pass |
| The defensive (brace-only) bot wins under 5% | 0.00% | 10000 | pass |
| One strong bot among seven standard: wins at least 25% | 29.40% | 2000 | pass (only 2000 matches, FR-027 asks for 10000) |
| One strong bot among seven standard: average place 3.5 or better | 3.22 | 2000 | pass (only 2000 matches, FR-027 asks for 10000) |
| One weak bot among seven standard: average place 6.5 or worse | 7.91 | 2000 | pass (only 2000 matches, FR-027 asks for 10000) |
| Rank correlation, Bell 2 standing to final: at least 0.2 | -0.056 | 10000 | FAIL |
| Rank correlation, Bell 4 standing to final: 0.4 to 0.75 | 0.339 | 10000 | FAIL |
| The leader changes in the last Tide in at most 25% of matches | 37.04% | 10000 | FAIL |
| At least 20% of the bottom half at Bell 4 finish in the top half | 38.87% | 10000 | pass |
| Average final Glow of 1st place at most 3.0 times that of 8th | 1.86 | 10000 | pass |
| At least 3 shards change owner per Tide | 5.27 | 10000 | pass |
| At most 5% of owned shards at 0 sparks when any Bell scores | 0.76% (highest Bell) | 10000 | pass |
| At most 30% of owned shards at the cap when any Bell scores | 17.35% (highest Bell) | 10000 | pass |

3 of 13 targets FAIL.

## Measures

```text
Lanternreach sim, seed 2027, params: unlit=glow income=4+floor(shards/3)+1/Reach+1/Heartring tailwind=1 toll>=1 final=x2 tidesPerBell=2
[mixed bots] 10000 matches
  Win rate per seat      S0  12.4% S1  12.3% S2  12.4% S3  12.5% S4  12.5% S5  12.8% S6  12.4% S7  12.5%
  Win rate per bot       balanced  13.3%  cautious  15.8%  expander   8.4% (per seat played)
  Avg place per bot      balanced 4.39  cautious 4.16  expander 4.95
  Avg final Glow by place 1:92.2 2:84.8 3:80.1 4:75.7 5:71.0 6:65.4 7:58.8 8:49.5   1st:8th 1.86
  Shared places: any place shared in 0.5% of matches, 1st place shared in 0.05%
  Adrift: matches   0.5%, re-entered  67.3% of 52 guilds
  Rule 8 per match 6.52; saved <=2-spark shard from 2+ attackers 1.859 per match
  Lead change in Tide 16  37.0%; leader changes across Bells 2.66 per match
  Shards changing owner 5.27 per Tide
  Owned shards at 0 / at 8 when the Bell scores: Bell 4 0.68% / 4.31%   Bell 8 0.70% / 17.35%   (max over Bells: at 0 0.76%, at 8 17.35%)
  Owned shards at 8 when Bells 1-8 score, %: 0.0 0.0 1.3 4.3 7.3 10.6 14.0 17.4
  Owned shards at 0 right after the toll of Bells 1-8, %: 37.7 44.4 44.5 40.5 37.7 35.1 32.9 30.9   (per guild: 1.44 2.26 2.52 2.38 2.24 2.10 1.97 1.85)
  Owned shards taken by another guild, by sparks when the Tide was planned: in the Tide after a Bell, 11.8% of those at 0 and 3.8% of lit ones; in other Tides, 20.5% of those at 0 and 6.1% of lit ones
  Avg sparks per owned shard at Bells 1-8: 1.73 1.85 2.02 2.26 2.52 2.78 3.03 3.27
  Guild-Tides with no useful move (no drift and income left unspent): 0.12%
  Guild-Tides using all 4 Drift/Brace orders, by quarter of the match: 0.0% 0.1% 0.1% 0.1%   (orders used on average: 1.15 0.99 1.07 1.07)
  The same in the last quarter, per bot: balanced 0.1%  cautious 0.1%  expander 0.0%
  Spark flow per match: income 880, kindled 856, lost in combat 485, Scatter 4, toll 353, on map at end 109
  Income unspent (cap) per guild per Tide, Tides 13-16: 0.02
  Comeback: bottom half at Bell 4 -> top half 38.87%; bottom three at Bell 4 -> top four 33.54%; last at Bell 4 -> top four 22.57%
  Spearman vs final: Bell 2 -0.06  Bell 4 0.34
  Rule option, the Tailwind: drawn in 36.6% of guild-Tides
  Rule option, unequal Bells: the winner differs from the one equal Bells would give in 22.7% of matches
[eight balanced bots] 5000 matches
  Win rate per seat      S0  12.7% S1  12.2% S2  12.7% S3  12.4% S4  12.6% S5  12.7% S6  13.3% S7  11.4%
  Win rate per bot       balanced  12.5% (per seat played)
  Avg place per bot      balanced 4.50
  Avg final Glow by place 1:89.6 2:81.0 3:74.4 4:67.8 5:61.5 6:55.2 7:49.2 8:42.1   1st:8th 2.13
  Shared places: any place shared in 1.0% of matches, 1st place shared in 0.16%
  Adrift: matches   0.0%, re-entered 100.0% of 1 guilds
  Rule 8 per match 5.36; saved <=2-spark shard from 2+ attackers 1.856 per match
  Lead change in Tide 16  30.4%; leader changes across Bells 2.54 per match
  Shards changing owner 4.01 per Tide
  Owned shards at 0 / at 8 when the Bell scores: Bell 4 0.57% / 4.85%   Bell 8 0.58% / 28.08%   (max over Bells: at 0 0.58%, at 8 28.08%)
  Owned shards at 8 when Bells 1-8 score, %: 0.0 0.0 1.3 4.8 10.9 17.4 23.3 28.1
  Owned shards at 0 right after the toll of Bells 1-8, %: 30.1 30.1 31.4 30.4 27.2 24.5 23.1 22.0   (per guild: 1.06 1.38 1.63 1.67 1.54 1.41 1.35 1.30)
  Owned shards taken by another guild, by sparks when the Tide was planned: in the Tide after a Bell, 8.9% of those at 0 and 2.5% of lit ones; in other Tides, 33.3% of those at 0 and 3.7% of lit ones
  Avg sparks per owned shard at Bells 1-8: 1.97 2.11 2.32 2.62 3.04 3.44 3.77 4.05
  Guild-Tides with no useful move (no drift and income left unspent): 0.18%
  Guild-Tides using all 4 Drift/Brace orders, by quarter of the match: 0.0% 0.0% 0.1% 0.1%   (orders used on average: 1.16 0.93 1.02 1.04)
  The same in the last quarter, per bot: balanced 0.1%
  Spark flow per match: income 825, kindled 776, lost in combat 387, Scatter 4, toll 335, on map at end 145
  Income unspent (cap) per guild per Tide, Tides 13-16: 0.03
  Comeback: bottom half at Bell 4 -> top half 31.03%; bottom three at Bell 4 -> top four 24.93%; last at Bell 4 -> top four 16.40%
  Spearman vs final: Bell 2 0.03  Bell 4 0.53
  Rule option, the Tailwind: drawn in 37.7% of guild-Tides
  Rule option, unequal Bells: the winner differs from the one equal Bells would give in 18.5% of matches
[turtle among 7 mixed] 10000 matches: win   0.0% (fair share 12.5%), avg place 7.93, avg Glow 31.9
[handicap: balanced bot passing Tides 1-2, among 7 mixed] 5000 matches: avg place 5.28, win   7.2%, avg Glow 64.6
[one strong bot among 7 standard] 2000 matches: win  29.4%, avg place 3.22
  The strong bot when in the bottom three at Bell 4 (329 times) it reached the top four 49.2%; when last (105 times) 31.4%
  The strong bot used all 4 Drift/Brace orders in 2.1% of its Tides in the last quarter
[one weak bot among 7 standard] 2000 matches: win   0.0%, avg place 7.91
  The weak bot when in the bottom three at Bell 4 (1997 times) it reached the top four 0.1%; when last (1969 times) 0.1%
  The weak bot used all 4 Drift/Brace orders in 0.0% of its Tides in the last quarter
```
