import type { DecisionInfo, GameTypes, HostMessage, SeatInfo } from '@chosen8/engine';
import { describe, expect, it } from 'vitest';
import { SpectatorFeed, type SpectatorPicture } from '../../src/match/spectators.ts';

// T050: the held spectator messages of research R18 (contracts/realtime-protocol.md, section 7), on
// the feed alone. The messages are made up; their views only say which step they are of.

type Message = HostMessage<GameTypes>;

const decision = (step: number): DecisionInfo => ({
  seats: [0, 1], resolveWhen: 'all', revisable: false, step, openedAt: 1000 * step, clocks: [],
});
const stepMsg = (step: number, extra: { startsAt?: number; decision?: DecisionInfo | null } = {}): Message => {
  const base = { t: 'step' as const, step, events: [{ step }], view: { shows: step }, decision: extra.decision === undefined ? decision(step) : extra.decision, timedOut: [] };
  return extra.startsAt === undefined ? base : { ...base, startsAt: extra.startsAt };
};
const lockedMsg = (step: number, seats: number[]): Message => ({ t: 'locked', step, seats });
const seatInfo = (seat: number, over: Partial<SeatInfo> = {}): SeatInfo => ({ seat, controller: 'human', connected: true, left: null, ...over });
const seatMsg = (seat: number, over: Partial<SeatInfo>): Message => ({ t: 'seat', seat: seatInfo(seat, over) });

const initial: SpectatorPicture = {
  phase: 'countdown', step: 0, view: { shows: 0 }, decision: null, startsAt: 5000,
  seats: [seatInfo(0), seatInfo(1), seatInfo(2, { controller: 'bot', connected: false })], locked: [], mine: null, end: null,
};

/** The picture a fold of released messages makes, written out independently of the feed. */
function fold(start: SpectatorPicture, released: readonly Message[]): SpectatorPicture {
  let picture: SpectatorPicture = structuredClone(start);
  for (const msg of released) {
    if (msg.t === 'step') {
      picture = { ...picture, phase: msg.startsAt === undefined ? 'running' : 'countdown', step: msg.step, view: msg.view, decision: msg.decision, startsAt: msg.startsAt ?? null, locked: [] };
    } else if (msg.t === 'locked') {
      if (msg.step === picture.step) picture = { ...picture, locked: [...msg.seats] };
    } else {
      picture = { ...picture, seats: picture.seats.map((seat) => (seat.seat === msg.seat.seat ? msg.seat : seat)) };
    }
  }
  return picture;
}

describe('held spectator messages (T050)', () => {
  it('with a delay of 0 passes everything at once', () => {
    const feed = new SpectatorFeed(0, initial);
    const all = [stepMsg(0, { startsAt: 5000, decision: null }), stepMsg(0), lockedMsg(0, [1]), seatMsg(0, { connected: false })];
    for (const msg of all) expect(feed.offer(msg, 0)).toEqual([msg]);
    expect(feed.advance(1)).toEqual([]);
    for (const msg of [stepMsg(1), lockedMsg(1, [0]), seatMsg(1, { controller: 'autopilot' })]) expect(feed.offer(msg, 1)).toEqual([msg]);
    expect(feed.heldCount).toBe(0);
    expect(feed.picture()).toMatchObject({ phase: 'running', step: 1, view: { shows: 1 }, locked: [0] });
    expect(feed.picture().seats[1]).toEqual(seatInfo(1, { controller: 'autopilot' }));
  });

  it('with a delay of 2 releases a message held at step s once s + 2 steps have resolved, in order, locks and seats with their step', () => {
    const feed = new SpectatorFeed(2, initial);
    const atOne = [stepMsg(1), lockedMsg(1, [0]), seatMsg(1, { controller: 'autopilot' }), lockedMsg(1, [0, 1])];
    for (const msg of atOne) expect(feed.offer(msg, 1)).toEqual([]);
    const atTwo = [stepMsg(2), seatMsg(0, { connected: false })];
    for (const msg of atTwo) expect(feed.offer(msg, 2)).toEqual([]);
    expect(feed.picture().step).toBe(0);
    // Step 3 resolves: what was held at step 1 goes out, and nothing of step 2.
    expect(feed.advance(3)).toEqual(atOne);
    expect(feed.picture()).toMatchObject({ step: 1, view: { shows: 1 }, locked: [0, 1] });
    expect(feed.picture().seats[1]!.controller).toBe('autopilot');
    expect(feed.picture().seats[0]!.connected).toBe(true);
    // The step-3 message itself is held; step 2's go out when it is offered at 4.
    expect(feed.offer(stepMsg(3), 3)).toEqual([]);
    expect(feed.offer(stepMsg(4), 4)).toEqual(atTwo);
    expect(feed.picture().seats[0]!.connected).toBe(false);
    expect(feed.heldCount).toBe(2);
  });

  it('releases what is held at step 0 at once, whatever the delay', () => {
    const feed = new SpectatorFeed(2, initial);
    const start = stepMsg(0, { startsAt: 5000, decision: null });
    expect(feed.offer(start, 0)).toEqual([start]);
    expect(feed.picture()).toMatchObject({ phase: 'countdown', startsAt: 5000, decision: null });
    const opens = stepMsg(0);
    expect(feed.offer(opens, 0)).toEqual([opens]);
    expect(feed.offer(lockedMsg(0, [1]), 0)).toEqual([lockedMsg(0, [1])]);
    expect(feed.picture()).toMatchObject({ phase: 'running', startsAt: null, decision: decision(0), locked: [1] });
    expect(feed.offer(stepMsg(1), 1)).toEqual([]);
  });

  it('at the end releases everything held, in order, and shows the end', () => {
    const feed = new SpectatorFeed(3, initial);
    const held = [stepMsg(1), lockedMsg(1, [0]), stepMsg(2), seatMsg(1, { left: 'resigned', controller: 'bot' }), stepMsg(3, { decision: null })];
    feed.offer(held[0]!, 1);
    feed.offer(held[1]!, 1);
    feed.offer(held[2]!, 2);
    feed.offer(held[3]!, 2);
    feed.offer(held[4]!, 3);
    expect(feed.end({ how: 'complete', reason: 'score' })).toEqual(held);
    expect(feed.heldCount).toBe(0);
    expect(feed.picture()).toMatchObject({ phase: 'finished', step: 3, decision: null, end: { how: 'complete', reason: 'score' } });
    expect(feed.picture().seats[1]!.left).toBe('resigned');

    const aborted = new SpectatorFeed(2, initial);
    aborted.offer(stepMsg(1), 1);
    expect(aborted.end({ how: 'aborted', reason: 'never-started' })).toEqual([stepMsg(1)]);
    expect(aborted.picture()).toMatchObject({ phase: 'aborted', end: { how: 'aborted', reason: 'never-started' } });
  });

  it('never shows a joining spectator more than was released, over long random runs', () => {
    let seed = 0x2545f491;
    const random = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed % n;
    };
    for (const delay of [0, 1, 2, 3, 5]) {
      const feed = new SpectatorFeed(delay, initial);
      const released: Message[] = [];
      let resolved = 0;
      const offered: { at: number; msg: Message }[] = [];
      for (let op = 0; op < 400; op += 1) {
        const roll = random(10);
        let out: Message[];
        if (roll < 3) {
          resolved += 1;
          const msg = stepMsg(resolved, resolved % 7 === 0 ? { decision: null } : {});
          offered.push({ at: resolved, msg });
          out = feed.offer(msg, resolved);
        } else if (roll < 6) {
          const msg = lockedMsg(resolved, [random(3)]);
          offered.push({ at: resolved, msg });
          out = feed.offer(msg, resolved);
        } else if (roll < 9) {
          const msg = seatMsg(random(3), { connected: random(2) === 0, controller: random(2) === 0 ? 'human' : 'autopilot' });
          offered.push({ at: resolved, msg });
          out = feed.offer(msg, resolved);
        } else {
          out = feed.advance(resolved);
        }
        released.push(...out);
        // What went out is exactly the offered messages that are due, in the order they came.
        const due = offered.filter(({ at }) => at === 0 || at + delay <= resolved).map(({ msg }) => msg);
        expect(released).toEqual(due);
        // The picture is the fold of what went out, and no newer.
        const picture = feed.picture();
        expect(picture).toEqual(fold(initial, released));
        expect(picture.step).toBeLessThanOrEqual(Math.max(0, resolved - delay));
      }
      released.push(...feed.end({ how: 'complete', reason: 'r' }));
      expect(released).toEqual(offered.map(({ msg }) => msg));
    }
  });

  it('keeps steps going forward and refuses a bad delay or step count', () => {
    const feed = new SpectatorFeed(1, initial);
    feed.advance(3);
    feed.advance(1);
    expect(feed.resolved).toBe(3);
    expect(() => new SpectatorFeed(-1, initial)).toThrow(RangeError);
    expect(() => new SpectatorFeed(1.5, initial)).toThrow(RangeError);
    expect(() => feed.advance(-1)).toThrow(RangeError);
  });

  it('a picture given out is a copy: changing it changes nothing held', () => {
    const feed = new SpectatorFeed(0, initial);
    const picture = feed.picture();
    picture.seats[0]!.connected = false;
    picture.locked.push(1);
    expect(feed.picture()).toEqual(initial);
  });

  it('after a rebuild drops what the undone decision showed and keeps the step that opened it', () => {
    const feed = new SpectatorFeed(2, initial);
    feed.offer(stepMsg(1), 1);
    feed.offer(stepMsg(2), 2);
    feed.offer(lockedMsg(2, [0]), 2);
    feed.offer(seatMsg(0, { controller: 'autopilot' }), 2);
    const live: SpectatorPicture = { ...initial, phase: 'running', step: 2, view: { shows: 2 }, startsAt: null };
    feed.rewind(2, live);
    expect(feed.picture().step).toBe(0);   // behind the live match, so it stays as released
    expect(feed.end({ how: 'complete', reason: 'r' })).toEqual([stepMsg(1), stepMsg(2)]);

    const live0 = new SpectatorFeed(0, initial);
    live0.offer(stepMsg(1), 1);
    live0.offer(lockedMsg(1, [1]), 1);
    const rebuilt: SpectatorPicture = { ...initial, phase: 'running', step: 1, view: { shows: 1 }, startsAt: null, locked: [] };
    live0.rewind(1, rebuilt);
    expect(live0.picture()).toEqual(rebuilt);
  });

  it('on a rewind with a delay keeps the held seat messages of stored leaves, and drops those of leaves not stored', () => {
    const feed = new SpectatorFeed(2, initial);
    feed.offer(stepMsg(1), 1);
    feed.offer(stepMsg(2), 2);
    const stored = seatMsg(1, { controller: 'bot', left: 'resigned' });
    const storedDown = seatMsg(1, { controller: 'bot', connected: false, left: 'resigned' });
    const unstored = seatMsg(0, { controller: 'bot', left: 'resigned' });
    const lock = lockedMsg(2, [0]);
    for (const msg of [stored, lock, storedDown, unstored]) expect(feed.offer(msg, 2)).toEqual([]);
    // The write of step 3 failed: seat 1's leave is stored, seat 0's was not.
    feed.rewind(2, { ...initial, phase: 'running', step: 2, view: { shows: 2 }, startsAt: null }, new Set([1]));
    expect(feed.advance(3)).toEqual([stepMsg(1)]);
    expect(feed.advance(4)).toEqual([stepMsg(2), stored, storedDown]);
    expect(feed.picture().seats[1]).toEqual(seatInfo(1, { controller: 'bot', connected: false, left: 'resigned' }));
    expect(feed.picture().seats[0]).toEqual(seatInfo(0));
    expect(feed.heldCount).toBe(0);
  });
});
