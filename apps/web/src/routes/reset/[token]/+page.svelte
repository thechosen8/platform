<script lang="ts">
  import { enhance } from '$app/forms';
  import Field from '../../../lib/components/Field.svelte';
  import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../../../lib/legal.ts';
  import { withoutPasswords } from '../../../lib/forms.ts';
  import type { ActionData } from './$types';

  let { form }: { form: ActionData } = $props();
</script>

<svelte:head>
  <title>Choose a new password - CHOSEN8</title>
</svelte:head>

<main>
  <h1>Choose a new password</h1>
  {#if form?.expired}
    <p class="problem" role="alert" data-testid="link-refused">This link does not work any more. A link works once, for one hour.</p>
    <p><a href="/reset">Ask for a new link</a></p>
  {:else}
    {#if form?.problem}
      <p class="problem" role="alert" data-testid="form-problem">{form.problem}</p>
    {/if}
    <p>Setting a new password signs you out everywhere.</p>
    <form method="POST" use:enhance={withoutPasswords}>
      <Field
        name="password"
        label="New password"
        hint="{PASSWORD_MIN_LENGTH} to {PASSWORD_MAX_LENGTH} characters."
        type="password"
        autocomplete="new-password"
        required
        minlength={PASSWORD_MIN_LENGTH}
        maxlength={PASSWORD_MAX_LENGTH}
        error={form?.error ?? ''}
      />
      <button type="submit">Set the password</button>
    </form>
  {/if}
</main>
