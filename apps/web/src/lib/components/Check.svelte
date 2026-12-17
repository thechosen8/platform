<script lang="ts">
  import type { Snippet } from 'svelte';

  // One labelled checkbox of a form, with its error text tied to it.
  let { name, error = '', checked = false, children }: { name: string; error?: string; checked?: boolean; children: Snippet } = $props();
</script>

<div class="field check">
  <input type="checkbox" id={name} {name} value="yes" {checked} required aria-invalid={error === '' ? undefined : 'true'} aria-describedby={error === '' ? undefined : `${name}-error`} />
  <label for={name}>{@render children()}</label>
  {#if error !== ''}
    <p class="error" id="{name}-error" data-testid="{name}-error"><span class="visually-hidden">Error:</span> {error}</p>
  {/if}
</div>
