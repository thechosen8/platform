<script lang="ts">
  // Always-visible mute control (T091, FR-041): real button with state in words,
  // keyboard reachable, and at least 44 x 44 px on phones.
  interface Props {
    muted: boolean;
    ontoggle: () => void;
  }
  let { muted, ontoggle }: Props = $props();
</script>

<button
  type="button"
  class="btn ghost small sound-toggle"
  aria-pressed={!muted}
  data-sound={muted ? 'off' : 'on'}
  onclick={ontoggle}
>
  <svg class="icon" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
    <path d="M3 7.5h3.4L11 3.8v12.4l-4.6-3.7H3z" fill="currentColor" />
    {#if muted}
      <path d="M13.5 7.5l4 5m0-5l-4 5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none" />
    {:else}
      <path d="M13.8 7.2a4.2 4.2 0 0 1 0 5.6M16 4.8a7.4 7.4 0 0 1 0 10.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none" />
    {/if}
  </svg>
  <span class="label"><span class="prefix">Sound: </span>{muted ? 'Off' : 'On'}</span>
</button>

<style>
  .sound-toggle {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.35rem;
    min-height: 44px;
    min-width: 44px;
    padding: 0.25rem 0.7rem;
    white-space: nowrap;
  }
  .icon {
    flex: 0 0 auto;
  }
  @media (width < 760px) {
    .sound-toggle {
      padding: 0 0.4rem;
      gap: 0.25rem;
      height: 44px;
      font-size: 0.85rem;
    }
    .prefix {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
      border: 0;
    }
  }
</style>
