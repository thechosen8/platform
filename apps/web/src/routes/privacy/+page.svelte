<script lang="ts">
  import { PRIVACY_VERSION } from '../../lib/legal.ts';
</script>

<svelte:head>
  <title>Privacy - CHOSEN8</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<main>
  <h1>Privacy policy</h1>
  <p class="problem" data-testid="draft-marker">
    <strong>Draft, not the final text.</strong> This page is a placeholder for the owner of the site to replace before the site opens. Version: <span data-testid="privacy-version">{PRIVACY_VERSION}</span>.
  </p>

  <h2>What we keep</h2>
  <ul>
    <li><strong>For an account:</strong> your email address, your password in a form that cannot be read back, your handle, and when you accepted the terms and confirmed your age.</li>
    <li><strong>For a guest:</strong> a generated guest name, and nothing that says who you are.</li>
    <li><strong>For every signed-in device:</strong> when it signed in and was last used, the network address it came from and the browser it named, so that you can see your devices and sign them out.</li>
    <li><strong>For playing:</strong> the matches you played and their results.</li>
  </ul>

  <h2>What we use it for</h2>
  <p>To let you sign in, to show other players your handle, to keep the games fair, and to limit how often one network can try passwords or make guests. We do not sell your data and we show no advertising based on it.</p>

  <h2>Mail</h2>
  <p>We send mail only about your account: to confirm an address, to set a new password, and to tell you that your address is being changed.</p>

  <h2>Cookies</h2>
  <p>One cookie keeps you signed in. There are no tracking cookies.</p>

  <h2>How long</h2>
  <p>Your data is kept while you have the account. Backups are kept for a limited time and then deleted.</p>

  <h2>Your choices</h2>
  <p>You can change your address and your password in your account settings, and sign your devices out there. See also the <a href="/terms">terms</a>.</p>
</main>
