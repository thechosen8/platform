// checkOutcome (engine contract, section 8) and the final placements by sides
// (host contract, section 9, rules 2 to 5).
import { describe, expect, it } from 'vitest';
import type { MatchConfig, Outcome, SeatSetup } from '../src/contract.ts';
import { checkOutcome, finalPlacements } from '../src/placements.ts';
import { createRng } from '../src/rng.ts';

type ConfigSeat = MatchConfig['seats'][number];

/** Free-for-all seats 0..n-1. */
function ffa(n: number): SeatSetup[] {
  return Array.from({ length: n }, (_, seat) => ({ seat, team: null }));
}

/** An outcome from places listed by seat. */
function outcomeOf(places: readonly number[], reason = 'complete'): Outcome {
  return { placements: places.map((place, seat) => ({ seat, place })), reason };
}

/** Config seats from a compact list: 'h' a human, 'b' a bot, with an optional team number after it. */
function table(spec: readonly string[]): ConfigSeat[] {
  return spec.map((entry, seat) => ({
    seat,
    team: entry.length > 1 ? Number(entry.slice(1)) : null,
    occupant: entry[0] === 'h' ? { kind: 'human' } : { kind: 'bot', bot: 'steady' },
  }));
}

/** Final places listed by seat. */
function finalPlaces(places: readonly number[], seats: ConfigSeat[], leaves: { seat: number; step: number }[]): number[] {
  const result = finalPlacements(outcomeOf(places), seats, leaves);
  expect(result.placements.map((p) => p.seat)).toEqual(seats.map((s) => s.seat));
  return result.placements.map((p) => p.place);
}

function codeOf(outcome: unknown, seats: readonly SeatSetup[]): string {
  const verdict = checkOutcome(outcome as Outcome, seats);
  return verdict.ok ? 'ok' : verdict.code;
}

describe('checkOutcome', () => {
  it('accepts one placement per seat with shared places: 1, 2, 2, 4', () => {
    expect(checkOutcome(outcomeOf([1, 2, 2, 4]), ffa(4))).toEqual({ ok: true });
  });

  it('accepts other valid rankings', () => {
    for (const places of [[1, 2], [1, 1], [2, 1], [1, 1, 1, 1, 1, 1, 1, 1], [1, 2, 3, 3], [3, 1, 1, 4, 4, 4, 7, 8], [1, 2, 3, 4, 5, 6, 7, 8]]) {
      expect(codeOf(outcomeOf(places), ffa(places.length))).toBe('ok');
    }
  });

  it('accepts the placements in any order', () => {
    const outcome: Outcome = { placements: [{ seat: 2, place: 2 }, { seat: 0, place: 1 }, { seat: 3, place: 4 }, { seat: 1, place: 2 }], reason: 'complete' };
    expect(checkOutcome(outcome, ffa(4))).toEqual({ ok: true });
  });

  it('accepts two teams of four finishing 1, 1, 1, 1, 5, 5, 5, 5', () => {
    const seats: SeatSetup[] = ffa(8).map((s) => ({ seat: s.seat, team: s.seat % 2 }));
    expect(checkOutcome(outcomeOf([1, 5, 1, 5, 1, 5, 1, 5]), seats)).toEqual({ ok: true });
    expect(codeOf(outcomeOf([1, 1, 1, 1, 1, 1, 1, 1]), seats)).toBe('ok');
  });

  it('refuses places that are not 1 plus the number of seats placed strictly better', () => {
    for (const places of [[1, 2, 2, 3], [2, 2, 3], [1, 3], [2, 3, 4, 5], [1, 1, 2], [1, 2, 4, 4]]) {
      expect(codeOf(outcomeOf(places), ffa(places.length))).toBe('OUTCOME_PLACES');
    }
    expect(checkOutcome(outcomeOf([1, 2, 2, 3]), ffa(4))).toEqual({
      ok: false, code: 'OUTCOME_PLACES', detail: { seat: 3, place: 3, expected: 4 },
    });
  });

  it('refuses a missing, a repeated and an unknown seat', () => {
    expect(checkOutcome({ placements: [{ seat: 0, place: 1 }, { seat: 1, place: 2 }], reason: 'x' }, ffa(3))).toEqual({
      ok: false, code: 'OUTCOME_SEATS', detail: { missing: [2], unknown: [], repeated: [] },
    });
    expect(checkOutcome({ placements: [{ seat: 0, place: 1 }, { seat: 1, place: 2 }, { seat: 1, place: 2 }], reason: 'x' }, ffa(2))).toEqual({
      ok: false, code: 'OUTCOME_SEATS', detail: { missing: [], unknown: [], repeated: [1] },
    });
    expect(checkOutcome({ placements: [{ seat: 0, place: 1 }, { seat: 1, place: 2 }, { seat: 5, place: 3 }], reason: 'x' }, ffa(2))).toEqual({
      ok: false, code: 'OUTCOME_SEATS', detail: { missing: [], unknown: [5], repeated: [] },
    });
    expect(codeOf({ placements: [], reason: 'x' }, ffa(2))).toBe('OUTCOME_SEATS');
  });

  it('refuses teammates with different places', () => {
    const seats: SeatSetup[] = [{ seat: 0, team: 0 }, { seat: 1, team: 1 }, { seat: 2, team: 0 }, { seat: 3, team: 1 }];
    expect(checkOutcome(outcomeOf([1, 2, 3, 4]), seats)).toEqual({
      ok: false, code: 'OUTCOME_TEAMS', detail: { team: 0, seats: [0, 2] },
    });
    expect(codeOf(outcomeOf([1, 3, 1, 3]), seats)).toBe('ok');
  });

  it('refuses places that are not whole numbers from 1 up', () => {
    for (const place of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(codeOf(outcomeOf([1, place]), ffa(2))).toBe('OUTCOME_SHAPE');
    }
  });

  it('never throws and refuses whatever is not an outcome', () => {
    const junk: unknown[] = [
      null, undefined, 7, 'outcome', [], {}, { placements: [] }, { reason: 'x' },
      { placements: 'none', reason: 'x' }, { placements: [null], reason: 'x' }, { placements: [[0, 1]], reason: 'x' },
      { placements: [{ seat: '0', place: 1 }], reason: 'x' }, { placements: [{ seat: 0, place: '1' }], reason: 'x' },
      { placements: [{ seat: 0.5, place: 1 }], reason: 'x' }, { placements: [{ seat: 0 }], reason: 'x' },
      { placements: [{ seat: 0, place: 1 }], reason: 3 }, { placements: [{ seat: 0, place: 1 }] },
    ];
    for (const value of junk) expect(codeOf(value, ffa(1))).toBe('OUTCOME_SHAPE');
  });

  it('does not change what it is given', () => {
    const outcome = outcomeOf([1, 2, 2, 4]);
    const seats = ffa(4);
    const before = JSON.stringify([outcome, seats]);
    checkOutcome(outcome, seats);
    expect(JSON.stringify([outcome, seats])).toBe(before);
  });
});

describe('finalPlacements', () => {
  it('keeps the game\'s order when nobody left, and its reason', () => {
    const seats = table(['h', 'h', 'b', 'h']);
    expect(finalPlacements({ placements: [{ seat: 3, place: 4 }, { seat: 1, place: 2 }, { seat: 0, place: 1 }, { seat: 2, place: 2 }], reason: 'deck-empty' }, seats, [])).toEqual({
      placements: [{ seat: 0, place: 1 }, { seat: 1, place: 2 }, { seat: 2, place: 2 }, { seat: 3, place: 4 }],
      reason: 'deck-empty',
    });
  });

  it('places a leaver below everyone still in, whatever the game says', () => {
    // Seat 0 leads in the game and left; the others close up: 2, 2, 4 becomes 1, 1, 3.
    expect(finalPlaces([1, 2, 2, 4], table(['h', 'h', 'h', 'h']), [{ seat: 0, step: 6 }])).toEqual([4, 1, 1, 3]);
  });

  it('places an earlier leaver below a later one', () => {
    expect(finalPlaces([1, 2, 3, 4], table(['h', 'h', 'h', 'h']), [{ seat: 1, step: 9 }, { seat: 0, step: 2 }])).toEqual([4, 3, 1, 2]);
  });

  it('gives leavers of the same step one place', () => {
    expect(finalPlaces([1, 2, 3, 4, 5], table(['h', 'h', 'h', 'h', 'h']), [{ seat: 0, step: 4 }, { seat: 2, step: 4 }, { seat: 4, step: 1 }]))
      .toEqual([3, 1, 3, 2, 5]);
  });

  it('everyone left: the seats that started as bots come first, then leavers by step (host case 19)', () => {
    expect(finalPlaces([2, 1, 3], table(['h', 'h', 'b']), [{ seat: 0, step: 3 }, { seat: 1, step: 5 }])).toEqual([3, 2, 1]);
  });

  it('everyone left in the same step: the bot first, both leavers second (host case 20)', () => {
    expect(finalPlaces([1, 2, 3], table(['h', 'h', 'b']), [{ seat: 0, step: 4 }, { seat: 1, step: 4 }])).toEqual([2, 2, 1]);
  });

  it('keeps the game\'s order and ties among several start-bots above the leavers', () => {
    expect(finalPlaces([1, 4, 4, 2, 2], table(['h', 'b', 'b', 'b', 'h']), [{ seat: 0, step: 0 }, { seat: 4, step: 7 }])).toEqual([5, 2, 2, 1, 4]);
  });

  it('with no bots and everyone gone, ranks by leave step from place 1', () => {
    expect(finalPlaces([1, 2, 3], table(['h', 'h', 'h']), [{ seat: 0, step: 0 }, { seat: 1, step: 8 }, { seat: 2, step: 8 }])).toEqual([3, 1, 1]);
  });

  it('ignores a leave record for a seat that started as a bot', () => {
    expect(finalPlaces([1, 2, 3], table(['b', 'h', 'h']), [{ seat: 0, step: 1 }])).toEqual([1, 2, 3]);
  });

  it('counts the first of several leave records for one seat', () => {
    const seats = table(['h', 'h', 'h']);
    expect(finalPlaces([1, 2, 3], seats, [{ seat: 0, step: 2 }, { seat: 1, step: 5 }, { seat: 0, step: 9 }])).toEqual([3, 2, 1]);
  });

  describe('teams', () => {
    // Seats 0 and 2 are team 0, seats 1 and 3 are team 1.
    it('a player who leaves while a human teammate plays on keeps the team\'s place', () => {
      expect(finalPlaces([1, 3, 1, 3], table(['h0', 'h1', 'h0', 'h1']), [{ seat: 0, step: 2 }])).toEqual([1, 3, 1, 3]);
    });

    it('a team whose humans have all left goes below, with its bot teammate', () => {
      expect(finalPlaces([1, 3, 1, 3], table(['h0', 'h1', 'b0', 'h1']), [{ seat: 0, step: 2 }])).toEqual([3, 1, 3, 1]);
    });

    it('a team\'s leave step is its last human\'s', () => {
      // Team 0 was gone at step 9 (seats left at 1 and 9), team 1 at step 5: team 0 stayed longer.
      const leaves = [{ seat: 0, step: 1 }, { seat: 2, step: 9 }, { seat: 1, step: 5 }, { seat: 3, step: 5 }];
      expect(finalPlaces([3, 1, 3, 1], table(['h0', 'h1', 'h0', 'h1']), leaves)).toEqual([1, 3, 1, 3]);
    });

    it('teams that were gone in the same step share a place', () => {
      const leaves = [{ seat: 0, step: 1 }, { seat: 2, step: 6 }, { seat: 1, step: 6 }, { seat: 3, step: 0 }];
      expect(finalPlaces([3, 1, 3, 1], table(['h0', 'h1', 'h0', 'h1']), leaves)).toEqual([1, 1, 1, 1]);
    });

    it('a team of bots only is never out, and three teams keep the order of those still in', () => {
      // Teams: 0 = seats 0, 3 (humans); 1 = seats 1, 4 (bots); 2 = seats 2, 5 (a human and a bot).
      const seats = table(['h0', 'b1', 'h2', 'h0', 'b1', 'b2']);
      expect(finalPlaces([1, 3, 5, 1, 3, 5], seats, [{ seat: 0, step: 3 }, { seat: 3, step: 4 }])).toEqual([5, 1, 3, 5, 1, 3]);
    });
  });

  it('does not change what it is given', () => {
    const outcome = outcomeOf([1, 2, 2, 4]);
    const seats = table(['h', 'h', 'b', 'h']);
    const leaves = [{ seat: 3, step: 2 }, { seat: 0, step: 5 }];
    const before = JSON.stringify([outcome, seats, leaves]);
    const result = finalPlacements(outcome, seats, leaves);
    expect(JSON.stringify([outcome, seats, leaves])).toBe(before);
    expect(result).not.toBe(outcome);
    expect(result.placements).not.toBe(outcome.placements);
  });

  it('throws when the outcome lacks a seat (it must have passed checkOutcome first)', () => {
    expect(() => finalPlacements(outcomeOf([1, 2]), table(['h', 'h', 'h']), [])).toThrow();
  });

  it('always gives a valid outcome that honours rules 3 to 5, over generated tables', () => {
    const rng = createRng('5eed0000000000000000000000000000000000000000000000000000000000aa');
    for (let round = 0; round < 3000; round++) {
      const count = 2 + rng.int(7);
      const teamCount = rng.int(3) === 0 ? 0 : 2 + rng.int(Math.min(3, count - 1));
      const seats: ConfigSeat[] = Array.from({ length: count }, (_, seat) => ({
        seat,
        team: teamCount === 0 ? null : seat % teamCount,
        occupant: rng.int(3) === 0 ? { kind: 'bot', bot: 'steady' } : { kind: 'human' },
      }));
      // The game's ranking: a score per side, ties likely.
      const sideKey = (s: ConfigSeat): number => (s.team === null ? s.seat : s.team);
      const scores = new Map<number, number>();
      for (const s of seats) if (!scores.has(sideKey(s))) scores.set(sideKey(s), rng.int(4));
      const game: Outcome = {
        placements: seats.map((s) => ({
          seat: s.seat,
          place: 1 + seats.filter((other) => scores.get(sideKey(other))! > scores.get(sideKey(s))!).length,
        })),
        reason: 'complete',
      };
      expect(checkOutcome(game, seats)).toEqual({ ok: true });
      const leaves = seats.filter((s) => s.occupant.kind === 'human' && rng.int(2) === 0).map((s) => ({ seat: s.seat, step: rng.int(4) }));

      const final = finalPlacements(game, seats, leaves);
      expect(checkOutcome(final, seats)).toEqual({ ok: true });

      const leftAt = new Map(leaves.map((l) => [l.seat, l.step]));
      const gameOf = new Map(game.placements.map((p) => [p.seat, p.place]));
      const finalOf = new Map(final.placements.map((p) => [p.seat, p.place]));
      const outStepOf = (s: ConfigSeat): number | null => {
        const humans = seats.filter((o) => sideKey(o) === sideKey(s) && o.occupant.kind === 'human');
        if (humans.length === 0 || humans.some((o) => !leftAt.has(o.seat))) return null;
        return Math.max(...humans.map((o) => leftAt.get(o.seat)!));
      };
      for (const a of seats) {
        for (const b of seats) {
          const [outA, outB] = [outStepOf(a), outStepOf(b)];
          const [fa, fb] = [finalOf.get(a.seat)!, finalOf.get(b.seat)!];
          if (outA === null && outB !== null) expect(fa).toBeLessThan(fb);
          if (outA === null && outB === null) expect(Math.sign(fa - fb)).toBe(Math.sign(gameOf.get(a.seat)! - gameOf.get(b.seat)!));
          if (outA !== null && outB !== null) expect(Math.sign(fa - fb)).toBe(Math.sign(outB - outA));
        }
      }
    }
  });
});
