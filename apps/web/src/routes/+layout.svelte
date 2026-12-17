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
  <nav aria-label="Account">
    <ul class="account-links">
      {#if identity === null}
        <li><a href="/signin">Sign in</a></li>
        <li><a href="/signup">Create an account</a></li>
      {:else if !identity.isGuest}
        {#if identity.handle !== null}
          <li><a href="/u/{identity.handle}" data-testid="own-profile-link">Your profile</a></li>
        {/if}
        <li><a href="/settings/profile">Profile settings</a></li>
        <li><a href="/settings/account">Account settings</a></li>
        <li>
          <!-- A plain form post, so signing out works with JavaScript off. -->
          <form method="POST" action="/signout">
            <button type="submit" data-testid="sign-out">Sign out</button>
          </form>
        </li>
      {/if}
    </ul>
  </nav>
</header>

{#if identity?.isGuest}
  <!-- `/signup` in a guest session is the upgrade form (T044): the guest keeps its identity. -->
  <p class="save-progress" data-testid="save-progress">
    You are playing as a guest. <a href="/signup">Save your progress</a> by creating an account.
  </p>
{/if}

{@render children()}

<footer class="site-footer">
  <nav aria-label="About this site">
    <ul>
      <li><a href="/terms">Terms</a></li>
      <li><a href="/privacy">Privacy</a></li>
    </ul>
  </nav>
</footer>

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

  .account-links,
  .site-footer ul {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 1rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .account-links a,
  .site-footer a {
    display: inline-flex;
    align-items: center;
    min-block-size: 48px;
  }

  .site-footer {
    margin-block-start: 2rem;
    padding: 0.5rem 1rem;
    border-block-start: 1px solid;
  }

  /* The forms of every page: one column, fields with their labels above, 48px targets. */
  :global(main) {
    max-inline-size: 40rem;
    padding: 1rem;
  }

  :global(.field) {
    margin-block: 1rem;
  }

  :global(.field label) {
    display: block;
    font-weight: 700;
  }

  :global(.field input:not([type='checkbox'])) {
    box-sizing: border-box;
    inline-size: 100%;
    max-inline-size: 28rem;
    min-block-size: 48px;
    padding: 0.5rem;
    font: inherit;
    font-size: max(1rem, 1em);
  }

  :global(.field.check) {
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: start;
    gap: 0.25rem 0.75rem;
  }

  :global(.field.check input) {
    inline-size: 1.5rem;
    block-size: 1.5rem;
    margin: 0.75rem 0;
  }

  :global(.field.check label) {
    padding-block: 0.75rem;
    font-weight: 400;
  }

  :global(.field.check .error) {
    grid-column: 1 / -1;
  }

  :global(.hint) {
    margin: 0;
  }

  :global(.error) {
    margin: 0.25rem 0 0;
    font-weight: 700;
  }

  :global(.error)::before {
    content: '! ';
  }

  :global(.notice),
  :global(.problem) {
    padding: 0.75rem 1rem;
    border: 2px solid;
  }

  :global(.problem) {
    border-inline-start-width: 0.5rem;
  }

  :global(button) {
    min-block-size: 48px;
    padding: 0.5rem 1.25rem;
    font: inherit;
    font-size: max(1rem, 1em);
  }

  :global(main a) {
    display: inline-block;
    padding-block: 0.75rem;
  }

  :global(.visually-hidden) {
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

  .save-progress a {
    display: inline-block;
    padding-block: 0.75rem;
  }
</style>
