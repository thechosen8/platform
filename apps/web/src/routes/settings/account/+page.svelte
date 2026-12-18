<script lang="ts">
  import { enhance } from '$app/forms';
  import Field from '../../../lib/components/Field.svelte';
  import { withoutPasswords } from '../../../lib/forms.ts';
  import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '../../../lib/legal.ts';
  import type { ActionData, PageData } from './$types';

  let { data, form }: { data: PageData; form: ActionData } = $props();

  const errors = $derived(form?.errors ?? {});
  const problemOf = (name: string) => (form?.form === name ? (form.problem ?? '') : '');
  // Times are written by the server's clock in UTC, the same with JavaScript on and off.
  const when = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
</script>

<svelte:head>
  <title>Account settings - CHOSEN8</title>
</svelte:head>

<main>
  <h1>Account settings</h1>
  {#if data.notice !== null}
    <p class="notice" role="status" data-testid="notice">{data.notice}</p>
  {/if}

  {#if data.isGuest}
    <p class="notice" data-testid="guest-notice">
      You are playing as a guest. A guest has no email address or password. <a href="/signup">Save your progress</a> by creating your account.
    </p>
  {:else}
    <section aria-labelledby="email-heading">
      <h2 id="email-heading">Email address</h2>
      <p>
        Your address: <strong data-testid="own-email">{data.email ?? 'none'}</strong>
        <span data-testid="email-state">({data.emailVerified ? 'confirmed' : 'not confirmed yet'})</span>
      </p>
      {#if !data.emailVerified && data.email !== null}
        {#if problemOf('resend') !== ''}
          <p class="problem" role="alert" data-testid="resend-problem">{problemOf('resend')}</p>
        {/if}
        <form method="POST" action="?/resend" use:enhance>
          <button type="submit">Send the confirmation mail again</button>
        </form>
      {/if}

      <h3>Change your address</h3>
      {#if problemOf('email') !== ''}
        <p class="problem" role="alert" data-testid="email-problem">{problemOf('email')}</p>
      {/if}
      <form method="POST" action="?/email" use:enhance={withoutPasswords}>
        <Field
          name="newEmail"
          label="New email address"
          hint="We send a link to the new address and a note to the old one. The address changes when you open the link."
          type="email"
          autocomplete="email"
          required
          value={form?.newEmail ?? ''}
          error={errors['newEmail'] ?? ''}
        />
        <Field
          name="emailPassword"
          label="Your password"
          hint="We ask for it again before changing where your mail goes."
          type="password"
          autocomplete="current-password"
          required
          maxlength={PASSWORD_MAX_LENGTH}
          error={errors['emailPassword'] ?? ''}
        />
        <button type="submit">Change address</button>
      </form>
    </section>

    <section aria-labelledby="password-heading">
      <h2 id="password-heading">Password</h2>
      {#if problemOf('password') !== ''}
        <p class="problem" role="alert" data-testid="password-problem">{problemOf('password')}</p>
      {/if}
      <p>Changing your password signs your other devices out.</p>
      <form method="POST" action="?/password" use:enhance={withoutPasswords}>
        <Field name="currentPassword" label="Current password" type="password" autocomplete="current-password" required maxlength={PASSWORD_MAX_LENGTH} error={errors['currentPassword'] ?? ''} />
        <Field
          name="newPassword"
          label="New password"
          hint="{PASSWORD_MIN_LENGTH} to {PASSWORD_MAX_LENGTH} characters."
          type="password"
          autocomplete="new-password"
          required
          minlength={PASSWORD_MIN_LENGTH}
          maxlength={PASSWORD_MAX_LENGTH}
          error={errors['newPassword'] ?? ''}
        />
        <button type="submit">Change password</button>
      </form>
    </section>

    <section aria-labelledby="sessions-heading">
      <h2 id="sessions-heading">Signed-in devices</h2>
      <ul data-testid="sessions">
        {#each data.sessions as session, index (index)}
          <li data-testid="session">
            <strong>{session.current ? 'This device' : 'Another device'}</strong>:
            {session.userAgent ?? 'unknown browser'}, from {session.ipAddress ?? 'an unknown address'}, last used {when(session.lastUsedAt)}
          </li>
        {/each}
      </ul>
      {#if problemOf('sessions') !== ''}
        <p class="problem" role="alert" data-testid="sessions-problem">{problemOf('sessions')}</p>
      {/if}
      <form method="POST" action="?/sessions" use:enhance>
        <button type="submit">Sign out other devices</button>
      </form>
    </section>

    <section aria-labelledby="data-heading">
      <h2 id="data-heading">Your data</h2>
      <p>Download a copy of everything we hold about you: your account, your profile, your sign-in methods and your devices, as a JSON file.</p>
      <p><a href="/settings/account/export" download data-testid="export-link">Download your data</a></p>
    </section>

    <section aria-labelledby="delete-heading">
      <h2 id="delete-heading">Delete your account</h2>
      <p>
        Deleting your account signs you out everywhere and removes your email address, your sign-in methods, your display name and your profile at once. Your handle
        stays reserved for 90 days and nobody can take it. Results of matches you played stay, under a deleted player instead of your name. This cannot be undone.
      </p>
      {#if problemOf('delete') !== ''}
        <p class="problem" role="alert" data-testid="delete-problem">{problemOf('delete')}</p>
      {/if}
      <form method="POST" action="?/delete" use:enhance={withoutPasswords}>
        <Field
          name="deletePassword"
          label="Your password, to confirm it is you"
          hint="Leave it empty only if your account has no password and you signed in again within the last 5 minutes."
          type="password"
          autocomplete="current-password"
          maxlength={PASSWORD_MAX_LENGTH}
          error={errors['deletePassword'] ?? ''}
        />
        <Field name="confirm" label="Type DELETE to confirm" autocomplete="off" required error={errors['confirm'] ?? ''} />
        <button type="submit" data-testid="delete-account">Delete my account</button>
      </form>
    </section>
  {/if}
</main>
