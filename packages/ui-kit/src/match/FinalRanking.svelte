<script lang="ts">
  // The final ranking (spec story 1, scenario 5): one row for each seat in the order of the places the
  // server gave. Seats with the same place share it: both rows say "2nd" and "shared", and the next
  // row says "4th".
  import Icon from './Icon.svelte';
  import SeatSymbol from './SeatSymbol.svelte';
  import { rankingRows } from './ranking.ts';
  import type { Placement } from './ranking.ts';
  import type { SeatPerson } from './seats.ts';

  interface Props {
    placements: Placement[];
    people: SeatPerson[];
  }
  let { placements, people }: Props = $props();
  const rows = $derived(rankingRows(placements, people));
</script>

<table class="ranking">
  <caption>Final ranking</caption>
  <thead>
    <tr><th scope="col">Place</th><th scope="col">Player</th></tr>
  </thead>
  <tbody>
    {#each rows as row (row.seat)}
      <tr data-seat={row.seat} data-place={row.place} class:you={row.you}>
        <td class="place">
          <span class="number">{row.placeText}</span>
          {#if row.shared}<span class="shared">shared</span>{/if}
        </td>
        <th scope="row">
          <span class="player">
            <SeatSymbol seat={row.seat} />
            <span class="name">{row.name}</span>
            {#if row.bot}<span class="chip"><Icon name="bot" /> Bot</span>{/if}
            {#if row.you}<span class="chip">You</span>{/if}
          </span>
        </th>
      </tr>
    {/each}
  </tbody>
</table>

<style>
  .ranking {
    inline-size: 100%;
    max-inline-size: 32rem;
    border-collapse: collapse;
  }

  caption {
    padding-block-end: 0.5rem;
    font-size: 1.25rem;
    font-weight: 700;
    text-align: start;
  }

  th,
  td {
    padding: 0.5rem 0.625rem;
    border-block-end: 1px solid;
    text-align: start;
    vertical-align: middle;
    font-weight: 400;
  }

  thead th {
    font-weight: 700;
    font-size: 0.875rem;
  }

  .place {
    inline-size: 7rem;
    white-space: nowrap;
  }

  .number {
    font-size: 1.125rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }

  .shared {
    margin-inline-start: 0.375rem;
    font-size: 0.875rem;
  }

  .player {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem 0.5rem;
  }

  tr.you .name {
    font-weight: 700;
  }

  .name {
    overflow-wrap: anywhere;
  }

  .chip {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0 0.5rem;
    border: 1px solid;
    border-radius: 999px;
    font-size: 0.875rem;
    font-weight: 700;
  }
</style>
