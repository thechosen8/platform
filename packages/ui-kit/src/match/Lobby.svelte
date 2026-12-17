<script lang="ts">
  // The waiting room as the server last described it (`lobby.state`): the room's code, each seat with
  // who sits there, a seat to take, and for the host the bots, removing a player and the start.
  // The game's own settings (variant, pace) are the page's to offer; it hands them in as `settings`.
  import type { LobbyState } from '@chosen8/protocol';
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import SeatSymbol from './SeatSymbol.svelte';
  import { seatNumber } from './seats.ts';
  import type { BotChoice } from './types.ts';

  interface Props {
    lobby: LobbyState;
    /** The bot levels of the game, weakest first; without them the host cannot add a bot here. */
    bots?: readonly BotChoice[];
    /** What the server said to the last command it refused, in the reader's words. */
    notice?: string | null;
    /** No command can be given now (the connection is down). */
    disabled?: boolean;
    /** The game's settings, for the host to change. */
    settings?: Snippet | undefined;
    onseat: (seat: number) => void;
    onleave: () => void;
    onbot: (seat: number, botId: string | null) => void;
    onremove: (userId: string) => void;
    onstart: () => void;
  }
  let { lobby, bots = [], notice = null, disabled = false, settings, onseat, onleave, onbot, onremove, onstart }: Props = $props();
  // Its own on every instance: two lobbies on one page do not share an id.
  const uid = $props.id();
  const hintId = `${uid}-start-hint`;

  const you = $derived(lobby.you);
  const free = $derived(lobby.seats.filter((seat) => seat.occupant === null).length);
  const canSit = $derived(!you.removed);
</script>

<section class="lobby" aria-label="Room lobby">
  <header>
    <h2>Waiting room</h2>
    <p class="code">Room code <strong data-testid="room-code">{lobby.code}</strong></p>
  </header>

  {#if you.removed}
    <p class="notice" role="status" data-notice="removed">The host removed you from this room. You cannot take a seat in it.</p>
  {:else if you.seat === null}
    <p class="hint">{free > 0 ? 'Take a free seat to play.' : lobby.spectatorsAllowed ? 'Every seat is taken. You can watch once the match starts.' : 'Every seat is taken.'}</p>
  {/if}
  {#if notice !== null}
    <p class="notice" role="alert" data-notice="refusal">{notice}</p>
  {/if}

  <ol class="seats" aria-label="Seats">
    {#each lobby.seats as entry (entry.seat)}
      {@const occupant = entry.occupant}
      {@const mine = you.seat === entry.seat}
      <li class="seat" data-seat={entry.seat}>
        <p class="who">
          <SeatSymbol seat={entry.seat} />
          <span class="name">
            <span class="number">{seatNumber(entry.seat)}{entry.team === null ? '' : `, team ${entry.team + 1}`}</span>
            {#if occupant === null}
              <span class="empty">Empty</span>
            {:else if occupant.kind === 'bot'}
              <strong>{occupant.label}</strong>
              <span class="chip"><Icon name="bot" /> Bot</span>
            {:else}
              <strong>{occupant.handle}</strong>
              {#if mine}<span class="chip">You</span>{/if}
            {/if}
          </span>
        </p>
        <div class="controls">
          {#if occupant === null}
            {#if canSit}
              <button type="button" {disabled} data-action="sit" onclick={() => onseat(entry.seat)}>
                {you.seat === null ? 'Sit here' : 'Move here'}<span class="visually-hidden">, {seatNumber(entry.seat)}</span>
              </button>
            {/if}
            {#if you.host}
              {#each bots as bot (bot.id)}
                <button type="button" {disabled} data-action="add-bot" data-bot={bot.id} onclick={() => onbot(entry.seat, bot.id)}>
                  Add bot: {bot.label}<span class="visually-hidden"> on {seatNumber(entry.seat)}</span>
                </button>
              {/each}
            {/if}
          {:else if occupant.kind === 'bot'}
            {#if you.host}
              <button type="button" {disabled} data-action="clear-bot" onclick={() => onbot(entry.seat, null)}>
                Remove bot<span class="visually-hidden"> from {seatNumber(entry.seat)}</span>
              </button>
            {/if}
          {:else if mine}
            <button type="button" {disabled} data-action="leave" onclick={onleave}>Leave seat</button>
          {:else if you.host}
            <button type="button" {disabled} data-action="remove" onclick={() => onremove(occupant.userId)}>
              Remove {occupant.handle}
            </button>
          {/if}
        </div>
      </li>
    {/each}
  </ol>

  {#if you.host}
    {#if settings !== undefined}
      <div class="settings">{@render settings()}</div>
    {/if}
    <div class="start">
      <button type="button" class="primary" disabled={disabled || free > 0} data-action="start" aria-describedby={free > 0 ? hintId : undefined} onclick={onstart}>
        Start the match
      </button>
      {#if free > 0}
        <p id={hintId} class="hint">
          {free === 1 ? 'One seat is still empty.' : `${free} seats are still empty.`} Every seat must be taken, by a player or a bot, before the match can start.
        </p>
      {/if}
    </div>
  {:else}
    <p class="hint">The host starts the match once every seat is taken.</p>
  {/if}
  <p class="hint">{lobby.spectatorsAllowed ? 'Anyone with the link can watch this match.' : 'Spectators are off for this match.'}</p>
</section>

<style>
  .lobby {
    display: grid;
    gap: 0.75rem;
  }

  header {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.25rem 1rem;
  }

  h2 {
    margin: 0;
    font-size: 1.25rem;
  }

  p {
    margin: 0;
  }

  .code strong {
    font-size: 1.25rem;
    letter-spacing: 0.12em;
    font-variant-numeric: tabular-nums;
  }

  .seats {
    display: grid;
    gap: 0.5rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .seat {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem 1rem;
    padding: 0.5rem 0.625rem;
    border: 1px solid;
    border-radius: 0.5rem;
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
    gap: 0.125rem 0.5rem;
    overflow-wrap: anywhere;
  }

  .number {
    font-size: 0.875rem;
  }

  .empty {
    font-style: italic;
  }

  .controls {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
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

  .start {
    display: grid;
    gap: 0.375rem;
    justify-items: start;
  }

  .hint {
    font-size: 0.875rem;
  }

  .notice {
    padding: 0.375rem 0.5rem;
    border: 1px solid;
    border-inline-start-width: 4px;
    border-radius: 0.25rem;
    font-weight: 700;
  }

  button {
    min-block-size: 48px;
    min-inline-size: 48px;
    padding: 0.5rem 0.875rem;
    font: inherit;
  }

  button.primary {
    padding-inline: 1.25rem;
    font-weight: 700;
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
