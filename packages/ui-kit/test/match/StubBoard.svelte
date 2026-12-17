<script lang="ts">
  // A stand-in for a game's board: it writes down what the shell handed it, so a test can read it.
  import type { GameBoardProps } from '../../src/match/types.ts';

  let { view, seat, people, decision, locked, mine, events, step, canAct, pending, refusal, onaction }: GameBoardProps = $props();
</script>

<div
  data-stub-board
  data-seat={seat === null ? 'none' : seat}
  data-can-act={canAct}
  data-pending={pending}
  data-step={step}
  data-mine={JSON.stringify(mine)}
  data-view={JSON.stringify(view)}
  data-locked={locked.join(',')}
  data-events={events.length}
  data-people={people.map((person) => person.name).join(',')}
  data-decision={decision === null ? 'none' : decision.step}
  data-refusal={refusal === null ? 'none' : refusal.code}
>
  {#if canAct}<button type="button" onclick={() => onaction({ stub: true })}>Act</button>{/if}
</div>
