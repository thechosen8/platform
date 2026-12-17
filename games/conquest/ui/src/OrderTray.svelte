<script lang="ts">
  import { MAX_DRIFT_AND_BRACE } from '@chosen8/conquest-rules';
  import type { ConquestSession } from './types.ts';
  import { placeName, sparksWord } from './describe.ts';
  import { isBraced, kindleOn } from './planner.ts';
  import { ROMAN } from './guilds.ts';
  import { tick } from 'svelte';
  import { isLastBell, multiplierOf, multiplierTag, rekindleSparks, tailwindReason, tollOn } from './rulesText.ts';

  interface Props {
    session: ConquestSession;
  }
  let { session }: Props = $props();

  const map = $derived(session.state.map);
  const me = $derived(session.me ?? 0);
  const plan = $derived(session.plan);
  const sel = $derived(session.selected);
  const selShard = $derived(sel === null ? null : session.state.shards[sel]);
  const focus = $derived(session.focusDrift);
  const focusDrift = $derived(focus ? session.orders.drifts.find((d) => d.from === focus.from && d.to === focus.to) : undefined);
  const name = (id: number): string => placeName(map, id, me);
  const shortName = (id: number): string => name(id).replace(/^your /, '');
  const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
  const selDrifts = $derived(sel === null ? [] : session.orders.drifts.filter((d) => d.from === sel));
  const inc = $derived(session.income);
  const bellAhead = $derived(session.adrift ? null : session.bellAhead);
  const fc = $derived(session.bellForecast);
  const fcCount = $derived({
    scores: fc.filter((f) => f === 'scores').length,
    dims: fc.filter((f) => f === 'dims').length,
    dim: fc.filter((f) => f === 'dim').length,
  });

  // Removing an order (or stepping a drift down to nothing) takes its button away. Keep a keyboard
  // player's place: hand the focus to the list of planned orders instead of dropping it to the page.
  let tray: HTMLDivElement | undefined = $state();
  let list: HTMLUListElement | undefined = $state();
  async function keepFocus(act: () => void): Promise<void> {
    const had = tray !== undefined && tray.contains(document.activeElement);
    act();
    if (!had) return;
    await tick();
    const a = document.activeElement;
    if (!a || a === document.body || !a.isConnected) list?.focus();
  }
</script>

<div class="tray" aria-label="Orders for this Tide" bind:this={tray}>
  {#if bellAhead !== null}
    <div class="bell-ahead" role="note">
      <p class="ba-title"><span class="caps">Bell {ROMAN[bellAhead - 1]}{isLastBell(bellAhead) ? ', the last,' : ''}</span> rings at the end of this Tide{multiplierOf(session.rules, bellAhead) !== 1 ? ` and counts ${multiplierTag(session.rules, bellAhead)}` : ''}.</p>
      <p class="ba-keys">
        <span class="k"><i class="fc">★</i> <b>{fcCount.scores}</b> score</span>
        {#if tollOn(session.rules)}<span class="k"><i class="fc">◐</i> <b>{fcCount.dims}</b> score, then go Dim in the toll</span>{/if}
        <span class="k" class:warn={fcCount.dim > 0}><i class="fc off">⊘</i> <b>{fcCount.dim}</b> Dim, score nothing</span>
        <span class="if">with these orders, if nobody attacks</span>
      </p>
    </div>
  {/if}
  <div class="editor">
    {#if session.adrift}
      <p class="adrift"><b>You are Adrift:</b> all your lanterns are out. Tap a highlighted shard to Rekindle your {rekindleSparks(session.rules)} sparks there.</p>
      {#if session.orders.rekindle}
        <p class="sel-title">Rekindle on {name(session.orders.rekindle.shard)}</p>
      {/if}
    {:else if sel !== null && selShard}
      <div class="sel-head">
        <p class="sel-title">{cap(name(sel))}</p>
        <p class="sel-sub">{sparksWord(selShard.sparks)}{kindleOn(session.orders, sel) ? `, ${selShard.sparks + kindleOn(session.orders, sel)} after kindling` : ''}</p>
        <button class="btn ghost small done" onclick={() => session.deselect()}>Done</button>
      </div>
      <div class="controls">
        <div class="stepper" role="group" aria-label="Kindle">
          <span class="step-label">Kindle</span>
          <button class="btn icon" aria-label="Kindle one fewer" disabled={!session.canKindle(sel, -1)} onclick={() => session.kindle(sel, -1)}>−</button>
          <output class="count" aria-live="polite">{kindleOn(session.orders, sel)}</output>
          <button class="btn icon" aria-label="Kindle one more" disabled={!session.canKindle(sel, 1)} onclick={() => session.kindle(sel, 1)}>+</button>
        </div>
        <button class="btn toggle" aria-pressed={isBraced(session.orders, sel)} onclick={() => session.toggleBrace(sel)}>
          <span class="box" aria-hidden="true"></span> Brace
        </button>
        {#if focus && focusDrift}
          <div class="stepper drift" role="group" aria-label="Drift to {name(focus.to)}">
            <span class="step-label">Drift to {shortName(focus.to)}</span>
            <button class="btn icon" aria-label="Drift one fewer" onclick={() => keepFocus(() => session.driftBy(focus.from, focus.to, -1))}>−</button>
            <output class="count" aria-live="polite">{focusDrift.count}</output>
            <button class="btn icon" aria-label="Drift one more" disabled={!session.canDrift(focus.from, focus.to, 1)} onclick={() => session.driftBy(focus.from, focus.to, 1)}>+</button>
          </div>
        {:else}
          <p class="hint">{selDrifts.length ? 'Tap a drift target again to resize it.' : 'Tap a ringed linked shard to drift there.'}</p>
        {/if}
      </div>
    {:else}
      <p class="hint lead">Tap one of your lanterns to give it orders, or press <b>Suggest</b> for a sensible plan.</p>
    {/if}

    <ul class="chips" aria-label="Planned orders" tabindex="-1" bind:this={list}>
      {#each session.orders.kindles as k (k.shard)}
        <li class="chip kindle"><span>Kindle +{k.count} · {name(k.shard)}</span><button aria-label="Remove kindle on {name(k.shard)}" onclick={() => keepFocus(() => session.removeKindle(k.shard))}>×</button></li>
      {/each}
      {#each session.orders.drifts as d (d.from * 64 + d.to)}
        <li class="chip drift"><span>Drift {d.count} · {name(d.from)} → {name(d.to)}</span><button aria-label="Remove drift from {name(d.from)} to {name(d.to)}" onclick={() => keepFocus(() => session.removeDrift(d.from, d.to))}>×</button></li>
      {/each}
      {#each session.orders.braces as b (b.shard)}
        <li class="chip brace"><span>Brace · {name(b.shard)}</span><button aria-label="Remove brace on {name(b.shard)}" onclick={() => keepFocus(() => session.removeBrace(b.shard))}>×</button></li>
      {/each}
      {#if session.orders.kindles.length + session.orders.drifts.length + session.orders.braces.length === 0}
        <li class="empty">No orders yet.</li>
      {/if}
    </ul>
  </div>

  <div class="side">
    <div class="meters">
      <div class="meter">
        <span class="label caps">Income</span>
        <span class="pips" role="img" aria-label="{plan?.left ?? 0} of {plan?.income ?? 0} sparks of income left">
          {#each Array.from({ length: plan?.income ?? 0 }, (_, i) => i) as i (i)}
            <span class="pip" class:spent={i >= (plan?.left ?? 0)}></span>
          {/each}
        </span>
        <span class="val">{plan?.left ?? 0}<small>/{plan?.income ?? 0}</small></span>
      </div>
      <div class="meter">
        <span class="label caps">Drift &amp; Brace</span>
        <span class="slots" role="img" aria-label="{plan?.actions ?? 0} of {MAX_DRIFT_AND_BRACE} Drift and Brace orders used">
          {#each Array.from({ length: MAX_DRIFT_AND_BRACE }, (_, i) => i) as i (i)}
            <span class="slot" class:used={i < (plan?.actions ?? 0)}></span>
          {/each}
        </span>
        <span class="val">{plan?.actions ?? 0}<small>/{MAX_DRIFT_AND_BRACE}</small></span>
      </div>
      {#if inc && !session.adrift}
        <p class="income-src" aria-label="Income {inc.total}: where it comes from">
          <span>{inc.base} base</span>
          <span>+{inc.fromShards} for {inc.countedShards} shard{inc.countedShards === 1 ? '' : 's'}</span>
          {#if inc.fromReaches}<span>+{inc.fromReaches} Reach</span>{/if}
          {#if inc.fromHeartring}<span>+{inc.fromHeartring} Heartring</span>{/if}
          {#if inc.catchUp}<span class="tailwind">+{inc.catchUp} Tailwind</span>{/if}
        </p>
        {#if inc.catchUp}
          <p class="tailwind-note" role="note">{tailwindReason(inc.catchUp)}</p>
        {/if}
      {/if}
    </div>
    <div class="actions">
      <button class="btn" onclick={() => session.suggest()}>Suggest</button>
      <button class="btn ghost" disabled={session.orders.kindles.length + session.orders.drifts.length + session.orders.braces.length === 0 && !session.orders.rekindle} onclick={() => session.clearOrders()}>Clear</button>
      <button class="btn primary lock" onclick={() => session.lockIn()}>Lock in</button>
    </div>
  </div>
  <p class="notice" role="status" aria-live="polite" class:show={!!session.notice}>{session.notice ?? ''}</p>
</div>

<style>
  .tray {
    position: relative;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 0.5rem 1.6rem;
    align-items: start;
  }
  .editor {
    min-width: 0;
    display: grid;
    gap: 0.5rem;
  }
  .side {
    display: grid;
    gap: 0.7rem;
    align-content: start;
  }
  .meters {
    display: grid;
    grid-template-columns: auto auto;
    gap: 1.2rem;
  }
  .bell-ahead {
    grid-column: 1 / -1;
    padding: 0.4rem 0.75rem;
    border-radius: 8px;
    border: 1px solid rgb(235 190 90 / 0.55);
    background: linear-gradient(90deg, rgb(235 190 90 / 0.14), rgb(235 190 90 / 0.04));
  }
  .bell-ahead p {
    margin: 0;
  }
  .ba-title .caps {
    color: var(--gold-hi);
  }
  .ba-keys {
    display: flex;
    flex-wrap: wrap;
    gap: 0.1rem 1rem;
    font-size: 0.92rem;
    color: var(--text-2);
  }
  .ba-keys .k {
    white-space: nowrap;
  }
  .ba-keys b {
    color: var(--text);
  }
  .ba-keys .warn b {
    color: #ffb4a3;
  }
  .ba-keys .if {
    color: var(--text-3);
    font-style: italic;
  }
  .fc {
    font-style: normal;
    color: var(--gold);
  }
  .fc.off {
    color: var(--text-3);
  }
  .income-src {
    grid-column: 1 / -1;
    margin: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 0 0.45rem;
    font-size: 0.85rem;
    color: var(--text-2);
  }
  .tailwind {
    color: #9fe3ff;
    font-weight: 700;
  }
  .tailwind-note {
    margin: 0.15rem 0 0;
    font-size: 0.8rem;
    color: #b8ecff;
    line-height: 1.3;
  }
  .meter {
    display: grid;
    grid-template-columns: auto auto;
    gap: 0.15rem 0.45rem;
    align-items: center;
  }
  .label {
    grid-column: 1 / -1;
  }
  .label {
    font-size: 0.85rem;
  }
  .pips,
  .slots {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    max-width: 9rem;
  }
  .pip {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: radial-gradient(circle at 40% 35%, #fff7dc, var(--gold) 60%, #b8852a);
    box-shadow: 0 0 8px rgb(235 190 90 / 0.6);
  }
  .pip.spent {
    background: transparent;
    box-shadow: none;
    border: 1.5px solid rgb(235 190 90 / 0.45);
  }
  .slot {
    width: 11px;
    height: 11px;
    rotate: 45deg;
    border: 1.5px solid rgb(238 231 212 / 0.5);
    margin: 2px;
  }
  .slot.used {
    background: var(--text);
    border-color: var(--text);
  }
  .val {
    font-weight: 800;
    font-size: 1.05rem;
    font-variant-numeric: tabular-nums;
  }
  .val small {
    font-weight: 500;
    font-size: 0.85rem;
    color: var(--text-2);
  }
  .actions {
    display: grid;
    grid-template-columns: auto auto 1fr;
    gap: 0.35rem;
  }
  .actions .lock {
    font-size: 1.1rem;
    min-block-size: 46px;
    min-width: 9rem;
  }
  .sel-head {
    display: flex;
    align-items: baseline;
    gap: 0.6rem;
    flex-wrap: wrap;
  }
  .sel-title {
    margin: 0;
    font-family: var(--font-display);
    font-size: 1.35rem;
    color: var(--gold-hi);
    line-height: 1.1;
  }
  .sel-sub {
    margin: 0;
    color: var(--text-2);
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 0.8rem;
  }
  .stepper {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0.1rem 0.15rem 0.1rem 0.75rem;
    border-radius: 999px;
    background: rgb(238 231 212 / 0.06);
    border: 1px solid rgb(238 231 212 / 0.14);
  }
  .stepper.drift {
    border-color: rgb(235 190 90 / 0.55);
    background: rgb(235 190 90 / 0.08);
  }
  .step-label {
    font-weight: 700;
    margin-right: 0.2rem;
  }
  .count {
    min-width: 1.6rem;
    text-align: center;
    font-weight: 800;
    font-size: 1.15rem;
    font-variant-numeric: tabular-nums;
  }
  .toggle .box {
    width: 14px;
    height: 14px;
    border: 1.5px solid currentColor;
    border-radius: 3px;
  }
  .toggle[aria-pressed='true'] {
    background: rgb(246 234 208 / 0.16);
    border-color: var(--paper);
  }
  .toggle[aria-pressed='true'] .box {
    background: var(--paper);
    box-shadow: inset 0 0 0 2px #1b1834;
  }
  .hint {
    margin: 0;
    color: var(--text-2);
  }
  .hint.lead {
    font-size: 1.08rem;
    padding: 0.4rem 0 0.2rem;
  }
  .hint b {
    color: var(--text);
  }
  .adrift {
    margin: 0;
  }
  .adrift b {
    color: var(--gold-hi);
  }
  .chips {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 0.1rem;
    padding-left: 0.7rem;
    border-radius: 999px;
    font-size: 0.9rem;
    font-weight: 500;
    white-space: nowrap;
    background: rgb(238 231 212 / 0.07);
    border: 1px solid rgb(238 231 212 / 0.18);
  }
  .chip.drift {
    border-color: rgb(235 190 90 / 0.5);
  }
  .chip.brace {
    border-color: rgb(246 234 208 / 0.55);
    border-style: dashed;
  }
  .chip button {
    border: 0;
    background: none;
    cursor: pointer;
    color: var(--text-2);
    font-size: 1.1rem;
    /* A 44 x 44 px target (FR-013); the glyph stays small. */
    min-width: 44px;
    min-height: 44px;
    border-radius: 999px;
  }
  .chips:focus-visible {
    outline: 2px solid var(--gold);
    outline-offset: 3px;
    border-radius: 8px;
  }
  .chip button:hover {
    color: var(--text);
    background: rgb(238 231 212 / 0.1);
  }
  .empty {
    color: var(--text-3);
    font-size: 0.9rem;
    font-style: italic;
    min-height: 46px;
    display: flex;
    align-items: center;
  }
  /* Refusals float above the tray so they never push the layout. */
  .notice {
    position: absolute;
    left: 0;
    bottom: calc(100% + 1.1rem);
    margin: 0;
    padding: 0.45rem 0.9rem;
    border-radius: 8px;
    background: #3a1f2a;
    border: 1px solid #ff9f8a;
    color: #ffe1d8;
    font-weight: 500;
    box-shadow: 0 10px 30px -10px #000;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.2s;
  }
  .notice.show {
    opacity: 1;
  }

  /* Phone: a compact bottom sheet. */
  @media (width < 760px) {
    .tray {
      grid-template-columns: 1fr;
      gap: 0.45rem;
    }
    .side {
      display: contents;
    }
    .bell-ahead {
      grid-row: 1;
      padding: 0.3rem 0.6rem;
    }
    .ba-keys {
      font-size: 0.85rem;
    }
    .meters {
      grid-row: 2;
      grid-template-columns: 1fr 1fr;
      gap: 0.5rem;
    }
    .meter {
      grid-template-columns: auto auto;
      gap: 0.1rem 0.4rem;
    }
    .label {
      grid-column: 1 / -1;
      font-size: 0.78rem;
    }
    .pip {
      width: 10px;
      height: 10px;
    }
    .actions {
      grid-template-columns: 1fr 0.8fr 1.5fr;
      min-width: 0;
    }
    .actions .lock {
      grid-column: auto;
    }
    .sel-title {
      font-size: 1.12rem;
    }
    .sel-sub {
      font-size: 0.9rem;
    }
    .done {
      margin-left: auto;
    }
    .hint {
      font-size: 0.92rem;
    }
    .hint.lead {
      font-size: 0.98rem;
      padding: 0;
    }
    .stepper {
      padding-left: 0.6rem;
    }
    .chips {
      flex-wrap: nowrap;
      overflow-x: auto;
      scrollbar-width: none;
    }
    .chip {
      font-size: 0.85rem;
    }
    .notice {
      bottom: calc(100% + 0.8rem);
      right: 0;
    }
  }
</style>
