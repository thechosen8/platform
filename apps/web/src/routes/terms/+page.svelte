<script lang="ts">
  import { TERMS_VERSION } from '../../lib/legal.ts';
</script>

<svelte:head>
  <title>Terms - CHOSEN8</title>
  <meta name="robots" content="noindex" />
</svelte:head>

<main>
  <h1>Terms</h1>
  <p class="problem" data-testid="draft-marker">
    <strong>Draft, not the final text.</strong> This page is a placeholder for the owner of the site to replace before the site opens. Version: <span data-testid="terms-version">{TERMS_VERSION}</span>.
  </p>

  <h2>What this is</h2>
  <p>CHOSEN8 is a place to play browser games with other people. These terms say what you can expect from the site and what the site expects from you.</p>

  <h2>Your account</h2>
  <ul>
    <li>You may play as a guest, or create an account with an email address and a password.</li>
    <li>You confirm that you are old enough to have an account; the sign-up form says the age.</li>
    <li>Keep your password to yourself. What is done with your account counts as done by you.</li>
    <li>Your handle is shown to other players. Do not pick one that pretends to be someone else or that insults people.</li>
  </ul>

  <h2>Playing fair</h2>
  <ul>
    <li>Play your own seat. Do not use programs that play for you or that read what the game hides from you.</li>
    <li>Do not try to break the site, to get into other accounts, or to keep others from playing.</li>
  </ul>

  <h2>What we may do</h2>
  <p>We may change or stop games, and we may close an account that breaks these terms. When these terms change, their version changes, and you are asked to accept the new one.</p>

  <h2>Leaving</h2>
  <p>You can stop using the site at any time. The <a href="/privacy">privacy policy</a> says what happens to your data.</p>
</main>
