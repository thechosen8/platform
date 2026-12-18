<script lang="ts">
  import type { RecapLine } from './describe.ts';

  interface Props {
    tide: number;
    lines: RecapLine[];
    /** Read-only map spotlight callback (never modifies orders). */
    onfocusshard?: (id: number) => void;
  }
  let { tide, lines, onfocusshard }: Props = $props();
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
        {@const links = l.shards ?? (l.shard !== undefined ? [{ id: l.shard, label: 'Show on map' }] : [])}
        <li class={l.tone}>
          <span class="mark" aria-label={WORD[l.tone]}>{MARK[l.tone]}</span>
          <div class="body">
            {#if onfocusshard && links.length === 1}
              <button
                type="button"
                class="link"
                data-recap-shard={links[0]?.id}
                onclick={() => onfocusshard(links[0]!.id)}
              >{l.text}</button>
            {:else}
              <span>{l.text}</span>
              {#if onfocusshard && links.length > 1}
                <span class="shard-links">
                  {#each links as s (s.id)}
                    <button
                      type="button"
                      class="shard-pill"
                      data-recap-shard={s.id}
                      aria-label="Show {s.label} on map"
                      onclick={() => onfocusshard(s.id)}
                    >{s.label}</button>
                  {/each}
                </span>
              {/if}
            {/if}
          </div>
        </li>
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
    align-items: start;
    font-size: 0.95rem;
    line-height: 1.3;
  }
  .body {
    display: grid;
    gap: 0.25rem;
  }
  .link {
    all: unset;
    box-sizing: border-box;
    cursor: pointer;
    display: flex;
    align-items: center;
    width: 100%;
    min-height: 44px;
    padding: 0.25rem 0;
    text-align: left;
    text-decoration: underline;
    text-decoration-color: rgb(235 190 90 / 0.4);
    text-underline-offset: 2px;
  }
  .link:hover,
  .link:focus-visible {
    color: var(--gold-hi);
    text-decoration-color: var(--gold);
  }
  .link:focus-visible,
  .shard-pill:focus-visible {
    outline: 2px solid var(--gold);
    outline-offset: 2px;
    border-radius: 4px;
  }
  .shard-links {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
  }
  .shard-pill {
    cursor: pointer;
    min-height: 44px;
    min-width: 44px;
    padding: 0.25rem 0.65rem;
    border-radius: 6px;
    border: 1px solid var(--rule);
    background: rgb(235 190 90 / 0.08);
    color: var(--gold-hi);
    font: inherit;
    font-size: 0.85rem;
  }
  .shard-pill:hover {
    border-color: var(--gold);
    background: rgb(235 190 90 / 0.18);
  }
  .mark {
    font-size: 0.8rem;
    padding-top: 0.75rem;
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
