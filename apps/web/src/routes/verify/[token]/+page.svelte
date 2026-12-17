<script lang="ts">
  import { enhance } from '$app/forms';
  import type { ActionData, PageData } from './$types';

  let { data, form }: { data: PageData; form: ActionData } = $props();
</script>

<svelte:head>
  <title>Confirm your email address - CHOSEN8</title>
</svelte:head>

<main>
  <h1>Confirm your email address</h1>
  {#if form?.confirmed}
    <p class="notice" role="status" data-testid="verify-done">
      {form.changed ? 'Your email address is changed and confirmed. Sign in with the new address from now on.' : 'Your email address is confirmed.'}
    </p>
    {#if data.identity === null}
      <p><a href="/signin">Sign in</a></p>
    {:else}
      <p><a href="/">Go on</a></p>
    {/if}
  {:else if form?.refused}
    <p class="problem" role="alert" data-testid="link-refused">
      This link does not work any more. A link works once, for 24 hours, and a newer mail replaces an earlier one.
    </p>
    <p>Sign in and ask for a new mail in your account settings. If you are signed in to another account here, sign out of it first.</p>
    <p><a href="/settings/account">Account settings</a></p>
  {:else}
    {#if form?.problem}
      <p class="problem" role="alert" data-testid="form-problem">{form.problem}</p>
    {/if}
    <p>Press the button to confirm that this address is yours.</p>
    <form method="POST" use:enhance>
      <button type="submit">Confirm my address</button>
    </form>
  {/if}
</main>
