<script lang="ts">
  import type { BellRecord, RuleParams } from '@chosen8/conquest-rules';
  import Sigil from '../game/Sigil.svelte';
  import { ROMAN, guild } from '../game/guilds.ts';
  import { BELLS, SEATS, multiplierTag } from '../game/rulesText.ts';

  interface Props {
    bells: readonly BellRecord[];
    me: number | null;
    params: RuleParams;
  }
  let { bells, me, params }: Props = $props();
  const N = BELLS;

  const W = 360;
  const H = 190;
  const L = 30;
  const R = 30;
  const T = 12;
  const B = 24;

  const max = $derived(Math.max(10, ...bells.flatMap((b) => b.scores.map((s) => s.total))));
  const step = $derived(max > 120 ? 40 : max > 60 ? 20 : 10);
  const top = $derived(Math.ceil(max / step) * step);
  const x = (i: number): number => L + (i / N) * (W - L - R);
  const y = (v: number): number => T + (1 - v / top) * (H - T - B);

  const series = $derived(
    Array.from({ length: SEATS }, (_, seat) => {
      const pts = [{ i: 0, v: 0 }, ...bells.map((b) => ({ i: b.bell, v: b.scores[seat]?.total ?? 0 }))];
      return { seat, pts, d: pts.map((p, k) => `${k ? 'L' : 'M'}${x(p.i).toFixed(1)} ${y(p.v).toFixed(1)}`).join('') };
    }),
  );

  // End labels (sigils), pushed apart so they never overlap.
  const ends = $derived.by(() => {
    const list = series.map((s) => ({ seat: s.seat, v: s.pts[s.pts.length - 1]?.v ?? 0, ly: y(s.pts[s.pts.length - 1]?.v ?? 0) }));
    list.sort((a, b) => a.ly - b.ly);
    const gap = 10.5;
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1];
      const cur = list[i];
      if (prev && cur && cur.ly - prev.ly < gap) cur.ly = prev.ly + gap;
    }
    const last = list[list.length - 1];
    const overflow = last ? last.ly - (H - B + 2) : 0;
    if (overflow > 0) for (const e of list) e.ly -= overflow;
    return list;
  });
  const ticks = $derived(Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step));
  const order = $derived([...series].sort((a, b) => (a.seat === me ? 1 : 0) - (b.seat === me ? 1 : 0)));
</script>

<figure class="chart">
  <figcaption class="caps">Glow after each Bell</figcaption>
  <svg viewBox="0 0 {W} {H}" role="img" aria-label="Line chart of each guild's total Glow after each Bell.">
    <rect class="final-band" x={x(N - 0.5)} y={T} width={x(N) - x(N - 0.5) + 8} height={H - T - B} />
    {#each ticks as tk (tk)}
      <line class="grid" x1={L} x2={W - R + 4} y1={y(tk)} y2={y(tk)} />
      <text class="ytick" x={L - 6} y={y(tk)}>{tk}</text>
    {/each}
    {#each Array.from({ length: N }, (_, k) => k + 1) as i (i)}
      <text class="xtick" class:final={i === N} x={x(i)} y={H - 8}>{ROMAN[i - 1]}{multiplierTag(params, i)}</text>
    {/each}
    {#each order as s (s.seat)}
      <path class="line" class:me={s.seat === me} d={s.d} stroke={guild(s.seat).color} />
      {#each s.pts.slice(1) as p (p.i)}
        <circle class="pt" cx={x(p.i)} cy={y(p.v)} r={s.seat === me ? 2.6 : 1.9} fill={guild(s.seat).color}>
          <title>{guild(s.seat).name}, Bell {p.i}: {p.v} Glow</title>
        </circle>
      {/each}
    {/each}
    {#each ends as e (e.seat)}
      <line class="leader" x1={x(N) + 3} y1={y(e.v)} x2={x(N) + 12} y2={e.ly} />
      <circle cx={x(N) + 18} cy={e.ly} r="5.2" class="end-seal" stroke={guild(e.seat).color} />
      <Sigil seat={e.seat} x={x(N) + 18} y={e.ly} size={6.6} />
    {/each}
  </svg>
</figure>

<style>
  .chart {
    margin: 0;
  }
  figcaption {
    font-size: 1rem;
    margin-bottom: 0.3rem;
  }
  svg {
    width: 100%;
    height: auto;
    display: block;
    overflow: visible;
    font-family: var(--font-ui);
  }
  .grid {
    stroke: #b7b4e6;
    stroke-opacity: 0.12;
    stroke-width: 1;
  }
  .final-band {
    fill: var(--gold);
    opacity: 0.08;
  }
  .ytick {
    fill: var(--text-3);
    font-size: 9px;
    text-anchor: end;
    dominant-baseline: central;
  }
  .xtick {
    fill: var(--text-3);
    font-size: 10px;
    text-anchor: middle;
    font-family: var(--font-display);
  }
  .xtick.final {
    fill: var(--gold);
  }
  .line {
    fill: none;
    stroke-width: 2;
    stroke-linejoin: round;
    stroke-linecap: round;
    opacity: 0.85;
  }
  .line.me {
    stroke-width: 3.2;
    opacity: 1;
  }
  .pt {
    stroke: #15142e;
    stroke-width: 1;
  }
  .leader {
    stroke: #b7b4e6;
    stroke-opacity: 0.35;
    stroke-width: 0.8;
  }
  .end-seal {
    fill: #17142e;
    stroke-width: 1.2;
  }
</style>
