<script lang="ts">
  import { ranking } from '@chosen8/conquest-rules';
  import type { MatchSession } from '../game/session.svelte.ts';
  import Board from '../game/Board.svelte';
  import Sigil from '../game/Sigil.svelte';
  import GlowChart from './GlowChart.svelte';
  import { guild, ordinal } from '../game/guilds.ts';
  import { BELLS } from '../game/rulesText.ts';

  interface Props {
    session: MatchSession;
    onrestart: (newSky: boolean) => void;
    onleave: () => void;
  }
  let { session, onrestart, onleave }: Props = $props();

  const rows = $derived(ranking(session.state));
  const winners = $derived(rows.filter((r) => r.place === 1));
  const mine = $derived(session.me === null ? null : rows.find((r) => r.seat === session.me));
  const headline = $derived.by(() => {
    if (mine) {
      if (mine.place === 1) return winners.length > 1 ? 'You share the brightest sky' : 'Your lanterns burn brightest';
      return `You finished ${ordinal(mine.place)}`;
    }
    return winners.length > 1 ? `${winners.map((w) => guild(w.seat).name).join(' and ')} share first place` : `${guild(winners[0]?.seat ?? 0).name} burns brightest`;
  });
  const shared = (place: number): boolean => rows.filter((r) => r.place === place).length > 1;
</script>

<div class="end">
  <div class="sky">
    <Board map={session.state.map} seed={session.state.seed} viewSeat={session.viewSeat} me={session.me} shards={session.state.shards} label="The final sky" />
  </div>
  <section class="panel" aria-labelledby="end-h">
    <p class="caps kicker">The last Bell has rung</p>
    <h1 id="end-h">{headline}</h1>
    <ol class="rank" aria-label="Final ranking">
      {#each rows as r (r.seat)}
        <li class:me={r.seat === session.me} class:first={r.place === 1} style="--c:{guild(r.seat).color}">
          <span class="place">{ordinal(r.place)}{shared(r.place) ? '=' : ''}</span>
          <span class="seal"><Sigil seat={r.seat} standalone size={18} /></span>
          <span class="name">{guild(r.seat).name}{#if r.seat === session.me}<span class="you">You</span>{/if}</span>
          <span class="meta">{r.shards} shard{r.shards === 1 ? '' : 's'} · Bell {BELLS}: {r.finalBellGlow}</span>
          <span class="glow">{r.glow}</span>
        </li>
      {/each}
    </ol>
    <GlowChart bells={session.state.bells} me={session.me} params={session.rules} />
    <div class="actions">
      <button class="btn primary" onclick={() => onrestart(false)}>Play again</button>
      <button class="btn" onclick={() => onrestart(true)}>New sky</button>
      <button class="btn ghost" onclick={onleave}>Title</button>
    </div>
    <p class="note">“Play again” replays this sky; “New sky” draws a new map from a fresh seed.</p>
  </section>
</div>

<style>
  .end {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(380px, 500px);
    gap: 2rem;
    align-items: center;
    padding: 1rem clamp(1rem, 3vw, 2.5rem) 2rem;
    min-height: calc(100dvh - 64px);
  }
  .sky {
    aspect-ratio: 1;
    max-height: calc(100dvh - 7rem);
    width: 100%;
    justify-self: center;
    opacity: 0.92;
  }
  .panel {
    padding: 1.4rem 1.5rem;
    border: 1px solid var(--rule);
    border-radius: 4px;
    background: linear-gradient(180deg, rgb(29 26 60 / 0.92), rgb(19 17 40 / 0.95));
    box-shadow:
      0 0 0 6px rgb(13 12 32 / 0.6),
      0 0 0 7px var(--rule);
    display: grid;
    gap: 0.9rem;
  }
  .kicker {
    margin: 0;
    color: var(--gold);
  }
  h1 {
    font-size: clamp(1.9rem, 3vw, 2.5rem);
    color: var(--gold-hi);
    line-height: 1.05;
    margin-top: -0.4rem;
  }
  .rank {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 2px;
  }
  .rank li {
    display: grid;
    grid-template-columns: 2.5rem 1.9rem 1fr auto 3rem;
    align-items: center;
    gap: 0.4rem;
    min-height: 34px;
    padding: 0.1rem 0.5rem;
    border-radius: 6px;
    background: rgb(238 231 212 / 0.035);
    border-left: 3px solid transparent;
  }
  .rank li.me {
    background: linear-gradient(90deg, rgb(235 190 90 / 0.16), rgb(235 190 90 / 0.03));
    border-left-color: var(--gold);
  }
  .rank li.first .place {
    color: var(--gold);
  }
  .place {
    color: var(--text-2);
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
  }
  .name {
    font-weight: 700;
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
    margin-left: 0.35rem;
    vertical-align: 0.1em;
  }
  .meta {
    font-size: 0.82rem;
    color: var(--text-2);
  }
  .glow {
    text-align: right;
    font-weight: 800;
    font-size: 1.15rem;
    font-variant-numeric: tabular-nums;
  }
  .actions {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
  }
  .actions .primary {
    min-width: 9rem;
  }
  .note {
    margin: -0.3rem 0 0;
    font-size: 0.85rem;
    color: var(--text-3);
  }
  @media (width < 900px) {
    .end {
      grid-template-columns: 1fr;
      padding: 0.5rem 0.75rem 2rem;
      gap: 0.5rem;
    }
    .sky {
      max-width: 420px;
      margin-bottom: -1rem;
    }
    .panel {
      padding: 1.1rem 1rem;
    }
    .meta {
      display: none;
    }
    .rank li {
      grid-template-columns: 2.5rem 1.9rem 1fr 3rem;
    }
  }
</style>
