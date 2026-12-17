<script lang="ts">
  import { renderAvatar } from '@chosen8/ui-kit/avatar';
  import type { Snippet } from 'svelte';
  import type { LayoutData } from './$types';

  let { data, children }: { data: LayoutData; children: Snippet } = $props();

  const identity = $derived(data.identity);
  // The picture is decoration here: the handle is written next to it. `renderAvatar` puts nothing
  // of the seed or the handle into its markup but one checked letter (packages/ui-kit).
  const avatar = $derived(identity === null ? '' : renderAvatar({ seed: identity.avatarSeed, handle: identity.handle ?? '', size: 40 }));
</script>

<header class="site-header">
  <a class="site-name" href="/">CHOSEN8</a>
  {#if identity !== null}
    <p class="identity" data-testid="identity-badge">
      <span class="avatar">{@html avatar}</span>
      <span class="who">
        <span class="visually-hidden">Playing as</span>
        <span data-testid="identity-handle">{identity.handle ?? 'Signed in'}</span>
        {#if identity.isGuest}
          <!-- Text, not colour alone, says this is a guest (spec FR-004). -->
          <span class="marker" data-testid="guest-marker">Guest</span>
        {/if}
      </span>
    </p>
  {/if}
</header>

{#if identity?.isGuest}
  <!-- The form behind this link is a later task (T044, `/signup` from a guest session). -->
  <p class="save-progress" data-testid="save-progress">
    You are playing as a guest. <a href="/signup">Save your progress</a> by creating an account.
  </p>
{/if}

{@render children()}

<style>
  :global(body) {
    margin: 0;
    font-family: system-ui, sans-serif;
    line-height: 1.5;
  }

  .site-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem 1rem;
    padding: 0.5rem 1rem;
    border-block-end: 1px solid;
  }

  .site-name {
    display: inline-flex;
    align-items: center;
    min-block-size: 48px;
    font-weight: 700;
  }

  .identity {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin: 0;
  }

  .avatar {
    display: inline-flex;
  }

  .who {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }

  .marker {
    padding: 0 0.5rem;
    border: 1px solid;
    border-radius: 999px;
    font-size: 0.875rem;
    font-weight: 700;
  }

  .save-progress {
    margin: 0;
    padding: 0.5rem 1rem;
    border-block-end: 1px solid;
  }

  .save-progress a {
    display: inline-block;
    padding-block: 0.75rem;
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
