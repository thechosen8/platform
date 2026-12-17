<script lang="ts">
  import { enhance } from '$app/forms';
  import Field from '../../lib/components/Field.svelte';
  import type { ActionData, PageData } from './$types';

  let { data, form }: { data: PageData; form: ActionData } = $props();

  const errors = $derived<Record<string, string>>(form?.errors ?? {});
</script>

<svelte:head>
  <title>Welcome - CHOSEN8</title>
</svelte:head>

<main>
  <h1>Welcome</h1>
  {#if data.upgraded}
    <p class="notice" role="status" data-testid="upgrade-done">
      Your progress is saved: this is your account now, with everything you played as a guest. A mail with a link to confirm your address is on its way; the link works for 24 hours.
    </p>
  {/if}
  {#if data.needsHandle}
    <p>Choose the handle other players will see. It is your address on the site.</p>
    {#if form?.problem}
      <p class="problem" role="alert" data-testid="form-problem">{form.problem}</p>
    {/if}
    <form method="POST" use:enhance>
      <Field
        name="handle"
        label="Handle"
        hint="3 to 20 letters, digits, underscores or hyphens, starting with a letter."
        type="text"
        autocomplete="nickname"
        autocapitalize="none"
        spellcheck="false"
        required
        minlength={3}
        maxlength={20}
        value={form?.values.handle ?? ''}
        error={errors['handle'] ?? ''}
      />
      <button type="submit">Choose this handle</button>
    </form>
  {:else}
    <p data-testid="welcome-handle">You play as <strong>{data.handle}</strong>.</p>
    <ul>
      <li><a href="/u/{data.handle}">See your public profile</a></li>
      <li><a href="/settings/profile">Add a display name</a></li>
      <li><a href="/">Back to the start</a></li>
    </ul>
  {/if}
</main>
