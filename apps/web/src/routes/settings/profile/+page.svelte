<script lang="ts">
  import { enhance } from '$app/forms';
  import Field from '../../../lib/components/Field.svelte';
  import type { ActionData, PageData } from './$types';

  let { data, form }: { data: PageData; form: ActionData } = $props();

  const errors = $derived<Record<string, string>>(form?.errors ?? {});
</script>

<svelte:head>
  <title>Profile settings - CHOSEN8</title>
</svelte:head>

<main>
  <h1>Profile settings</h1>
  {#if data.notice !== null}
    <p class="notice" role="status" data-testid="notice">{data.notice}</p>
  {/if}
  {#if form?.problem}
    <p class="problem" role="alert" data-testid="form-problem">{form.problem}</p>
  {:else if Object.keys(errors).length > 0}
    <p class="problem" role="alert" data-testid="form-problem">Nothing was saved. Check the marked field below.</p>
  {/if}
  <p><a href="/u/{data.handle}">See your public profile</a></p>
  <form method="POST" use:enhance>
    <Field
      name="handle"
      label="Handle"
      hint={data.handleChangeAllowedAt === null
        ? 'Your address on the site. You can change it once every 30 days; the old one stays yours for 90 days.'
        : `You changed it recently. You can change it again from ${data.handleChangeAllowedAt.slice(0, 10)}.`}
      type="text"
      autocomplete="nickname"
      autocapitalize="none"
      spellcheck="false"
      required
      minlength={3}
      maxlength={20}
      value={form?.values.handle ?? data.handle}
      error={errors['handle'] ?? ''}
      data-testid="handle-input"
    />
    <Field
      name="displayName"
      label="Display name"
      hint="Optional. Up to 32 characters, shown beside your handle. Leave it empty to show only the handle."
      type="text"
      maxlength={32}
      value={form?.values.displayName ?? data.displayName}
      error={errors['displayName'] ?? ''}
    />
    <button type="submit">Save profile</button>
  </form>
  {#if data.handleChangeAllowedAt !== null}
    <p data-testid="next-handle-change">Next handle change: from {data.handleChangeAllowedAt.slice(0, 10)}.</p>
  {/if}
</main>
