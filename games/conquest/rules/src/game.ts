// Lanternreach as a game definition under engine contract version 1: the prototype wrapper of
// spec 002, Story 5. It maps the rules core onto the contract member by member, as section 11 of
// specs/002-engine-core/contracts/engine-contract.md lists it, and adds no rule: every answer is
// the core's own. What it had to adapt, and where the contract did not fit, is recorded in
// specs/002-engine-core/contract-fit-lanternreach.md.
//
// A prototype: its id says so, and it is not a game to offer to players. The finished definition
// is built in this file by feature 008.

import type { Decision, GameDefinition, StandardSchemaV1 } from '@chosen8/engine';
// `createMatch` lives in the package's index, which also exports this file: the two import each other,
// and that is sound because the function is only called inside `setup`, after both have loaded.
import { createMatch } from './index.ts';
import { resolveTide } from './resolve.ts';
import { isOver, matchTides, ranking } from './score.ts';
import { DEFAULT_PARAMS, FIRST_PLAN_MS, PLAN_MS, SEATS } from './types.ts';
import type { BraceOrder, DriftOrder, KindleOrder, MatchState, Orders, RekindleOrder, TideEvent } from './types.ts';
import { validateOrders } from './validate.ts';
import type { LanternreachView } from './view.ts';

/** The prototype has no variants: its options are the empty object. */
export type LanternreachOptions = Record<string, never>;

/** The game's choice for the engine's six types. The prototype reports no facts (they are 008's). */
export interface LanternreachTypes {
  state: MatchState;
  action: Orders;
  view: LanternreachView;
  event: TideEvent;
  options: LanternreachOptions;
  facts: never;
}

/** Freezes an object and every object in it, so that a write throws. Functions are left as they are. */
function frozen<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) frozen(inner);
  }
  return value;
}

type Issue = { message: string; path: (string | number)[] };

/** A refusal of the action schema; thrown and caught inside it, never outside. */
class Refusal extends Error {
  issue: Issue;
  constructor(message: string, path: (string | number)[]) {
    super(message);
    this.issue = { message, path };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** An own property of a record; anything inherited counts as missing. */
function own(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** A whole number that plain JSON holds exactly. `+ 0` turns -0 into 0. */
function whole(record: Record<string, unknown>, key: string, path: (string | number)[]): number {
  const value = own(record, key);
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new Refusal(`Expected ${key} to be a whole number.`, [...path, key]);
  return value + 0;
}

/** A list of orders of one kind. Missing or null is the empty list, as in the core's `normaliseOrders`. */
function list<T>(input: Record<string, unknown>, key: string, item: (record: Record<string, unknown>, path: (string | number)[]) => T): T[] {
  const value = own(input, key) ?? [];
  if (!Array.isArray(value)) throw new Refusal(`Expected ${key} to be a list.`, [key]);
  return Array.from(value, (entry: unknown, index) => {
    if (!isRecord(entry)) throw new Refusal(`Expected an order in ${key}.`, [key, index]);
    return item(entry, [key, index]);
  });
}

const kindle = (r: Record<string, unknown>, path: (string | number)[]): KindleOrder => ({ shard: whole(r, 'shard', path), count: whole(r, 'count', path) });
const drift = (r: Record<string, unknown>, path: (string | number)[]): DriftOrder => ({ from: whole(r, 'from', path), to: whole(r, 'to', path), count: whole(r, 'count', path) });
const brace = (r: Record<string, unknown>, path: (string | number)[]): BraceOrder => ({ shard: whole(r, 'shard', path) });

/**
 * The shape of one seat's orders. The output is a new value that holds the four members of `Orders`
 * and only whole numbers, so it is plain JSON whatever came in. Whether a number names a shard, a
 * legal count or an order the seat may give is for `validate`, which has the seat's view and names
 * the failing order.
 */
const actionSchema: StandardSchemaV1<unknown, Orders> = {
  '~standard': {
    version: 1,
    vendor: 'lanternreach',
    validate(value) {
      try {
        if (!isRecord(value)) throw new Refusal('Expected orders: { kindles, drifts, braces, rekindle }.', []);
        const given = own(value, 'rekindle') ?? null;
        if (given !== null && !isRecord(given)) throw new Refusal('Expected rekindle to be { shard } or null.', ['rekindle']);
        const rekindle: RekindleOrder | null = given === null ? null : { shard: whole(given, 'shard', ['rekindle']) };
        return { value: { kindles: list(value, 'kindles', kindle), drifts: list(value, 'drifts', drift), braces: list(value, 'braces', brace), rekindle } };
      } catch (error) {
        // A value that cannot even be read is refused like any other.
        return { issues: [error instanceof Refusal ? error.issue : { message: 'Expected orders: { kindles, drifts, braces, rekindle }.' }] };
      }
    },
  },
};

/** The options: the empty object, and nothing else, so a variant that does not exist is not taken in silence. */
const optionsSchema: StandardSchemaV1<unknown, LanternreachOptions> = {
  '~standard': {
    version: 1,
    vendor: 'lanternreach',
    validate(value) {
      try {
        if (isRecord(value) && Reflect.ownKeys(value).length === 0) return { value: {} };
      } catch {
        // A value that cannot even be read is refused like any other.
      }
      return { issues: [{ message: 'Expected {}: the prototype has no options.' }] };
    },
  },
};

/** Every seat, in order: each Tide asks all eight guilds at once. */
const ALL_SEATS: readonly number[] = Array.from({ length: SEATS }, (_, seat) => seat);

/** The definition. It is frozen with everything in it: one object serves every match on a server. */
export const conquestPrototype: GameDefinition<LanternreachTypes> = frozen<GameDefinition<LanternreachTypes>>({
  id: 'conquest-prototype',
  rulesVersion: 1,

  seats: { min: SEATS, max: SEATS },
  teams: 'ffa',
  optionsSchema,
  actionSchema,
  // RULES.md "A Tide", step 1: the planning times. No bank and no increment.
  clockPresets: {
    standard: { turnMs: PLAN_MS, firstTurnMs: FIRST_PLAN_MS, bankMs: 0, incrementMs: 0 },
  },
  /** One step per Tide. The prototype plays the default parameters only. */
  maxSteps() {
    return matchTides(DEFAULT_PARAMS);
  },

  /** The map is public from the first view on, so its seed is drawn from the public source. Nothing is hidden. */
  setup(input) {
    return createMatch(input.publicRng.int(2 ** 32));
  },

  /** One decision per Tide: every guild at once, hidden and revisable until the Tide resolves. */
  decision(state): Decision | null {
    return isOver(state) ? null : { seats: [...ALL_SEATS], resolveWhen: 'all', revisable: true };
  },

  /** The state itself, for every viewer: it holds no secret (unrevealed orders are the host's). */
  view(state) {
    return state;
  },

  /** The core's verdict; the failing order and its message go into `detail`. */
  validate(view, seat, action) {
    const result = validateOrders(view, seat, action);
    return result.ok ? { ok: true } : { ok: false, code: result.code, detail: { order: result.order, message: result.message } };
  },

  /** A guild whose bot fails does nothing this Tide. */
  defaultAction() {
    return null;
  },

  /** One Tide. A seat missing from the batch gave no orders. Every event is public; the step draws nothing. */
  resolve(state, batch) {
    const orders: (Orders | null)[] = ALL_SEATS.map(() => null);
    for (const move of batch) orders[move.seat] = move.action;
    const tide = resolveTide(state, orders);
    return { state: tide.state, events: tide.events.map((data) => ({ to: 'all', data })) };
  },

  /** The core's ranking, which works on every state, without its tiebreak values. */
  outcome(state) {
    return {
      placements: ranking(state).map(({ seat, place }) => ({ seat, place })),
      reason: isOver(state) ? 'tides-complete' : 'unfinished',
    };
  },
});
