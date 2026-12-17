<script lang="ts">
  import { enhance } from '$app/forms';
  import Field from '../../lib/components/Field.svelte';
  import type { ActionData, PageData } from './$types';

  let { data, form }: { data: PageData; form: ActionData } = $props();
</script>

<svelte:head>
  <title>Set a new password - CHOSEN8</title>
</svelte:head>

<main>
  <h1>Set a new password</h1>
  {#if data.sent}
    <p class="notice" role="status" data-testid="reset-sent">If an account has that address, a mail with a link is on its way. The link works for one hour, once.</p>
    <p><a href="/signin">Back to sign in</a></p>
  {:else}
    <p>Enter the email address of your account. We send a link to set a new password.</p>
    {#if form?.problem}
      <p class="problem" role="alert" data-testid="form-problem">{form.problem}</p>
    {/if}
    <form method="POST" use:enhance>
      <Field name="email" label="Email address" type="email" autocomplete="email" required value={form?.email ?? ''} />
      <button type="submit">Send the link</button>
    </form>
    <p><a href="/signin">Back to sign in</a></p>
  {/if}
</main>
