// One match in the browser: planning state for the human seat, bot orders, resolution through
// the rules package, and the playback / Bell clock. All rules come from @chosen8/conquest-rules.
import {
  createMatch,
  emptyOrders,
  incomeBreakdownOf,
  isAdrift,
  isOver,
  ranking,
  rekindleTargets,
  resolveTide,
  validateOrders,
} from '@chosen8/conquest-rules';
import type {
  BattleEvent,
  BellEvent,
  IncomeBreakdown,
  MatchState,
  Orders,
  Placement,
  ShardState,
  TideEvent,
} from '@chosen8/conquest-rules';
import { MIXED_PERSONALITIES, botOrders, botRng, decideOrders } from '@chosen8/conquest-bots';
import type { PersonalityName } from '@chosen8/conquest-bots';
import {
  SPARK_CAP,
  afterToll,
  attempt,
  bellAfter,
  boardShortcutEffect,
  bellBreakdown,
  bellRecap,
  buildSteps,
  defaultDrift,
  dimScoresNothing,
  isBraced,
  kindleOn,
  recapFor,
  rulesOf,
  setBrace,
  setDrift,
  setKindle,
  summarise,
  tidesIn,
  tollWindow,
} from '@chosen8/conquest-ui';
import type {
  BellForecast,
  BellPhase,
  BoardShortcut,
  ConquestSession,
  Mode,
  Phase,
  PlanSummary,
  PlaybackStep,
  RecapLine,
  ScoreRow,
  Speed,
} from '@chosen8/conquest-ui';
import type { RuleParams } from '@chosen8/conquest-rules';

export type { BellForecast, BellPhase, Mode, Phase, ScoreRow, Speed };

const BEAT_MS = 1150;
const HOLD_MS = 380;
/** Bell timeline at 1x, in ms: sweep, count, reorder, then the toll. */
const BELL = { countFrom: 900, countTo: 2500, reorder: 2700, tollFrom: 3200, tollTo: 4900, done: 5300 };

function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function newSeed(): number {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0] ?? 1;
}

export class MatchSession implements ConquestSession {
  readonly mode: Mode;
  readonly seed: number;
  /** The human seat, or null when watching. */
  readonly me: number | null;
  readonly viewSeat = 0;
  readonly personalities: PersonalityName[];

  state: MatchState = $state.raw(createMatch(1));
  phase: Phase = $state('plan');
  orders: Orders = $state.raw(emptyOrders());
  selected: number | null = $state(null);
  focusDrift: { from: number; to: number } | null = $state(null);
  notice: string | null = $state(null);
  speed: Speed = $state(1);
  paused = $state(false);
  /** Playback holds while the player reads a pinned battle note. */
  held = $state(false);

  // Playback
  steps: PlaybackStep[] = $state.raw([]);
  stepIndex = $state(0);
  t = $state(0);
  chips: BattleEvent[] = $state.raw([]);
  private before: MatchState | null = null;
  private pendingEvents: TideEvent[] = [];
  private next: MatchState | null = null;

  // Recap of the last Tide
  recap: RecapLine[] = $state.raw([]);
  recapTide = $state(0);

  // Bell
  bell: BellEvent | null = $state.raw(null);
  bellKey = $state(0);
  bellMs = $state(0);
  private rankBefore: Placement[] = [];

  private raf = 0;
  private lastNow = 0;
  private stepMs = 0;
  private waitMs = 0;
  private noticeTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Reduced motion: the resolution is a row of still frames (each playback step, then the Bell's
   * score, then its toll). No timer moves it on; a frame stays until the player steps with nextStep.
   */
  readonly reduced = prefersReducedMotion();

  constructor(mode: Mode, seed: number) {
    this.mode = mode;
    this.seed = seed;
    this.me = mode === 'play' ? 0 : null;
    const rot = seed % 3;
    this.personalities = Array.from({ length: 8 }, (_, s) => MIXED_PERSONALITIES[(s + rot) % 3] ?? 'balanced');
    if (this.me !== null) this.personalities[this.me] = 'balanced';
    this.state = createMatch(seed);
    this.rankBefore = ranking(this.state);
    if (mode === 'watch') {
      this.speed = 2;
      this.waitMs = 700;
      this.ensureLoop();
    }
  }

  dispose(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    clearTimeout(this.noticeTimer);
  }

  // ---------------------------------------------------------------- derived views

  /** The match's own rule parameters. */
  get rules(): RuleParams {
    return rulesOf(this.state);
  }

  /** Length of this match in Tides. */
  get tides(): number {
    return tidesIn(this.rules);
  }

  get tideNumber(): number {
    // The Tide being planned or played.
    if (this.phase === 'plan') return Math.min(this.tides, this.state.tide + 1);
    if (this.phase === 'over') return this.tides;
    return this.before ? this.before.tide + 1 : this.state.tide;
  }

  get bellsRung(): number {
    return this.state.bells.length;
  }

  get step(): PlaybackStep | null {
    return this.phase === 'playback' ? (this.steps[this.stepIndex] ?? null) : null;
  }

  /** Shards as drawn right now. */
  get displayShards(): readonly ShardState[] {
    if (this.phase === 'bell' && this.bell) {
      // Before the toll the shards hold their pre-toll sparks; each tolled shard drops as its spark leaves.
      const tt = this.tollT;
      const out = this.state.shards.map((s) => ({ owner: s.owner, sparks: s.sparks }));
      const n = this.bell.toll.length;
      this.bell.toll.forEach((e, i) => {
        const o = out[e.shard];
        if (o && tt < tollWindow(i, n).start) o.sparks = e.sparksBefore;
      });
      return out;
    }
    if (this.phase !== 'playback') return this.state.shards;
    const st = this.steps[this.stepIndex];
    if (!st) return this.state.shards;
    const prev = this.stepIndex > 0 ? this.steps[this.stepIndex - 1]?.shards : this.before?.shards;
    const switchAt = st.kind === 'arrive' ? 0.55 : st.kind === 'depart' ? 0 : 0.45;
    return this.t >= switchAt ? st.shards : (prev ?? st.shards);
  }

  get displayBraced(): readonly boolean[] {
    if (this.phase === 'playback') return this.steps[this.stepIndex]?.braced ?? [];
    if (this.phase === 'plan' && this.me !== null) {
      const out = new Array<boolean>(48).fill(false);
      for (const b of this.orders.braces) out[b.shard] = true;
      return out;
    }
    return [];
  }

  get plan(): PlanSummary | null {
    return this.me === null ? null : summarise(this.state, this.me, this.orders);
  }

  get adrift(): boolean {
    return this.me !== null && isAdrift(this.state, this.me);
  }

  get kindlePreview(): number[] {
    const out = new Array<number>(48).fill(0);
    if (this.phase !== 'plan') return out;
    for (const k of this.orders.kindles) out[k.shard] = k.count;
    return out;
  }

  /** Shards drawn with the preview numeral (sparks after kindling) during planning. */
  get planShards(): readonly ShardState[] {
    if (this.phase !== 'plan' || this.me === null || this.orders.kindles.length === 0) return this.displayShards;
    return this.state.shards.map((s, i) => {
      const k = kindleOn(this.orders, i);
      return k ? { owner: s.owner, sparks: s.sparks + k } : s;
    });
  }

  get targets(): number[] {
    if (this.phase !== 'plan' || this.me === null) return [];
    if (this.adrift) return rekindleTargets(this.state, this.me);
    if (this.selected === null) return [];
    return [...(this.state.map.shards[this.selected]?.links ?? [])];
  }

  get bellPhase(): BellPhase {
    const k = this.bellScale();
    if (this.bellMs < BELL.countFrom * k) return 'sweep';
    if (this.bellMs < BELL.tollFrom * k) return 'count';
    if (this.bellMs < BELL.done * k) return 'toll';
    return 'settled';
  }

  /** Progress of the toll: negative before it starts, then 0..1. */
  get tollT(): number {
    const k = this.bellScale();
    return Math.min(1, (this.bellMs - BELL.tollFrom * k) / ((BELL.tollTo - BELL.tollFrom) * k));
  }

  /** Bell number rung at the end of the Tide being planned, or null. */
  get bellAhead(): number | null {
    return bellAfter(this.rules, this.state.tide + 1);
  }

  get income(): IncomeBreakdown | null {
    return this.me === null ? null : incomeBreakdownOf(this.state, this.me);
  }

  /**
   * During planning: on a Bell Tide, mark every owned shard as scoring / scoring-then-Dim / Dim;
   * on non-Bell Tides (e.g. right after a Toll), still mark owned Dim shards as scoring nothing (T071).
   */
  get bellForecast(): Array<BellForecast | null> {
    const out = new Array<BellForecast | null>(48).fill(null);
    if (this.phase !== 'plan' || this.me === null) return out;
    const sum = summarise(this.state, this.me, this.orders);
    const arriving = new Array<number>(48).fill(0);
    for (const d of this.orders.drifts) if (this.state.shards[d.to]?.owner === this.me) arriving[d.to] = (arriving[d.to] ?? 0) + d.count;
    const onBell = this.bellAhead !== null;
    const dimZero = dimScoresNothing(this.rules);
    this.state.shards.forEach((s, i) => {
      if (s.owner !== this.me) return;
      const n = Math.min(SPARK_CAP, (sum.afterKindle[i] ?? 0) - (sum.leaving[i] ?? 0) + (arriving[i] ?? 0));
      if (onBell) {
        out[i] = n <= 0 ? 'dim' : afterToll(this.rules, n) <= 0 ? 'dims' : 'scores';
      } else if (dimZero && n <= 0) {
        out[i] = 'dim';
      }
    });
    return out;
  }

  get bellDone(): boolean {
    return this.phase === 'bell' && this.bellMs >= BELL.done * this.bellScale();
  }

  get scoreRows(): ScoreRow[] {
    const now = ranking(this.state);
    if (this.phase !== 'bell' || !this.bell) {
      return now.map((p) => ({ seat: p.seat, place: p.place, glow: p.glow, shards: p.shards, gain: null, breakdown: null }));
    }
    const k = this.bellScale();
    const frac = Math.min(1, Math.max(0, (this.bellMs - BELL.countFrom * k) / ((BELL.countTo - BELL.countFrom) * k)));
    const order = this.bellMs >= BELL.reorder * k ? now : this.rankBefore;
    const byseat = new Map(now.map((p) => [p.seat, p]));
    return order.map((p) => {
      const sc = this.bell?.scores[p.seat];
      const gain = sc?.glow ?? 0;
      const prevTotal = (sc?.total ?? 0) - gain;
      const shown = Math.round(prevTotal + gain * frac);
      const cur = byseat.get(p.seat);
      const breakdown = sc ? bellBreakdown(sc, this.me) : '';
      return {
        seat: p.seat,
        place: this.bellMs >= BELL.reorder * k ? (cur?.place ?? p.place) : p.place,
        glow: shown,
        shards: cur?.shards ?? p.shards,
        gain: Math.round(gain * frac),
        breakdown,
      };
    });
  }

  // ---------------------------------------------------------------- planning

  private say(msg: string | null): void {
    this.notice = msg;
    clearTimeout(this.noticeTimer);
    if (msg) this.noticeTimer = setTimeout(() => (this.notice = null), 4200);
  }

  private apply(candidate: Orders): boolean {
    if (this.me === null) return false;
    const r = attempt(this.state, this.me, candidate);
    if (!r.ok) {
      this.say(r.message);
      return false;
    }
    this.orders = r.orders;
    this.say(null);
    return true;
  }

  /** Would this edit be accepted? (Used to disable buttons.) */
  allows(candidate: Orders): boolean {
    return this.me !== null && validateOrders(this.state, this.me, candidate).ok;
  }

  activate(id: number): void {
    if (this.phase !== 'plan' || this.me === null) return;
    this.chips = [];
    const me = this.me;
    const shard = this.state.shards[id];
    if (!shard) return;
    if (this.adrift) {
      if (!rekindleTargets(this.state, me).includes(id)) {
        this.say('Rekindle only on a highlighted shard.');
        return;
      }
      this.apply({ ...emptyOrders(), rekindle: this.orders.rekindle?.shard === id ? null : { shard: id } });
      return;
    }
    const sel = this.selected;
    if (sel === id) {
      this.selected = null;
      this.focusDrift = null;
      return;
    }
    if (sel !== null && (this.state.map.shards[sel]?.links ?? []).includes(id)) {
      const existing = this.orders.drifts.find((d) => d.from === sel && d.to === id);
      if (existing) {
        this.focusDrift = { from: sel, to: id };
        return;
      }
      const plan = summarise(this.state, me, this.orders);
      const free = (plan.afterKindle[sel] ?? 0) - (plan.leaving[sel] ?? 0);
      if (free <= 0) {
        this.say('No sparks free on this shard. Kindle some first.');
        return;
      }
      if (this.apply(setDrift(this.orders, sel, id, defaultDrift(plan, sel)))) this.focusDrift = { from: sel, to: id };
      return;
    }
    if (shard.owner === me) {
      this.selected = id;
      this.focusDrift = null;
      this.say(null);
      return;
    }
    this.say(sel === null ? 'That shard is not yours. Tap one of your own lanterns first.' : 'That shard is not linked to the one you selected.');
  }

  deselect(): void {
    this.selected = null;
    this.focusDrift = null;
  }

  /** A letter shortcut pressed on the board's focused shard; what it does is decided by boardShortcutEffect. */
  handleBoardShortcut(action: BoardShortcut, id: number): void {
    const effect = boardShortcutEffect(
      { state: this.state, me: this.me, planning: this.phase === 'plan', adrift: this.adrift, selected: this.selected },
      action,
      id,
    );
    switch (effect.type) {
      case 'none':
        return;
      case 'deselect':
        this.deselect();
        return;
      case 'kindle':
        this.chips = [];
        this.selected = effect.shard;
        this.kindle(effect.shard, 1);
        return;
      case 'brace':
        this.chips = [];
        this.selected = effect.shard;
        this.toggleBrace(effect.shard);
        return;
      case 'activate':
        this.activate(effect.shard);
        return;
      case 'rekindle':
        // Unlike Enter, R never takes a planned Rekindle back.
        if (this.orders.rekindle?.shard !== effect.shard) this.activate(effect.shard);
        return;
    }
  }

  kindle(shard: number, delta: number): void {
    this.apply(setKindle(this.orders, shard, kindleOn(this.orders, shard) + delta));
  }

  canKindle(shard: number, delta: number): boolean {
    const next = kindleOn(this.orders, shard) + delta;
    if (next < 0) return false;
    return this.allows(setKindle(this.orders, shard, next));
  }

  toggleBrace(shard: number): void {
    this.apply(setBrace(this.orders, shard, !isBraced(this.orders, shard)));
  }

  driftBy(from: number, to: number, delta: number): void {
    const cur = this.orders.drifts.find((d) => d.from === from && d.to === to)?.count ?? 0;
    const next = cur + delta;
    if (next <= 0) {
      this.removeDrift(from, to);
      return;
    }
    this.apply(setDrift(this.orders, from, to, next));
  }

  canDrift(from: number, to: number, delta: number): boolean {
    const cur = this.orders.drifts.find((d) => d.from === from && d.to === to)?.count ?? 0;
    if (cur + delta <= 0) return true;
    return this.allows(setDrift(this.orders, from, to, cur + delta));
  }

  removeDrift(from: number, to: number): void {
    if (this.apply(setDrift(this.orders, from, to, 0)) && this.focusDrift?.from === from && this.focusDrift.to === to) {
      this.focusDrift = null;
    }
  }

  removeKindle(shard: number): void {
    this.apply(setKindle(this.orders, shard, 0));
  }

  removeBrace(shard: number): void {
    this.apply(setBrace(this.orders, shard, false));
  }

  clearOrders(): void {
    this.orders = emptyOrders();
    this.focusDrift = null;
    this.say(null);
  }

  suggest(): void {
    if (this.me === null || this.phase !== 'plan') return;
    const o = decideOrders(this.state, this.me, 'balanced', botRng(this.state.seed, this.state.tide, this.me));
    this.chips = [];
    if (this.apply(o)) {
      this.selected = null;
      this.focusDrift = null;
      this.say(null);
    }
  }

  // ---------------------------------------------------------------- resolution

  lockIn(): void {
    if (this.phase !== 'plan' || isOver(this.state)) return;
    const all = botOrders(this.state, this.personalities);
    if (this.me !== null) {
      const v = validateOrders(this.state, this.me, this.orders);
      if (!v.ok) {
        this.say('Those orders are not valid any more. Clear them and try again.');
        return;
      }
      all[this.me] = this.orders;
    }
    const before = this.state;
    const { state: next, events } = resolveTide(before, all);
    this.before = before;
    this.next = next;
    this.pendingEvents = events;
    this.rankBefore = ranking(before);
    this.steps = buildSteps(before, events, this.me);
    this.stepIndex = 0;
    this.t = 0;
    this.stepMs = 0;
    this.chips = [];
    if (this.reduced) this.showStill();
    this.selected = null;
    this.focusDrift = null;
    this.say(null);
    this.recap = [];
    this.phase = 'playback';
    this.ensureLoop();
  }

  setHold(on: boolean): void {
    this.held = on;
  }

  setSpeed(s: Speed): void {
    this.speed = s;
  }

  togglePause(): void {
    this.paused = !this.paused;
  }

  /** Reduced motion: show the current playback step as its finished still frame. */
  private showStill(): void {
    this.t = 1;
    const st = this.steps[this.stepIndex];
    if (st?.kind === 'arrive') this.chips = st.battles;
  }

  /** True while "Next step" has a frame to go to: any playback step, and the Bell's frames under reduced motion. */
  get canStep(): boolean {
    if (this.phase === 'playback') return true;
    return this.reduced && this.phase === 'bell' && (!this.bellDone || this.mode === 'watch');
  }

  /**
   * Step forward by hand. During playback: the next step (after the last one, the Tide's result).
   * Under reduced motion also through the Bell: its score, then its toll, then the settled board;
   * when watching, one more step leaves the Bell.
   */
  nextStep(): void {
    if (this.phase === 'playback') {
      if (this.stepIndex + 1 < this.steps.length) {
        this.stepIndex++;
        this.stepMs = 0;
        this.t = 0;
        if (this.reduced) this.showStill();
      } else {
        this.finishPlayback();
      }
      return;
    }
    if (this.phase !== 'bell' || !this.reduced) return;
    if (this.bellDone) {
      if (this.mode === 'watch') this.continueAfterBell();
      return;
    }
    const k = this.bellScale();
    // From the score frame to the toll frame (every toll paid), when this Bell takes a toll; then settled.
    const tolled = this.bell !== null && this.bell.toll.length > 0;
    this.bellMs = this.bellPhase === 'count' && tolled ? BELL.tollTo * k : BELL.done * k;
  }

  /** Skip: finish the current playback (or the Bell count). */
  skip(): void {
    if (this.phase === 'playback') this.finishPlayback();
    // Never backwards: a second Skip must not rewind a Bell that is already past its end.
    else if (this.phase === 'bell') this.bellMs = Math.max(this.bellMs, BELL.done * this.bellScale());
  }

  /** Leave the Bell (button), or continue automatically when watching. */
  continueAfterBell(): void {
    if (this.phase !== 'bell') return;
    this.bell = null;
    this.afterTide();
  }

  private bellScale(): number {
    return this.speed === 2 ? 0.6 : 1;
  }

  private finishPlayback(): void {
    const next = this.next;
    if (!next) return;
    const last = this.steps.find((s) => s.kind === 'arrive');
    this.chips = last ? last.battles : [];
    this.state = next;
    this.next = null;
    this.recapTide = next.tide;
    const bell = this.pendingEvents.find((e): e is BellEvent => e.type === 'bell') ?? null;
    this.recap =
      this.me !== null
        ? [...recapFor(next.map, this.pendingEvents, this.me, next.shards), ...(bell ? bellRecap(next.map, bell, this.me, rulesOf(next), next.shards) : [])]
        : [];
    if (bell) {
      this.chips = [];
      this.bell = bell;
      this.bellKey++;
      // Reduced motion: open on the still frame of the finished count (scores added, table reordered).
      this.bellMs = this.reduced ? BELL.reorder * this.bellScale() : 0;
      this.phase = 'bell';
      this.ensureLoop();
      return;
    }
    this.afterTide();
  }

  private afterTide(): void {
    // Battle results stay on the board while the next Tide is planned (cleared when the player acts).
    this.held = false;
    if (isOver(this.state)) {
      this.phase = 'over';
      this.chips = [];
      return;
    }
    this.phase = 'plan';
    this.orders = emptyOrders();
    if (this.mode === 'watch') {
      this.waitMs = 900;
      this.ensureLoop();
    }
  }

  // ---------------------------------------------------------------- clock

  private ensureLoop(): void {
    if (this.raf || typeof requestAnimationFrame !== 'function') return;
    this.lastNow = 0;
    this.raf = requestAnimationFrame(this.loop);
  }

  private loop = (now: number): void => {
    const dt = this.lastNow ? Math.min(120, now - this.lastNow) : 16;
    this.lastNow = now;
    if (!this.paused && !this.held) this.tick(dt);
    const active = this.phase === 'playback' || this.phase === 'bell' || (this.mode === 'watch' && this.phase === 'plan');
    if (active) this.raf = requestAnimationFrame(this.loop);
    else {
      this.raf = 0;
      this.lastNow = 0;
    }
  };

  private tick(dt: number): void {
    // Reduced motion: playback and the Bell are still frames; only nextStep (or Skip) moves them on.
    if (this.reduced && (this.phase === 'playback' || this.phase === 'bell')) return;
    if (this.phase === 'playback') {
      const st = this.steps[this.stepIndex];
      if (!st) {
        this.finishPlayback();
        return;
      }
      const move = (st.beats * BEAT_MS) / this.speed;
      const hold = HOLD_MS / this.speed;
      this.stepMs += dt;
      this.t = Math.min(1, this.stepMs / move);
      if (st.kind === 'arrive' && this.t >= 0.55 && this.chips !== st.battles) this.chips = st.battles;
      if (this.stepMs >= move + hold) {
        if (this.stepIndex + 1 < this.steps.length) {
          this.stepIndex++;
          this.stepMs = 0;
          this.t = 0;
        } else this.finishPlayback();
      }
      return;
    }
    if (this.phase === 'bell') {
      this.bellMs += dt;
      if (this.mode === 'watch' && this.bellMs >= BELL.done * this.bellScale() + 1300 / this.speed) this.continueAfterBell();
      return;
    }
    if (this.phase === 'plan' && this.mode === 'watch') {
      this.waitMs -= dt;
      if (this.waitMs <= 0) this.lockIn();
    }
  }
}
