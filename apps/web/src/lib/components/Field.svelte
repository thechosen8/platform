<script lang="ts">
  import type { HTMLInputAttributes } from 'svelte/elements';

  // One labelled input of a form. The label, the hint and the error text are tied to the input
  // (`for`, `aria-describedby`), so a screen reader says them with the field, and an error marks
  // the field invalid in text, not by colour alone.
  let {
    name,
    label,
    hint = '',
    error = '',
    value = '',
    ...rest
  }: { name: string; label: string; hint?: string; error?: string; value?: string } & Omit<HTMLInputAttributes, 'name' | 'value' | 'id'> = $props();

  const describedBy = $derived([hint === '' ? '' : `${name}-hint`, error === '' ? '' : `${name}-error`].filter((id) => id !== '').join(' '));
</script>

<div class="field">
  <label for={name}>{label}</label>
  {#if hint !== ''}
    <p class="hint" id="{name}-hint">{hint}</p>
  {/if}
  <input id={name} {name} {value} aria-invalid={error === '' ? undefined : 'true'} aria-describedby={describedBy === '' ? undefined : describedBy} {...rest} />
  {#if error !== ''}
    <p class="error" id="{name}-error" data-testid="{name}-error"><span class="visually-hidden">Error:</span> {error}</p>
  {/if}
</div>
