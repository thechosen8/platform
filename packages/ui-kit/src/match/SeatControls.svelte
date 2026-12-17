<script lang="ts">
  // What a player can do about their own seat, and what they are told about it (spec story 4):
  // on autopilot, a "take back control" button; while playing, "resign" behind a confirmation; after
  // a forfeit, a no-show or a resignation, the notice that a bot plays the seat and that they can keep
  // watching.
  import type { SeatInfo } from '@chosen8/protocol';
  import Icon from './Icon.svelte';
  import { takeFocus } from './focus.ts';

  interface Props {
    /** The host's state of this connection's own seat. */
    info: SeatInfo;
    /** The match is over: nothing is left to resign from or to take back. */
    over?: boolean;
    /** No command can be given now. */
    disabled?: boolean;
    /** The player asked for control back and the server accepted: it counts from the next decision. */
    reclaimed?: boolean;
    /**
     * Which part to show: the notices about the seat (with "take back control"), the "resign" control,
     * or both. A page puts the notices above the board and "resign" below it.
     */
    part?: 'all' | 'notices' | 'resign';
    /** Whether the confirmation of "resign" is open when the component is first shown. */
    confirming?: boolean;
    onreclaim: () => void;
    onresign: () => void;
  }
  let { info, over = false, disabled = false, reclaimed = false, part = 'all', confirming = false, onreclaim, onresign }: Props = $props();
  const notices = $derived(part !== 'resign');
  const resigning = $derived(part !== 'notices');
  // Whether this part has anything to show; an empty box would still take its gap in a page's layout.
  const shown = $derived(
    info.left !== null ? notices : !over && (resigning || info.controller === 'autopilot'),
  );

  // svelte-ignore state_referenced_locally
  let asking = $state(confirming);
  // Where the focus goes when one control takes the place of the one just pressed: into the question
  // when "resign" opened it, back to "resign" when an answer closed it. Nothing moves before a press.
  let moved = $state<'nowhere' | 'to-question' | 'to-resign'>('nowhere');

  function ask(): void {
    moved = 'to-question';
    asking = true;
  }

  function answer(resign: boolean): void {
    moved = 'to-resign';
    asking = false;
    if (resign) onresign();
  }
</script>

{#if shown}
  <div class="own-seat" data-own-seat={info.left ?? info.controller} data-part={part}>
    {#if info.left === 'resigned'}
      <p class="notice" role="status" data-notice="resigned">
        <Icon name="left" /> <span>You resigned. A bot plays your seat. You can keep watching.</span>
      </p>
    {:else if info.left !== null}
      <p class="notice" role="status" data-notice="forfeited">
        <Icon name="left" />
        <span>{info.left === 'noShow' ? 'You made no first move in time.' : 'You were away too long.'} A bot plays your seat. You can keep watching.</span>
      </p>
    {:else if !over}
      {#if notices && info.controller === 'autopilot'}
        <div class="notice" role="status" data-notice="autopilot">
          <Icon name="autopilot" />
          {#if reclaimed}
            <span>You are back in control from the next decision.</span>
          {:else}
            <span>Your seat is on autopilot: you missed a decision, and a stand-in answers for you.</span>
            <button type="button" {disabled} data-action="reclaim" onclick={onreclaim}>Take back control</button>
          {/if}
        </div>
      {/if}
      {#if !resigning}
        <!-- Shown by the other part. -->
      {:else if asking}
        <div class="confirm" role="group" aria-label="Resign from this match?" tabindex="-1" use:takeFocus={moved === 'to-question'}>
          <p>Resign from this match? A bot takes your seat and you are placed below everyone still playing. This cannot be undone.</p>
          <button type="button" {disabled} data-action="resign-confirm" onclick={() => answer(true)}>Yes, resign</button>
          <button type="button" data-action="resign-cancel" onclick={() => answer(false)}>Keep playing</button>
        </div>
      {:else}
        <button type="button" class="quiet" {disabled} data-action="resign" use:takeFocus={moved === 'to-resign'} onclick={ask}>Resign</button>
      {/if}
    {/if}
  </div>
{/if}

<style>
  .own-seat {
    display: grid;
    gap: 0.5rem;
    justify-items: start;
  }

  p {
    margin: 0;
  }

  .notice,
  .confirm {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 0.75rem;
    padding: 0.5rem 0.625rem;
    border: 1px solid;
    border-inline-start-width: 4px;
    border-radius: 0.25rem;
  }

  .notice {
    font-weight: 700;
  }

  .confirm p {
    flex-basis: 100%;
  }

  button {
    min-block-size: 48px;
    min-inline-size: 48px;
    padding: 0.5rem 0.875rem;
    font: inherit;
  }
</style>
