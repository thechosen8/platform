// The rules every game follows (engine contract, section 3), checked on refbid by playing whole
// matches through the definition. The shared property kit will check these for every game; until it
// exists these tests are refbid's own.
// The file runs unchanged under Vitest on Node and under `bun test`.
import { checkOutcome, createRng, deriveSeed } from '@chosen8/engine';
import { describe, expect, it } from 'vitest';
import { refbid } from '../src/index.ts';
import type { RefbidOptions } from '../src/index.ts';
import { SEED_A, SEED_B, anyCard, batchOf, playMatch, reorderKeys, start, table } from './helpers.ts';

const VARIANTS: RefbidOptions[] = [
  { variant: 'sealed', teams: false },
  { variant: 'sequential', teams: false },
];

/** True when the value holds only what plain JSON can carry (engine contract, section 3, rule 3). */
function isPlainJson(value: unknown): boolean {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true;
  if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0) && (!Number.isInteger(value) || Number.isSafeInteger(value));
  if (Array.isArray(value)) return value.every((inner) => inner !== undefined && isPlainJson(inner));
  if (typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false;
  return Object.values(value).every((inner) => inner !== undefined && isPlainJson(inner));
}

describe('refbid under the rules for every game', () => {
  it('plays to a valid outcome for 2 to 8 seats in both variants, with every argument frozen', () => {
    // playMatch freezes what it hands to the rules, so a write to an argument would throw here.
    for (let n = 2; n <= 8; n++) {
      for (const options of VARIANTS) {
        const seats = table(n);
        const match = playMatch(SEED_A, seats, options, () => anyCard);
        expect(match.rejected).toEqual([]);
        expect(match.states.length - 1).toBe(refbid.maxSteps({ seats, options }));
        expect(checkOutcome(match.outcome, seats)).toEqual({ ok: true });
        expect(match.outcome.reason).toBe('complete');
      }
    }
  });

  it('plays to a valid outcome with teams, even and uneven', () => {
    for (const teams of [[0, 1], [0, 1, 0, 1], [0, 0, 0, 1, 1], [0, 1, 2, 0, 1, 2], [0, 0, 0, 0, 1, 1, 1, 1], [0, 1, 2, 3, 0, 1, 2, 3]]) {
      for (const variant of ['sealed', 'sequential'] as const) {
        const seats = table(teams.length, teams);
        const match = playMatch(SEED_B, seats, { variant, teams: true }, () => anyCard);
        expect(checkOutcome(match.outcome, seats)).toEqual({ ok: true });
        for (const a of match.outcome.placements) {
          for (const b of match.outcome.placements) {
            if (teams[a.seat] === teams[b.seat]) expect(a.place).toBe(b.place);
          }
        }
      }
    }
  });

  it('is deterministic: the same seed and choices give the same states, events and outcome', () => {
    for (const options of VARIANTS) {
      const one = playMatch(SEED_A, table(5), options, () => anyCard);
      const two = playMatch(SEED_A, table(5), options, () => anyCard);
      expect(two).toEqual(one);
      const other = playMatch(SEED_B, table(5), options, () => anyCard);
      expect(other.states[0]).not.toEqual(one.states[0]);
    }
  });

  it('keeps state, views, events and outcomes plain JSON', () => {
    for (const options of VARIANTS) {
      const match = playMatch(SEED_A, table(3), options, () => anyCard);
      for (const state of match.states) {
        expect(isPlainJson(state)).toBe(true);
        expect(JSON.parse(JSON.stringify(state))).toEqual(state);
        for (const viewer of [0, 'spectator', 'omniscient'] as const) expect(isPlainJson(refbid.view(state, viewer))).toBe(true);
        expect(isPlainJson(refbid.outcome(state))).toBe(true);
        expect(isPlainJson(refbid.decision(state))).toBe(true);
      }
      for (const events of match.events) expect(isPlainJson(events)).toBe(true);
    }
  });

  it('gives the same match when every state is stored and read back with its keys in another order', () => {
    for (const options of VARIANTS) {
      const straight = playMatch(SEED_B, table(4), options, () => anyCard);
      const stored = playMatch(SEED_B, table(4), options, () => anyCard, (state) => reorderKeys(JSON.parse(JSON.stringify(state)) as typeof state));
      expect(stored.states).toEqual(straight.states);
      expect(stored.events).toEqual(straight.events);
      expect(stored.outcome).toEqual(straight.outcome);
    }
  });

  it('draws nothing in a step: the result does not depend on the step\'s random source', () => {
    for (const options of VARIANTS) {
      const state = start(SEED_A, table(3), options);
      const batch = options.variant === 'sealed' ? batchOf([4, 9, 2]) : batchOf([4, 9, 2]).filter((move) => move.seat === state.firstBidder);
      const one = refbid.resolve(state, batch, createRng(deriveSeed(SEED_A, 3, 1)));
      const two = refbid.resolve(state, batch, createRng(deriveSeed(SEED_B, 3, 1)));
      expect(two).toEqual(one);
    }
  });

  it('declares a public decision: it is the same for states that differ only in secrets', () => {
    const match = playMatch(SEED_A, table(4), VARIANTS[1]!, () => anyCard);
    for (const state of match.states) {
      const decision = refbid.decision(state);
      const blind = { ...state, deck: [...state.deck].reverse(), bids: state.bids.map((bid) => (bid === null ? null : 1)) };
      expect(refbid.decision(blind)).toEqual(decision);
      if (decision !== null) {
        expect(decision.seats.length).toBeGreaterThan(0);
        expect([...decision.seats].sort((a, b) => a - b)).toEqual(decision.seats);
      }
    }
  });
});
