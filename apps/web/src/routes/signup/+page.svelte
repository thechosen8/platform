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
  <title>{data.isGuest ? 'Save your progress' : 'Create an account'} - CHOSEN8</title>
</svelte:head>

<main>
  {#if data.isGuest}
    <!-- A guest's form turns the guest itself into the account (T044; research.md D1). -->
    <h1>Save your progress</h1>
    <p class="notice" data-testid="guest-notice">
      You are playing as a guest. Create your account here and you keep everything you have played as this guest. Choose a handle of your own; the guest handle goes.
    </p>
  {:else}
    <h1>Create an account</h1>
  {/if}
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
    <button type="submit">{data.isGuest ? 'Save my progress' : 'Create account'}</button>
  </form>
  <p><a href="/signin">I have an account: sign in</a></p>
</main>
