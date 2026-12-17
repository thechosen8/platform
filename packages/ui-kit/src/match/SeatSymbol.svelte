<script lang="ts">
  // A seat's own mark: a white shape on the seat's colour. The shape differs for every seat, so the
  // colour is never the only thing that tells two seats apart. Decoration unless it is given a label:
  // wherever it stands, the occupant's name is written next to it.
  import { seatMark } from './seats.ts';

  interface Props {
    seat: number;
    /** Width and height in CSS pixels. */
    size?: number;
    /** A text alternative, when the mark stands alone. */
    label?: string;
  }
  let { seat, size = 28, label }: Props = $props();
  const mark = $derived(seatMark(seat));
</script>

<svg
  class="seat-symbol"
  viewBox="0 0 24 24"
  width={size}
  height={size}
  role={label === undefined ? undefined : 'img'}
  aria-label={label}
  aria-hidden={label === undefined ? 'true' : undefined}
  focusable="false"
  data-symbol={mark.name}
>
  <rect width="24" height="24" rx="5" fill={mark.colour} />
  <path d={mark.path} fill="#ffffff" fill-rule="evenodd" transform="translate(2.4 2.4) scale(0.8)" />
</svg>

<style>
  .seat-symbol {
    flex: none;
    display: block;
  }
</style>
