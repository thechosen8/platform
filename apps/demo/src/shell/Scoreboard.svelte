<script lang="ts">
  import Sigil from '../game/Sigil.svelte';
  import { guild, ordinal } from '../game/guilds.ts';
  import type { ScoreRow } from '../game/session.svelte.ts';

  interface Props {
    rows: ScoreRow[];
    me: number | null;
    bellNumber?: number | null;
    /** Multiplier tag of the ringing Bell ("×2"), or "". */
    bellTag?: string;
  }
  let { rows, me, bellNumber = null, bellTag = '' }: Props = $props();
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Rows slide to their new place when the order changes. `rows` is rebuilt on
  // every frame of a Bell count, so the slide is keyed on the seat order alone:
  // an animation library that re-measures on every update stacks the rows.
  let list = $state<HTMLOListElement | null>(null);
  const order = $derived(rows.map((r) => r.seat).join(','));
  const before = new Map<string, number>();

  function rowsOf(el: HTMLOListElement): HTMLElement[] {
    return Array.from(el.children) as HTMLElement[];
  }

  $effect.pre(() => {
    void order;
    before.clear();
    if (!list || reduced) return;
    const top = list.getBoundingClientRect().top;
    // Where each row is drawn now, including a slide still in flight.
    for (const li of rowsOf(list)) before.set(li.dataset.seat ?? '', li.getBoundingClientRect().top - top);
  });

  $effect(() => {
    void order;
    if (!list || reduced || before.size === 0) return;
    const items = rowsOf(list);
    for (const li of items) for (const a of li.getAnimations()) a.cancel();
    const top = list.getBoundingClientRect().top;
    for (const li of items) {
      const from = before.get(li.dataset.seat ?? '');
      if (from === undefined) continue;
      const dy = from - (li.getBoundingClientRect().top - top);
      if (Math.abs(dy) < 0.5) continue;
      li.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: 650, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
    }
  });
</script>

<div class="board-wrap">
  <div class="head">
    <h2 class="caps">Guilds</h2>
    {#if bellNumber === null}
      <span class="cols" aria-hidden="true"><span>Shards</span><span>Glow</span></span>
    {:else}
      <span class="cols bell" aria-hidden="true"><span>Glow this Bell</span></span>
    {/if}
  </div>
  <ol class="rows" class:belling={bellNumber !== null} aria-label="Standings" bind:this={list}>
    {#each rows as r (r.seat)}
      <li class="row" class:me={r.seat === me} class:gaining={r.gain !== null && r.gain > 0} data-seat={r.seat} style="--c:{guild(r.seat).color}">
        <span class="place">{ordinal(r.place)}</span>
        <span class="seal"><Sigil seat={r.seat} standalone size={18} /></span>
        <span class="name">
          {guild(r.seat).name}
          {#if r.seat === me}<span class="you">You</span>{/if}
          {#if r.breakdown}<span class="bd">{r.breakdown}</span>{/if}
        </span>
        <span class="shards" aria-label="{r.shards} shards">{r.shards}</span>
        <span class="glow" aria-label="{r.glow} Glow">
          {#if r.gain !== null}<span class="gain" class:final={bellTag !== ''}>+{r.gain}{bellTag ? ` ${bellTag}` : ''}</span>{/if}
          {r.glow}
        </span>
      </li>
    {/each}
  </ol>
</div>

<style>
  .head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    margin-bottom: 0.35rem;
  }
  h2 {
    font-size: 1.05rem;
  }
  .cols {
    display: grid;
    grid-template-columns: 3.1rem 3.4rem;
    text-align: right;
    font-size: 0.78rem;
    color: var(--text-3);
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }
  .cols.bell {
    grid-template-columns: auto;
    color: var(--gold);
  }
  .rows {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 2px;
  }
  .row {
    display: grid;
    grid-template-columns: 2rem 1.9rem minmax(0, 1fr) 3.1rem 3.4rem;
    align-items: center;
    min-height: 40px;
    padding: 0.2rem 0.35rem 0.2rem 0.5rem;
    border-radius: 6px;
    background: rgb(238 231 212 / 0.035);
    border-left: 3px solid transparent;
    position: relative;
  }
  .row.me {
    background: linear-gradient(90deg, rgb(235 190 90 / 0.16), rgb(235 190 90 / 0.03));
    border-left-color: var(--gold);
  }
  .place {
    color: var(--text-2);
    font-size: 0.9rem;
    font-weight: 700;
  }
  .seal {
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    border-radius: 50%;
    background: #17142e;
    border: 1.5px solid var(--c);
    box-shadow: 0 0 10px -2px var(--c);
  }
  .name {
    overflow-wrap: normal;
    font-weight: 700;
    line-height: 1.15;
    padding-left: 0.4rem;
    min-width: 0;
  }
  .you {
    font-size: 0.72rem;
    font-weight: 800;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--gold-ink);
    background: var(--gold);
    border-radius: 3px;
    padding: 0 0.3rem;
    margin-left: 0.25rem;
    vertical-align: 0.1em;
  }
  .bd {
    display: block;
    font-weight: 400;
    font-size: 0.76rem;
    color: var(--text-2);
    line-height: 1.2;
    text-wrap: pretty;
  }
  .shards {
    text-align: right;
    color: var(--text-2);
    font-variant-numeric: tabular-nums;
  }
  .glow {
    text-align: right;
    font-weight: 800;
    font-size: 1.15rem;
    font-variant-numeric: tabular-nums;
    color: var(--text);
    white-space: nowrap;
  }
  .gain {
    font-size: 0.8rem;
    font-weight: 700;
    color: var(--gold);
    margin-right: 0.15rem;
  }
  .gain.final {
    color: var(--gold-hi);
  }
  .belling .row {
    grid-template-columns: 2rem 1.9rem minmax(0, 1fr) 5.6rem;
  }
  .belling .shards {
    display: none;
  }
  .gaining {
    box-shadow: inset 0 0 0 1px rgb(235 190 90 / 0.25);
  }
</style>
