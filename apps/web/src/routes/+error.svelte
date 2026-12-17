<script lang="ts">
  import { page } from '$app/state';
</script>

<svelte:head>
  <title>{page.status === 404 ? 'Not found' : 'Something went wrong'} - CHOSEN8</title>
</svelte:head>

<!-- The error page of every route, with the site's header and footer, readable without JavaScript. -->
<main>
  <h1 data-testid="error-title">{page.status === 404 ? 'Not found' : 'Something went wrong'}</h1>
  <p data-testid="error-message">{page.error?.message ?? ''}</p>
  <p><a href="/">Back to the start</a></p>
</main>
