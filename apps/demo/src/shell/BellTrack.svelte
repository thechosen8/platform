<script lang="ts">
  import type { RuleParams } from '@chosen8/conquest-rules';
  import { ROMAN } from '../game/guilds.ts';
  import { BELLS, bellRhythm, isLastBell, multiplierTag } from '../game/rulesText.ts';

  interface Props {
    rung: number;
    /** Bell currently ringing or null. */
    ringing?: number | null;
    params: RuleParams;
    compact?: boolean;
  }
  let { rung, ringing = null, params, compact = false }: Props = $props();
  const bells = Array.from({ length: BELLS }, (_, i) => i + 1);
</script>

<div class="track" class:compact role="img" aria-label="Bells rung: {rung} of {BELLS}{ringing ? `. Bell ${ringing} is ringing` : ''}">
  {#if !compact}
    <div class="head">
      <h2 class="caps">Bells</h2>
      <span class="sub">{rung} of {BELLS} rung · {bellRhythm(params)}</span>
    </div>
  {/if}
  <ol>
    {#each bells as b (b)}
      <li class:rung={b <= rung} class:ringing={b === ringing} class:last={isLastBell(b)} class:next={b === rung + 1 && !ringing}>
        <svg viewBox="-6 -6 12 12" aria-hidden="true">
          <path class="body" d="M-3.6 2.6 C-3.6 -1.2 -2.6 -4.2 0 -4.2 C2.6 -4.2 3.6 -1.2 3.6 2.6 L4.6 3.6 L-4.6 3.6Z" />
          <circle class="clap" cx="0" cy="4.6" r="1" />
          <path class="hook" d="M0 -4.2 V-5.4" />
        </svg>
        {#if !compact}
          <span class="n">{ROMAN[b - 1]}</span>
        {/if}
        {#if multiplierTag(params, b) && !compact}<span class="x2">{multiplierTag(params, b)}</span>{/if}
      </li>
    {/each}
  </ol>
</div>

<style>
  .head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.5rem;
    margin-bottom: 0.5rem;
  }
  h2 {
    font-size: 1.05rem;
  }
  .sub {
    font-size: 0.82rem;
    color: var(--text-3);
  }
  ol {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(7, 1fr) 1.35fr;
    align-items: end;
    gap: 0.2rem;
  }
  li {
    position: relative;
    display: grid;
    justify-items: center;
    gap: 0.1rem;
    color: var(--text-3);
  }
  svg {
    width: 26px;
    height: 26px;
    overflow: visible;
  }
  .last svg {
    width: 36px;
    height: 36px;
  }
  .body {
    fill: transparent;
    stroke: #8f89b5;
    stroke-width: 0.6;
  }
  .clap {
    fill: #8f89b5;
  }
  .hook {
    stroke: #8f89b5;
    stroke-width: 0.6;
  }
  .last .body {
    stroke: var(--gold);
    stroke-dasharray: 1 0.6;
  }
  .rung .body {
    fill: var(--gold);
    stroke: var(--gold-hi);
    stroke-dasharray: none;
  }
  .rung .clap,
  .rung .hook {
    fill: var(--gold);
    stroke: var(--gold);
  }
  .rung {
    color: var(--gold);
  }
  .next .body {
    stroke: var(--gold-hi);
    stroke-width: 0.8;
  }
  .ringing svg {
    filter: drop-shadow(0 0 6px rgb(235 190 90 / 0.9));
    @media (prefers-reduced-motion: no-preference) {
      animation: swing 0.9s ease-in-out 3;
      transform-origin: 50% 10%;
    }
  }
  @keyframes swing {
    25% {
      rotate: 14deg;
    }
    75% {
      rotate: -14deg;
    }
  }
  .n {
    font-family: var(--font-display);
    font-size: 0.85rem;
    line-height: 1;
  }
  .x2 {
    position: absolute;
    top: -0.35rem;
    right: -0.1rem;
    font-size: 0.72rem;
    font-weight: 800;
    color: var(--gold-ink);
    background: var(--gold);
    border-radius: 999px;
    padding: 0 0.3rem;
  }
  .compact ol {
    gap: 0;
    grid-template-columns: repeat(8, auto);
  }
  .compact svg {
    width: 17px;
    height: 17px;
  }
  .compact .last svg {
    width: 22px;
    height: 22px;
  }
</style>
