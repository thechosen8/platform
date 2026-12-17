import type {
  BattleEvent,
  BellEvent,
  IncomeBreakdown,
  MatchState,
  Orders,
  RuleParams,
} from '@chosen8/conquest-rules';
import type { PlanSummary } from './planner.ts';
import type { PlaybackStep } from './playback.ts';

export type Mode = 'play' | 'watch';
export type Phase = 'plan' | 'playback' | 'bell' | 'over';
export type BellPhase = 'sweep' | 'count' | 'toll' | 'settled';
/** Forecast for one owned shard on a Tide that ends with a Bell (if nobody attacks it). */
export type BellForecast = 'scores' | 'dims' | 'dim';
export type Speed = 1 | 2;

export interface ScoreRow {
  seat: number;
  place: number;
  glow: number;
  shards: number;
  /** Glow being added at the current Bell (counting up), or null. */
  gain: number | null;
  breakdown: string | null;
}

/**
 * Structural contract consumed by the extracted game panels (OrderTray, PlaybackBar, EndScreen).
 * Satisfied by apps/demo's MatchSession without importing anything from apps/*.
 */
export interface ConquestSession {
  readonly mode: Mode;
  readonly me: number | null;
  readonly viewSeat: number;
  readonly state: MatchState;
  readonly phase: Phase;
  readonly orders: Orders;
  readonly selected: number | null;
  readonly focusDrift: { from: number; to: number } | null;
  readonly notice: string | null;
  readonly speed: Speed;
  readonly paused: boolean;
  readonly held: boolean;
  /** Reduced motion: playback and the Bell are still frames that only `nextStep` (or `skip`) moves on. */
  readonly reduced: boolean;
  /** True while `nextStep` has a frame to go to. */
  readonly canStep: boolean;
  readonly steps: readonly PlaybackStep[];
  readonly stepIndex: number;
  readonly step: PlaybackStep | null;
  readonly chips: readonly BattleEvent[];
  readonly bell: BellEvent | null;
  readonly bellPhase: BellPhase;
  readonly bellDone: boolean;
  readonly rules: RuleParams;
  readonly tideNumber: number;
  readonly plan: PlanSummary | null;
  readonly adrift: boolean;
  readonly bellAhead: number | null;
  readonly income: IncomeBreakdown | null;
  readonly bellForecast: readonly (BellForecast | null)[];

  deselect(): void;
  kindle(shard: number, delta: number): void;
  canKindle(shard: number, delta: number): boolean;
  toggleBrace(shard: number): void;
  driftBy(from: number, to: number, delta: number): void;
  canDrift(from: number, to: number, delta: number): boolean;
  removeDrift(from: number, to: number): void;
  removeKindle(shard: number): void;
  removeBrace(shard: number): void;
  clearOrders(): void;
  suggest(): void;
  lockIn(): void;
  setSpeed(s: Speed): void;
  togglePause(): void;
  /** Step forward by hand: the next playback step; under reduced motion also the Bell's score, toll and settled frames. */
  nextStep(): void;
  skip(): void;
  continueAfterBell(): void;
}
