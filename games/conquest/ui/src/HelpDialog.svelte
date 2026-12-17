<script lang="ts">
  import type { RuleParams } from '@chosen8/conquest-rules';
  import {
    MAX_DRIFT_AND_BRACE,
    SPARK_CAP,
    bellRhythm,
    braceRule,
    incomeRule,
    numberWord,
    scoringRule,
    tailwindRule,
    tidesIn,
    tollRule,
  } from './rulesText.ts';

  interface Props {
    open: boolean;
    params: RuleParams;
    onclose: () => void;
  }
  let { open, params, onclose }: Props = $props();
  let dlg: HTMLDialogElement | undefined = $state();

  $effect(() => {
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    if (!open && dlg.open) dlg.close();
  });
</script>

<dialog bind:this={dlg} onclose={onclose} {...({ closedby: 'any' } as Record<string, string>)} aria-labelledby="help-h">
  <div class="inner">
    <header>
      <h2 id="help-h">How to play</h2>
      <button class="btn icon ghost" aria-label="Close" onclick={() => dlg?.close()}>×</button>
    </header>
    <p>You lead the <b>Tidelamp</b> guild (wave sigil, bottom of the map). Each Tide, plan your orders, then press <b>Lock in</b>. All eight guilds' orders resolve at the same moment.</p>
    <dl>
      <dt>Income</dt>
      <dd>{incomeRule(params)} {tailwindRule(params) ?? ''} Unspent income is lost.</dd>
      <dt>Kindle</dt>
      <dd>Spend income to add sparks to a shard you hold (at most {SPARK_CAP} on a shard).</dd>
      <dt>Drift</dt>
      <dd>Select your shard, then a linked shard, to send sparks along the link. The biggest force takes a shard and keeps the difference over the runner-up. Defenders get +1.</dd>
      <dt>Brace</dt>
      <dd>{braceRule(params)}</dd>
      <dt>Limits</dt>
      <dd>At most {MAX_DRIFT_AND_BRACE} Drift and Brace orders per Tide. Equal top forces all perish and the shard keeps its owner (a tied owner goes Dim).</dd>
      <dt>Bells and Glow</dt>
      <dd>A Bell rings {bellRhythm(params)}: {scoringRule(params)} Most Glow after {numberWord(tidesIn(params))} Tides wins.</dd>
      {#if tollRule(params)}
        <dt>The toll</dt>
        <dd>{tollRule(params)} On a Bell Tide the map marks your shards: <span class="fc">★</span> scores, <span class="fc">◐</span> scores then goes Dim, <span class="fc off">⊘</span> Dim, scores nothing.</dd>
      {/if}
      <dt>Battle results</dt>
      <dd>Each fought shard gets a chip: the winner's sigil, <i>took</i> or <i>held</i>, the losers' sigils, and the sparks left. A gold rim means the shard changed hands, a dashed rim a tie. Hover or tap a chip for the full sentence; on a phone, other guilds' battles show as small badges.</dd>
      <dt>Adrift</dt>
      <dd>Lose every shard and you are Adrift, not out: Rekindle your base income on a highlighted shard.</dd>
      <dt>Keyboard</dt>
      <dd><kbd>Tab</kbd> reaches the map as one stop; <kbd>←</kbd> <kbd>↑</kbd> <kbd>→</kbd> <kbd>↓</kbd> move between shards; <kbd>Enter</kbd> or <kbd>Space</kbd> selects a shard or a drift target. On a shard: <kbd>K</kbd> kindles one more spark, <kbd>D</kbd> starts a drift from it or drifts to it, <kbd>B</kbd> braces it or lifts the Brace, and <kbd>R</kbd> rekindles there while you are Adrift. <kbd>Tab</kbd> then moves on to the order controls (the Drift amount, removing an order) and Lock in; <kbd>Esc</kbd> deselects or closes a battle note.</dd>
    </dl>
    <p class="note">This demo has no timer. Online, each Tide will run on a short timer.</p>
  </div>
</dialog>

<style>
  dialog {
    max-width: min(36rem, calc(100vw - 2rem));
    max-height: calc(100dvh - 2rem);
    padding: 0;
    border: 1px solid var(--rule);
    border-radius: 6px;
    background: linear-gradient(180deg, #1f1c40, #15132e);
    color: var(--text);
    box-shadow: 0 30px 80px -20px #000;
  }
  dialog::backdrop {
    background: rgb(8 7 20 / 0.7);
  }
  .inner {
    padding: 1.3rem 1.5rem 1.5rem;
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  h2 {
    font-size: 1.8rem;
    color: var(--gold-hi);
  }
  dl {
    display: grid;
    grid-template-columns: 7.5rem 1fr;
    gap: 0.5rem 1rem;
    margin: 1rem 0;
  }
  dt {
    font-family: var(--font-caps);
    color: var(--gold);
  }
  kbd {
    font-family: var(--font-ui);
    font-size: 0.85em;
    padding: 0 0.35em;
    border: 1px solid rgb(238 231 212 / 0.35);
    border-bottom-width: 2px;
    border-radius: 4px;
  }
  .fc {
    color: var(--gold);
  }
  .fc.off {
    color: var(--text-3);
  }
  dd {
    margin: 0;
    color: var(--text-2);
  }
  .note {
    font-size: 0.95rem;
    color: var(--text-2);
    border-top: 1px solid var(--rule);
    padding-top: 0.8rem;
    margin-bottom: 0;
  }
  @media (width < 520px) {
    dl {
      grid-template-columns: 1fr;
      gap: 0.1rem;
    }
    dd {
      margin-bottom: 0.5rem;
    }
  }
</style>
