<script lang="ts">
  import type { ConquestSession } from './types.ts';
  import { ROMAN } from './guilds.ts';
  import { battleSentence, sparksWord } from './describe.ts';
  import { orderBattles } from './labels.ts';
  import { buildTollSummary } from './playback.ts';
  import Sigil from './Sigil.svelte';
  import { BELLS, isLastBell, multiplierOf, scoringRule, tollOn, tollRule } from './rulesText.ts';

  interface Props {
    session: ConquestSession;
  }
  let { session }: Props = $props();

  const steps = $derived(session.steps);
  const bell = $derived(session.bell);
  const current = $derived(session.step);
  const P = $derived(session.rules);
  const myToll = $derived(bell && session.me !== null ? bell.toll.filter((e) => e.owner === session.me) : []);
  const tollSummary = $derived(bell ? buildTollSummary(session.state.map, bell, session.me) : null);
  const battles = $derived(session.phase === 'playback' ? orderBattles(session.chips, session.me) : []);
  const myScore = $derived(bell && session.me !== null ? bell.scores[session.me] : undefined);
</script>

<div class="bar" aria-label="Tide resolution">
  <div class="story">
    {#if session.phase === 'bell' && bell}
      <p class="kicker caps">{isLastBell(bell.bell) ? 'The Last Bell' : `Bell ${ROMAN[bell.bell - 1]} of ${ROMAN[BELLS - 1]}`}</p>
      <p class="caption bell-cap" aria-live="polite">
        {#if session.bellPhase === 'toll'}
          {#if tollOn(P)}
            <b>The Toll.</b> {tollRule(P)}
            {#if tollSummary}
              {tollSummary.caption}
            {/if}
          {/if}
        {:else if session.bellPhase === 'settled' && myScore}
          You scored <b>{myScore.glow} Glow</b> from {myScore.scoringShards} lit shard{myScore.scoringShards === 1 ? '' : 's'}{myScore.dimShards
            ? `; ${myScore.dimShards} Dim scored nothing`
            : ''}{myToll.length ? `. The Toll took ${sparksWord(myToll.reduce((n, e) => n + e.lost, 0))}` : ''}.
        {:else}
          {#if multiplierOf(P, bell.bell) !== 1}<b>This Bell counts ×{multiplierOf(P, bell.bell)}.</b>{/if}
          Every guild scores Glow for its light: {scoringRule(P)}{isLastBell(bell.bell) ? ' Then the match ends.' : ''}
        {/if}
      </p>
    {:else if session.phase === 'plan'}
      <p class="kicker caps">Planning</p>
      <p class="caption">The eight guilds plan Tide {session.tideNumber} in secret…</p>
    {:else}
      <ol class="steps" aria-label="Steps">
        {#each steps as s, i (i)}
          <li class:done={i < session.stepIndex} class:now={i === session.stepIndex}>{s.title}</li>
        {/each}
      </ol>
      <p class="caption" aria-live="polite">{current?.caption ?? ''}</p>
      {#if battles.length}
        <p class="legend">
          <span class="key"><i class="mini-chip took"><Sigil seat={1} standalone size={12} /> took <Sigil seat={4} standalone size={12} /> <b>· 3 left</b></i> winner, losers, sparks left</span>
          <span class="key"><i class="ring took" aria-hidden="true"></i>changed hands</span>
          <span class="key"><i class="ring" aria-hidden="true"></i>held</span>
          <span class="key"><i class="ring tie" aria-hidden="true">=</i>tie</span>
          <span class="tip tip-desktop">{session.held ? 'Paused while the note is open.' : 'Tap or hover a result for the full story.'}</span>
          <span class="tip tip-phone">Open All battles below for every battle sentence.</span>
        </p>
        <details class="all">
          <summary>All battles ({battles.length})</summary>
          <ol class="battle-list">
            {#each battles as b, i (b.shard)}
              <li><b>{i + 1}.</b> {battleSentence(session.state.map, b, session.me)}</li>
            {/each}
          </ol>
        </details>
      {/if}
    {/if}
  </div>
  <div class="controls">
    {#if session.phase === 'bell' && session.bellDone && session.mode === 'play'}
      <button class="btn primary cont" onclick={() => session.continueAfterBell()}>Continue</button>
    {:else}
      <div class="speed" role="group" aria-label="Playback speed">
        {#if session.reduced}
          <!-- Still frames: nothing moves on by itself, so there is no speed to choose. -->
          {#if session.canStep}<button class="btn small primary" onclick={() => session.nextStep()}>Next step</button>{/if}
        {:else}
          <button class="btn small" aria-pressed={session.speed === 1} onclick={() => session.setSpeed(1)}>1×</button>
          <button class="btn small" aria-pressed={session.speed === 2} onclick={() => session.setSpeed(2)}>2×</button>
        {/if}
        <button class="btn small" onclick={() => session.skip()}>Skip</button>
      </div>
    {/if}
    {#if session.mode === 'watch'}
      <button class="btn small ghost" aria-pressed={session.paused} onclick={() => session.togglePause()}>{session.paused ? 'Resume' : 'Pause'}</button>
    {/if}
  </div>
</div>

<style>
  .bar {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 0.8rem 1.4rem;
    align-items: center;
    min-height: 92px;
  }
  .steps {
    list-style: none;
    margin: 0 0 0.35rem;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 0.9rem;
    font-family: var(--font-caps);
    font-size: 0.95rem;
    letter-spacing: 0.04em;
    color: var(--text-3);
  }
  .steps li {
    position: relative;
    padding-left: 0.9rem;
  }
  .steps li::before {
    content: '';
    position: absolute;
    left: 0;
    top: 0.5em;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    border: 1px solid currentColor;
  }
  .steps li.done {
    color: var(--text-2);
  }
  .steps li.done::before {
    background: currentColor;
  }
  .steps li.now {
    color: var(--gold-hi);
  }
  .steps li.now::before {
    background: var(--gold);
    border-color: var(--gold);
    box-shadow: 0 0 8px var(--gold);
  }
  .caption {
    margin: 0;
    font-size: 1.08rem;
    max-width: 60ch;
    min-height: 2.8em;
  }
  .kicker {
    margin: 0 0 0.2rem;
    color: var(--gold);
    font-size: 1.05rem;
  }
  .bell-cap b {
    color: var(--gold-hi);
  }
  .legend {
    margin: 0.35rem 0 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.2rem 0.9rem;
    font-size: 0.88rem;
    color: var(--text-2);
  }
  .key {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    white-space: nowrap;
  }
  .mini-chip {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    font-style: normal;
    font-weight: 700;
    font-size: 0.8rem;
    padding: 0 0.5rem;
    border-radius: 999px;
    background: #120f26;
    border: 1px solid #d8c79a;
    color: #fff3d0;
  }
  .mini-chip b {
    color: var(--gold);
  }
  .ring {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: #120f26;
    border: 1.5px solid #fff;
    font-style: normal;
  }
  .ring.took {
    width: 10px;
    height: 10px;
    border-radius: 1px;
    transform: rotate(45deg);
    border-color: var(--gold);
  }
  .took {
    border-color: var(--gold);
  }
  .ring.tie {
    border-style: dashed;
    font-weight: 700;
    font-size: 0.68rem;
    line-height: 1;
    color: #fff;
  }
  .tip {
    color: var(--text-3);
    font-style: italic;
  }
  .tip-phone {
    display: none;
  }
  @media (width < 760px) {
    .tip-desktop {
      display: none;
    }
    .tip-phone {
      display: inline;
    }
  }
  .all {
    margin-top: 0.3rem;
    font-size: 0.9rem;
    color: var(--text-2);
  }
  .all summary {
    cursor: pointer;
    min-height: 44px;
    display: inline-flex;
    align-items: center;
  }
  .all ol.battle-list {
    margin: 0.2rem 0 0;
    padding-left: 0;
    list-style: none;
    max-height: 9rem;
    overflow-y: auto;
  }
  .controls {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    flex-wrap: wrap;
    justify-content: flex-end;
  }
  .speed {
    display: inline-flex;
    gap: 0.25rem;
  }
  .speed [aria-pressed='true'] {
    background: rgb(235 190 90 / 0.18);
    border-color: var(--gold);
    color: var(--gold-hi);
  }
  .cont {
    min-width: 10rem;
    min-block-size: 48px;
    font-size: 1.1rem;
  }
  @media (width < 760px) {
    .bar {
      grid-template-columns: 1fr;
    }
    .caption {
      font-size: 1rem;
    }
    .key:first-child {
      white-space: normal;
    }
    .controls {
      justify-content: flex-start;
    }
  }
</style>
