<script lang="ts">
  // The chat of one channel (spec story 7; contracts/realtime-protocol.md section 8). A message is a
  // quick phrase: the buttons hold the ids, the text beside each id is this client's own, and only the
  // id is handed back to be sent. New lines are announced politely by the log, which never takes the
  // focus; every phrase is a button, so all of it works by keyboard.
  import { QUICK_PHRASES } from '@chosen8/protocol';
  import type { ChatChannel, QuickPhrase } from '@chosen8/protocol';
  import SeatSymbol from './SeatSymbol.svelte';
  import type { ChatLine } from './socket.ts';
  import { PHRASE_TEXT } from './text.ts';

  interface Props {
    /** The channel of this connection: players talk to the table, spectators among themselves. */
    channel: ChatChannel;
    /** The lines of that channel, oldest first. */
    lines: ChatLine[];
    /** The server asked this sender to slow down. */
    slowDown?: boolean;
    /** Nothing can be sent now (no connection). */
    disabled?: boolean;
    /** Called with the id of the phrase to send. */
    onsend: (phrase: QuickPhrase) => void;
  }
  let { channel, lines, slowDown = false, disabled = false, onsend }: Props = $props();

  const title = $derived(channel === 'players' ? 'Table chat' : 'Spectator chat');
  const shown = $derived(lines.filter((line) => line.channel === channel));
</script>

<section class="chat" aria-label={title} data-channel={channel}>
  <h2>{title}</h2>
  <p class="about">
    {channel === 'players' ? 'Quick phrases to the players at the table.' : 'Quick phrases among spectators. Players do not see them.'}
  </p>
  <ol class="lines" role="log" aria-live="polite" aria-relevant="additions" aria-label={`${title} messages`}>
    <!-- Keyed by the line's own number: at the cap a new line is a new element, so the log announces it. -->
    {#each shown as line (line.key)}
      <li data-line={line.key}>
        {#if line.from.seat !== null}<SeatSymbol seat={line.from.seat} size={20} />{/if}
        <span class="from">{line.from.handle}:</span>
        <span class="said">{PHRASE_TEXT[line.phrase]}</span>
      </li>
    {:else}
      <li class="none">No messages yet.</li>
    {/each}
  </ol>
  {#if slowDown}
    <p class="notice" role="status" data-notice="slow-down">Slow down: you are sending messages too fast. Try again in a moment.</p>
  {/if}
  <div class="phrases" role="group" aria-label="Send a quick phrase">
    {#each QUICK_PHRASES as phrase (phrase)}
      <button type="button" data-phrase={phrase} {disabled} onclick={() => onsend(phrase)}>{PHRASE_TEXT[phrase]}</button>
    {/each}
  </div>
</section>

<style>
  .chat {
    display: grid;
    gap: 0.5rem;
    padding: 0.75rem;
    border: 1px solid;
    border-radius: 0.5rem;
  }

  h2 {
    margin: 0;
    font-size: 1rem;
  }

  p {
    margin: 0;
  }

  .about {
    font-size: 0.875rem;
  }

  .lines {
    display: grid;
    gap: 0.25rem;
    max-block-size: 12rem;
    margin: 0;
    padding: 0;
    overflow-y: auto;
    list-style: none;
  }

  .lines li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.375rem;
    overflow-wrap: anywhere;
  }

  .from {
    font-weight: 700;
  }

  .none {
    font-size: 0.875rem;
    font-style: italic;
  }

  .notice {
    padding: 0.375rem 0.5rem;
    border: 1px solid;
    border-inline-start-width: 4px;
    border-radius: 0.25rem;
    font-weight: 700;
  }

  .phrases {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  button {
    min-block-size: 48px;
    min-inline-size: 48px;
    padding: 0.5rem 0.875rem;
    font: inherit;
  }
</style>
