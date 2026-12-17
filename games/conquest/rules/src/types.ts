// Lanternreach rules core: shared types and constants.
// All state is plain JSON (numbers, strings, booleans, null, arrays, plain objects)
// so structuredClone and JSON round-trips are lossless.

// ---------------------------------------------------------------------------
// Constants ("the eights" and the tuning numbers from RULES.md)
// ---------------------------------------------------------------------------

/** Number of seats (guilds) in a match. Seat k's home Reach is Reach k. */
export const SEATS = 8;
/** Number of Reaches (one per seat). */
export const REACHES = 8;
/** Shards per Reach: haven, left wing, right wing, hearth, gate. */
export const REACH_SIZE = 5;
/** Shards in the central Heartring. */
export const HEARTRING_SIZE = 8;
/** Total shards on the map (8 x 5 + 8). */
export const SHARD_COUNT = 48;
/** First shard id of the Heartring; Heartring shard k has id HEARTRING_BASE + k. */
export const HEARTRING_BASE = 40;
/** At most this many sparks may stay on a shard (kindle cap, Scatter threshold). */
export const SPARK_CAP = 8;
/** A match lasts this many Tides. */
export const TIDES = 16;
/** Number of Bells (after every even Tide). */
export const BELLS = 8;
/** At most this many Drift and Brace orders combined per Tide. */
export const MAX_DRIFT_AND_BRACE = 4;

// ---------------------------------------------------------------------------
// Tunable rule parameters
// ---------------------------------------------------------------------------

/**
 * How Dim (owned, 0-spark) shards are treated.
 * - 'off': Dim shards score and pay like any other shard.
 * - 'glow': a Dim shard scores no Glow at a Bell and breaks the complete-Reach Glow bonus.
 * - 'glow-and-income': as 'glow', and a Dim shard also does not count toward income.
 */
export type UnlitRule = 'off' | 'glow' | 'glow-and-income';

/**
 * Tuning numbers of a match. Plain JSON, stored in MatchState.params so resolution stays a pure
 * function of state and orders. The eights (seats, Reaches, Bells, cap, Tides) and the combat
 * formula are not parameters.
 */
export interface RuleParams {
  /** Base income per Tide; also the Adrift allowance (Rekindle force). */
  baseIncome: number;
  /** Income adds floor(counted shards / incomeDivisor). */
  incomeDivisor: number;
  /** Income bonus per complete Reach. */
  reachIncomeBonus: number;
  /** Income bonus per Heartring shard. */
  heartringIncomeBonus: number;
  /**
   * Catch-up income: extra income for a guild whose banked Glow is below the 4th-highest total
   * (bottom half of the table) after at least one Bell; 0 = off.
   */
  catchUpIncome: number;
  /** Income cost of one Brace. */
  braceCost: number;
  /** Glow per scoring shard at a Bell. */
  shardGlow: number;
  /** Extra Glow per scoring Heartring shard. */
  heartringGlowBonus: number;
  /** Extra Glow per scoring complete Reach. */
  reachGlowBonus: number;
  /** Multiplier of the final Bell. */
  finalBellMultiplier: number;
  /**
   * Bell toll: after each Bell scores, every owned shard holding at least this many sparks
   * (and at least 1) loses bellTollAmount sparks. 0 = no toll.
   */
  bellTollFrom: number;
  /** Sparks a tolled shard loses at each Bell. */
  bellTollAmount: number;
  /**
   * Optional: Tides per Bell (default 2). The match lasts BELLS x tidesPerBell Tides and a Bell
   * rings after every tidesPerBell-th Tide. Use matchTides(params) instead of TIDES when set.
   */
  tidesPerBell?: number;
  /**
   * Optional: Glow multiplier of each Bell, index 0 = Bell 1 (length 8). When absent, Bells 1-7
   * count 1 and Bell 8 counts finalBellMultiplier.
   */
  bellWeights?: number[];
  /** Treatment of Dim shards in scoring and income. */
  unlit: UnlitRule;
  /** Sparks on each Haven at the start. */
  havenStartSparks: number;
  /** Sparks on each neutral non-Haven Reach shard at the start. */
  neutralReachSparks: number;
  /** Sparks on each neutral Heartring shard at the start. */
  neutralHeartringSparks: number;
}

/**
 * Default rule parameters. Tuning pass 1: unlit scoring, income floor(shards / 3), +1 per complete Reach.
 * Tuning pass 2: Bell toll (every lit shard loses 1 spark after each Bell scores).
 * Tuning pass 3: no catch-up income (Tailwind) and every Bell worth the same (final multiplier 1);
 * both remain available as params.
 */
export const DEFAULT_PARAMS: Readonly<RuleParams> = Object.freeze({
  baseIncome: 4,
  incomeDivisor: 3,
  reachIncomeBonus: 1,
  heartringIncomeBonus: 1,
  catchUpIncome: 0,
  braceCost: 1,
  shardGlow: 1,
  heartringGlowBonus: 1,
  reachGlowBonus: 3,
  finalBellMultiplier: 1,
  bellTollFrom: 1,
  bellTollAmount: 1,
  unlit: 'glow',
  havenStartSparks: 5,
  neutralReachSparks: 1,
  neutralHeartringSparks: 3,
});

// Planning times (RULES.md "A Tide", step 1). Mirrored from RULES.md like DEFAULT_PARAMS; the rules
// never read them (resolution has no clock). The host uses them for each Tide's turn time.
/** Planning time of a Tide, in milliseconds. */
export const PLAN_MS = 75_000;
/** Planning time of the first Tide, in milliseconds. */
export const FIRST_PLAN_MS = 90_000;

// Default values of the tuning numbers, kept as named constants for convenience.
// The rules read the match's own params (MatchState.params); these only mirror DEFAULT_PARAMS.
/** Default base income (also the Adrift allowance). */
export const BASE_INCOME = DEFAULT_PARAMS.baseIncome;
/** Default income bonus per complete Reach owned. */
export const REACH_INCOME_BONUS = DEFAULT_PARAMS.reachIncomeBonus;
/** Default income bonus per Heartring shard owned. */
export const HEARTRING_INCOME_BONUS = DEFAULT_PARAMS.heartringIncomeBonus;
/** Default income cost of one Brace. */
export const BRACE_COST = DEFAULT_PARAMS.braceCost;
/** Default sparks on each Haven at the start. */
export const HAVEN_START_SPARKS = DEFAULT_PARAMS.havenStartSparks;
/** Default sparks on each neutral non-Haven Reach shard at the start. */
export const NEUTRAL_REACH_SPARKS = DEFAULT_PARAMS.neutralReachSparks;
/** Default sparks on each neutral Heartring shard at the start. */
export const NEUTRAL_HEARTRING_SPARKS = DEFAULT_PARAMS.neutralHeartringSparks;
/** Default Glow per shard at a Bell. */
export const SHARD_GLOW = DEFAULT_PARAMS.shardGlow;
/** Default extra Glow per Heartring shard at a Bell. */
export const HEARTRING_GLOW_BONUS = DEFAULT_PARAMS.heartringGlowBonus;
/** Default extra Glow per complete Reach at a Bell. */
export const REACH_GLOW_BONUS = DEFAULT_PARAMS.reachGlowBonus;
/** Default multiplier applied to the final Bell (Bell 8). */
export const FINAL_BELL_MULTIPLIER = DEFAULT_PARAMS.finalBellMultiplier;

// ---------------------------------------------------------------------------
// Map
// ---------------------------------------------------------------------------

/** A seat index 0..7. */
export type Seat = number;
/** A shard id 0..47. Reach k uses ids 5k..5k+4 (haven, left wing, right wing, hearth, gate); Heartring k is 40+k. */
export type ShardId = number;

/** The role a shard plays in the layout. */
export type ShardKind = 'haven' | 'wing' | 'hearth' | 'gate' | 'heart';

/** Static description of one shard: everything a UI needs to draw it. */
export interface ShardDef {
  /** Shard id (index into MapDef.shards and MatchState.shards). */
  id: ShardId;
  /** Layout role. Heartring shards have kind 'heart'. */
  kind: ShardKind;
  /** 'left' / 'right' for wings, null otherwise. */
  side: 'left' | 'right' | null;
  /** Reach index 0..7, or null for Heartring shards. */
  reach: number | null;
  /** Sector index 0..7 the shard sits in (the Reach, or k for Heartring k). Used for rotation. */
  sector: number;
  /** X position in -1..1 (map radius = 1, centre = 0), rounded to 4 decimals. */
  x: number;
  /** Y position in -1..1 (mathematical orientation: +y is angle 90 degrees), rounded to 4 decimals. */
  y: number;
  /** Ids of linked shards, ascending. Links are symmetric. */
  links: ShardId[];
}

/** Which optional extra link the seed added inside every Reach. */
export type ExtraLink = 'none' | 'wings' | 'haven-hearth';

/** The static map of a match, derived only from the seed. */
export interface MapDef {
  /** All 48 shards, indexed by id. */
  shards: ShardDef[];
  /** The extra in-Reach link chosen by the seed (identical in every Reach). */
  extraLink: ExtraLink;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/** Dynamic state of one shard. */
export interface ShardState {
  /** Owning seat, or null when neutral. */
  owner: Seat | null;
  /** Sparks on the shard (0..8 between Tides). An owned shard with 0 sparks is Dim. */
  sparks: number;
}

/** One seat's Glow at one Bell, with its breakdown. */
export interface BellScore {
  /** Seat that scored. */
  seat: Seat;
  /** Shards owned at the Bell (lit and Dim). */
  shards: number;
  /** Heartring shards owned at the Bell (lit and Dim). */
  heartring: number;
  /** Reach indices that scored the complete-Reach bonus (fully owned, and fully lit under unlit scoring). */
  completeReaches: number[];
  /** Owned shards that scored (all owned shards when unlit scoring is off). */
  scoringShards: number;
  /** Owned Heartring shards that scored. */
  scoringHeartring: number;
  /** Owned Dim (0-spark) shards at the Bell. */
  dimShards: number;
  /** Fully owned Reaches denied the bonus because a shard was Dim (empty when unlit scoring is off). */
  unlitReaches: number[];
  /** Glow from shards (scoringShards x shard Glow). */
  shardGlow: number;
  /** Heartring bonus Glow (scoringHeartring x bonus). */
  heartringGlow: number;
  /** Complete-Reach bonus Glow (completeReaches x bonus). */
  reachGlow: number;
  /** Sum before the multiplier. */
  subtotal: number;
  /** 2 at Bell 8, otherwise 1. */
  multiplier: number;
  /** Glow scored at this Bell (subtotal x multiplier). */
  glow: number;
  /** Seat's total banked Glow after this Bell. */
  total: number;
}

/** Record of one Bell. */
export interface BellRecord {
  /** Bell number 1..8. */
  bell: number;
  /** Tide after which it rang (2, 4, ..., 16). */
  tide: number;
  /** Scores indexed by seat. */
  scores: BellScore[];
}

/**
 * Per-match counters for facts (badges, statistics, pair statistics). Updated only inside
 * resolveTide from values it already computes; no rule reads them. Indexed by seat; the matrices
 * by [a][b] for an ordered pair of seats.
 */
export interface Tally {
  /** Most Heartring shards that scored (were lit) at any Bell (BellScore.scoringHeartring). */
  maxHeartring: number[];
  /** The guild was Adrift at least once. */
  wentAdrift: boolean[];
  /** The guild owned a shard again after being Adrift. */
  reentered: boolean[];
  /** Shards taken from neutral or from other guilds. */
  captures: number[];
  /**
   * aggression[a][b]: sparks seat a drifted into shards owned by seat b (owner at departure), plus
   * sparks of b's forces destroyed by a's forces in clashes and battles. In a battle, the sparks a
   * force loses count for the strongest opposing force, and in full for each of them when several
   * share that strength, so seat order plays no part. The Toll and Scatter are not aggression.
   */
  aggression: number[][];
  /** battlesWon[a][b]: battles a won where b was the defender or another (losing) force. */
  battlesWon: number[][];
}

/** Full match state. Plain JSON. */
export interface MatchState {
  /** Normalised (uint32) match seed. Affects only the map (and bot tie-breaks outside the rules). */
  seed: number;
  /** Number of Tides already resolved (0 before the first Tide, 16 when over). */
  tide: number;
  /** Static map. */
  map: MapDef;
  /** Dynamic shard state indexed by shard id. */
  shards: ShardState[];
  /** Total banked Glow per seat. */
  glow: number[];
  /** Bell history, in order (the score chart; Bell 8 is used for ranking). */
  bells: BellRecord[];
  /** Rule parameters of this match (copied from createMatch). */
  params: RuleParams;
  /** Counters for facts; read by no rule. */
  tally: Tally;
}

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------

/** Kindle: put `count` sparks of income on an owned shard. */
export interface KindleOrder {
  shard: ShardId;
  count: number;
}

/** Drift: move `count` sparks from an owned shard to a linked shard. */
export interface DriftOrder {
  from: ShardId;
  to: ShardId;
  count: number;
}

/** Brace: fortify an owned shard this Tide (costs 1 income; its sparks cannot drift out). */
export interface BraceOrder {
  shard: ShardId;
}

/** Rekindle (Adrift guilds only): the whole base income arrives as one force on the target. */
export interface RekindleOrder {
  shard: ShardId;
}

/** One seat's orders for one Tide. Missing arrays are treated as empty by validation. */
export interface Orders {
  kindles: KindleOrder[];
  drifts: DriftOrder[];
  braces: BraceOrder[];
  /** Only for an Adrift guild; null otherwise. */
  rekindle: RekindleOrder | null;
}

/** Orders per seat for one Tide; a missing / null entry means the seat does nothing. */
export type OrdersBySeat = ReadonlyArray<Orders | null | undefined>;

/** Stable validation error codes. */
export type OrderErrorCode =
  | 'MATCH_OVER'
  | 'BAD_SEAT'
  | 'MALFORMED'
  | 'UNKNOWN_SHARD'
  | 'BAD_COUNT'
  | 'NOT_OWNER'
  | 'KINDLE_OVER_CAP'
  | 'OVER_BUDGET'
  | 'TOO_MANY_ACTIONS'
  | 'DUPLICATE_BRACE'
  | 'DUPLICATE_DRIFT'
  | 'NOT_LINKED'
  | 'BRACED_ORIGIN'
  | 'DRIFT_EXCEEDS_SPARKS'
  | 'REKINDLE_NOT_ADRIFT'
  | 'REKINDLE_BAD_TARGET';

/** Which order failed validation. `index` is the position in its array (0 for rekindle / whole-orders errors). */
export interface OrderRef {
  kind: 'kindle' | 'drift' | 'brace' | 'rekindle' | 'orders';
  index: number;
}

/** Result of validateOrders. */
export type ValidationResult =
  | { ok: true }
  | { ok: false; code: OrderErrorCode; order: OrderRef; message: string };

// ---------------------------------------------------------------------------
// Events (the stream a UI animates, in resolution order)
// ---------------------------------------------------------------------------

/** Resolution step an event belongs to; events are emitted grouped in this order. */
export type TideStep =
  | 'start'
  | 'kindle'
  | 'brace'
  | 'depart'
  | 'clash'
  | 'arrive'
  | 'battle'
  | 'scatter'
  | 'status'
  | 'bell'
  | 'end';

/** First event of every Tide: the Tide number and each seat's income. */
export interface TideStartEvent {
  type: 'tideStart';
  step: 'start';
  /** Tide being resolved, 1..16. */
  tide: number;
  /** Income per seat for this Tide. */
  income: number[];
  /** Whether each seat was Adrift at the start of the Tide. */
  adrift: boolean[];
}

/** Rule 1: sparks kindled on a shard (one event per kindle order). */
export interface KindleEvent {
  type: 'kindle';
  step: 'kindle';
  seat: Seat;
  shard: ShardId;
  count: number;
  /** Sparks on the shard after this kindle. */
  sparksAfter: number;
}

/** Rule 2: a shard is braced for this Tide. */
export interface BraceEvent {
  type: 'brace';
  step: 'brace';
  seat: Seat;
  shard: ShardId;
}

/** Rule 3: a drift leaves its origin. */
export interface DepartEvent {
  type: 'depart';
  step: 'depart';
  seat: Seat;
  from: ShardId;
  to: ShardId;
  count: number;
  /** Sparks left on the origin after this departure (0 = Dim). */
  originSparksAfter: number;
}

/** One side of a border clash. */
export interface ClashSide {
  seat: Seat;
  from: ShardId;
  to: ShardId;
  /** Sparks that entered the clash. */
  sent: number;
  /** Sparks that survive and travel on (0 if destroyed). */
  survivors: number;
}

/** Rule 4: two guilds drifted across the same link in opposite directions. */
export interface ClashEvent {
  type: 'clash';
  step: 'clash';
  a: ClashSide;
  b: ClashSide;
}

/** Adrift Rekindle: the base income appears as a force on the target (arrives in rule 5). */
export interface RekindleEvent {
  type: 'rekindle';
  step: 'arrive';
  seat: Seat;
  shard: ShardId;
  count: number;
}

/** Part of an arriving force: a surviving drift, or a Rekindle (from = null). */
export interface ArrivalSource {
  from: ShardId | null;
  count: number;
}

/** Rule 5: one guild's merged force arrives on a shard. */
export interface ArriveEvent {
  type: 'arrive';
  step: 'arrive';
  shard: ShardId;
  seat: Seat;
  /** Total sparks in the merged force. */
  count: number;
  /** The drifts (and Rekindle) that make up the force. */
  sources: ArrivalSource[];
  /** True when the seat owns the shard: the sparks join its garrison. */
  joinsGarrison: boolean;
  /** Garrison after joining, or null for an attacking force. */
  garrisonAfter: number | null;
}

/** One force in a battle with its strength breakdown. */
export interface BattleForce {
  /** Seat, or null for a neutral defender. */
  seat: Seat | null;
  role: 'defender' | 'attacker';
  /** Sparks in the force (defender: garrison after own arrivals). */
  sparks: number;
  /** Footing bonus (+1 for the defender, 0 for attackers). */
  footing: number;
  /** Brace bonus (1 + ceil(sparks / 2) for a braced defender, else 0). */
  braceBonus: number;
  /** sparks + footing + braceBonus. */
  strength: number;
  /** 'won', 'lost', or 'tied' (tied at the top under rule 8). */
  result: 'won' | 'lost' | 'tied';
}

/** Rules 6-8: the outcome of every shard where at least one attacking force arrived. */
export interface BattleEvent {
  type: 'battle';
  step: 'battle';
  shard: ShardId;
  /** Owner before the battle (null = neutral). */
  ownerBefore: Seat | null;
  /** Owner after the battle. */
  ownerAfter: Seat | null;
  /** Whether the defender was braced. */
  braced: boolean;
  /** Defender first, then attackers by ascending seat. */
  forces: BattleForce[];
  /** Index into `forces` of the winner, or null when rule 8 applied. */
  winner: number | null;
  /** Strength of the runner-up (null when rule 8 applied). */
  runnerUpStrength: number | null;
  /** True when rule 8 (tie at the top) applied. */
  tie: boolean;
  /** Rule 8 with the owner among the tied forces (garrison dropped to 0). */
  ownerTied: boolean;
  /** True when the defender won but was capped at the sparks it had (rule 7). */
  defenderCapped: boolean;
  /** Garrison before the battle (after own arrivals). */
  sparksBefore: number;
  /** Sparks on the shard after the battle (before Scatter). */
  sparksAfter: number;
  /** True when ownership changed. */
  captured: boolean;
}

/** Rule 9: sparks above the cap lost. */
export interface ScatterEvent {
  type: 'scatter';
  step: 'scatter';
  shard: ShardId;
  lost: number;
  sparksAfter: number;
}

/** A guild lost its last shard this Tide. */
export interface AdriftEvent {
  type: 'adrift';
  step: 'status';
  seat: Seat;
}

/** A guild that started the Tide Adrift owns shards again. */
export interface ReenterEvent {
  type: 'reenter';
  step: 'status';
  seat: Seat;
}

/** A Bell rang after an even Tide. */
export interface BellEvent {
  type: 'bell';
  step: 'bell';
  bell: number;
  tide: number;
  /** Scores indexed by seat (with breakdown and new totals). */
  scores: BellScore[];
  /** Bell toll applied after scoring, one entry per tolled shard (empty when the toll is off). */
  toll: BellTollEntry[];
}

/** One shard's Bell toll: sparks given up after the Bell scored. */
export interface BellTollEntry {
  shard: ShardId;
  owner: Seat;
  /** Sparks before the toll. */
  sparksBefore: number;
  /** Sparks lost to the toll. */
  lost: number;
  /** Sparks after the toll. */
  sparksAfter: number;
  /** True when the toll left the shard Dim. */
  dimmed: boolean;
}

/** The match ended (after Tide 16). */
export interface MatchEndEvent {
  type: 'matchEnd';
  step: 'end';
  ranking: Placement[];
}

/** Every event resolveTide can emit. Discriminate on `type`. */
export type TideEvent =
  | TideStartEvent
  | KindleEvent
  | BraceEvent
  | DepartEvent
  | ClashEvent
  | RekindleEvent
  | ArriveEvent
  | BattleEvent
  | ScatterEvent
  | AdriftEvent
  | ReenterEvent
  | BellEvent
  | MatchEndEvent;

/** Result of resolveTide. */
export interface TideResult {
  state: MatchState;
  events: TideEvent[];
}

// ---------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------

/** One seat's final (or current) placement with the tiebreak values used. */
export interface Placement {
  seat: Seat;
  /** 1..8; fully tied seats share a place (1, 1, 3, ...). */
  place: number;
  /** Total banked Glow. */
  glow: number;
  /** Glow scored at Bell 8 (0 before it rings). */
  finalBellGlow: number;
  /** Shards owned. */
  shards: number;
  /** Sparks on the map. */
  sparks: number;
}
