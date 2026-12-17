<script lang="ts">
  // One clock of a match page, in words and digits (spec FR-015; story 2). Given a seat's two
  // deadlines it shows the turn time left and the bank left; given `startsAt` it shows the countdown
  // before the start; given `timedOut` it shows that mark. Every state has its word: nothing here is
  // told by colour.
  //
  // `now` is the server's time by the clock estimate (clock.ts), handed in by the shell, which ticks.
  import Icon from './Icon.svelte';
  import { formatRemaining, spokenRemaining } from './clock.ts';

  interface Props {
    /** The server's time now, in epoch milliseconds. */
    now: number;
    /** A seat's clock: when its free turn time ends, and when turn time and bank are both gone. */
    turnEndsAt?: number;
    dueAt?: number;
    /** The countdown: when the match starts. */
    startsAt?: number;
    /** The seat's time ran out in the last step and the stand-in answered for it. */
    timedOut?: boolean;
  }
  let { now, turnEndsAt, dueAt, startsAt, timedOut = false }: Props = $props();

  const seat = $derived(turnEndsAt === undefined || dueAt === undefined ? null : { turnEndsAt: Math.min(turnEndsAt, dueAt), dueAt });
  const turn = $derived(seat === null ? 0 : Math.max(0, seat.turnEndsAt - now));
  const bank = $derived(seat === null ? 0 : Math.max(0, seat.dueAt - Math.max(now, seat.turnEndsAt)));
  const usingBank = $derived(seat !== null && turn === 0 && bank > 0);
  const timeUp = $derived(seat !== null && now >= seat.dueAt);
</script>

{#if startsAt !== undefined}
  <span class="clock" role="timer" data-clock="countdown" aria-label={`Starts in ${spokenRemaining(startsAt - now)}`}>
    <Icon name="clock" />
    <span>Starts in <span class="time">{formatRemaining(startsAt - now)}</span></span>
  </span>
{/if}

{#if seat !== null}
  <span class="clock" role="timer" data-clock="seat" aria-label={`Turn time ${spokenRemaining(turn)}, bank ${spokenRemaining(bank)}`}>
    <span class="part"><span class="what">Turn</span> <span class="time" data-part="turn">{formatRemaining(turn)}</span></span>
    <span class="part"><span class="what">Bank</span> <span class="time" data-part="bank">{formatRemaining(bank)}</span></span>
    {#if timeUp}
      <span class="note">time is up</span>
    {:else if usingBank}
      <span class="note">using the bank</span>
    {/if}
  </span>
{/if}

{#if timedOut}
  <span class="mark" data-mark="timed-out"><Icon name="timeout" /> Timed out</span>
{/if}

<style>
  .clock {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.125rem 0.625rem;
    font-size: 0.875rem;
  }

  .what {
    font-weight: 700;
  }

  .time {
    font-variant-numeric: tabular-nums;
  }

  .note {
    font-style: italic;
  }

  .mark {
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
