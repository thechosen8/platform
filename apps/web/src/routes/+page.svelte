<script lang="ts">
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();
</script>

<main>
  <h1>CHOSEN8</h1>
  <p>Eight-seat browser game platform.</p>

  {#if data.identity === null}
    {#if data.refusal !== null}
      <p role="alert" data-testid="guest-refused">{data.refusal}</p>
    {/if}
    <!-- A plain form post: it works with JavaScript off, and asks for nothing. -->
    <form method="POST" action="/play/guest">
      <button type="submit" data-testid="play-as-guest">Play as a guest</button>
    </form>
    <p>No sign-up needed. You get a guest name and can save your progress later.</p>
  {:else if data.identity.isGuest}
    <p data-testid="playing-as">You are playing as <strong>{data.identity.handle}</strong>, a guest.</p>
  {:else}
    <p data-testid="playing-as">You are signed in{data.identity.handle === null ? '' : ` as ${data.identity.handle}`}.</p>
  {/if}
</main>

<style>
  main {
    padding: 1rem;
  }

  button {
    min-block-size: 48px;
    padding: 0.5rem 1.25rem;
    font: inherit;
    font-size: max(1rem, 1em);
  }
</style>
