<script lang="ts">
  import { renderAvatar } from '@chosen8/ui-kit/avatar';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();

  const profile = $derived(data.profile);
  const name = $derived(profile.displayName ?? profile.handle);
  // The join date by the server's clock in UTC, the same with JavaScript on and off.
  const joined = $derived(profile.createdAt.slice(0, 10));
  const title = $derived(profile.displayName === null ? `${profile.handle} - CHOSEN8` : `${profile.displayName} (${profile.handle}) - CHOSEN8`);
  const description = $derived(`${name} plays on CHOSEN8. Joined ${joined}${profile.verified ? ', verified' : ''}.`);
  // The avatar stands alone here, so it has a text alternative. `renderAvatar` puts nothing of the
  // seed or the handle into its markup but one checked letter and the label it is given, escaped
  // (packages/ui-kit).
  const avatar = $derived(renderAvatar({ seed: profile.avatarSeed, handle: profile.handle, size: 96, label: `Avatar of ${profile.handle}` }));
</script>

<svelte:head>
  <title>{title}</title>
  <meta name="description" content={description} />
  <meta property="og:type" content="profile" />
  <meta property="og:title" content={title} />
  <meta property="og:description" content={description} />
  <meta property="og:url" content="{data.origin}/u/{profile.handle}" />
  <meta property="profile:username" content={profile.handle} />
  <link rel="canonical" href="{data.origin}/u/{profile.handle}" />
</svelte:head>

<main class="profile">
  <div class="head">
    <span class="avatar" data-testid="profile-avatar">{@html avatar}</span>
    <div>
      {#if profile.displayName !== null}
        <h1 data-testid="profile-display-name">{profile.displayName}</h1>
        <p class="handle" data-testid="profile-handle">@{profile.handle}</p>
      {:else}
        <h1 data-testid="profile-handle">{profile.handle}</h1>
      {/if}
    </div>
  </div>
  <dl>
    <dt>Joined</dt>
    <dd data-testid="profile-joined"><time datetime={profile.createdAt}>{joined}</time></dd>
    <dt>Status</dt>
    <!-- Said in words, not by a colour or an icon alone. -->
    <dd data-testid="profile-verified">{profile.verified ? 'Verified account' : 'Not verified yet'}</dd>
  </dl>
  <!-- Places later features fill (spec FR-025): ratings (005), match history and badges (006). -->
  <section aria-label="Ratings" data-section="ratings"></section>
  <section aria-label="Match history" data-section="history"></section>
  <section aria-label="Badges" data-section="badges"></section>
</main>

<style>
  .head {
    display: flex;
    align-items: center;
    gap: 1rem;
  }

  .head h1,
  .handle {
    margin: 0;
  }

  .avatar {
    display: inline-flex;
  }

  dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 0.25rem 1rem;
  }

  dt {
    font-weight: 700;
  }

  dd {
    margin: 0;
  }

  section:empty {
    display: none;
  }
</style>
