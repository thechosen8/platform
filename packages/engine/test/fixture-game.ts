// The fixture game of the host's tests (host contract, section 13): a tiny tally game that exists only
// here. It is not a registered game and never ships.
//
// Each round the game asks some seats for a number from 1 to `limit`. A seat's number is added to its
// score, plus a small roll from the step's random stream, and the seat draws a new hidden card. What a
// round asks (which seats, 'all' or 'any', revisable, its own turn time) comes from the options, so one
// game covers every path of the host. The options can also switch on faults, for the cases in which a
// rules function fails.
//
// Hidden: every seat's card (only that seat sees it) and the vault, which no view shows before the
// end. Public: the round, the scores and the last numbers played.

import type {
  BotDefinition, Decision, GameDefinition, GameEntry, GameEvent, MatchConfig, Move, Outcome, Rng, Seat, Viewer,
} from '../src/contract.ts';
import { DEFAULT_HOST_SETTINGS } from '../src/match-core.ts';
import type { HostSettings } from '../src/match-core.ts';
import type { StandardSchemaV1 } from '../src/standard-schema.ts';

export interface Ask {
  seats?: Seat[];            // default: every seat
  when?: 'all' | 'any';      // default 'all'
  revisable?: boolean;       // default false
  turnMs?: number;
}

export interface TallyOptions {
  rounds: number;                      // the match is over after this many steps
  plan: Record<string, Ask>;           // by round number ("0" is the first decision); a missing round asks everyone
  limit: number;                       // the highest legal number
  defaultMode: 'legal' | 'pass' | 'illegal' | 'throws';
  faults: {
    resolveAt: number | null;          // `resolve` throws in this round
    decisionAt: number | null;         // `decision` throws once this many rounds are played
    viewAt: number | null;             // `view` throws once this many rounds are played
    outcome: 'ok' | 'invalid' | 'throws';
    brokenDecisionAt: number | null;   // `decision` names a seat that does not exist
  };
}

export interface TallyAction { n: number; tag: string }

export interface TallyState {
  options: TallyOptions;
  seatCount: number;
  teams: (number | null)[];
  round: number;
  scores: number[];
  cards: string[];          // hidden: one per seat
  vault: string;            // hidden from everyone until the end
  layout: string;           // public, from the public source
  last: { seat: Seat; n: number; tag: string }[];
}

export interface TallyView {
  round: number;
  limit: number;
  defaultMode: TallyOptions['defaultMode'];   // the options are public
  scores: number[];
  layout: string;
  last: { seat: Seat; n: number; tag: string }[];
  card: string | null;                 // the viewer's own card; null for a spectator
  all: { cards: string[]; vault: string } | null;   // only for 'omniscient'
}

export type TallyEvent =
  | { kind: 'played'; seat: Seat; n: number; roll: number; tag: string }
  | { kind: 'drew'; seat: Seat; card: string }
  | { kind: 'quiet' };

export interface TallyFacts { score: number; place: number }

export interface Tally {
  state: TallyState; action: TallyAction; view: TallyView; event: TallyEvent; options: TallyOptions; facts: TallyFacts;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function schema<T>(check: (value: unknown) => T | null): StandardSchemaV1<unknown, T> {
  return {
    '~standard': {
      version: 1,
      vendor: 'chosen8-test',
      validate: (value) => {
        const parsed = check(value);
        return parsed === null ? { issues: [{ message: 'wrong shape' }] } : { value: parsed };
      },
    },
  };
}

const optionsSchema = schema<TallyOptions>((value) => {
  if (!isRecord(value) || !Number.isInteger(value['rounds']) || !isRecord(value['plan']) || !isRecord(value['faults'])) return null;
  return value as unknown as TallyOptions;
});

// The output is a new object with exactly `n` and `tag`: anything else a client sent is dropped.
const actionSchema = schema<TallyAction>((value) => {
  if (!isRecord(value) || typeof value['n'] !== 'number' || !Number.isInteger(value['n'])) return null;
  const tag = value['tag'] === undefined ? '' : value['tag'];
  if (typeof tag !== 'string') return null;
  return { n: value['n'], tag };
});

function word(rng: Rng): string {
  let out = '';
  for (let i = 0; i < 4; i++) out += rng.int(2 ** 32).toString(16).padStart(8, '0');
  return out;
}

function askOf(state: TallyState): Ask {
  return state.options.plan[String(state.round)] ?? {};
}

export const tally: GameDefinition<Tally> = {
  id: 'tally-fixture',
  rulesVersion: 1,
  seats: { min: 2, max: 8 },
  teams: 'both',
  optionsSchema,
  actionSchema,
  clockPresets: { standard: { turnMs: 30000, bankMs: 20000, incrementMs: 5000 } },
  maxSteps: ({ options }) => options.rounds,

  setup(input) {
    const seatCount = input.seats.length;
    return {
      options: input.options,
      seatCount,
      teams: input.seats.map((s) => s.team),
      round: 0,
      scores: input.seats.map(() => 0),
      cards: input.seats.map(() => `card-${word(input.secretRng)}`),
      vault: `vault-${word(input.secretRng)}`,
      layout: `layout-${word(input.publicRng)}`,
      last: [],
    };
  },

  decision(state): Decision | null {
    const { faults } = state.options;
    if (faults.decisionAt !== null && state.round >= faults.decisionAt) throw new Error('fixture: decision fails');
    if (state.round >= state.options.rounds) return null;
    const ask = askOf(state);
    const seats = ask.seats ?? Array.from({ length: state.seatCount }, (_, seat) => seat);
    const decision: Decision = {
      seats: faults.brokenDecisionAt !== null && state.round >= faults.brokenDecisionAt ? [...seats, 99] : seats,
      resolveWhen: ask.when ?? 'all',
      revisable: ask.revisable ?? false,
    };
    if (ask.turnMs !== undefined) decision.turnMs = ask.turnMs;
    return decision;
  },

  view(state, viewer: Viewer): TallyView {
    const { faults } = state.options;
    if (faults.viewAt !== null && state.round >= faults.viewAt) throw new Error('fixture: view fails');
    return {
      round: state.round,
      limit: state.options.limit,
      defaultMode: state.options.defaultMode,
      scores: state.scores,
      layout: state.layout,
      last: state.last,
      card: typeof viewer === 'number' ? state.cards[viewer]! : null,
      all: viewer === 'omniscient' ? { cards: state.cards, vault: state.vault } : null,
    };
  },

  validate(view, _seat, action) {
    if (action.n === 666) throw new Error('fixture: validate fails');
    if (action.n < 1) return { ok: false, code: 'TOO_LOW', detail: { n: action.n } };
    if (action.n > view.limit) return { ok: false, code: 'TOO_HIGH', detail: { n: action.n, limit: view.limit } };
    return { ok: true };
  },

  defaultAction(view): TallyAction | null {
    if (view.defaultMode === 'pass') return null;
    if (view.defaultMode === 'illegal') return { n: 0, tag: 'default' };
    if (view.defaultMode === 'throws') throw new Error('fixture: defaultAction fails');
    return { n: 1, tag: 'default' };
  },

  resolve(state, batch: readonly Move<TallyAction>[], rng) {
    if (state.options.faults.resolveAt === state.round) throw new Error('fixture: resolve fails');
    const scores = state.scores.slice();
    const cards = state.cards.slice();
    const events: GameEvent<TallyEvent>[] = [];
    const last: TallyState['last'] = [];
    for (const { seat, action } of batch) {
      const roll = rng.int(3);
      scores[seat] = scores[seat]! + action.n + roll;
      const card = `card-${word(rng)}`;
      cards[seat] = card;
      last.push({ seat, n: action.n, tag: action.tag });
      events.push({ to: 'all', data: { kind: 'played', seat, n: action.n, roll, tag: action.tag } });
      events.push({ to: [seat], data: { kind: 'drew', seat, card } });
    }
    if (batch.length === 0) events.push({ to: 'all', data: { kind: 'quiet' } });
    return { state: { ...state, round: state.round + 1, scores, cards, last }, events };
  },

  outcome(state): Outcome {
    const mode = state.options.faults.outcome;
    if (mode === 'throws') throw new Error('fixture: outcome fails');
    // Teammates share their summed score.
    const total = state.scores.map((score, seat) => {
      const team = state.teams[seat]!;
      if (team === null) return score;
      return state.scores.reduce((sum, other, at) => (state.teams[at] === team ? sum + other : sum), 0);
    });
    const placements = total.map((score, seat) => ({ seat, place: 1 + total.filter((other) => other > score).length }));
    if (mode === 'invalid') return { placements: placements.map((p) => ({ seat: p.seat, place: p.place + 1 })), reason: 'tallied' };
    return { placements, reason: 'tallied' };
  },

  facts(state, outcome) {
    return state.scores.map((score, seat) => ({ score, place: outcome.placements.find((p) => p.seat === seat)!.place }));
  },
};

const steadyBot: BotDefinition<Tally> = { label: 'Steady', strength: 1, decide: (view, _seat, rng) => ({ n: 1 + rng.int(Math.max(1, view.limit)), tag: 'bot' }) };
const standInBot: BotDefinition<Tally> = { label: 'Stand-in', strength: 0, decide: () => ({ n: 1, tag: 'stand-in' }) };

export const tallyEntry: GameEntry<Tally> = {
  definition: tally,
  bots: { steady: steadyBot, standin: standInBot },
  standInBot: 'standin',
};

/** The host's own defaults: the one copy of the numbers is the engine's. */
export const DEFAULT_SETTINGS: Readonly<HostSettings> = DEFAULT_HOST_SETTINGS;

export const SEED = '5eed00112233445566778899aabbccddeeff00112233445566778899aabbccdd';

export function tallyOptions(over: Partial<Omit<TallyOptions, 'faults'>> & { faults?: Partial<TallyOptions['faults']> } = {}): TallyOptions {
  const { faults, ...rest } = over;
  return {
    rounds: 40,
    plan: {},
    limit: 5,
    defaultMode: 'legal',
    ...rest,
    faults: { resolveAt: null, decisionAt: null, viewAt: null, outcome: 'ok', brokenDecisionAt: null, ...faults },
  };
}

export interface FixtureOver {
  options?: Parameters<typeof tallyOptions>[0];
  clock?: Partial<MatchConfig['clock']>;
  settings?: Partial<HostSettings>;
  seats?: MatchConfig['seats'];
  seed?: string;
}

/**
 * The fixture of host contract section 13: seats 0 and 1 are humans, seat 2 is a bot; the clock is
 * 30 s a turn, a 20 s bank and a 5 s increment; the settings are the defaults with no countdown.
 */
export function fixtureConfig(over: FixtureOver = {}): MatchConfig<TallyOptions> {
  return {
    v: 1,
    gameId: tally.id,
    rulesVersion: tally.rulesVersion,
    seats: over.seats ?? [
      { seat: 0, team: null, occupant: { kind: 'human' } },
      { seat: 1, team: null, occupant: { kind: 'human' } },
      { seat: 2, team: null, occupant: { kind: 'bot', bot: 'steady' } },
    ],
    options: tallyOptions(over.options),
    clock: { turnMs: 30000, bankMs: 20000, incrementMs: 5000, ...over.clock },
    seed: over.seed ?? SEED,
    standInBot: 'standin',
    settings: { ...DEFAULT_SETTINGS, countdownMs: 0, ...over.settings },
  };
}
