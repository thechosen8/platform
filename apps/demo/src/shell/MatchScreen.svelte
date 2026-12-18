<script lang="ts">
  import { MediaQuery } from 'svelte/reactivity';
  import type { MatchSession } from '../game/session.svelte.ts';
  import {
    BellTrack,
    Board,
    EndScreen,
    HelpDialog,
    OrderTray,
    PlaybackBar,
    Recap,
    Scoreboard,
    Sigil,
    SoundToggle,
    battleSentence,
    bellCue,
    endCue,
    guild,
    isLastBell,
    multiplierTag,
    orderBattles,
    placeName,
    planCue,
    stepCue,
  } from '@chosen8/conquest-ui';
  import type { SoundEngine } from '@chosen8/conquest-ui';

  interface Props {
    session: MatchSession;
    sound: SoundEngine;
    muted: boolean;
    ontogglesound: () => void;
    onleave: () => void;
    onrestart: (newSky: boolean) => void;
  }
  let { session, sound, muted, ontogglesound, onleave, onrestart }: Props = $props();
  let helpOpen = $state(false);
  // Phones fill the width with the board and zoom it while planning so every shard is a 44 px target.
  const phone = new MediaQuery('(width < 760px)');
  let stripOpen = $state(false);
  let spotlightShard = $state<number | null>(null);
  let spotlightSeq = $state(0);
  let spotlightAnnounce = $state('');

  const planning = $derived(session.phase === 'plan' && session.mode === 'play');
  const rows = $derived(session.scoreRows);
  const ringing = $derived(session.phase === 'bell' ? (session.bell?.bell ?? null) : null);
  const myRow = $derived(rows.find((r) => r.seat === session.me));
  const mapBattles = $derived(session.chips.length ? orderBattles(session.chips, session.me) : []);

  let announceTimer: ReturnType<typeof setTimeout> | undefined;

  function spotlight(id: number): void {
    spotlightShard = id;
    spotlightSeq += 1;
    const msg = `Showing ${placeName(session.state.map, id, session.me)} on the map.`;
    if (announceTimer !== undefined) clearTimeout(announceTimer);
    spotlightAnnounce = '';
    announceTimer = setTimeout(() => {
      spotlightAnnounce = msg;
      announceTimer = undefined;
    }, 100);
  }

  $effect(() => () => {
    if (announceTimer !== undefined) clearTimeout(announceTimer);
  });

  // Clear any read-only Recap spotlight when the Tide or phase changes (so it never lingers into playback).
  $effect(() => {
    void session.tideNumber;
    void session.phase;
    spotlightShard = null;
  });

  // Expand the phone strip while a Bell is counted, so the moment is visible.
  $effect(() => {
    if (session.phase === 'bell') stripOpen = true;
  });

  // Sound cues wired at existing hooks of planning, playback, Bell and match end (T089, T091, FR-042, FR-043).
  let prevSelected: number | null = null;
  let prevKindleSum = 0;
  let prevDriftSum = 0;
  let prevBraces = 0;
  let prevRekindle: number | null = null;
  let prevPhase = '';
  let prevStepKey = '';
  let prevBellKey = '';

  $effect(() => {
    const phase = session.phase;
    const isPlan = phase === 'plan' && session.mode === 'play';
    const sel = session.selected;
    const kindles = session.orders.kindles.reduce((n, k) => n + k.count, 0);
    const drifts = session.orders.drifts.reduce((n, d) => n + d.count, 0);
    const braces = session.orders.braces.length;
    const rekindle = session.orders.rekindle?.shard ?? null;

    if (prevPhase === 'plan' && phase === 'playback' && session.mode === 'play') {
      sound.schedule(planCue('lock', session.reduced), 'plan');
    } else if (isPlan && prevPhase === 'plan') {
      const prevTotal = prevKindleSum + prevDriftSum + prevBraces + (prevRekindle !== null ? 1 : 0);
      const curTotal = kindles + drifts + braces + (rekindle !== null ? 1 : 0);
      if (prevTotal > 0 && curTotal === 0) {
        sound.schedule(planCue('clear', session.reduced), 'plan');
      } else if (rekindle !== null && rekindle !== prevRekindle) {
        sound.schedule(planCue('rekindle', session.reduced), 'plan');
      } else if (kindles > prevKindleSum) {
        sound.schedule(planCue('kindle', session.reduced), 'plan');
      } else if (drifts > prevDriftSum) {
        sound.schedule(planCue('drift', session.reduced), 'plan');
      } else if (braces > prevBraces) {
        sound.schedule(planCue('brace', session.reduced), 'plan');
      } else if (curTotal < prevTotal) {
        sound.schedule(planCue('undo', session.reduced), 'plan');
      } else if (sel !== null && sel !== prevSelected) {
        sound.schedule(planCue('select', session.reduced), 'plan');
      }
    }

    if (phase === 'over' && prevPhase !== 'over' && prevPhase !== '') {
      sound.stopGroup('playback');
      sound.stopGroup('bell');
      sound.schedule(endCue(myRow?.place === 1, session.reduced), 'end');
    }

    prevSelected = sel;
    prevKindleSum = kindles;
    prevDriftSum = drifts;
    prevBraces = braces;
    prevRekindle = rekindle;
    prevPhase = phase;
  });

  $effect(() => {
    if (session.phase !== 'playback') {
      prevStepKey = '';
      sound.stopGroup('playback');
      return;
    }
    if (session.paused || session.held) {
      sound.stopGroup('playback');
      return;
    }
    const key = `${session.tideNumber}:${session.stepIndex}:${session.step?.kind ?? ''}`;
    if (key === prevStepKey) return;
    prevStepKey = key;
    sound.schedule(
      stepCue(session.step, session.me, {
        speed: session.speed,
        paused: session.paused,
        held: session.held,
        reduced: session.reduced,
      }),
      'playback',
    );
  });

  $effect(() => {
    if (session.phase !== 'bell') {
      prevBellKey = '';
      sound.stopGroup('bell');
      return;
    }
    if (session.paused || session.held) {
      sound.stopGroup('bell');
      return;
    }
    const key = `${session.bell?.bell ?? 0}:${session.bellPhase}`;
    if (key === prevBellKey) return;
    prevBellKey = key;
    sound.schedule(
      bellCue(session.bellPhase, {
        speed: session.speed,
        paused: session.paused,
        held: session.held,
        reduced: session.reduced,
        isLast: session.bell ? isLastBell(session.bell.bell) : false,
      }),
      'bell',
    );
  });

  // Phone: the order sheet is sticky at the bottom; keep the shard being worked on above it.
  function revealAboveSheet(id: number): void {
    const el = document.querySelector(`.match .map [data-shard-id="${id}"] .hit`);
    const sheet = document.querySelector('.match .sheet');
    if (!el || !sheet) return;
    const r = el.getBoundingClientRect();
    const need = r.top + r.height / 2 + 50 - sheet.getBoundingClientRect().top;
    if (need > 0) window.scrollBy({ top: need + 8, behavior: 'instant' });
  }
  const homeShard = $derived(session.state.map.shards.find((d) => d.kind === 'haven' && d.reach === session.me)?.id ?? null);
  $effect(() => {
    if (!phone.current || !planning) return;
    const id = session.selected ?? homeShard;
    void session.tideNumber;
    if (id === null) return;
    const raf = requestAnimationFrame(() => revealAboveSheet(id));
    return () => cancelAnimationFrame(raf);
  });

  function onkey(e: KeyboardEvent): void {
    if (e.key === 'Escape' && planning && session.selected !== null && !helpOpen) session.deselect();
  }
</script>

<svelte:window onkeydown={onkey} />

<div
  class="match"
  data-phase={session.phase}
  data-mode={session.mode}
  data-tide={session.tideNumber}
  data-seed={session.seed}
  data-step={session.step?.kind ?? ''}
  data-step-index={session.phase === 'playback' ? session.stepIndex : ''}
  data-bell-phase={session.phase === 'bell' ? session.bellPhase : ''}
>
  <header class="top">
    <button class="wordmark" onclick={onleave} aria-label="Leave the match and return to the title">Lantern<i>reach</i></button>
    <p class="tide" aria-live="polite"><span class="caps">Tide</span> <b>{session.tideNumber}</b> <span class="of">of {session.tides}</span></p>
    <div class="mini-bells"><BellTrack rung={session.bellsRung} {ringing} params={session.rules} compact /></div>
    {#if session.mode === 'watch'}
      <p class="watching">Watching: all eight guilds are bots</p>
    {:else if session.me !== null}
      <p class="you-are"><Sigil seat={session.me} standalone size={18} /> You are <b style="color:{guild(session.me).color}">{guild(session.me).name}</b></p>
    {/if}
    <div class="top-actions">
      <SoundToggle {muted} ontoggle={ontogglesound} />
      <button class="btn ghost small help" onclick={() => (helpOpen = true)} aria-label="How to play"><span class="help-long">How to play</span><span class="help-short" aria-hidden="true">?</span></button>
    </div>
  </header>

  {#if session.phase === 'over'}
    <EndScreen {session} {onrestart} {onleave} />
  {:else}
    <div class="layout">
      <main class="stage">
        <div class="map">
          <Board
            map={session.state.map}
            seed={session.state.seed}
            viewSeat={session.viewSeat}
            me={session.me}
            shards={planning ? session.planShards : session.displayShards}
            braced={session.displayBraced}
            kindles={session.kindlePreview}
            rekindle={planning ? (session.orders.rekindle?.shard ?? null) : null}
            drifts={planning ? session.orders.drifts : []}
            selected={planning ? session.selected : null}
            highlightShard={spotlightShard}
            highlightSeq={spotlightSeq}
            focusDrift={planning ? session.focusDrift : null}
            targets={session.targets}
            targetKind={session.adrift ? 'rekindle' : 'drift'}
            interactive={planning}
            onactivate={(id) => {
              spotlightShard = null;
              session.activate(id);
            }}
            onshortcut={(action, id) => {
              spotlightShard = null;
              session.handleBoardShortcut(action, id);
            }}
            step={session.step}
            t={session.t}
            chips={session.chips}
            chipsLive={!planning}
            onhold={(on) => session.setHold(on)}
            forecast={planning ? session.bellForecast : []}
            still={session.reduced}
            fit={phone.current ? 'width' : 'contain'}
            spread={!phone.current}
            bell={session.phase === 'bell' && session.bell
              ? {
                  bell: session.bell.bell,
                  key: session.bellKey,
                  last: isLastBell(session.bell.bell),
                  tag: multiplierTag(session.rules, session.bell.bell),
                  phase: session.bellPhase,
                  tollT: session.tollT,
                  toll: session.bell.toll,
                }
              : null}
            label={planning ? 'Sky map. Your shards are the Tidelamp lanterns at the bottom.' : 'Sky map'}
          />
        </div>

        <details class="strip" bind:open={stripOpen}>
          <summary>
            <span class="strip-row" aria-label="Standings, tap to expand">
              {#each rows as r (r.seat)}
                <span class="strip-cell" class:me={r.seat === session.me} style="--c:{guild(r.seat).color}">
                  <Sigil seat={r.seat} standalone size={13} />
                  <b>{r.glow}</b>
                </span>
              {/each}
            </span>
            {#if myRow}<span class="strip-me">{myRow.place}{['st', 'nd', 'rd'][myRow.place - 1] ?? 'th'}</span>{/if}
          </summary>
          <Scoreboard {rows} me={session.me} bellNumber={ringing} bellTag={ringing ? multiplierTag(session.rules, ringing) : ''} />
        </details>

        <section class="sheet" class:planning>
          {#if planning}
            {#if mapBattles.length > 0}
              <details class="all prev-battles">
                <summary>Last Tide battles ({mapBattles.length})</summary>
                <ol class="battle-list">
                  {#each mapBattles as b, i (b.shard)}
                    <li><b>{i + 1}.</b> {battleSentence(session.state.map, b, session.me)}</li>
                  {/each}
                </ol>
              </details>
            {/if}
            <OrderTray {session} />
          {:else}
            <PlaybackBar {session} />
          {/if}
        </section>
      </main>

      <aside class="rail">
        <div class="rail-bells"><BellTrack rung={session.bellsRung} {ringing} params={session.rules} /></div>
        <div class="rail-score"><Scoreboard {rows} me={session.me} bellNumber={ringing} bellTag={ringing ? multiplierTag(session.rules, ringing) : ''} /></div>
        {#if session.me !== null && session.recapTide > 0 && session.phase !== 'playback' && (session.phase !== 'bell' || session.bellDone)}
          <Recap tide={session.recapTide} lines={session.recap} onfocusshard={(id) => spotlight(id)} />
        {/if}
        <p class="sr-only" aria-live="polite">{spotlightAnnounce}</p>
        {#if session.mode === 'watch'}
          <p class="watch-note">Every guild here is a bot with its own temper: expanders, balanced planners and cautious builders. Press Play on the title screen to take the Tidelamp seat yourself.</p>
        {/if}
      </aside>
    </div>
  {/if}
</div>

<HelpDialog open={helpOpen} params={session.rules} onclose={() => (helpOpen = false)} />

<style>
  .match {
    min-height: 100dvh;
    display: grid;
    grid-template-rows: auto 1fr;
  }
  .top {
    display: flex;
    align-items: center;
    gap: 1.4rem;
    padding: 0.45rem clamp(0.75rem, 2vw, 1.5rem);
    border-bottom: 1px solid var(--rule);
    background: linear-gradient(180deg, rgb(13 12 32 / 0.9), rgb(13 12 32 / 0.55));
    min-height: 56px;
  }
  .wordmark {
    border: 0;
    background: none;
    cursor: pointer;
    font-family: var(--font-display);
    font-size: 1.45rem;
    color: var(--gold-hi);
    padding: 0.2rem 0;
    min-height: var(--target-size);
  }
  .wordmark i {
    color: var(--gold);
  }
  .tide {
    margin: 0;
    white-space: nowrap;
    display: flex;
    align-items: baseline;
    gap: 0.35rem;
  }
  .tide b {
    font-weight: 800;
    font-size: 1.55rem;
    line-height: 1;
    color: var(--text);
  }
  .tide .of {
    color: var(--text-2);
  }
  .you-are,
  .watching {
    margin: 0;
    display: flex;
    align-items: center;
    gap: 0.4rem;
    color: var(--text-2);
  }
  .watching {
    font-style: italic;
  }
  .top-actions {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 0.45rem;
  }
  .mini-bells {
    display: none;
  }
  .help-short {
    display: none;
  }

  .layout {
    display: grid;
    grid-template-columns: minmax(0, 1fr) clamp(320px, 26vw, 390px);
    height: calc(100dvh - 57px);
    min-height: 560px;
  }
  .stage {
    display: grid;
    grid-template-rows: minmax(0, 1fr) auto auto;
    min-width: 0;
    min-height: 0;
  }
  .map {
    position: relative;
    container: board / inline-size;
    min-height: 0;
    padding: 0.4rem 1rem 0.1rem;
  }
  .sheet {
    padding: 0.75rem clamp(0.9rem, 2vw, 1.6rem) 0.8rem;
    border-top: 1px solid var(--rule);
    background: linear-gradient(180deg, rgb(26 23 54 / 0.92), rgb(17 15 36 / 0.97));
    box-shadow: 0 -18px 40px -24px #000;
  }
  .strip {
    display: none;
  }
  .rail {
    border-left: 1px solid var(--rule);
    padding: 1rem 1.1rem 1.4rem;
    display: grid;
    align-content: start;
    gap: 1.4rem;
    overflow-y: auto;
    background: linear-gradient(180deg, rgb(13 12 32 / 0.55), rgb(13 12 32 / 0.25));
  }
  .watch-note {
    margin: 0;
    font-size: 0.92rem;
    color: var(--text-2);
  }

  /* Tablet portrait: the map takes the full width; bells and standings sit in a band below. */
  @media (760px <= width < 1100px) and (orientation: portrait) {
    .layout {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: minmax(0, 1fr) auto;
    }
    .rail {
      border-left: 0;
      border-top: 1px solid var(--rule);
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
      column-gap: 1.6rem;
      max-height: 40dvh;
      padding: 0.8rem 1.2rem 1rem;
    }
    .rail-score {
      grid-column: 2;
      grid-row: 1 / span 4;
    }
  }

  /* Phone portrait: map on top, scoreboard strip, order tray as a bottom sheet. */
  @media (width < 760px) {
    .top {
      gap: 0.3rem;
      flex-wrap: nowrap;
      padding: 0.25rem 0.45rem;
      min-height: 48px;
    }
    .wordmark {
      font-size: 0.96rem;
    }
    .tide .caps {
      font-size: 0.85rem;
    }
    .tide b {
      font-size: 1.2rem;
    }
    .tide .of {
      display: none;
    }
    .you-are,
    .watching {
      display: none;
    }
    .mini-bells {
      display: block;
      margin-left: auto;
    }
    .top-actions {
      margin-left: 0;
      gap: 0.3rem;
    }
    .help {
      margin-left: 0;
      padding: 0;
      inline-size: var(--target-size);
      border: 1px solid rgb(238 231 212 / 0.25);
      font-size: 1.1rem;
    }
    .help-long {
      display: none;
    }
    .help-short {
      display: inline;
    }
    .layout {
      display: block;
      height: auto;
      min-height: 0;
    }
    .stage {
      display: block;
    }
    .map {
      width: 100%;
      padding: 0;
    }
    .strip {
      display: block;
      border-top: 1px solid var(--rule);
      background: rgb(13 12 32 / 0.6);
    }
    .strip summary {
      list-style: none;
      display: flex;
      align-items: center;
      gap: 0.4rem;
      padding: 0.35rem 0.6rem;
      min-height: 46px;
      cursor: pointer;
    }
    .strip summary::-webkit-details-marker {
      display: none;
    }
    .strip summary::after {
      content: '▾';
      color: var(--text-2);
      transition: rotate 0.2s;
    }
    .strip[open] summary::after {
      rotate: 180deg;
    }
    .strip-row {
      flex: 1;
      display: grid;
      grid-template-columns: repeat(8, 1fr);
      gap: 2px;
    }
    .strip-cell {
      display: grid;
      justify-items: center;
      font-size: 0.82rem;
      line-height: 1.1;
      padding: 2px 0;
      border-radius: 4px;
      border-bottom: 2px solid var(--c);
    }
    .strip-cell.me {
      background: rgb(235 190 90 / 0.18);
    }
    .strip-me {
      font-family: var(--font-ui);
      font-weight: 800;
      color: var(--gold);
    }
    .strip :global(.board-wrap) {
      padding: 0 0.6rem 0.6rem;
    }
    .sheet {
      position: sticky;
      bottom: 0;
      z-index: 5;
      border-radius: 14px 14px 0 0;
      border: 1px solid var(--rule);
      border-bottom: 0;
      padding: 0.7rem 0.8rem max(0.8rem, env(safe-area-inset-bottom, 0px));
    }
    .sheet::before {
      content: '';
      display: block;
      width: 38px;
      height: 4px;
      border-radius: 2px;
      background: rgb(238 231 212 / 0.25);
      margin: -0.3rem auto 0.5rem;
    }
    .rail {
      border-left: 0;
      overflow: visible;
      padding: 1rem;
    }
    .rail-bells,
    .rail-score {
      display: none;
    }
  }
  .prev-battles {
    margin-bottom: 0.35rem;
    font-size: 0.9rem;
    color: var(--text-2);
  }
  .prev-battles summary {
    cursor: pointer;
    min-height: 44px;
    display: inline-flex;
    align-items: center;
    color: var(--gold-hi);
  }
  .prev-battles .battle-list {
    margin: 0.2rem 0 0;
    padding-left: 0;
    list-style: none;
    max-height: 8rem;
    overflow-y: auto;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
</style>
