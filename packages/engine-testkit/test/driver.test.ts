// The match driver (tasks T029): whole matches through the real host with simulated time.
// The file runs unchanged under Vitest on Node and under `bun test`.
import { DEFAULT_HOST_SETTINGS, checkConfig, checkOutcome, hostGameState, hostSync } from '@chosen8/engine';
import type { GameEntry } from '@chosen8/engine';
import { refbid, refbidTable } from '@chosen8/refbid-rules';
import type { RefbidEvent, RefbidTypes, RefbidView } from '@chosen8/refbid-rules';
import { describe, expect, it } from 'vitest';
import { DriverError, START_TIME, matchConfig, messagesFor, playMatch, resumeMatch, stateHash } from '../src/index.ts';
import type { Script } from '../src/index.ts';
import { neverEnds } from './broken-games/never-ends.ts';
import { refbidEntry } from './tables.ts';

const SEED = '5eed00112233445566778899aabbccddeeff00112233445566778899aabbccdd';   // made up

/** A script that bids the lowest card in the hand it is shown, and keeps every view it was given. */
function lowestCard(seen: RefbidView[] = []): Script<RefbidTypes> {
  return (view) => {
    seen.push(view);
    return view.hand === null || view.hand.length === 0 ? null : { bid: view.hand[0]! };
  };
}

describe('matchConfig', () => {
  it('builds the seats and the options from one table, so they cannot disagree', () => {
    const config = matchConfig(refbidEntry, { table: refbidTable('sequential', [0, 1, 0, 1]), seed: SEED });
    expect(config.options).toEqual({ variant: 'sequential', teams: true });
    expect(config.seats.map((seat) => [seat.seat, seat.team])).toEqual([[0, 0], [1, 1], [2, 0], [3, 1]]);
    expect(checkConfig(refbidEntry, config)).toEqual({ ok: true });
    expect(config.seed).toBe(SEED);
    expect(config.standInBot).toBe('heuristic');
    expect(config.clock).toEqual(refbid.clockPresets['standard']);
    expect(config.settings).toEqual(DEFAULT_HOST_SETTINGS);

    const free = matchConfig(refbidEntry, { table: refbidTable('sealed', 3), seed: SEED });
    expect(free.options).toEqual({ variant: 'sealed', teams: false });
    expect(free.seats.map((seat) => seat.team)).toEqual([null, null, null]);
  });

  it('seats the entry\'s bots in turn, a named bot where asked, and a human where a script plays', () => {
    const table = refbidTable('sealed', 4);
    expect(matchConfig(refbidEntry, { table, seed: SEED }).seats.map((seat) => seat.occupant)).toEqual([
      { kind: 'bot', bot: 'random' }, { kind: 'bot', bot: 'heuristic' }, { kind: 'bot', bot: 'random' }, { kind: 'bot', bot: 'heuristic' },
    ]);
    const mixed = matchConfig(refbidEntry, { table, seed: SEED, bots: ['heuristic'], scripts: { 2: lowestCard() } });
    expect(mixed.seats.map((seat) => seat.occupant)).toEqual([
      { kind: 'bot', bot: 'heuristic' }, { kind: 'bot', bot: 'heuristic' }, { kind: 'human' }, { kind: 'bot', bot: 'heuristic' },
    ]);
  });

  it('refuses a table the game or the engine refuses, before any match starts', () => {
    const wrongOptions = { label: 'wrong', options: { variant: 'open', teams: false } as never, teams: [null, null] };
    expect(() => matchConfig(refbidEntry, { table: wrongOptions, seed: SEED })).toThrow(DriverError);
    expect(() => matchConfig(refbidEntry, { table: refbidTable('sealed', 9), seed: SEED })).toThrow(/CONFIG_SEATS/);
    expect(() => matchConfig(refbidEntry, { table: refbidTable('sealed', 2), seed: 'abc' })).toThrow(/CONFIG_SEED/);
    expect(() => matchConfig(refbidEntry, { table: refbidTable('sealed', 2), seed: SEED, bots: ['nobody'] })).toThrow(/CONFIG_BOTS/);
  });
});

describe('playMatch', () => {
  it('plays a bots-only match to the end through the host and records all of it', () => {
    for (const table of [refbidTable('sealed', 2), refbidTable('sequential', 5), refbidTable('sealed', [0, 0, 1, 1, 2, 2, 3, 3])]) {
      const run = playMatch(refbidEntry, { table, seed: SEED, settings: { snapshotEvery: 5 } });
      const steps = refbid.maxSteps({ seats: run.config.seats, options: run.config.options });
      expect(run.limit).toBe(steps);
      expect(run.end.how).toBe('finished');
      if (run.end.how !== 'finished') continue;
      expect(run.end.result.end).toBe('complete');
      expect(run.end.result.step).toBe(steps);
      expect(checkOutcome(run.end.result.outcome, run.config.seats)).toEqual({ ok: true });
      expect(run.end.result.seats.map((seat) => seat.incidents)).toEqual(table.teams.map(() => 0));

      // Step records without gaps; one state and one list of events for each; snapshots when due.
      expect(run.steps.map((record) => record.step)).toEqual(Array.from({ length: steps }, (_, index) => index + 1));
      expect(run.states).toHaveLength(steps + 1);
      expect(run.events).toHaveLength(steps);
      expect(run.states[steps]).toBe(hostGameState(run.host));
      expect(refbid.decision(run.states[steps]!)).toBeNull();
      expect(run.snapshots.map((snapshot) => snapshot.step)).toEqual(Array.from({ length: Math.floor(steps / 5) + 1 }, (_, index) => index * 5));
      for (const snapshot of run.snapshots) expect(hostGameState(snapshot.host)).toBe(run.states[snapshot.step]);
      expect(run.faults).toEqual([]);
      expect(run.leaves).toEqual([]);
    }
  });

  it('keeps time still while bots think: only the countdown moves the clock', () => {
    const run = playMatch(refbidEntry, { table: refbidTable('sequential', 3), seed: SEED });
    const opened = START_TIME + DEFAULT_HOST_SETTINGS.countdownMs;
    expect(run.steps.every((record) => record.at === opened)).toBe(true);
    expect(run.now).toBe(opened);
    expect(run.end.how === 'finished' && run.end.result.at).toBe(opened);

    const later = playMatch(refbidEntry, { table: refbidTable('sequential', 3), seed: SEED, startAt: 5_000, settings: { countdownMs: 0 } });
    expect(later.now).toBe(5_000);
    expect(later.states).toEqual(run.states);
  });

  it('is a function of its input: the same table and seed give the same match, another seed another', () => {
    const table = refbidTable('sealed', 6);
    const one = playMatch(refbidEntry, { table, seed: SEED });
    const two = playMatch(refbidEntry, { table, seed: SEED });
    expect(two.effects).toEqual(one.effects);
    expect(two.states).toEqual(one.states);
    const other = playMatch(refbidEntry, { table, seed: SEED.replace('5eed', 'feed') });
    expect(other.states[0]).not.toEqual(one.states[0]);
  });

  it('gives the same hashes on Bun and on Node', () => {
    // Pinned: a change here is a change in what refbid, the bots, the host or the hash produce.
    const sealed = playMatch(refbidEntry, { table: refbidTable('sealed', 4), seed: SEED });
    expect(stateHash(sealed.states[13])).toBe('a7ed6e5f24e67b9d216210b7d09d4f5f850a529670e576ee0ed7480dd20afce5');
    expect(stateHash({ steps: sealed.steps, events: sealed.events, end: sealed.end })).toBe('56378259a7f1c58844c30551a64e66566ce1292b6ff67327efce7d1f25104a43');
    const sequential = playMatch(refbidEntry, { table: refbidTable('sequential', [0, 1, 2, 0, 1, 2]), seed: SEED });
    expect(stateHash(sequential.states[78])).toBe('ee0983b0fc2fee64d07735993fec0d829f9aa472e3d16e43a304de067e7878c9');
    expect(stateHash({ steps: sequential.steps, events: sequential.events, end: sequential.end })).toBe('557576321cfca224393dec30c74ffa62830b816c0ba6051ee95e4488576d1347');
  });

  it('lets a script play a seat and shows the test exactly what that seat was sent', () => {
    const seen: RefbidView[] = [];
    const run = playMatch(refbidEntry, { table: refbidTable('sequential', 3), seed: SEED, scripts: { 1: lowestCard(seen) } });
    expect(run.end.how).toBe('finished');
    expect(run.config.seats[1]!.occupant).toEqual({ kind: 'human' });

    // The script was asked once for each of the seat's thirteen bids, with the seat's own view.
    expect(seen).toHaveLength(13);
    expect(seen.every((view) => view.seat === 1 && view.nextBidder === 1 && view.hand !== null)).toBe(true);
    expect(run.steps.flatMap((record) => record.batch).filter((move) => move.seat === 1).map((move) => [move.action.bid, move.by]))
      .toEqual(Array.from({ length: 13 }, (_, index) => [index + 1, 'player']));
    expect(run.replies.filter((reply) => reply.seat === 1).every((reply) => reply.reply.ok)).toBe(true);

    // What the seat was sent: its own views, and its own `card` events and nobody else's.
    const mine = messagesFor(run, 1);
    const views = mine.flatMap((msg) => (msg.t === 'step' ? [msg.view] : []));
    expect(views.every((view) => view.seat === 1)).toBe(true);
    expect(seen.every((view) => views.includes(view))).toBe(true);
    const cards = mine.flatMap((msg) => (msg.t === 'step' ? msg.events : [])).filter((event: RefbidEvent) => event.type === 'card');
    expect(cards).toHaveLength(13);
    expect(cards.every((event) => event.type === 'card' && event.seat === 1)).toBe(true);
    const watched = messagesFor(run, 'spectator').flatMap((msg) => (msg.t === 'step' ? msg.events : []));
    expect(watched.some((event: RefbidEvent) => event.type === 'card')).toBe(false);
    expect(watched.filter((event: RefbidEvent) => event.type === 'bid')).toHaveLength(39);
  });

  it('lets time pass when a script stays silent, so the host\'s own rules play the seat', () => {
    const run = playMatch(refbidEntry, { table: refbidTable('sealed', 3), seed: SEED, scripts: { 0: () => null }, settings: { countdownMs: 0 } });
    // The player never acted: a no-show after the turn time and the bank, and the stand-in plays on.
    const clock = refbid.clockPresets['standard']!;
    expect(run.leaves).toEqual([{ seat: 0, how: 'noShow', step: 0, at: START_TIME + clock.turnMs + clock.bankMs, acted: false }]);
    // The only human left without ever acting, so the match ends without a result.
    expect(run.end).toEqual({ how: 'aborted', reason: 'never-started', fault: null });
    expect(run.steps).toEqual([]);
  });

  it('records a refused submission and a bot that fails, and the host\'s answer to each', () => {
    const entry: GameEntry<RefbidTypes> = {
      ...refbidEntry,
      bots: { ...refbidEntry.bots, failing: { label: 'Failing', strength: 0, decide: () => { throw new Error('bot down'); } } },
    };
    // Seat 0 is a bot that throws, seat 1 a player who bids, seat 2 a player whose one submission is refused.
    const junk: Script<RefbidTypes> = () => ({ bid: 99 });
    const run = playMatch(entry, {
      table: refbidTable('sealed', 3), seed: SEED, bots: ['failing'], scripts: { 1: lowestCard(), 2: junk }, settings: { countdownMs: 0 },
    });
    expect(run.replies.slice(0, 2)).toEqual([
      { seat: 1, cmdId: 'kit-1', reply: { ok: true } },
      { seat: 2, cmdId: 'kit-2', reply: { ok: false, code: 'ILLEGAL', reason: 'NO_SUCH_CARD', detail: { bid: 99 } } },
    ]);
    expect(run.botCalls[0]).toEqual({ step: 0, seat: 0, bot: 'failing', action: undefined, error: 'Error: bot down' });

    // Seat 2 never had a submission accepted: a no-show once its turn time and bank are used up,
    // and only then can the first step resolve. The failing bot got the default action long before.
    const clock = refbid.clockPresets['standard']!;
    const due = START_TIME + clock.turnMs + clock.bankMs;
    expect(run.leaves).toEqual([{ seat: 2, how: 'noShow', step: 0, at: due, acted: false }]);
    expect(run.steps[0]!.at).toBe(due);
    expect(run.steps[0]!.batch.map((move) => [move.seat, move.by])).toEqual([[0, 'default'], [1, 'player'], [2, 'bot']]);
    expect(run.steps[0]!.batch[0]!.action).toEqual({ bid: 1 });
    // The match goes on to its end: the stand-in plays seat 2, and every decision costs the failing bot an incident.
    expect(run.end.how).toBe('finished');
    expect(run.end.how === 'finished' && run.end.result.seats.map((seat) => seat.incidents)).toEqual([13, 0, 0]);
    expect(run.replies.filter((reply) => reply.seat === 2).slice(1).every((reply) => !reply.reply.ok && reply.reply.code === 'SEAT_NOT_CONTROLLED')).toBe(true);
  });

  it('keeps a bot\'s undefined as it was answered, and tells the host the seat passes', () => {
    const entry: GameEntry<RefbidTypes> = {
      ...refbidEntry, bots: { silent: { label: 'Silent', strength: 0, decide: () => undefined as unknown as null } }, standInBot: 'silent',
    };
    const run = playMatch(entry, { table: refbidTable('sealed', 2), seed: SEED });
    expect(run.botCalls).toHaveLength(26);
    expect(run.botCalls[0]).toEqual({ step: 0, seat: 0, bot: 'silent', action: undefined });
    expect(Object.hasOwn(run.botCalls[0]!, 'error')).toBe(false);
    // A pass: no incident, no bid in the batch, and the match plays on to its end.
    expect(run.steps[0]!.batch).toEqual([]);
    expect(run.end.how === 'finished' && run.end.result.seats.map((seat) => seat.incidents)).toEqual([0, 0]);
  });

  it('drops a bot request for a step that resolved before the bot was asked', () => {
    // Refbid's sealed round with the first answer resolving the step. Seat 0 is a player who answers
    // the moment it is shown the decision, so the requests for the two bots are stale when their turn
    // comes: the bots are never run, and every step is the player's bid alone.
    const first: GameEntry<RefbidTypes> = {
      ...refbidEntry,
      definition: {
        ...refbid,
        decision(state) {
          const open = refbid.decision(state);
          return open === null ? null : { ...open, resolveWhen: 'any', revisable: false };
        },
      },
    };
    const run = playMatch(first, { table: refbidTable('sealed', 3), seed: SEED, scripts: { 0: lowestCard() } });
    expect(run.end.how).toBe('finished');
    expect(run.effects.filter((effect) => effect.t === 'runBot')).toHaveLength(26);
    expect(run.botCalls).toEqual([]);
    expect(run.steps.map((record) => record.batch.map((move) => [move.seat, move.by]))).toEqual(Array.from({ length: 13 }, () => [[0, 'player']]));
  });

  it('stops a match that is still running after maxSteps', () => {
    const run = playMatch(neverEnds.entry, { table: refbidTable('sealed', 3), seed: SEED });
    // The host stops it: the step that would be the thirteenth leaves a decision open, so the match
    // is aborted as a fault of the game and that step is not written.
    expect(run.end).toMatchObject({ how: 'aborted', reason: 'game-fault', fault: { fn: 'maxSteps', step: 12 } });
    expect(run.limit).toBe(13);
    expect(run.steps).toHaveLength(12);
    expect(run.states).toHaveLength(13);
    // A limit below the game's own is the driver's: the match is left running there.
    const short = playMatch(neverEnds.entry, { table: refbidTable('sealed', 3), seed: SEED, maxSteps: 5 });
    expect(short.end).toEqual({ how: 'step-limit' });
    expect(short.steps).toHaveLength(5);
    expect(hostSync(short.host, neverEnds.entry.definition, 'spectator').phase).toBe('running');
  });

  it('notes a validate and a defaultAction that threw, which the host absorbs without a word', () => {
    // `validate` throws on every bot answer: the host counts each as an incident and plays on, so
    // only the driver's note says that the game threw (two bots, thirteen rounds, asked twice each).
    const noVerdict: GameEntry<RefbidTypes> = { ...refbidEntry, definition: { ...refbid, validate: () => { throw new Error('no verdict'); } } };
    const refused = playMatch(noVerdict, { table: refbidTable('sealed', 2), seed: SEED });
    expect(refused.end.how).toBe('finished');
    expect(refused.end.how === 'finished' && refused.end.result.seats.map((seat) => seat.incidents)).toEqual([13, 13]);
    expect(refused.faults).toHaveLength(52);
    expect(refused.faults[0]).toEqual({ fn: 'validate', step: 0, message: 'Error: no verdict' });
    expect(refused.faults.every((fault) => fault.fn === 'validate')).toBe(true);
    expect(refused.faults[51]!.step).toBe(12);

    // `defaultAction` throws whenever the host asks it for the seat of a bot that failed: the seat
    // passes, the match plays on, and the note names every step at which it happened.
    const failing = { label: 'Failing', strength: 0, decide: () => { throw new Error('bot down'); } };
    const noDefault: GameEntry<RefbidTypes> = {
      ...refbidEntry, bots: { ...refbidEntry.bots, failing }, definition: { ...refbid, defaultAction: () => { throw new Error('no default'); } },
    };
    const passed = playMatch(noDefault, { table: refbidTable('sealed', 2), seed: SEED, bots: ['failing', 'random'] });
    expect(passed.end.how).toBe('finished');
    expect(passed.steps[0]!.batch.map((move) => move.seat)).toEqual([1]);
    expect(passed.faults).toEqual(Array.from({ length: 13 }, (_, step) => ({ fn: 'defaultAction', step, message: 'Error: no default' })));
    // A game that throws nowhere has no note.
    expect(playMatch(refbidEntry, { table: refbidTable('sealed', 2), seed: SEED }).faults).toEqual([]);
  });

  it('reports a rules function that fails, with what it said', () => {
    // A table built by hand whose option and seats disagree: refbid's setup refuses it.
    const run = playMatch(refbidEntry, { table: { label: 'disagreeing', options: { variant: 'sealed', teams: true }, teams: [null, null] }, seed: SEED });
    expect(run.end.how).toBe('aborted');
    expect(run.end.how === 'aborted' && run.end.reason).toBe('game-fault');
    expect(run.end.how === 'aborted' && run.end.fault).toMatchObject({ fn: 'setup', step: 0 });
    expect(run.faults[0]!.message).toContain('every seat needs a team');
  });
});

describe('resumeMatch', () => {
  it('restarts a match from a snapshot and the records after it, and plays it to the same end', () => {
    const table = refbidTable('sequential', 4);
    const straight = playMatch(refbidEntry, { table, seed: SEED, settings: { snapshotEvery: 10 } });
    for (const [snapshot, kept] of [[0, 0], [0, 7], [2, 20], [2, 33], [5, 52]] as const) {
      const resumed = resumeMatch(straight, { snapshot: straight.snapshots[snapshot]!, steps: kept });
      expect(resumed.steps.map((record) => record.batch)).toEqual(straight.steps.map((record) => record.batch));
      // The states after the snapshot are the restarted host's own, rebuilt from the records, not the first run's.
      const from = straight.snapshots[snapshot]!.step;
      for (let step = from + 1; step < resumed.states.length; step++) expect(resumed.states[step]).not.toBe(straight.states[step]);
      expect(resumed.states).toHaveLength(straight.states.length);
      expect(resumed.events.slice(from)).toEqual(straight.events.slice(from));
      expect(resumed.states.slice(straight.snapshots[snapshot]!.step)).toEqual(straight.states.slice(straight.snapshots[snapshot]!.step));
      expect(resumed.end.how).toBe('finished');
      if (resumed.end.how !== 'finished' || straight.end.how !== 'finished') continue;
      expect({ ...resumed.end.result, at: 0 }).toEqual({ ...straight.end.result, at: 0 });
    }
  });

  it('brings a scripted seat back after the restart', () => {
    const table = refbidTable('sealed', 3);
    const input = { table, seed: SEED, scripts: { 1: lowestCard() }, settings: { snapshotEvery: 4 } };
    const straight = playMatch(refbidEntry, input);
    const resumed = resumeMatch(straight, { snapshot: straight.snapshots[1]!, steps: 6 });
    expect(resumed.leaves).toEqual([]);
    expect(resumed.states[13]).toEqual(straight.states[13]);
    expect(resumed.steps.slice(6).every((record) => record.batch[1]!.by === 'player')).toBe(true);
  });
});
