<script lang="ts">
  import { enhance } from '$app/forms';
  import Field from '../../lib/components/Field.svelte';
  import { PASSWORD_MAX_LENGTH } from '../../lib/legal.ts';
  import { withoutPasswords } from '../../lib/forms.ts';
  import type { ActionData, PageData } from './$types';

  let { data, form }: { data: PageData; form: ActionData } = $props();
</script>

<svelte:head>
  <title>Sign in - CHOSEN8</title>
</svelte:head>

<main>
  <h1>Sign in</h1>
  {#if data.notice !== null}
    <p class="notice" role="status" data-testid="notice">{data.notice}</p>
  {/if}
  {#if form?.problem}
    <p class="problem" role="alert" data-testid="form-problem">{form.problem}</p>
  {/if}
  <form method="POST" use:enhance={withoutPasswords}>
    <Field name="email" label="Email address" type="email" autocomplete="email" required value={form?.email ?? ''} />
    <Field name="password" label="Password" type="password" autocomplete="current-password" required maxlength={PASSWORD_MAX_LENGTH} />
    <button type="submit">Sign in</button>
  </form>
  <ul>
    <li><a href="/reset">Forgot your password?</a></li>
    <li><a href="/signup">Create an account</a></li>
  </ul>
</main>
