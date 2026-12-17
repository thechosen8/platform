<script lang="ts">
  // Every seat of the match in one list: the occupant's name, the seat's own symbol, its state in a
  // word with an icon (playing, autopilot, bot, left), whether it has answered the open decision
  // (never what), its clock, and a "timed out" mark (spec FR-005, FR-012, FR-015, FR-016).
  // A bot is marked by the word "Bot" and an icon, never by colour alone.
  import type { DecisionInfo, SeatInfo } from '@chosen8/protocol';
  import Clock from './Clock.svelte';
  import Icon from './Icon.svelte';
  import type { IconName } from './Icon.svelte';
  import SeatSymbol from './SeatSymbol.svelte';
  import { seatNumber, standingOf } from './seats.ts';
  import type { SeatPerson, Standing } from './seats.ts';

  interface Props {
    people: SeatPerson[];
    /** The host's state of each seat. */
    seats: SeatInfo[];
    /** The open decision, with each asked seat's deadlines. */
    decision: DecisionInfo | null;
    /** Seats that have answered the open decision. */
    locked: number[];
    /** Seats whose time ran out in the last step. */
    timedOut: number[];
    /** The server's time now, by the clock estimate. */
    now: number;
  }
  let { people, seats, decision, locked, timedOut, now }: Props = $props();

  const ICON: Record<Standing, IconName> = { playing: 'person', autopilot: 'autopilot', bot: 'bot', left: 'left' };

  const rows = $derived(people.map((person) => {
    const asked = decision?.seats.includes(person.seat) ?? false;
    const answered = asked && locked.includes(person.seat);
    return {
      person,
      standing: standingOf(person, seats.find((entry) => entry.seat === person.seat)),
      asked,
      answered,
      clock: asked && !answered ? decision?.clocks.find((entry) => entry.seat === person.seat) : undefined,
      timedOut: timedOut.includes(person.seat),
    };
  }));
</script>

<ul class="seat-bar" aria-label="Seats">
  {#each rows as row (row.person.seat)}
    <li class="seat" class:to-answer={row.asked && !row.answered} data-seat={row.person.seat} data-state={row.standing.state}>
      <p class="who">
        <SeatSymbol seat={row.person.seat} />
        <span class="name">
          <span class="visually-hidden">{seatNumber(row.person.seat)}:</span>
          <strong>{row.person.name}</strong>
          {#if row.person.you}<span class="chip">You</span>{/if}
          {#if row.person.team !== null}<span class="team">Team {row.person.team + 1}</span>{/if}
        </span>
      </p>
      <p class="state">
        <span class="chip" data-standing={row.standing.state}><Icon name={ICON[row.standing.state]} /> {row.standing.word}</span>
        {#if row.standing.detail !== ''}<span class="detail">{row.standing.detail}</span>{/if}
      </p>
      {#if row.asked || row.timedOut}
        <p class="turn">
          {#if row.answered}
            <span class="answer" data-answer="answered"><Icon name="check" /> Answered</span>
          {:else if row.asked}
            <span class="answer" class:timed={row.clock !== undefined} data-answer="open"><Icon name="dots" /> To answer</span>
          {/if}
          {#if row.clock !== undefined}
            <Clock {now} turnEndsAt={row.clock.turnEndsAt} dueAt={row.clock.dueAt} timedOut={row.timedOut} />
          {:else if row.timedOut}
            <Clock {now} timedOut />
          {/if}
        </p>
      {/if}
    </li>
  {/each}
</ul>

<style>
  .seat-bar {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(10.5rem, 1fr));
    gap: 0.5rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .seat {
    display: grid;
    align-content: start;
    gap: 0.25rem;
    padding: 0.5rem 0.625rem;
    border: 1px solid;
    border-radius: 0.5rem;
  }

  /* A seat still to answer has a heavier edge; its words say the same. */
  .seat.to-answer {
    border-inline-start-width: 4px;
  }

  p {
    margin: 0;
  }

  .who {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .name {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.125rem 0.375rem;
    min-inline-size: 0;
    overflow-wrap: anywhere;
  }

  .state,
  .turn {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.25rem 0.5rem;
    font-size: 0.875rem;
  }

  .chip,
  .answer {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    font-size: 0.875rem;
    font-weight: 700;
  }

  .chip {
    padding: 0 0.5rem;
    border: 1px solid;
    border-radius: 999px;
  }

  .team {
    font-size: 0.875rem;
  }

  /*
   * On a phone the seats are a short list, one line each: symbol, name, the state's icon and word, the
   * answered mark and the clock. Eight seats then leave the decision on the first screen (FR-030).
   * What is taken out of sight stays in the page for a screen reader.
   */
  @media (max-width: 40rem) {
    .seat-bar {
      grid-template-columns: minmax(0, 1fr);
      gap: 0.25rem;
    }

    .seat {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0 0.5rem;
      padding: 0.125rem 0.5rem;
      border-radius: 0.375rem;
    }

    .who {
      flex: 1 1 6rem;
      min-inline-size: 0;
      gap: 0.375rem;
    }

    .state,
    .turn {
      flex-wrap: nowrap;
      gap: 0.375rem;
      font-size: 0.8125rem;
    }

    .chip,
    .answer {
      font-size: 0.8125rem;
    }

    /* The clock beside it says that the seat is still to answer; the words stay for a screen reader. */
    .detail,
    .answer.timed {
      position: absolute;
      clip-path: inset(50%);
      overflow: hidden;
      inline-size: 1px;
      block-size: 1px;
      margin: -1px;
      white-space: nowrap;
    }
  }

  .visually-hidden {
    position: absolute;
    clip-path: inset(50%);
    overflow: hidden;
    inline-size: 1px;
    block-size: 1px;
    margin: -1px;
    padding: 0;
    border: 0;
    white-space: nowrap;
  }
</style>
