<script lang="ts">
  // A guild sigil drawn in SVG. Use inside an <svg>, or standalone with `standalone`.
  import { SIGILS, guild } from './guilds.ts';

  interface Props {
    seat: number;
    /** Centre and size (diameter in user units) when used inside an SVG. */
    x?: number;
    y?: number;
    size?: number;
    color?: string;
    /** Render as its own inline <svg> (for HTML contexts). */
    standalone?: boolean;
    /** Accessible name when standalone; omitted = decorative. */
    title?: string;
  }
  let { seat, x = 0, y = 0, size = 10, color, standalone = false, title }: Props = $props();
  const parts = $derived(SIGILS[guild(seat).sigil]);
  const fill = $derived(color ?? guild(seat).color);
  const k = $derived(size / 10);
</script>

{#snippet glyph()}
  {#each parts as p, i (i)}
    {#if p.mode === 'fill'}
      <path d={p.d} fill={fill} />
    {:else}
      <path d={p.d} fill="none" stroke={fill} stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" />
    {/if}
  {/each}
{/snippet}

{#if standalone}
  <svg
    class="sigil"
    viewBox="-5.6 -5.6 11.2 11.2"
    width={size}
    height={size}
    role={title ? 'img' : undefined}
    aria-label={title}
    aria-hidden={title ? undefined : 'true'}
  >
    {@render glyph()}
  </svg>
{:else}
  <g transform="translate({x} {y}) scale({k})" aria-hidden="true">
    {@render glyph()}
  </g>
{/if}

<style>
  .sigil {
    display: inline-block;
    vertical-align: middle;
    flex: none;
    overflow: visible;
  }
</style>
