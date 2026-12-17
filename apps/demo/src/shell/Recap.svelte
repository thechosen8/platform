<script lang="ts">
  import type { RecapLine } from '../game/describe.ts';

  interface Props {
    tide: number;
    lines: RecapLine[];
  }
  let { tide, lines }: Props = $props();
  const MARK: Record<RecapLine['tone'], string> = { gain: '▲', loss: '▼', hold: '◆', tie: '=', info: '·' };
  const WORD: Record<RecapLine['tone'], string> = { gain: 'Taken', loss: 'Lost', hold: 'Held', tie: 'Tie', info: 'Note' };
</script>

<section class="recap" aria-labelledby="recap-h">
  <h2 id="recap-h" class="caps">What happened to you <span>· Tide {tide}</span></h2>
  {#if lines.length === 0}
    <p class="quiet">A quiet Tide: nobody fought over your shards.</p>
  {:else}
    <ul>
      {#each lines as l, i (i)}
        <li class={l.tone}><span class="mark" aria-label={WORD[l.tone]}>{MARK[l.tone]}</span><span>{l.text}</span></li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  h2 {
    font-size: 1.05rem;
    margin-bottom: 0.4rem;
  }
  h2 span {
    color: var(--text-3);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0.3rem;
  }
  li {
    display: grid;
    grid-template-columns: 1.2rem 1fr;
    font-size: 0.95rem;
    line-height: 1.3;
  }
  .mark {
    font-size: 0.8rem;
    padding-top: 0.15rem;
  }
  .gain .mark {
    color: #8fe3b8;
  }
  .loss .mark {
    color: #ff9f8a;
  }
  .hold .mark {
    color: var(--gold);
  }
  .tie .mark {
    color: var(--text);
  }
  .quiet {
    margin: 0;
    color: var(--text-2);
    font-size: 0.95rem;
  }
</style>
