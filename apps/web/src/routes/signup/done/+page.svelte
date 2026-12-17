<svelte:head>
  <title>Check your mail - CHOSEN8</title>
</svelte:head>

<main>
  <h1>Check your mail</h1>
  <!-- The same page whether the address was new or already had an account (spec FR-010). -->
  <p data-testid="signup-done">
    If the address is not in use yet, your account is ready and a mail with a link to confirm the address is on its way. The link works for 24 hours.
  </p>
  <p>You can sign in right away.</p>
  <p><a href="/signin">Sign in</a></p>
  <p>No mail? If you had an account already, <a href="/reset">set a new password</a> instead.</p>
</main>
