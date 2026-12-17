<script lang="ts">
  import { enhance } from '$app/forms';
  import Check from '../../lib/components/Check.svelte';
  import Field from '../../lib/components/Field.svelte';
  import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../../lib/legal.ts';
  import { withoutPasswords } from '../../lib/forms.ts';
  import type { ActionData, PageData } from './$types';

  let { data, form }: { data: PageData; form: ActionData } = $props();

  const errors = $derived(form?.errors ?? {});
  const count = $derived(Object.keys(errors).length);
</script>

<svelte:head>
  <title>Create an account - CHOSEN8</title>
</svelte:head>

<main>
  <h1>Create an account</h1>
  {#if data.isGuest}
    <!-- Saving a guest's progress into an account is a later task (T044). -->
    <p class="notice" data-testid="guest-notice">You are playing as a guest. Turning a guest into an account, with its progress, is not available yet.</p>
  {:else}
    {#if form?.problem}
      <p class="problem" role="alert" data-testid="form-problem">{form.problem}</p>
    {:else if count > 0}
      <p class="problem" role="alert" data-testid="form-problem">The account was not created. Check the marked field below.</p>
    {/if}
    <form method="POST" use:enhance={withoutPasswords}>
      <Field name="email" label="Email address" hint="We send one mail to confirm it." type="email" autocomplete="email" required value={form?.values.email ?? ''} error={errors.email ?? ''} />
      <Field
        name="password"
        label="Password"
        hint="{PASSWORD_MIN_LENGTH} to {PASSWORD_MAX_LENGTH} characters."
        type="password"
        autocomplete="new-password"
        required
        minlength={PASSWORD_MIN_LENGTH}
        maxlength={PASSWORD_MAX_LENGTH}
        error={errors.password ?? ''}
      />
      <Field
        name="handle"
        label="Handle"
        hint="The name other players see. 3 to 20 letters, digits, underscores or hyphens, starting with a letter."
        type="text"
        autocomplete="nickname"
        autocapitalize="none"
        spellcheck="false"
        required
        minlength={3}
        maxlength={20}
        value={form?.values.handle ?? ''}
        error={errors.handle ?? ''}
      />
      <Check name="age" checked={form?.values.age ?? false} error={errors.age ?? ''}>I am at least {data.minAge} years old.</Check>
      <Check name="accept" checked={form?.values.accept ?? false} error={errors.accept ?? ''}>
        I accept the <a href="/terms">terms</a> and the <a href="/privacy">privacy policy</a>.
      </Check>
      <button type="submit">Create account</button>
    </form>
    <p><a href="/signin">I have an account: sign in</a></p>
  {/if}
</main>
