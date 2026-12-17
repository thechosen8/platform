<script lang="ts" module>
  // The match page's small icons, drawn here as strokes on a 24 by 24 grid. Each stands beside its
  // word and is hidden from assistive technology: the word carries the meaning.
  const ICONS = {
    // A square head with an antenna, two eyes and a mouth.
    bot: ['M12 3.5v3', 'M6.5 6.5h11a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z', 'M9 11.5v1.5', 'M15 11.5v1.5', 'M9.5 15.5h5'],
    // A head and shoulders.
    person: ['M12 4.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7z', 'M5 20c0-4 3-6.5 7-6.5s7 2.5 7 6.5'],
    // Two arrows going round: something else keeps the seat moving.
    autopilot: ['M5 11a7 7 0 0 1 12.5-3.5L19 9', 'M19 4.5V9h-4.5', 'M19 13a7 7 0 0 1-12.5 3.5L5 15', 'M5 19.5V15h4.5'],
    // A doorway and an arrow out of it.
    left: ['M12.5 4.5h-6v15h6', 'M10.5 12h9.5', 'M17 9l3 3-3 3'],
    check: ['M5 12.5l4.5 4.5L19 7.5'],
    // An hourglass that has run out.
    timeout: ['M7 4h10', 'M7 20h10', 'M8.5 4v2.5l3.5 5.5 3.5-5.5V4', 'M8.5 20v-2.5l3.5-5.5 3.5 5.5V20'],
    clock: ['M12 4a8 8 0 1 0 0 16a8 8 0 1 0 0-16z', 'M12 8v4.5l3 2'],
    // An eye: this connection watches.
    eye: ['M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z', 'M12 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5z'],
    // Three dots: still to answer.
    dots: ['M6 12h.01', 'M12 12h.01', 'M18 12h.01'],
  } as const;
  export type IconName = keyof typeof ICONS;
</script>

<script lang="ts">
  interface Props {
    name: IconName;
    /** Width and height in CSS pixels. */
    size?: number;
  }
  let { name, size = 18 }: Props = $props();
</script>

<svg class="icon" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false" data-icon={name}>
  {#each ICONS[name] as d (d)}
    <path {d} fill="none" stroke="currentColor" stroke-width={name === 'dots' ? 3 : 1.8} stroke-linecap="round" stroke-linejoin="round" />
  {/each}
</svg>

<style>
  .icon {
    flex: none;
    display: block;
  }
</style>
