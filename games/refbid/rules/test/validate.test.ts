// `validate` and the two hand-written schemas: refusals come with a code, and nothing a client can
// send makes them throw (engine contract, section 3, rule 6).
// The file runs unchanged under Vitest on Node and under `bun test`.
import { describe, expect, it } from 'vitest';
import { refbid } from '../src/index.ts';
import type { RefbidAction, RefbidState, RefbidView } from '../src/index.ts';
import { SEALED, SEED_A, SEQUENTIAL, bidNext, deepFreeze, lowest, playMatch, sealedRound, start, table } from './helpers.ts';
import type { Chooser } from './helpers.ts';

/** Values no well-behaved client sends. */
const JUNK: unknown[] = [
  undefined, null, true, false, 0, -0, 1, 13, -1, 2.5, NaN, Infinity, -Infinity, 2 ** 53, '', '7', 'bid', [], [7], [[7]], {},
  { bid: null }, { bid: '7' }, { bid: 7.5 }, { bid: NaN }, { bid: Infinity }, { bid: 2 ** 53 },
  { bid: [7] }, { bid: { bid: 7 } }, { card: 7 }, { BID: 7 }, Object.create(null), Object.create({ bid: 7 }), new Date(0),
  new Map([['bid', 7]]), new Set([7]), () => ({ bid: 7 }), Symbol('bid'), 7n,
  new Proxy({}, { get() { throw new Error('trap'); }, has() { throw new Error('trap'); } }),
];

/** Well-formed bids that name no card. The schema lets them through; `validate` refuses them. */
const NO_CARDS: RefbidAction[] = [{ bid: 0 }, { bid: 14 }, { bid: -3 }, { bid: -0 }, { bid: 100 }, { bid: 2 ** 40 }];

function codeOf(view: unknown, seat: unknown, action: unknown): string {
  const verdict = refbid.validate(view as RefbidView, seat as number, action as RefbidAction);
  return verdict.ok ? 'ok' : verdict.code;
}

function check(schema: typeof refbid.actionSchema | typeof refbid.optionsSchema, value: unknown): { value: unknown } | { issues: number } {
  const result = schema['~standard'].validate(value);
  if (result instanceof Promise) throw new Error('A schema must answer synchronously.');
  return result.issues === undefined ? { value: result.value } : { issues: result.issues.length };
}

describe('validate: refusals with codes', () => {
  const afterOne = sealedRound(start(SEED_A, table(3), SEALED), [13, 7, 1]).state;

  it('accepts every card in the seat\'s hand', () => {
    const view = refbid.view(afterOne, 1);
    for (const card of view.hand!) expect(refbid.validate(view, 1, { bid: card })).toEqual({ ok: true });
  });

  it('refuses a card already played: CARD_PLAYED, with the hand as detail', () => {
    const view = refbid.view(afterOne, 0);
    expect(refbid.validate(view, 0, { bid: 13 })).toEqual({ ok: false, code: 'CARD_PLAYED', detail: { bid: 13, hand: view.hand } });
    expect(codeOf(refbid.view(afterOne, 1), 1, { bid: 7 })).toBe('CARD_PLAYED');
    expect(codeOf(refbid.view(afterOne, 2), 2, { bid: 1 })).toBe('CARD_PLAYED');
  });

  it('judges on the seat\'s own view: another seat\'s played card is still this seat\'s to bid', () => {
    expect(codeOf(refbid.view(afterOne, 1), 1, { bid: 13 })).toBe('ok');
  });

  it('refuses a card that is not in hand because no such card exists: NO_SUCH_CARD', () => {
    const view = refbid.view(afterOne, 0);
    for (const action of NO_CARDS) {
      expect(refbid.validate(view, 0, action)).toEqual({ ok: false, code: 'NO_SUCH_CARD', detail: { bid: action.bid + 0 } });
    }
  });

  it('refuses anything that is not { bid: whole number }: BAD_ACTION', () => {
    const view = refbid.view(afterOne, 0);
    for (const action of [null, undefined, 7, '7', [], {}, { bid: '7' }, { bid: 7.5 }, { bid: NaN }, { bid: null }]) {
      expect(codeOf(view, 0, action)).toBe('BAD_ACTION');
    }
  });

  it('sequential: refuses a seat whose turn it is not: NOT_YOUR_TURN', () => {
    const before: RefbidState = { ...start(SEED_A, table(3), SEQUENTIAL), firstBidder: 1 };
    expect(codeOf(refbid.view(before, 1), 1, { bid: 4 })).toBe('ok');
    expect(codeOf(refbid.view(before, 0), 0, { bid: 4 })).toBe('NOT_YOUR_TURN');
    expect(codeOf(refbid.view(before, 2), 2, { bid: 4 })).toBe('NOT_YOUR_TURN');
    const after = bidNext(before, 4).state;
    expect(codeOf(refbid.view(after, 1), 1, { bid: 5 })).toBe('NOT_YOUR_TURN');
    expect(codeOf(refbid.view(after, 2), 2, { bid: 5 })).toBe('ok');
  });

  it('checks in a fixed order: NOT_SEATED, MATCH_OVER, NOT_YOUR_TURN, BAD_ACTION, NO_SUCH_CARD, CARD_PLAYED', () => {
    const waiting: RefbidState = { ...start(SEED_A, table(3), SEQUENTIAL), firstBidder: 1 };
    const end = playMatch(SEED_A, table(2), SEALED, () => lowest).states[13]!;
    // A malformed action out of turn is told it is not the seat's turn.
    expect(codeOf(refbid.view(waiting, 0), 0, 'junk')).toBe('NOT_YOUR_TURN');
    expect(codeOf(refbid.view(waiting, 0), 0, { bid: 99 })).toBe('NOT_YOUR_TURN');
    expect(codeOf(refbid.view(waiting, 1), 1, 'junk')).toBe('BAD_ACTION');
    expect(codeOf(refbid.view(end, 0), 0, 'junk')).toBe('MATCH_OVER');
    expect(codeOf(refbid.view(end, 'spectator'), 0, 'junk')).toBe('NOT_SEATED');
    expect(codeOf(refbid.view(waiting, 'spectator'), 0, { bid: 1 })).toBe('NOT_SEATED');
  });

  it('refuses every bid once the match is over: MATCH_OVER', () => {
    const end = playMatch(SEED_A, table(2), SEALED, () => lowest).states[13]!;
    expect(codeOf(refbid.view(end, 0), 0, { bid: 1 })).toBe('MATCH_OVER');
  });

  it('refuses a view without a hand, and a seat the view is not of: NOT_SEATED', () => {
    expect(codeOf(refbid.view(afterOne, 'spectator'), 0, { bid: 2 })).toBe('NOT_SEATED');
    expect(codeOf(refbid.view(afterOne, 'omniscient'), 0, { bid: 2 })).toBe('NOT_SEATED');
    expect(codeOf(refbid.view(afterOne, 0), 1, { bid: 2 })).toBe('NOT_SEATED');
    expect(codeOf(refbid.view(afterOne, 0), 9, { bid: 2 })).toBe('NOT_SEATED');
    expect(codeOf(refbid.view(afterOne, 0), -1, { bid: 2 })).toBe('NOT_SEATED');
  });

  it('does not change the view or the action', () => {
    const view = deepFreeze(refbid.view(afterOne, 0));
    expect(refbid.validate(view, 0, deepFreeze({ bid: 2 }))).toEqual({ ok: true });
    expect(codeOf(view, 0, deepFreeze({ bid: 13 }))).toBe('CARD_PLAYED');
  });
});

describe('under the match host: a refused answer', () => {
  it('is counted with the code of its refusal and replaced by the default action', () => {
    // Seat 0 always bids its highest card of the first hand, seat 1 a card nobody has, seat 2
    // something that is no bid at all; seat 3 plays its lowest card.
    const choosers: Record<number, Chooser> = {
      0: () => ({ bid: 13 }),
      1: () => ({ bid: 99 }),
      2: () => ({ bid: 'high' }) as unknown as { bid: number },
      3: lowest,
    };
    const match = playMatch(SEED_A, table(4), SEALED, (seat) => choosers[seat]!);
    // Seat 0's first bid is fine; from the second round on the card is gone.
    expect(match.rejected.filter((entry) => entry.seat === 0)).toEqual(Array.from({ length: 12 }, (_, index) => ({ step: index + 2, seat: 0, code: 'CARD_PLAYED' })));
    expect(match.rejected.filter((entry) => entry.seat === 1)).toEqual(Array.from({ length: 13 }, (_, index) => ({ step: index + 1, seat: 1, code: 'NO_SUCH_CARD' })));
    expect(match.rejected.filter((entry) => entry.seat === 2)).toEqual(Array.from({ length: 13 }, (_, index) => ({ step: index + 1, seat: 2, code: 'SCHEMA' })));
    expect(match.rejected.filter((entry) => entry.seat === 3)).toEqual([]);
    // Each refused answer was replaced by the lowest card in hand (R5): seats 1 and 2 play 1, 2, 3 ...
    expect(match.states[13]!.rounds.map((round) => round.bids.slice(1, 3))).toEqual(Array.from({ length: 13 }, (_, index) => [index + 1, index + 1]));
    expect(match.states[13]!.rounds.map((round) => round.bids[0])).toEqual([13, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(match.outcome.reason).toBe('complete');
  });
});

describe('validate: never throws', () => {
  const states = [
    start(SEED_A, table(3), SEALED),
    bidNext(start(SEED_A, table(3), SEQUENTIAL), 5).state,
    playMatch(SEED_A, table(2), SEALED, () => lowest).states[13]!,
  ];

  it('on a malformed action, for every kind of view', () => {
    for (const state of states) {
      for (const viewer of [0, 1, 'spectator', 'omniscient'] as const) {
        const view = refbid.view(state, viewer);
        for (const action of [...JUNK, ...NO_CARDS]) {
          const verdict = refbid.validate(view, 0, action as RefbidAction);
          expect(verdict.ok).toBe(false);
          if (!verdict.ok) expect(typeof verdict.code).toBe('string');
        }
      }
    }
  });

  it('on a malformed seat or view', () => {
    const view = refbid.view(states[0]!, 0);
    for (const junk of JUNK) {
      if (junk !== 0 && !Object.is(junk, -0)) expect(codeOf(view, junk, { bid: 1 })).not.toBe('ok');
      expect(codeOf(junk, 0, { bid: 1 })).not.toBe('ok');
      expect(codeOf({ ...view, hand: junk }, 0, { bid: 1 })).not.toBe('ok');
    }
  });

  it('gives a detail that is plain JSON', () => {
    const view = refbid.view(states[0]!, 0);
    for (const action of [...NO_CARDS, { bid: 5 }]) {
      const verdict = refbid.validate(view, 0, action);
      expect(JSON.parse(JSON.stringify(verdict))).toEqual(verdict);
      if (!verdict.ok) expect(Object.is((verdict.detail as { bid: number }).bid, -0)).toBe(false);
    }
  });
});

describe('defaultAction: never throws', () => {
  it('on any view it is handed', () => {
    for (const junk of JUNK) expect(refbid.defaultAction(junk as RefbidView, 0)).toBeNull();
  });
});

describe('actionSchema', () => {
  it('accepts { bid: whole number } and hands back only that', () => {
    expect(check(refbid.actionSchema, { bid: 1 })).toEqual({ value: { bid: 1 } });
    expect(check(refbid.actionSchema, { bid: 13 })).toEqual({ value: { bid: 13 } });
    expect(check(refbid.actionSchema, { bid: 5, extra: 'x', seat: 3 })).toEqual({ value: { bid: 5 } });
    // Whether the number names a card the seat holds is a question for `validate`, which has the view.
    for (const action of NO_CARDS) expect(check(refbid.actionSchema, action)).toEqual({ value: { bid: action.bid + 0 } });
    const zero = check(refbid.actionSchema, { bid: -0 }) as { value: RefbidAction };
    expect(Object.is(zero.value.bid, -0)).toBe(false);
  });

  it('gives a new value and leaves its input alone', () => {
    const input = deepFreeze({ bid: 5 });
    const result = check(refbid.actionSchema, input);
    expect(result).toEqual({ value: { bid: 5 } });
    expect((result as { value: unknown }).value).not.toBe(input);
  });

  it('refuses everything else with issues, without throwing', () => {
    for (const junk of JUNK) expect(check(refbid.actionSchema, junk)).toEqual({ issues: 1 });
  });

  it('is a Standard Schema, version 1', () => {
    expect(refbid.actionSchema['~standard'].version).toBe(1);
    expect(refbid.actionSchema['~standard'].vendor).toBe('refbid');
    const failure = refbid.actionSchema['~standard'].validate({ bid: 'x' });
    expect(failure).toEqual({ issues: [{ message: expect.any(String) as string, path: ['bid'] }] });
  });
});

describe('optionsSchema', () => {
  it('accepts both variants with and without teams and hands back only those two fields', () => {
    for (const variant of ['sealed', 'sequential'] as const) {
      for (const teams of [true, false]) {
        expect(check(refbid.optionsSchema, { variant, teams, extra: 1 })).toEqual({ value: { variant, teams } });
      }
    }
  });

  it('refuses unknown variants, missing fields and junk, without throwing', () => {
    for (const junk of [...JUNK, { variant: 'sealed' }, { teams: true }, { variant: 'open', teams: false }, { variant: 'sealed', teams: 1 }]) {
      const result = check(refbid.optionsSchema, junk);
      expect('issues' in result).toBe(true);
    }
  });
});

describe('clock presets', () => {
  it('has at least one, with whole positive times', () => {
    const presets = Object.values(refbid.clockPresets);
    expect(presets.length).toBeGreaterThan(0);
    for (const preset of presets) {
      expect(Number.isInteger(preset.turnMs) && preset.turnMs > 0).toBe(true);
      expect(Number.isInteger(preset.bankMs) && preset.bankMs >= 0).toBe(true);
      expect(Number.isInteger(preset.incrementMs) && preset.incrementMs >= 0).toBe(true);
    }
  });
});
