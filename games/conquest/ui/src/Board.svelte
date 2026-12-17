<script lang="ts">
  // The sky map: one SVG with the engraved chart, constellation links, cut-paper shards with
  // their lanterns, planned drift arrows, playback effects, battle chips and the Bell with its toll.
  // The board is one tab stop (roving focus): arrow keys move between shards along the links, Enter or
  // Space selects, and K, D, B, R give orders on the focused shard (reported through `onshortcut`).
  // Each Reach carries its guild's sigil and name on the rim, so no guild is told by colour alone.
  import type { BattleEvent, BellTollEntry, MapDef, ShardState } from '@chosen8/conquest-rules';
  import { GOLD, GUILDS, INK, ROMAN, guild, mix } from './guilds.ts';
  import { tick } from 'svelte';
  import { MAP_R, VIEW, alongLink, arrowPath, buildGeometry, fmt } from './geometry.ts';
  import type { ShardGeom } from './geometry.ts';
  import { boardKeyCommand, nextShardInDirection } from './keyboard.ts';
  import type { BoardShortcut } from './keyboard.ts';
  import { tollWindow } from './playback.ts';
  import type { PlaybackStep } from './playback.ts';
  import type { BellForecast, BellPhase } from './types.ts';
  import { battleSentence, shardLabel } from './describe.ts';
  import { CHIP_FONT, MARKER_BADGE_OFFSET, MARKER_BADGE_R, MARKER_DIAMOND_R, MARKER_R, layoutBattleLabels } from './labels.ts';
  import type { BattleLabelLayout } from './labels.ts';
  import Sigil from './Sigil.svelte';

  interface BellView {
    bell: number;
    key: number;
    /** The last Bell of the match. */
    last: boolean;
    /** "×2" when this Bell does not count once, else "". */
    tag: string;
    phase: BellPhase;
    tollT: number;
    toll: readonly BellTollEntry[];
  }

  interface Props {
    map: MapDef;
    seed: number;
    viewSeat: number;
    me: number | null;
    /** Shards as drawn. While planning, the sparks already contain the planned Kindles (the preview numeral). */
    shards: readonly ShardState[];
    braced?: readonly boolean[];
    /** Planned Kindle per shard: drawn as a "+n" tag and said in the shard's label. Part of `shards`' sparks. */
    kindles?: readonly number[];
    /** Shard a Rekindle is planned on (Adrift), or null. */
    rekindle?: number | null;
    drifts?: ReadonlyArray<{ from: number; to: number; count: number }>;
    selected?: number | null;
    /** Read-only shard spotlight (e.g. from Recap links); never alters orders. */
    highlightShard?: number | null;
    /** Incremented each time a Recap link is clicked so re-clicking the same shard still scrolls/focuses. */
    highlightSeq?: number;
    focusDrift?: { from: number; to: number } | null;
    targets?: readonly number[];
    targetKind?: 'drift' | 'rekindle';
    interactive?: boolean;
    onactivate?: (id: number) => void;
    onshortcut?: (action: BoardShortcut, id: number) => void;
    step?: PlaybackStep | null;
    t?: number;
    chips?: readonly BattleEvent[];
    /** Battle notes can be opened (playback); while one is pinned the caller may hold the clock. */
    chipsLive?: boolean;
    onhold?: (on: boolean) => void;
    bell?: BellView | null;
    /** Bell-Tide forecast per shard (planning only). */
    forecast?: ReadonlyArray<BellForecast | null>;
    /** Draw playback as still frames (reduced motion). */
    still?: boolean;
    /** 'contain': fit the whole board in the box. 'width': fill the width; while interactive, zoom so every shard's tap area is at least 44 px and pan sideways. */
    fit?: 'contain' | 'width';
    /** With 'contain': stretch the layout into an ellipse that fills the box (tablet and desktop). */
    spread?: boolean;
    label?: string;
  }

  let {
    map,
    seed,
    viewSeat,
    me,
    shards,
    braced = [],
    kindles = [],
    rekindle = null,
    drifts = [],
    selected = null,
    highlightShard = null,
    highlightSeq = 0,
    focusDrift = null,
    targets = [],
    targetKind = 'drift',
    interactive = false,
    onactivate,
    onshortcut,
    step = null,
    t = 0,
    chips = [],
    chipsLive = false,
    onhold,
    bell = null,
    forecast = [],
    still = false,
    fit = 'contain',
    spread = false,
    label = 'Sky map',
  }: Props = $props();

  // ---------------------------------------------------------------- size, stretch, zoom and pan
  /** Smallest tap area wanted on touch screens, in CSS px (a little over 44 for rounding). */
  const TARGET_PX = 45;
  /** Largest stretch of the layout along one axis (keeps the eight-fold pattern readable). */
  const MAX_STRETCH = 1.75;
  let rootW = $state(0);
  let rootH = $state(0);
  let scrollX = $state(0);
  let scroller: HTMLDivElement | undefined = $state();
  const stretchable = $derived(spread && fit === 'contain' && rootW > 0 && rootH > 0);
  const quant = (v: number): number => Math.round(v * 20) / 20;
  const kx = $derived(stretchable ? quant(Math.min(MAX_STRETCH, Math.max(1, rootW / rootH))) : 1);
  const ky = $derived(stretchable ? quant(Math.min(MAX_STRETCH, Math.max(1, rootH / rootW))) : 1);
  const geom = $derived(buildGeometry(map, seed, viewSeat, kx, ky));
  const g = (id: number): ShardGeom => geom.shards[id] as ShardGeom;
  const targetSet = $derived(new Set(targets));
  const RINGS = [0.24, 0.42, 0.58, 0.76, 0.92];

  /** Radius of the guild-name band: between the two engraved rim circles. */
  const NAME_R = MAP_R * 1.055;
  /** Space kept outside the name band on the phone board. */
  const NAME_ROOM = 3.2;
  // The phone board is cut tight around the shards, with room for the guild names on the rim.
  const halfX = $derived(fit === 'width' ? Math.max(geom.fitHalf, NAME_R + NAME_ROOM) : VIEW * kx);
  const halfY = $derived(fit === 'width' ? Math.max(geom.fitHalf, NAME_R + NAME_ROOM) : VIEW * ky);
  const basePpu = $derived(fit === 'width' ? rootW / (2 * halfX) : Math.min(rootW / (2 * halfX), rootH / (2 * halfY)));
  /** Extra zoom of the phone board after a tap on the centre of the Heartring. */
  const HEART_ZOOM = 1.25;
  let heartZoom = $state(false);
  const baseZoom = $derived(fit === 'width' && interactive && basePpu > 0 ? Math.max(1, TARGET_PX / (geom.minDist * basePpu)) : 1);
  const zoom = $derived(fit === 'width' && interactive && heartZoom ? baseZoom * HEART_ZOOM : baseZoom);
  /** CSS px per board unit. */
  const ppu = $derived(basePpu > 0 ? basePpu * zoom : 4);
  const boxW = $derived(basePpu > 0 ? Math.floor(2 * halfX * ppu) : 0);
  const boxH = $derived(basePpu > 0 ? Math.floor(2 * halfY * ppu) : 0);
  /** Phone board: full chips only for the player's battles, compact markers for the rest. */
  const narrow = $derived(fit === 'width');
  const panning = $derived(fit === 'width' && boxW > rootW + 1);

  /** Zoom the phone board in on the Heartring, or back out: a tap on the map's centre, or the corner button. */
  async function toggleHeartZoom(): Promise<void> {
    heartZoom = !heartZoom;
    await tick();
    if (!scroller) return;
    scroller.scrollLeft = Math.max(0, (boxW - rootW) / 2);
    if (heartZoom) scroller.querySelector('.heart-zoom')?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  }

  // Keep the panned board centred when its size changes (the player's Reach is bottom centre).
  $effect(() => {
    const s = boxW;
    const w = rootW;
    if (scroller && fit === 'width') scroller.scrollLeft = Math.max(0, (s - w) / 2);
  });

  // ---------------------------------------------------------------- guild names on the rim
  // Letters of about 11 px on a small board; never larger than the band between the rim circles allows.
  const nameSize = $derived(2.9 * Math.max(1, Math.min(1.5, 11 / (2.9 * ppu))));
  /** One label per Reach: its guild's sigil and name, written along the rim and never upside down. */
  const reachNames = $derived(
    geom.sectorAngle.map((deg, seat) => {
      const a = (deg * Math.PI) / 180;
      const lower = Math.sin(a) > 0.01;
      const span = (20 * Math.PI) / 180;
      const pt = (ang: number): string => `${fmt(Math.cos(ang) * NAME_R * kx)} ${fmt(Math.sin(ang) * NAME_R * ky)}`;
      // Upper half: left to right is clockwise on screen. Lower half: the other way round, so the letters stand upright.
      const from = lower ? a + span : a - span;
      const to = lower ? a - span : a + span;
      const name = guild(seat).name;
      // The sigil sits just before the first letter (half the word's length back along the stretched rim).
      const lead = ((name.length * 0.33 + 1.4) * nameSize) / Math.hypot(NAME_R * kx * Math.sin(a), NAME_R * ky * Math.cos(a));
      const sa = lower ? a + lead : a - lead;
      return {
        seat,
        name,
        d: `M${pt(from)}A${fmt(NAME_R * kx)} ${fmt(NAME_R * ky)} 0 0 ${lower ? 0 : 1} ${pt(to)}`,
        sx: Math.cos(sa) * NAME_R * kx,
        sy: Math.sin(sa) * NAME_R * ky,
      };
    }),
  );

  // Per-guild paint, computed once.
  const paint = GUILDS.map((gd) => ({
    island: mix(gd.color, INK, 0.5),
    islandHi: mix(gd.color, INK, 0.28),
    dim: mix(gd.color, INK, 0.78),
    core: mix(gd.color, '#FFF7E4', 0.72),
    mid: mix(gd.color, '#FFF7E4', 0.25),
  }));

  function ease(x: number): number {
    return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
  }
  const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
  const et = $derived(ease(clamp01(t)));
  /** Progress used for short-lived effects; a readable still frame under reduced motion. */
  const ft = $derived(still ? 0.15 : et);

  function ringArc(a: ShardGeom, b: ShardGeom): string {
    // The Heartring follows the (possibly stretched) engraved ring: an elliptical arc.
    const r = ((a.dist + b.dist) / 2) * MAP_R;
    const cross = a.c.x * b.c.y - a.c.y * b.c.x;
    return `M${fmt(a.c.x)} ${fmt(a.c.y)}A${fmt(r * geom.kx)} ${fmt(r * geom.ky)} 0 0 ${cross > 0 ? 1 : 0} ${fmt(b.c.x)} ${fmt(b.c.y)}`;
  }

  function isLinkLit(a: number, b: number): boolean {
    if (selected === null) return false;
    return (a === selected && targetSet.has(b)) || (b === selected && targetSet.has(a));
  }

  // ---------------------------------------------------------------- keyboard (roving focus)
  let focusId: number | null = $state(null);
  const homeShard = $derived.by(() => {
    if (me !== null) {
      const haven = map.shards.find((d) => d.kind === 'haven' && d.reach === me && shards[d.id]?.owner === me);
      if (haven) return haven.id;
      const any = shards.findIndex((s) => s.owner === me);
      if (any >= 0) return any;
      if (targets.length) return targets[0] ?? 0;
    }
    return map.shards.find((d) => d.kind === 'haven' && d.reach === viewSeat)?.id ?? 0;
  });
  const tabStop = $derived(focusId ?? selected ?? homeShard);

  function focusShard(id: number): void {
    focusId = id;
    const el = scroller?.querySelector<SVGGElement>(`[data-shard-id="${id}"]`);
    el?.focus({ preventScroll: false });
  }

  function onKey(e: KeyboardEvent, id: number): void {
    const cmd = boardKeyCommand(e.key, { ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey });
    if (!cmd) return;
    e.preventDefault();
    if (cmd.type === 'move') {
      const next = nextShardInDirection(geom, id, cmd.dir);
      if (next !== null) focusShard(next);
      return;
    }
    if (cmd.type === 'activate') {
      focusId = id;
      onactivate?.(id);
      return;
    }
    focusId = id;
    onshortcut?.(cmd.action, id);
  }

  function onShardClick(id: number): void {
    if (!interactive) return;
    focusId = id;
    onactivate?.(id);
  }

  function lanternR(s: ShardGeom): number {
    return s.def.kind === 'haven' ? 5.4 : s.def.kind === 'hearth' ? 4.9 : 4.6;
  }
  function numeralSize(s: ShardGeom): number {
    return s.def.kind === 'haven' ? 7.4 : 6.6;
  }

  // Brace screens: eight small paper panels around the shard.
  const SCREENS = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => (i * 360) / 8 + 22.5);

  // Small labels grow on a small board so they stay readable on a phone.
  const tagScale = $derived(Math.max(1, Math.min(1.7, 11 / (4.2 * ppu))));

  // Spotlight a shard (from a Recap link): focus it when interactive, scroll into view on narrow screens only,
  // and re-trigger when highlightSeq increments (clicking the same link twice).
  $effect(() => {
    const id = highlightShard;
    void highlightSeq;
    if (id === null || !scroller) return;
    const el = scroller.querySelector<SVGGElement>(`[data-shard-id="${id}"]`);
    if (!el) return;
    if (narrow) el.scrollIntoView({ block: 'center', inline: 'center', behavior: still ? 'instant' : 'smooth' });
    if (interactive) {
      focusId = id;
      el.focus({ preventScroll: !narrow });
    }
  });

  // ---------------------------------------------------------------- battle labels
  const chipScale = $derived(Math.max(1, Math.min(1.8, 11 / (CHIP_FONT * ppu))));
  const chipLayout: BattleLabelLayout[] = $derived(
    chips.length ? layoutBattleLabels(geom, chips, { me, compactOthers: narrow, scale: chipScale, halfX, halfY }) : [],
  );
  // At phone width (narrow), battle labels and numbered markers on the map are non-interactive
  // visual indicators (FR-013: the battle list below provides >= 44 px tap targets for every sentence).
  const chipsInteractive = $derived(chipsLive && !narrow);
  let hover: number | null = $state(null);
  let pinned: number | null = $state(null);
  const noteFor = $derived(chipsInteractive ? (pinned ?? hover) : null);
  const noteChip = $derived(noteFor === null ? null : (chipLayout.find((c) => c.battle.shard === noteFor) ?? null));

  // New results close any open note.
  $effect(() => {
    void chips;
    pinned = null;
    hover = null;
  });
  $effect(() => {
    onhold?.(chipsLive && pinned !== null);
  });

  function togglePin(shard: number): void {
    pinned = pinned === shard ? null : shard;
  }
  function onWindowKey(e: KeyboardEvent): void {
    if (e.key === 'Escape' && pinned !== null) pinned = null;
  }

  /** Note box position in CSS px inside the board square, kept inside the visible part. */
  const notePos = $derived.by(() => {
    if (!noteChip) return null;
    const c = noteChip;
    const w = Math.min(300, rootW - 16);
    const x = (c.x + halfX) * ppu;
    const yTop = (c.y - (c.full ? c.h / 2 : MARKER_R) * c.scale + halfY) * ppu;
    const yBot = (c.y + (c.full ? c.h / 2 : MARKER_R) * c.scale + halfY) * ppu;
    const lo = (fit === 'width' ? scrollX : 0) + w / 2 + 8;
    const hi = (fit === 'width' ? scrollX + rootW : boxW) - w / 2 - 8;
    const left = Math.max(lo, Math.min(hi, x));
    const above = c.y > 0;
    return { left, w, top: above ? yTop - 8 : yBot + 8, above };
  });

  // ---------------------------------------------------------------- the Bell's toll
  const tollFx = $derived.by(() => {
    if (!bell || bell.toll.length === 0) return [];
    const n = bell.toll.length;
    return bell.toll.map((e, i) => {
      const w = tollWindow(i, n);
      const p = clamp01((bell.tollT - w.start) / (w.end - w.start));
      return { e, p, started: bell.tollT >= w.start, done: bell.tollT >= w.end };
    });
  });
  const tollArrived = $derived(tollFx.filter((f) => f.done).length);
  const tollShare = $derived(tollFx.length ? tollArrived / tollFx.length : 0);

  /** A mote's path from a shard to the Bell at the centre: a gentle curve. */
  function tollPos(s: ShardGeom, p: number): { x: number; y: number } {
    const k = ease(p);
    const bow = Math.sin(k * Math.PI) * 6;
    return { x: s.c.x * (1 - k) + -s.out.y * bow, y: s.c.y * (1 - k) + s.out.x * bow };
  }
</script>

<svelte:window onkeydown={onWindowKey} />

<div class="board-frame" class:width={fit === 'width'} class:panning>
  <div
    class="board-root"
    bind:this={scroller}
    bind:clientWidth={rootW}
    bind:clientHeight={rootH}
    onscroll={(e) => (scrollX = (e.currentTarget as HTMLDivElement).scrollLeft)}
    style={fit === 'width' && boxH > 0 ? `height:${boxH}px` : undefined}
  >
    <div class="board-square" style={boxW > 0 ? `width:${boxW}px;height:${boxH}px` : undefined}>
<svg class="board" viewBox="{-halfX} {-halfY} {halfX * 2} {halfY * 2}" role="group" aria-label={label}>
  <defs>
    {#each GUILDS as gd, seat (seat)}
      <radialGradient id="glow-{seat}">
        <stop offset="0" stop-color={gd.color} stop-opacity="0.75" />
        <stop offset="0.45" stop-color={gd.color} stop-opacity="0.28" />
        <stop offset="1" stop-color={gd.color} stop-opacity="0" />
      </radialGradient>
      <radialGradient id="lantern-{seat}" cx="0.42" cy="0.38" r="0.7">
        <stop offset="0" stop-color="#FFFBF0" />
        <stop offset="0.5" stop-color={paint[seat]?.core} />
        <stop offset="1" stop-color={paint[seat]?.mid} />
      </radialGradient>
      <linearGradient id="isle-{seat}" x1="0" y1="0" x2="0.4" y2="1">
        <stop offset="0" stop-color={paint[seat]?.islandHi} />
        <stop offset="1" stop-color={paint[seat]?.island} />
      </linearGradient>
    {/each}
    <linearGradient id="isle-neutral" x1="0" y1="0" x2="0.4" y2="1">
      <stop offset="0" stop-color="#EEF0F7" />
      <stop offset="1" stop-color="#B5BBD3" />
    </linearGradient>
    <radialGradient id="mote-core">
      <stop offset="0" stop-color="#FFFFFF" />
      <stop offset="0.5" stop-color="#FFF3D0" stop-opacity="0.9" />
      <stop offset="1" stop-color="#FFF3D0" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="flash">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="1" />
      <stop offset="0.35" stop-color={GOLD} stop-opacity="0.8" />
      <stop offset="1" stop-color={GOLD} stop-opacity="0" />
    </radialGradient>
    <radialGradient id="centre-wash">
      <stop offset="0" stop-color={GOLD} stop-opacity="0.16" />
      <stop offset="1" stop-color={GOLD} stop-opacity="0" />
    </radialGradient>
    <radialGradient id="bell-wash">
      <stop offset="0.82" stop-color={GOLD} stop-opacity="0" />
      <stop offset="0.97" stop-color={GOLD} stop-opacity="0.32" />
      <stop offset="1" stop-color="#FFF6DA" stop-opacity="0.9" />
    </radialGradient>
    <radialGradient id="bell-fill">
      <stop offset="0" stop-color="#FFF6DA" stop-opacity="0.95" />
      <stop offset="0.4" stop-color={GOLD} stop-opacity="0.55" />
      <stop offset="1" stop-color={GOLD} stop-opacity="0" />
    </radialGradient>
  </defs>

  <!-- Engraved chart: rings, sector rules, rim ticks, sector sigils, stars -->
  <g class="chart" aria-hidden="true">
    {#each geom.stars as s, i (i)}
      <circle class="star" class:twinkle={s.tw} cx={s.x} cy={s.y} r={s.r} opacity={s.o} style="--i:{i}" />
    {/each}
    <circle r={MAP_R * 0.3} fill="url(#centre-wash)" />
    {#each RINGS as rr, i (i)}
      <ellipse class="ring" class:dotted={i % 2 === 1} rx={rr * MAP_R * kx} ry={rr * MAP_R * ky} />
    {/each}
    <ellipse class="rim" rx={MAP_R * 1.035 * kx} ry={MAP_R * 1.035 * ky} />
    <ellipse class="rim thin" rx={MAP_R * 1.075 * kx} ry={MAP_R * 1.075 * ky} />
    {#each Array.from({ length: 72 }, (_, i) => i) as i (i)}
      {@const a = ((i * 5 + (geom.sectorAngle[0] ?? 0)) * Math.PI) / 180}
      {@const long = i % 9 === 0}
      <line
        class="tick"
        class:long
        x1={Math.cos(a) * MAP_R * 1.035 * kx}
        y1={Math.sin(a) * MAP_R * 1.035 * ky}
        x2={Math.cos(a) * MAP_R * (long ? 1.075 : 1.052) * kx}
        y2={Math.sin(a) * MAP_R * (long ? 1.075 : 1.052) * ky}
      />
    {/each}
    {#each geom.sectorAngle as deg, k (k)}
      {@const b = ((deg + 22.5) * Math.PI) / 180}
      <line class="sector" x1={Math.cos(b) * MAP_R * 0.33 * kx} y1={Math.sin(b) * MAP_R * 0.33 * ky} x2={Math.cos(b) * MAP_R * kx} y2={Math.sin(b) * MAP_R * ky} />
    {/each}
    <!-- centre medallion -->
    <g class="medallion">
      <circle r="9.5" class="med-ring" />
      <circle r="7.6" class="med-ring thin" />
      <path class="med-star" d="M0 -6.6 L1.1 -1.1 L6.6 0 L1.1 1.1 L0 6.6 L-1.1 1.1 L-6.6 0 L-1.1 -1.1Z" />
      <path class="med-star small" d="M0 -4 L0.8 -0.8 L4 0 L0.8 0.8 L0 4 L-0.8 0.8 L-4 0 L-0.8 -0.8Z" transform="rotate(45)" />
    </g>
  </g>

  <!-- Constellation links -->
  <g class="links" aria-hidden="true">
    {#each geom.links as l (l.a * 64 + l.b)}
      {@const a = g(l.a)}
      {@const b = g(l.b)}
      {#if l.ring}
        <path class="link" class:lit={isLinkLit(l.a, l.b)} d={ringArc(a, b)} />
      {:else}
        <line class="link" class:lit={isLinkLit(l.a, l.b)} x1={a.c.x} y1={a.c.y} x2={b.c.x} y2={b.c.y} />
      {/if}
    {/each}
  </g>

  <!-- Each Reach's guild, by sigil and name, on the rim -->
  <g class="guild-names" aria-hidden="true">
    {#each reachNames as n (n.seat)}
      <path id="name-arc-{n.seat}" d={n.d} fill="none" />
      <text class="guild-name" data-guild-name={n.seat} font-size={fmt(nameSize)} fill={guild(n.seat).color}>
        <textPath href="#name-arc-{n.seat}" startOffset="50%">{n.name}</textPath>
      </text>
      <Sigil seat={n.seat} x={Number(fmt(n.sx))} y={Number(fmt(n.sy))} size={Number(fmt(nameSize * 1.15))} />
    {/each}
  </g>

  <!-- Lantern light spilling onto the sky (under the islands) -->
  <g class="glows" aria-hidden="true">
    {#each geom.shards as s (s.id)}
      {@const st = shards[s.id]}
      {#if st && st.owner !== null && st.sparks > 0}
        <circle
          class="glow"
          class:flare={bell !== null}
          cx={s.c.x}
          cy={s.c.y}
          r={s.r * (1.25 + 0.13 * Math.min(8, st.sparks))}
          fill="url(#glow-{st.owner})"
          opacity={0.45 + 0.06 * Math.min(8, st.sparks)}
          style="--d:{(s.dist * 1.5).toFixed(2)}s; --b:{(s.id % 7) * 0.7}s"
        />
      {/if}
    {/each}
  </g>

  <!-- Phone: a tap on the centre of the Heartring zooms in on it (and back out). It lies under the shards and touches no hit circle. -->
  {#if narrow && interactive && geom.centreR > 0}
    <!-- Pointer shortcut only: the corner button does the same for keyboard and assistive technology. -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <circle class="heart-zoom" class:on={heartZoom} r={fmt(geom.centreR)} data-zoomed={heartZoom} aria-hidden="true" onclick={toggleHeartZoom} />
  {/if}

  <!-- Shards. Only the invisible hit circle takes pointer events; hit circles never overlap. -->
  <g class="shards">
    {#each geom.shards as s (s.id)}
      {@const st = shards[s.id] ?? { owner: null, sparks: 0 }}
      {@const owner = st.owner}
      {@const dim = owner !== null && st.sparks === 0}
      {@const isTarget = targetSet.has(s.id)}
      {@const isSel = selected === s.id}
      {@const plus = kindles[s.id] ?? 0}
      {@const lr = lanternR(s)}
      {@const fc = forecast[s.id] ?? null}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex (focusable only while role is button) -->
      <g
        class="shard"
        class:interactive
        class:target={isTarget}
        class:selected={isSel}
        class:mine={owner !== null && owner === me}
        data-shard-id={s.id}
        data-owner={owner === null ? 'none' : owner}
        data-sparks={st.sparks}
        data-kind={s.def.kind}
        data-links={s.def.links.join(',')}
        data-forecast={fc ?? undefined}
        data-highlighted={highlightShard === s.id ? 'true' : undefined}
        role={interactive ? 'button' : 'img'}
        tabindex={interactive ? (s.id === tabStop ? 0 : -1) : undefined}
        data-rekindle={rekindle === s.id ? '' : undefined}
        aria-label={shardLabel(map, s.id, st, me, {
          kindle: plus,
          kindleIncluded: true,
          braced: Boolean(braced[s.id]),
          driftsOut: drifts.filter((d) => d.from === s.id).length,
          rekindle: rekindle === s.id,
        }) +
          (isTarget ? (targetKind === 'rekindle' ? ', Rekindle target' : ', drift target') : '') +
          (fc === 'scores' ? ', scores at the Bell' : fc === 'dims' ? ', scores, then goes Dim after the Toll' : fc === 'dim' ? ', Dim, scores nothing at the Bell' : '')}
        aria-pressed={interactive ? isSel : undefined}
        onclick={() => onShardClick(s.id)}
        onkeydown={(e) => interactive && onKey(e, s.id)}
        onfocus={() => (focusId = s.id)}
      >
        <circle class="hit" cx={s.c.x} cy={s.c.y} r={s.hit} />
        {#if isTarget}
          <circle class="target-ring" class:rekindle={targetKind === 'rekindle'} cx={s.c.x} cy={s.c.y} r={s.r + 2.4} />
        {/if}
        {#if isSel || rekindle === s.id}
          <circle class="sel-halo" cx={s.c.x} cy={s.c.y} r={s.r + 3.2} />
          <circle class="sel-ring" cx={s.c.x} cy={s.c.y} r={s.r + 2.2} />
        {/if}
        {#if highlightShard === s.id}
          <circle class="spotlight-ring" cx={s.c.x} cy={s.c.y} r={s.r + 3.8} />
        {/if}
        <circle class="focus-ring" cx={s.c.x} cy={s.c.y} r={s.r + 3.6} />
        <g class="lift">
          <path class="shadow" d={s.path} transform="translate({fmt(s.c.x + 0.9)} {fmt(s.c.y + 1.7)}) rotate({fmt(s.rot)})" />
          <g transform="translate({fmt(s.c.x)} {fmt(s.c.y)}) rotate({fmt(s.rot)})">
            <path
              class="isle"
              class:neutral={owner === null}
              d={s.path}
              fill={owner === null ? 'url(#isle-neutral)' : dim ? paint[owner]?.dim : `url(#isle-${owner})`}
            />
            <path class="crease" class:on-dark={owner !== null} d={s.crease} />
            {#if s.inset}
              <path class="inset" class:on-dark={owner !== null} d={s.inset} />
            {/if}
            {#if s.def.kind === 'gate'}
              <path class="gate-mark" class:on-dark={owner !== null} d="M-2.6 -{s.r * 0.98} v1.8 M2.6 -{s.r * 0.98} v1.8 M-2.6 {s.r * 0.98} v-1.8 M2.6 {s.r * 0.98} v-1.8" />
            {/if}
            {#if s.def.kind === 'heart'}
              <circle class="heart-mark" class:on-dark={owner !== null} r={s.r * 0.82} />
            {/if}
          </g>

          {#if braced[s.id]}
            <g class="screens" aria-hidden="true">
              <circle class="screen-ring" cx={s.c.x} cy={s.c.y} r={s.r + 1.7} />
              {#each SCREENS as deg (deg)}
                <rect
                  class="screen"
                  x="-1.35"
                  y="-0.8"
                  width="2.7"
                  height="1.6"
                  rx="0.25"
                  transform="translate({fmt(s.c.x)} {fmt(s.c.y)}) rotate({deg}) translate(0 {-(s.r + 1.7)})"
                />
              {/each}
            </g>
          {/if}

          {#if owner !== null}
            {@const sa = Math.atan2(s.out.y, s.out.x) + Math.PI / 3.2}
            {@const sx = s.c.x + Math.cos(sa) * (s.r * 0.98)}
            {@const sy = s.c.y + Math.sin(sa) * (s.r * 0.98)}
            {#if dim}
              <circle class="lantern unlit" cx={s.c.x} cy={s.c.y} r={lr} stroke={guild(owner).color} />
            {:else}
              <circle class="lantern" cx={s.c.x} cy={s.c.y} r={lr} fill="url(#lantern-{owner})" stroke={INK} />
            {/if}
            <text
              class="num"
              class:dim
              x={s.c.x}
              y={s.c.y}
              font-size={numeralSize(s)}
              fill={dim ? guild(owner).color : INK}
            >{st.sparks}</text>
            <circle class="seal" cx={sx} cy={sy} r="2.7" stroke={guild(owner).color} />
            <Sigil seat={owner} x={sx} y={sy} size={3.6} />
          {:else}
            <text class="num neutral" x={s.c.x} y={s.c.y} font-size={numeralSize(s) * 0.86}>{st.sparks}</text>
          {/if}
        </g>
      </g>
    {/each}
  </g>

  <!-- Planned drifts -->
  {#if drifts.length && !step}
    <g class="arrows" aria-hidden="true">
      {#each drifts as d (d.from * 64 + d.to)}
        {@const ar = arrowPath(g(d.from), g(d.to))}
        {@const hot = focusDrift !== null && focusDrift.from === d.from && focusDrift.to === d.to}
        <path class="arrow-under" d={ar.d} />
        <path class="arrow" class:hot d={ar.d} />
        <path class="arrow-head" class:hot d="M0.6 0 L-3.4 -2.3 L-2.4 0 L-3.4 2.3Z" transform="translate({fmt(ar.end.x)} {fmt(ar.end.y)}) rotate({fmt(ar.angle)})" />
        <g transform="translate({fmt(ar.mid.x)} {fmt(ar.mid.y)}) scale({fmt(tagScale)})">
          <circle class="arrow-badge" class:hot r="3.4" />
          <text class="arrow-count">{d.count}</text>
        </g>
      {/each}
    </g>
  {/if}

  <!-- Bell-Tide forecast on the player's shards: scores, scores then goes Dim, or Dim (scores nothing) -->
  {#if !step && forecast.length}
    <g class="forecast" aria-hidden="true">
      {#each forecast as fc, id (id)}
        {#if fc}
          {@const s = g(id)}
          <g transform="translate({fmt(s.c.x - s.r * 0.82)} {fmt(s.c.y - s.r * 0.82)}) scale({fmt(tagScale * 1.3)})">
            <circle class="fc-disc" class:off={fc === 'dim'} r="2.5" />
            {#if fc === 'scores'}
              <path class="fc-star" d="M0 -1.9 L0.5 -0.5 L1.9 0 L0.5 0.5 L0 1.9 L-0.5 0.5 L-1.9 0 L-0.5 -0.5Z" />
            {:else if fc === 'dims'}
              <path class="fc-half" d="M0 -1.5 A1.5 1.5 0 0 0 0 1.5Z" />
              <circle class="fc-ring" r="1.5" />
            {:else}
              <circle class="fc-ring off" r="1.5" />
              <path class="fc-slash" d="M-1.6 1.6 L1.6 -1.6" />
            {/if}
          </g>
        {/if}
      {/each}
    </g>
  {/if}

  <!-- Kindle preview tags (above everything on the board) -->
  {#if !step}
    <g class="plus-tags" aria-hidden="true">
      {#each kindles as k, id (id)}
        {#if k > 0}
          {@const s = g(id)}
          <g class="plus-tag" transform="translate({fmt(s.c.x + lanternR(s) * 0.9)} {fmt(s.c.y - lanternR(s) * 1.05)}) scale({fmt(tagScale)})">
            <rect x="-3.9" y="-2.4" width="7.8" height="4.8" rx="2.4" />
            <text y="0.1">+{k}</text>
          </g>
        {/if}
      {/each}
    </g>
  {/if}

  <!-- Playback effects -->
  {#if step}
    <g class="fx" aria-hidden="true">
      {#each step.bursts as b, i (i)}
        {@const s = g(b.shard)}
        <g style="opacity:{1 - ft}" transform="translate(0 {-6 * ft})">
          <text class="burst" x={s.c.x} y={s.c.y - s.r - 1.5} fill={guild(b.seat).color} font-size={4.6 * tagScale}>+{b.count}</text>
        </g>
        {#if !still}
          {#each [0, 1, 2] as j (j)}
            <circle cx={s.c.x + (j - 1) * 2.2} cy={s.c.y - s.r * 1.8 * (1 - et) - j} r={0.7} fill="#FFF6DD" opacity={1 - et * 0.8} />
          {/each}
        {/if}
      {/each}

      {#each step.travellers as tr, i (i)}
        {@const a = g(tr.from)}
        {@const b = g(tr.to)}
        {@const p = tr.p0 + (tr.p1 - tr.p0) * (step.kind === 'arrive' ? ease(Math.min(1, t * 2)) : et)}
        {@const pos = alongLink(a, b, p)}
        {@const op = tr.fade ? (still ? 0.45 : 1 - et) : tr.p1 === 1 ? (still ? 0 : 1 - Math.max(0, (t - 0.5) / 0.2)) : 1}
        {#if (tr.count > 0 || tr.fade) && op > 0}
          <g class="mote" style="opacity:{op}">
            {#if !still}
              {#each [0.06, 0.12] as lag (lag)}
                {@const tp = alongLink(a, b, Math.max(0, p - lag))}
                <circle cx={tp.x} cy={tp.y} r={lag === 0.06 ? 1.1 : 0.7} fill={guild(tr.seat).color} opacity={0.7 - lag * 3} />
              {/each}
            {/if}
            <circle cx={pos.x} cy={pos.y} r="4" fill="url(#mote-core)" />
            <circle cx={pos.x} cy={pos.y} r="2" fill={guild(tr.seat).color} stroke={INK} stroke-width="0.35" />
            <text class="mote-count" x={pos.x + 2.8} y={pos.y - 2.8} font-size={4.4 * tagScale}>{tr.count}</text>
          </g>
        {/if}
      {/each}

      {#each step.rekindles as r, i (i)}
        {@const s = g(r.shard)}
        {@const k = still ? 1 : Math.min(1, et * 2)}
        <g class="mote" style="opacity:{still ? 1 : 1 - Math.max(0, et - 0.6) * 2.5}">
          <circle cx={s.c.x + s.out.x * 26 * (1 - k)} cy={s.c.y + s.out.y * 26 * (1 - k) - 4 * (1 - k)} r="4" fill="url(#mote-core)" />
          <circle cx={s.c.x + s.out.x * 26 * (1 - k)} cy={s.c.y + s.out.y * 26 * (1 - k) - 4 * (1 - k)} r="2" fill={guild(r.seat).color} stroke={INK} stroke-width="0.35" />
        </g>
      {/each}

      {#each step.clashes as c, i (i)}
        {@const mid = alongLink(g(c.a.from), g(c.a.to), 0.5)}
        {@const f = still ? 0.6 : Math.sin(Math.min(1, et * 1.4) * Math.PI)}
        <circle cx={mid.x} cy={mid.y} r={still ? 6 : 3 + 7 * Math.min(1, et * 1.4)} fill="url(#flash)" opacity={f} />
        <g class="clash-tag" style="opacity:{still ? 1 : Math.min(1, et * 3)}" transform="translate({fmt(mid.x)} {fmt(mid.y + 5.8 * tagScale)}) scale({fmt(tagScale)})">
          <rect x="-8" y="-2.6" width="16" height="5.2" rx="1.4" />
          <text y="0.1">{c.a.sent} × {c.b.sent}</text>
        </g>
      {/each}

      {#each step.scatters as sc, i (i)}
        {@const s = g(sc.shard)}
        {#each Array.from({ length: Math.min(6, sc.lost + 2) }, (_, j) => j) as j (j)}
          {@const a = (j / 6) * Math.PI * 2 + sc.shard}
          <circle cx={s.c.x + Math.cos(a) * (s.r + 9 * ft)} cy={s.c.y + Math.sin(a) * (s.r + 9 * ft)} r="0.8" fill="#FFF3D0" opacity={1 - ft} />
        {/each}
        <text class="burst scatter" x={s.c.x} y={s.c.y - s.r - 2 - 3 * ft} style="opacity:{1 - ft * 0.7}" font-size={4.6 * tagScale}>−{sc.lost}</text>
      {/each}
    </g>
  {/if}

  <!-- Battle results -->
  {#if chipLayout.length}
    <g class="chips" class:live={chipsInteractive} aria-hidden="true">
      {#each chipLayout as c (c.battle.shard)}
        {#if c.leader}
          <line class="chip-leader" x1={c.leader.x1} y1={c.leader.y1} x2={c.leader.x2} y2={c.leader.y2} />
        {/if}
      {/each}
      {#each chipLayout as c (c.battle.shard)}
        {@const open = noteFor === c.battle.shard}
        <!-- Pointer shortcut on desktop/tablet; non-interactive at phone width (the battle list gives every sentence). -->
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
        <g
          class="chip"
          class:full={c.full}
          class:marker={!c.full}
          class:mine={c.mine}
          class:open
          class:tie={c.result === 'tie'}
          class:took={c.result === 'took'}
          data-battle-shard={c.battle.shard}
          data-battle-index={c.index}
          data-chip={c.full ? 'full' : 'marker'}
          data-interactive={chipsInteractive ? 'true' : 'false'}
          transform="translate({fmt(c.x)} {fmt(c.y)}) scale({fmt(c.scale)})"
          onpointerenter={(e) => chipsInteractive && e.pointerType === 'mouse' && (hover = c.battle.shard)}
          onpointerleave={(e) => chipsInteractive && e.pointerType === 'mouse' && hover === c.battle.shard && (hover = null)}
          onclick={() => chipsInteractive && togglePin(c.battle.shard)}
        >
          {#if c.full}
            <rect class="chip-bg" x={-c.w / 2} y={-c.h / 2} width={c.w} height={c.h} rx={c.h / 2} />
            {#each c.parts as part, i (i)}
              {#if part.kind === 'num'}
                <text class="chip-num" x={part.x - c.w / 2} y="0.15">{part.text}</text>
              {:else if part.kind === 'sigil'}
                {#if part.seat === null}
                  <path d="M{fmt(part.x - c.w / 2)} -1.9 l1.6 1.9 l-1.6 1.9 l-1.6 -1.9Z" class="neutral-pip" />
                {:else}
                  <Sigil seat={part.seat} x={part.x - c.w / 2} y={0} size={4.2} />
                {/if}
              {:else}
                <text class="chip-text {part.tone}" x={part.x - c.w / 2} y="0.15">{part.text}</text>
              {/if}
            {/each}
          {:else}
            <circle class="marker-hit" r={MARKER_R + 1.4} />
            {#if c.result === 'took'}
              <!-- Diamond frame for captures so took vs held never depends on colour alone (FR-016) -->
              <polygon
                class="marker-bg marker-took"
                points="0,{fmt(-MARKER_DIAMOND_R)} {fmt(MARKER_DIAMOND_R)},0 0,{fmt(MARKER_DIAMOND_R)} {fmt(-MARKER_DIAMOND_R)},0"
              />
            {:else}
              <circle class="marker-bg" r={MARKER_R} />
            {/if}
            {#if c.result === 'tie'}
              <text class="marker-tie" y="0.1">=</text>
            {:else if c.winner === null}
              <path d="M0 -1.6 l1.3 1.6 l-1.3 1.6 l-1.3 -1.6Z" class="neutral-pip" />
            {:else}
              <Sigil seat={c.winner} size={3.2} />
            {/if}
            <g class="marker-badge" transform="translate({fmt(MARKER_BADGE_OFFSET)} {fmt(-MARKER_BADGE_OFFSET)})">
              <circle class="marker-badge-bg" r={MARKER_BADGE_R} />
              <text class="marker-num" y="0.15">{c.index}</text>
            </g>
          {/if}
        </g>
      {/each}
    </g>
  {/if}

  <!-- The Bell, and its toll: every lit shard gives one spark of light to the Bell -->
  {#if bell}
    {#key bell.key}
      <g class="bell" class:final={bell.last} class:still aria-hidden="true">
        <ellipse class="sweep-wash" rx={MAP_R * 1.08 * kx} ry={MAP_R * 1.08 * ky} fill="url(#bell-wash)" />
        <ellipse class="sweep halo" rx={MAP_R * 1.08 * kx} ry={MAP_R * 1.08 * ky} />
        <ellipse class="sweep" rx={MAP_R * 1.08 * kx} ry={MAP_R * 1.08 * ky} />
        {#if bell.last}
          <ellipse class="sweep late" rx={MAP_R * 1.08 * kx} ry={MAP_R * 1.08 * ky} />
        {/if}

        {#each tollFx as f (f.e.shard)}
          {@const s = g(f.e.shard)}
          {#if f.started && !f.done && !still}
            {@const pos = tollPos(s, f.p)}
            <circle cx={pos.x} cy={pos.y} r="2.6" fill="url(#mote-core)" opacity={1 - f.p * 0.3} />
            <circle cx={pos.x} cy={pos.y} r="0.95" fill={guild(f.e.owner).color} stroke={INK} stroke-width="0.25" />
          {/if}
          {#if f.started}
            <!-- the lantern gives up its light: a ring that fades (and for a shard going Dim, a word) -->
            <circle class="toll-ring" cx={s.c.x} cy={s.c.y} r={lanternR(s) + (still ? 1.2 : 2.6 * f.p)} stroke={f.e.dimmed ? '#ffffff' : GOLD} opacity={Math.max(0, 1 - f.p * 1.1)} />
            {#if f.e.dimmed}
              <g transform="translate({fmt(s.c.x)} {fmt(s.c.y - s.r - 2.6 * tagScale)}) scale({fmt(tagScale)})" opacity={Math.min(1, 0.25 + f.p * 2)}>
                <rect class="dim-tag" x="-5.4" y="-2.3" width="10.8" height="4.6" rx="2.3" />
                <text class="dim-word" y="0.1">Dim</text>
              </g>
            {/if}
          {/if}
        {/each}

        <circle class="bell-fill" r={13 + 9 * tollShare} fill="url(#bell-fill)" opacity={0.25 + 0.75 * tollShare} />
        <g class="bell-mark">
          <circle r="11" class="bell-disc" />
          <text class="bell-word" y="-2.6">{bell.last ? 'Last Bell' : 'Bell'}</text>
          <text class="bell-num" class:tagged={bell.tag !== ''} y="4.6">{ROMAN[bell.bell - 1]}{bell.tag ? ` ${bell.tag}` : ''}</text>
        </g>
        {#if tollArrived > 0}
          <g transform="translate(0 {fmt(11 + 4 * tagScale)}) scale({fmt(tagScale)})">
            <rect class="toll-tag" x="-9" y="-2.5" width="18" height="5" rx="2.5" />
            <text class="toll-count" y="0.1">{tollArrived} tolled</text>
          </g>
        {/if}
      </g>
    {/key}
  {/if}
</svg>

      {#if noteChip && notePos}
        <div
          class="note"
          class:above={notePos.above}
          role="note"
          data-battle-note={noteChip.battle.shard}
          style="left:{notePos.left}px; top:{notePos.top}px; width:{notePos.w}px"
        >
          <p>{battleSentence(map, noteChip.battle, me)}</p>
          {#if pinned !== null}
            <button class="note-close" onclick={() => (pinned = null)} aria-label="Close battle note">×</button>
          {/if}
        </div>
      {/if}
    </div>
  </div>
  {#if panning}
    <div class="edge left" aria-hidden="true"></div>
    <div class="edge right" aria-hidden="true"></div>
  {/if}
  {#if narrow && interactive}
    <button
      type="button"
      class="zoom-heart"
      aria-pressed={heartZoom}
      aria-label={heartZoom ? 'Reset map zoom' : 'Zoom to Heartring centre'}
      onclick={toggleHeartZoom}
    >
      {heartZoom ? 'Reset zoom' : 'Heartring'}
    </button>
  {/if}
</div>

<style>
  .zoom-heart {
    position: absolute;
    top: 0.4rem;
    right: 0.4rem;
    z-index: 4;
    min-width: 44px;
    min-height: 44px;
    padding: 0 0.7rem;
    border-radius: 999px;
    border: 1px solid var(--rule);
    background: rgb(19 17 40 / 0.88);
    color: var(--gold-hi);
    font-size: 0.8rem;
    cursor: pointer;
  }
  .zoom-heart[aria-pressed='true'] {
    border-color: var(--gold);
    background: rgb(235 190 90 / 0.2);
  }
  .board-frame {
    position: relative;
    width: 100%;
    height: 100%;
  }
  .board-frame.width {
    height: auto;
  }
  .board-root {
    width: 100%;
    height: 100%;
    display: grid;
    place-items: center;
  }
  .width .board-root {
    display: block;
    /* Chromium aligns block children with justify-items now: keep the wide square at the start so all of it can be scrolled to. */
    place-items: normal;
    overflow-x: auto;
    overflow-y: hidden;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
  }
  .width .board-root::-webkit-scrollbar {
    display: none;
  }
  .board-square {
    position: relative;
    width: 100%;
    aspect-ratio: 1;
  }
  .edge {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 22px;
    pointer-events: none;
  }
  .edge.left {
    left: 0;
    background: linear-gradient(90deg, rgb(10 9 26 / 0.85), transparent);
  }
  .edge.right {
    right: 0;
    background: linear-gradient(270deg, rgb(10 9 26 / 0.85), transparent);
  }
  .board {
    display: block;
    width: 100%;
    height: 100%;
    overflow: visible;
    user-select: none;
    -webkit-tap-highlight-color: transparent;
    font-family: var(--font-ui);
  }
  .chart,
  .links,
  .glows,
  .arrows,
  .forecast,
  .fx,
  .chips,
  .bell {
    pointer-events: none;
  }
  /* Only the hit circle of a shard takes taps, so neighbouring shards never steal each other's. */
  .shard > :not(.hit) {
    pointer-events: none;
  }
  text {
    text-anchor: middle;
    dominant-baseline: central;
    font-variant-numeric: lining-nums tabular-nums;
  }

  /* Chart */
  .star {
    fill: #f3efff;
  }
  .twinkle {
    @media (prefers-reduced-motion: no-preference) {
      animation: twinkle 6s ease-in-out infinite;
      animation-delay: calc(var(--i) * -0.37s);
    }
  }
  @keyframes twinkle {
    50% {
      opacity: 0.15;
    }
  }
  .ring {
    fill: none;
    stroke: #b7b4e6;
    stroke-opacity: 0.13;
    stroke-width: 0.25;
  }
  .ring.dotted {
    stroke-dasharray: 0.4 1.6;
    stroke-linecap: round;
    stroke-opacity: 0.22;
  }
  .rim {
    fill: none;
    stroke: #d8c79a;
    stroke-opacity: 0.32;
    stroke-width: 0.3;
  }
  .rim.thin {
    stroke-opacity: 0.2;
    stroke-width: 0.2;
  }
  .tick {
    stroke: #d8c79a;
    stroke-opacity: 0.28;
    stroke-width: 0.2;
  }
  .tick.long {
    stroke-opacity: 0.5;
    stroke-width: 0.3;
  }
  .sector {
    stroke: #b7b4e6;
    stroke-opacity: 0.08;
    stroke-width: 0.22;
    stroke-dasharray: 2 2.4;
  }
  .med-ring {
    fill: none;
    stroke: #d8c79a;
    stroke-opacity: 0.35;
    stroke-width: 0.25;
  }
  .med-ring.thin {
    stroke-dasharray: 0.3 0.9;
    stroke-linecap: round;
  }
  .med-star {
    fill: #d8c79a;
    fill-opacity: 0.32;
  }
  .med-star.small {
    fill-opacity: 0.18;
  }

  .heart-zoom {
    fill: transparent;
    cursor: zoom-in;
  }
  .heart-zoom.on {
    cursor: zoom-out;
  }
  .guild-names {
    pointer-events: none;
  }
  .guild-name {
    font-weight: 700;
    letter-spacing: 0.06em;
    stroke: #0d0b1e;
    stroke-width: 0.9;
    paint-order: stroke;
  }

  /* Links */
  .link {
    fill: none;
    stroke: #c9cdf4;
    stroke-opacity: 0.3;
    stroke-width: 0.32;
    transition: stroke 0.2s, stroke-opacity 0.2s;
  }
  .link.lit {
    stroke: var(--gold);
    stroke-opacity: 0.95;
    stroke-width: 0.6;
  }

  /* Glows */
  .glow {
    transform-box: fill-box;
    transform-origin: center;
    @media (prefers-reduced-motion: no-preference) {
      animation: breathe 6s ease-in-out infinite;
      animation-delay: calc(var(--b) * -1);
    }
  }
  @keyframes breathe {
    50% {
      transform: scale(1.06);
    }
  }
  .glow.flare {
    @media (prefers-reduced-motion: no-preference) {
      animation: flare 1.6s ease-out both;
      animation-delay: var(--d);
    }
  }
  .glow.flare {
    @media (prefers-reduced-motion: reduce) {
      opacity: 0.9;
    }
  }
  @keyframes flare {
    0% {
      transform: scale(1);
    }
    30% {
      transform: scale(1.7);
      opacity: 1;
    }
    100% {
      transform: scale(1);
    }
  }

  /* Shards */
  .shard {
    outline: none;
  }
  .shard.interactive {
    cursor: pointer;
  }
  .hit {
    fill: transparent;
  }
  .lift {
    transition: translate 0.18s ease-out;
  }
  @media (hover: hover) {
    .shard.interactive:hover .lift {
      translate: 0 -0.6px;
    }
    .shard.interactive:hover .shadow {
      opacity: 0.75;
    }
  }
  .shadow {
    fill: #05040f;
    opacity: 0.55;
  }
  .isle {
    stroke: #0d0b1e;
    stroke-width: 0.42;
    stroke-linejoin: round;
  }
  .isle.neutral {
    stroke: #2c2a4a;
  }
  .crease {
    fill: none;
    stroke: #ffffff;
    stroke-opacity: 0.45;
    stroke-width: 0.25;
  }
  .crease.on-dark {
    stroke-opacity: 0.16;
  }
  .inset,
  .heart-mark {
    fill: none;
    stroke: #2c2a4a;
    stroke-opacity: 0.55;
    stroke-width: 0.3;
  }
  .heart-mark {
    stroke-dasharray: 0.35 0.8;
    stroke-linecap: round;
    stroke-opacity: 0.8;
  }
  .gate-mark {
    stroke: #2c2a4a;
    stroke-width: 0.55;
    stroke-linecap: round;
    fill: none;
  }
  .on-dark {
    stroke: #fff2d6;
    stroke-opacity: 0.55;
  }
  .lantern {
    stroke-width: 0.35;
  }
  .lantern.unlit {
    fill: #1a1830;
    stroke-width: 0.45;
    stroke-dasharray: 0.8 0.6;
  }
  .num {
    font-weight: 800;
    letter-spacing: -0.02em;
    pointer-events: none;
  }
  .num.neutral {
    fill: #29274a;
    font-weight: 700;
  }
  .num.dim {
    opacity: 0.85;
  }
  .seal {
    fill: #17142e;
    stroke-width: 0.35;
  }
  .plus-tags {
    pointer-events: none;
  }
  .plus-tag rect {
    fill: var(--gold);
    stroke: #17142e;
    stroke-width: 0.35;
  }
  .plus-tag text {
    fill: #17142e;
    font-size: 3.6px;
    font-weight: 800;
  }
  .screen-ring {
    fill: none;
    stroke: #fff2d6;
    stroke-opacity: 0.6;
    stroke-width: 0.3;
  }
  .screen {
    fill: #f6ead0;
    stroke: #17142e;
    stroke-width: 0.3;
  }
  .target-ring {
    fill: rgb(235 190 90 / 0.08);
    stroke: var(--gold);
    stroke-width: 0.5;
    stroke-dasharray: 1.4 1;
    @media (prefers-reduced-motion: no-preference) {
      animation: march 2.4s linear infinite;
    }
  }
  .target-ring.rekindle {
    stroke-width: 0.6;
  }
  @keyframes march {
    to {
      stroke-dashoffset: -4.8;
    }
  }
  .sel-ring {
    fill: none;
    stroke: var(--gold);
    stroke-width: 0.8;
  }
  .spotlight-ring {
    fill: none;
    stroke: #9fe3ff;
    stroke-width: 1.1;
    stroke-dasharray: 2.2 1.4;
    pointer-events: none;
  }
  .sel-halo {
    fill: rgb(235 190 90 / 0.16);
  }
  .focus-ring {
    fill: none;
    stroke: #ffffff;
    stroke-width: 0.5;
    stroke-dasharray: 1 0.8;
    opacity: 0;
  }
  .shard:focus-visible .focus-ring {
    opacity: 1;
  }

  /* Arrows */
  .arrow-under {
    fill: none;
    stroke: #17142e;
    stroke-opacity: 0.85;
    stroke-width: 2.4;
    stroke-linecap: round;
  }
  .arrow {
    fill: none;
    stroke: var(--gold);
    stroke-width: 1.1;
    stroke-linecap: round;
  }
  .arrow.hot {
    stroke: #fff2c8;
    stroke-width: 1.3;
  }
  .arrow-head {
    fill: var(--gold);
    stroke: #17142e;
    stroke-width: 0.3;
  }
  .arrow-head.hot {
    fill: #fff2c8;
  }
  .arrow-badge {
    fill: #17142e;
    stroke: var(--gold);
    stroke-width: 0.45;
  }
  .arrow-badge.hot {
    stroke: #fff2c8;
    stroke-width: 0.7;
  }
  .arrow-count {
    fill: #fff2c8;
    font-size: 4.2px;
    font-weight: 800;
  }

  /* Effects */
  .burst {
    font-size: 4.6px;
    font-weight: 800;
    stroke: #17142e;
    stroke-width: 0.7;
    paint-order: stroke;
  }
  .burst.scatter {
    fill: #fff3d0;
  }
  .mote-count {
    fill: #fffaf0;
    font-size: 3.6px;
    font-weight: 800;
    stroke: #17142e;
    stroke-width: 0.7;
    paint-order: stroke;
  }
  .clash-tag rect {
    fill: #17142e;
    stroke: var(--gold);
    stroke-width: 0.35;
  }
  .clash-tag text {
    fill: #fff2c8;
    font-size: 3.4px;
    font-weight: 700;
  }

  /* Battle chips: "<winner> took|held <losers> · N left", or a compact marker on the shard */
  .chips.live .chip {
    pointer-events: auto;
    cursor: pointer;
  }
  .chip-leader {
    stroke: #d8c79a;
    stroke-opacity: 0.6;
    stroke-width: 0.3;
    stroke-dasharray: 0.6 0.5;
  }
  .chip-bg {
    fill: #120f26;
    fill-opacity: 0.95;
    stroke: #d8c79a;
    stroke-opacity: 0.75;
    stroke-width: 0.3;
  }
  .chip.took .chip-bg {
    stroke: var(--gold);
    stroke-opacity: 1;
    stroke-width: 0.45;
  }
  .chip.tie .chip-bg,
  .chip.tie .marker-bg {
    stroke: #ffffff;
    stroke-dasharray: 0.8 0.6;
  }
  .chip.mine .chip-bg {
    fill: #1f1a3c;
  }
  .chip.open .chip-bg,
  .chip.open .marker-bg {
    stroke: #fff2c8;
    stroke-width: 0.7;
  }
  .chip-text {
    font-size: 3.5px;
    text-anchor: start;
  }
  .chip-text.verb {
    fill: #fff3d0;
    font-weight: 800;
  }
  .chip-text.left {
    fill: var(--gold);
    font-weight: 700;
  }
  .chip-text.more {
    fill: #cfcbe8;
    font-weight: 700;
  }
  .neutral-pip {
    fill: #dadded;
    stroke: #17142e;
    stroke-width: 0.25;
  }
  .marker-hit {
    fill: transparent;
  }
  .marker-bg {
    fill: #120f26;
    stroke: #ffffff;
    stroke-opacity: 0.85;
    stroke-width: 0.45;
  }
  .chip.took .marker-bg {
    stroke: var(--gold);
    stroke-width: 0.6;
  }
  .chip-num {
    fill: var(--gold-hi);
    font-family: var(--font-ui);
    font-size: 3.1px;
    font-weight: 700;
    dominant-baseline: central;
    pointer-events: none;
  }
  .marker-badge-bg {
    fill: #15122b;
    stroke: var(--gold);
    stroke-width: 0.35;
  }
  .marker-num {
    fill: var(--gold-hi);
    font-family: var(--font-ui);
    font-size: 3.0px;
    font-weight: 700;
    text-anchor: middle;
    dominant-baseline: central;
    pointer-events: none;
  }
  .marker-tie {
    fill: #ffffff;
    font-size: 3.6px;
    font-weight: 800;
  }
  .chip {
    @media (prefers-reduced-motion: no-preference) {
      animation: chip-in 0.35s ease-out both;
    }
  }
  @keyframes chip-in {
    from {
      opacity: 0;
    }
  }

  /* Battle note (hover or tap a chip) */
  .note {
    position: absolute;
    z-index: 3;
    translate: -50% 0;
    padding: 0.55rem 2.8rem 0.6rem 0.8rem;
    min-height: 48px;
    border-radius: 10px;
    background: #17142e;
    border: 1px solid rgb(235 190 90 / 0.7);
    box-shadow: 0 14px 30px -12px #000;
    font-size: 0.95rem;
    line-height: 1.35;
    color: var(--text);
  }
  .note.above {
    translate: -50% -100%;
  }
  .note p {
    margin: 0;
  }
  .note-close {
    position: absolute;
    top: 2px;
    right: 2px;
    /* A 44 x 44 px target (FR-013); the glyph stays small. */
    min-width: 44px;
    min-height: 44px;
    border: 0;
    border-radius: 999px;
    background: none;
    color: var(--text-2);
    font-size: 1.15rem;
    cursor: pointer;
  }

  /* Bell-Tide forecast badges */
  .fc-disc {
    fill: #17142e;
    stroke: var(--gold);
    stroke-width: 0.4;
  }
  .fc-disc.off {
    stroke: #9a94bb;
  }
  .fc-star {
    fill: var(--gold);
  }
  .fc-half {
    fill: var(--gold);
  }
  .fc-ring {
    fill: none;
    stroke: var(--gold);
    stroke-width: 0.4;
  }
  .fc-ring.off {
    stroke: #9a94bb;
    stroke-dasharray: 0.5 0.45;
  }
  .fc-slash {
    stroke: #9a94bb;
    stroke-width: 0.45;
    stroke-linecap: round;
  }

  /* Toll */
  .toll-ring {
    fill: none;
    stroke-width: 0.6;
  }
  .dim-tag {
    fill: #0c0a1c;
    stroke: #ffffff;
    stroke-opacity: 0.7;
    stroke-width: 0.3;
  }
  .dim-word {
    fill: #ffffff;
    font-size: 3.2px;
    font-weight: 800;
    letter-spacing: 0.04em;
  }
  .toll-tag {
    fill: #120f26;
    stroke: var(--gold);
    stroke-width: 0.35;
  }
  .toll-count {
    fill: var(--gold-hi);
    font-size: 3.2px;
    font-weight: 700;
  }

  /* Bell */
  .sweep {
    fill: none;
    stroke: #fff2c8;
    stroke-width: 4px;
    vector-effect: non-scaling-stroke;
    transform-origin: 0 0;
    opacity: 0;
    @media (prefers-reduced-motion: no-preference) {
      animation: sweep 1.9s cubic-bezier(0.25, 0.6, 0.3, 1) both;
    }
  }
  .sweep.halo {
    stroke: var(--gold);
    stroke-width: 14px;
    stroke-opacity: 0.22;
  }
  .sweep.late {
    animation-delay: 0.45s;
    stroke: var(--gold);
  }
  .sweep-wash {
    transform-origin: 0 0;
    opacity: 0;
    @media (prefers-reduced-motion: no-preference) {
      animation: sweep 1.9s cubic-bezier(0.25, 0.6, 0.3, 1) both;
    }
  }
  @keyframes sweep {
    0% {
      transform: scale(0.08);
      opacity: 1;
    }
    80% {
      opacity: 0.9;
    }
    100% {
      transform: scale(1);
      opacity: 0;
    }
  }
  .bell-disc {
    fill: #120f26;
    stroke: var(--gold);
    stroke-width: 0.6;
  }
  .final .bell-disc {
    stroke-width: 1;
    fill: #1d1530;
  }
  .bell-word {
    fill: var(--gold);
    font-family: var(--font-display);
    font-size: 3.4px;
    font-style: italic;
  }
  .bell-num {
    fill: #fff2c8;
    font-family: var(--font-display);
    font-size: 6.2px;
  }
  .bell-num.tagged {
    font-size: 5px;
  }
  .bell-mark {
    @media (prefers-reduced-motion: no-preference) {
      animation: bell-mark 0.6s ease-out both;
    }
  }
  /* Reduced motion: the Bell is still a moment, told with static light rather than animation. */
  @media (prefers-reduced-motion: reduce) {
    .sweep-wash {
      transform: scale(1);
      opacity: 0.45;
    }
    .sweep.halo {
      opacity: 0.55;
    }
    .bell-mark {
      opacity: 1;
    }
  }
  @keyframes bell-mark {
    from {
      opacity: 0;
      scale: 0.6;
    }
  }
</style>
