// The 29 scripted cases of the host contract (match-state-machine.md, section 13), on its fixture:
// seats 0 and 1 are humans, seat 2 is a bot; the clock is 30 s a turn, a 20 s bank and a 5 s increment;
// default settings with no countdown. Times are milliseconds after the decision opened.
// After the cases come the paths the 29 do not name: the countdown, cancelling, `hostSync`, misuse.
import { describe, expect, it } from 'vitest';
import { HostError, hostSync, reduceHost, resumeHost, startHost } from '../src/match-core.ts';
import { finalPlacements } from '../src/placements.ts';
import { deriveSeed } from '../src/rng.ts';
import { fixtureConfig, tally } from './fixture-game.ts';
import { awaitingSeat0, kinds, of, replyTo, sent, T0, Table } from './host-harness.ts';

function placesBySeat(placements: { seat: number; place: number }[]): number[] {
  const out: number[] = [];
  for (const p of placements) out[p.seat] = p.place;
  return out;
}

describe('host contract section 13, cases 1 to 29', () => {
  it('1 in time: a submission within the turn time costs no bank and gains the increment', () => {
    const table = new Table();
    table.bot(2, 100);   // the bot answers within its budget
    const effects = table.submit(0, 10_000, 2, { cmdId: 'a1' });
    expect(of(effects, 'reply')).toEqual([{ t: 'reply', seat: 0, cmdId: 'a1', reply: { ok: true } }]);
    expect(sent(effects, 'locked')).toEqual([{ to: 'all', msg: { t: 'locked', step: 0, seats: [0, 2] } }]);
    expect(of(effects, 'persistStep')).toEqual([]);
    table.finishStep(10_000);
    expect(table.h.step).toBe(1);
    expect(table.ledger(1, 0).bankMs).toBe(25_000);
    expect(table.seat(0).bankMs).toBe(25_000);
  });

  it('2 on the bank: time past the turn is paid from the bank before the increment', () => {
    const table = new Table();
    const effects = table.submit(0, 40_000);
    expect(replyTo(effects, 0)).toEqual({ ok: true });
    table.submit(1, 40_000);
    table.bot(2, 40_000);
    expect(table.ledger(1, 0).bankMs).toBe(15_000);
    expect(table.ledger(1, 1).bankMs).toBe(15_000);
    expect(table.ledger(1, 2).bankMs).toBe(20_000);   // a bot's seat gains nothing
  });

  it('3 timeout: the stand-in takes the slot, the bank is spent, the seat goes on autopilot', () => {
    const table = awaitingSeat0();
    const opened = table.opened;
    const effects = table.tick(50_000);
    expect(of(effects, 'runBot')).toEqual([{
      t: 'runBot', seat: 0, step: 0, bot: 'standin', view: tally.view(table.h.state, 0),
      rngSeed: deriveSeed(table.config.seed, 4, 0, 0), budgetMs: 2000,
    }]);
    expect(table.slot(0)).toMatchObject({ actor: 'bot', timedOut: true, dueAt: opened + 52_000, answer: null });
    expect(table.seat(0)).toMatchObject({ bankMs: 0, controller: 'autopilot', left: null });
    expect(sent(effects, 'seat')).toEqual([{ to: 'all', msg: { t: 'seat', seat: { seat: 0, controller: 'autopilot', connected: true, left: null } } }]);
    expect(of(effects, 'persistLeave')).toEqual([]);
    expect(of(effects, 'schedule')).toEqual([{ t: 'schedule', at: opened + 52_000 }]);

    const resolved = table.bot(0, 50_500, { n: 1, tag: 'stand-in' });
    expect(table.ledger(1, 0)).toMatchObject({ missed: 1, missedTotal: 1, bankMs: 0, controller: 'autopilot' });
    const stepMessages = sent(resolved, 'step');
    expect(stepMessages.length).toBe(3);   // seats 0 and 1 and the spectators
    for (const { msg } of stepMessages) expect(msg.timedOut).toEqual([0]);
    expect(table.steps[0]!.batch.find((m) => m.seat === 0)).toEqual({ seat: 0, action: { n: 1, tag: 'stand-in' }, by: 'bot' });
  });

  it('4 late tick: the same things happen 400 ms later', () => {
    const table = awaitingSeat0();
    const opened = table.opened;
    const effects = table.tick(50_400);
    expect(table.slot(0)).toMatchObject({ actor: 'bot', timedOut: true, dueAt: opened + 52_400 });
    expect(table.seat(0)).toMatchObject({ bankMs: 0, controller: 'autopilot' });
    expect(of(effects, 'runBot').map((e) => e.seat)).toEqual([0]);
    table.bot(0, 50_400);
    expect(table.h.step).toBe(1);
    expect(table.steps[0]!.at).toBe(opened + 50_400);
    expect(table.opened).toBe(opened + 50_400);
  });

  it('5 one millisecond late: the timeout is applied before the submission is looked at', () => {
    const table = awaitingSeat0();
    const effects = table.submit(0, 50_001);
    expect(replyTo(effects, 0)).toEqual({ ok: false, code: 'SEAT_NOT_CONTROLLED' });
    expect(table.seat(0).controller).toBe('autopilot');
    expect(table.slot(0)).toMatchObject({ actor: 'bot', timedOut: true, answer: null });
    expect(of(effects, 'runBot').map((e) => e.seat)).toEqual([0]);
    // The reply comes after what was due.
    expect(kinds(effects).indexOf('runBot')).toBeLessThan(kinds(effects).indexOf('reply'));

    // Later still, with no bot answer: the stand-in's time has run out too, the default action was
    // taken and the step resolved, so the submission is for a step that is over.
    const late = awaitingSeat0();
    late.tick(50_000);
    const lateEffects = late.submit(0, 52_001);
    expect(replyTo(lateEffects, 0)).toEqual({ ok: false, code: 'STALE_STEP' });
    expect(late.h.step).toBe(1);
    expect(late.steps[0]!.batch.find((m) => m.seat === 0)).toEqual({ seat: 0, action: { n: 1, tag: 'default' }, by: 'default' });
    expect(late.ledger(1, 0).incidents).toBe(1);
  });

  it('6 no-show: a player silent through the first decision is left, and the match goes on', () => {
    const table = awaitingSeat0({ acted: false });
    const effects = table.tick(50_000);
    const order = kinds(effects);
    expect(of(effects, 'persistLeave')).toEqual([{ t: 'persistLeave', record: { seat: 0, how: 'noShow', step: 0, at: table.now, acted: false } }]);
    expect(order.indexOf('persistLeave')).toBeLessThan(order.indexOf('send:seat'));
    expect(sent(effects, 'seat')).toEqual([{ to: 'all', msg: { t: 'seat', seat: { seat: 0, controller: 'bot', connected: true, left: 'noShow' } } }]);
    expect(table.seat(0)).toMatchObject({ controller: 'bot', left: { how: 'noShow', step: 0 } });
    expect(of(effects, 'runBot').map((e) => [e.seat, e.bot])).toEqual([[0, 'standin']]);
    expect(table.slot(0)).toMatchObject({ actor: 'bot', timedOut: true });
    expect(table.h.phase).toBe('running');
    expect(of(effects, 'abort')).toEqual([]);
    expect(of(effects, 'finish')).toEqual([]);

    table.bot(0, 50_000);
    expect(table.h.step).toBe(1);
    expect(table.ledger(1, 0)).toMatchObject({ controller: 'bot', missed: 0, hasActed: false });
    expect(table.slot(0).actor).toBe('bot');
    expect(table.h.phase).toBe('running');
  });

  it('7 autopilot does not wait: the stand-in is asked as soon as the next decision opens', () => {
    const table = awaitingSeat0();
    table.tick(50_000);
    const resolved = table.bot(0, 50_000);
    expect(table.h.step).toBe(1);
    const asked = of(resolved, 'runBot');
    expect(asked.map((e) => [e.seat, e.bot, e.step])).toEqual([[0, 'standin', 1], [2, 'steady', 1]]);
    expect(table.slot(0)).toMatchObject({ actor: 'bot', timedOut: false, dueAt: table.opened + 2000 });

    table.finishStep(100);
    expect(table.h.step).toBe(2);
    expect(table.ledger(2, 0)).toMatchObject({ missed: 2, missedTotal: 2, controller: 'autopilot' });
    expect(table.seat(0).left).toBeNull();
    expect(of(table.all, 'persistLeave')).toEqual([]);
  });

  it('8 reclaim: the player is back from the next decision that opens', () => {
    const table = awaitingSeat0();
    table.tick(50_000);
    const effects = table.reclaim(0, 50_500);
    expect(replyTo(effects, 0)).toEqual({ ok: true });
    expect(table.seat(0)).toMatchObject({ controller: 'human', missed: 0 });
    expect(sent(effects, 'seat')).toEqual([{ to: 'all', msg: { t: 'seat', seat: { seat: 0, controller: 'human', connected: true, left: null } } }]);

    // The open decision stays with the stand-in.
    expect(replyTo(table.submit(0, 50_600), 0)).toEqual({ ok: false, code: 'SEAT_NOT_CONTROLLED' });
    expect(table.slot(0).actor).toBe('bot');

    table.bot(0, 50_700);
    expect(table.h.step).toBe(1);
    expect(table.ledger(1, 0)).toMatchObject({ controller: 'human', missed: 0 });
    expect(table.slot(0)).toMatchObject({ actor: 'player', timedOut: false });
    expect(replyTo(table.submit(0, 100), 0)).toEqual({ ok: true });
  });

  it('8 reclaim: refused for a seat that is offline, left or a bot; fine for a seat already human', () => {
    const table = awaitingSeat0();
    expect(replyTo(table.reclaim(0, 2000), 0)).toEqual({ ok: true });   // already human
    table.tick(50_000);
    table.conn(0, false, 50_100);
    expect(replyTo(table.reclaim(0, 50_200), 0)).toEqual({ ok: false, code: 'SEAT_NOT_CONTROLLED' });
    expect(table.seat(0).controller).toBe('autopilot');
    expect(replyTo(table.reclaim(2, 50_300), 2)).toEqual({ ok: false, code: 'SEAT_NOT_CONTROLLED' });
    table.conn(0, true, 50_400);
    table.resign(0, 50_500);
    expect(replyTo(table.reclaim(0, 50_600), 0)).toEqual({ ok: false, code: 'SEAT_NOT_CONTROLLED' });
    expect(table.seat(0).controller).toBe('bot');
  });

  it('9 forfeit by missed decisions: two misses in a row while offline', () => {
    const table = awaitingSeat0();
    table.conn(0, false, 5000);
    table.tick(50_000);
    table.bot(0, 50_000);
    expect(table.h.step).toBe(1);
    expect(table.ledger(1, 0)).toMatchObject({ missed: 1, controller: 'autopilot' });
    expect(table.seat(0).left).toBeNull();

    const effects = table.finishStep(100);
    expect(table.h.step).toBe(2);
    expect(table.ledger(2, 0)).toMatchObject({ missed: 2, missedTotal: 2 });
    expect(of(effects, 'persistLeave')).toEqual([{ t: 'persistLeave', record: { seat: 0, how: 'forfeited', step: 2, at: table.now, acted: true } }]);
    const order = kinds(effects);
    expect(order.indexOf('persistStep')).toBeLessThan(order.indexOf('persistLeave'));
    expect(order.indexOf('persistLeave')).toBeLessThan(order.indexOf('send:step'));
    expect(order.indexOf('persistLeave')).toBeLessThan(order.indexOf('send:seat'));
    expect(table.seat(0)).toMatchObject({ controller: 'bot', left: { how: 'forfeited', step: 2 } });
    expect(table.h.phase).toBe('running');   // seat 1 is still in
    expect(table.slot(0).actor).toBe('bot');
  });

  it('10 forfeit by time: three minutes offline without a break', () => {
    const table = awaitingSeat0({ clock: { turnMs: 300_000 } });
    const opened = table.opened;
    const down = table.conn(0, false, 5000);
    expect(of(down, 'schedule')[0]!.at).toBeLessThanOrEqual(opened + 185_000);
    expect(of(down, 'schedule')[0]!.at).toBe(opened + 185_000);
    expect(table.seat(0)).toMatchObject({ connected: false, offlineSince: opened + 5000, controller: 'human' });

    expect(of(table.tick(184_999), 'persistLeave')).toEqual([]);
    const effects = table.tick(185_000);
    expect(of(effects, 'persistLeave')).toEqual([{ t: 'persistLeave', record: { seat: 0, how: 'forfeited', step: 0, at: opened + 185_000, acted: true } }]);
    expect(of(effects, 'runBot').map((e) => [e.seat, e.bot, e.step])).toEqual([[0, 'standin', 0]]);
    expect(table.slot(0)).toMatchObject({ actor: 'bot', timedOut: false, dueAt: opened + 187_000 });
    expect(table.seat(0)).toMatchObject({ controller: 'bot', left: { how: 'forfeited', step: 0, at: opened + 185_000 } });
    const order = kinds(effects);
    expect(order.indexOf('persistLeave')).toBeLessThan(order.indexOf('send:seat'));
    expect(order.indexOf('send:seat')).toBeLessThan(order.indexOf('runBot'));
  });

  it('11 back in time: a seat that returns before the limit is not forfeited', () => {
    const table = awaitingSeat0({ clock: { turnMs: 300_000 } });
    table.conn(0, false, 5000);
    const up = table.conn(0, true, 100_000);
    expect(sent(up, 'seat')).toEqual([{ to: 'all', msg: { t: 'seat', seat: { seat: 0, controller: 'human', connected: true, left: null } } }]);
    expect(table.seat(0)).toMatchObject({ connected: true, offlineSince: null });
    const effects = table.tick(185_000);
    expect(kinds(effects)).toEqual(['schedule']);
    expect(table.seat(0)).toMatchObject({ controller: 'human', left: null });
    expect(table.slot(0).actor).toBe('player');
  });

  it('12 a blip is not a forfeit: the missed limit is only checked when a miss is counted', () => {
    const table = awaitingSeat0();
    table.tick(50_000);
    table.bot(0, 50_000);
    table.finishStep(0);
    table.finishStep(0);
    expect(table.h.step).toBe(3);
    expect(table.seat(0)).toMatchObject({ controller: 'autopilot', missed: 3, connected: true });

    const down = table.conn(0, false, 1000);
    const up = table.conn(0, true, 3000);
    expect(of([...down, ...up], 'persistLeave')).toEqual([]);
    expect(table.seat(0)).toMatchObject({ controller: 'autopilot', missed: 3, left: null, connected: true });
    expect(table.h.step).toBe(3);
  });

  it('13 window closes: an empty batch, and nothing is counted against anyone', () => {
    const table = new Table({ options: { plan: { 0: { when: 'any', turnMs: 3000 } } } });
    const opened = table.opened;
    expect(table.h.open!.slots.map((s) => [s.seat, s.actor, s.turnEndsAt - opened, s.dueAt - opened])).toEqual([
      [0, 'player', 3000, 3000], [1, 'player', 3000, 3000], [2, 'bot', 3000, 3000],
    ]);
    expect(of(table.first, 'runBot').map((e) => e.seat)).toEqual([2]);
    expect(kinds(table.tick(2999))).toEqual(['schedule']);

    const effects = table.tick(3000);
    expect(of(effects, 'persistStep').map((e) => e.record.batch)).toEqual([[]]);
    expect(table.h.step).toBe(1);
    for (const ledger of table.steps[0]!.seats) {
      expect(ledger).toMatchObject({ missed: 0, missedTotal: 0, bankMs: 20_000, incidents: 0 });
    }
    expect(table.h.seats.map((s) => s.controller)).toEqual(['human', 'human', 'bot']);
    for (const { msg } of sent(effects, 'step')) {
      expect(msg.events).toEqual([{ kind: 'quiet' }]);
      expect(msg.timedOut).toEqual([]);
    }
  });

  it('14 window race: the first valid action resolves alone, the second is stale', () => {
    const table = new Table({ options: { plan: { 0: { when: 'any', turnMs: 3000 } } } });
    const first = table.submit(0, 1000, 3, { tag: 'first' });
    expect(replyTo(first, 0)).toEqual({ ok: true });
    expect(of(first, 'persistStep').map((e) => e.record.batch)).toEqual([[{ seat: 0, action: { n: 3, tag: 'first' }, by: 'player' }]]);
    expect(sent(first, 'locked')).toEqual([]);
    expect(table.h.step).toBe(1);

    const second = table.feed({ t: 'submit', now: T0 + 1001, seat: 1, step: 0, cmdId: 'late', action: { n: 2, tag: 'second' } });
    expect(replyTo(second, 1)).toEqual({ ok: false, code: 'STALE_STEP' });
    expect(table.h.step).toBe(1);
    expect(table.steps.length).toBe(1);
  });

  it('15 a bot in a window: its action is held for the reaction delay, and a player before that wins', () => {
    const start = (): Table => new Table({ options: { plan: { 0: { when: 'any', turnMs: 3000 } } } });

    const beaten = start();
    const opened = beaten.opened;
    const held = beaten.bot(2, 10, { n: 4, tag: 'bot-move' });
    expect(kinds(held)).toEqual(['schedule']);          // no `locked` in a window
    expect(of(held, 'schedule')[0]!.at).toBe(opened + 1200);
    expect(beaten.slot(2).answer).toMatchObject({ by: 'bot', at: opened + 1200 });
    const won = beaten.submit(0, 800, 2, { tag: 'player-move' });
    expect(replyTo(won, 0)).toEqual({ ok: true });
    expect(beaten.steps[0]!.batch).toEqual([{ seat: 0, action: { n: 2, tag: 'player-move' }, by: 'player' }]);

    const alone = start();
    alone.bot(2, 10, { n: 4, tag: 'bot-move' });
    expect(kinds(alone.tick(1199))).toEqual(['schedule']);
    expect(alone.h.step).toBe(0);
    const resolved = alone.tick(1200);
    expect(of(resolved, 'persistStep').map((e) => e.record)).toMatchObject([
      { step: 1, at: opened + 1200, batch: [{ seat: 2, action: { n: 4, tag: 'bot-move' }, by: 'bot' }] },
    ]);
  });

  it('16 late bot: the default action stands in and the incident is counted', () => {
    const table = new Table();
    const effects = table.tick(2000);
    expect(table.slot(2).answer).toEqual({ by: 'default', action: { n: 1, tag: 'default' }, cmdId: null, at: table.opened + 2000 });
    expect(table.seat(2).incidents).toBe(1);
    expect(of(effects, 'runBot')).toEqual([]);

    const ignored = table.bot(2, 2500, { n: 5, tag: 'too-late' });
    expect(kinds(ignored)).toEqual(['schedule']);
    expect(table.slot(2).answer!.action).toEqual({ n: 1, tag: 'default' });
    expect(table.seat(2).incidents).toBe(1);

    table.finishStep(3000);
    expect(table.steps[0]!.batch.find((m) => m.seat === 2)).toEqual({ seat: 2, action: { n: 1, tag: 'default' }, by: 'default' });
    expect(table.ledger(1, 2).incidents).toBe(1);
  });

  it('17 illegal bot action: replaced by the default action, incident counted', () => {
    const table = new Table();
    table.bot(2, 100, { n: 99, tag: 'illegal' });
    expect(table.slot(2).answer).toMatchObject({ by: 'default', action: { n: 1, tag: 'default' } });
    expect(table.seat(2).incidents).toBe(1);

    const malformed = new Table();
    malformed.bot(2, 100, 'not an action');
    expect(malformed.slot(2).answer).toMatchObject({ by: 'default', action: { n: 1, tag: 'default' } });
    expect(malformed.seat(2).incidents).toBe(1);

    // A default that is itself illegal, or that throws, or that is null, is a pass.
    for (const defaultMode of ['illegal', 'throws', 'pass'] as const) {
      const pass = new Table({ options: { defaultMode } });
      pass.bot(2, 100, { n: 99, tag: 'illegal' });
      expect(pass.slot(2).answer).toMatchObject({ by: 'default', action: null });
      expect(pass.seat(2).incidents).toBe(1);
      pass.finishStep(200);
      expect(pass.h.phase).toBe('running');
      expect(pass.steps[0]!.batch.map((m) => m.seat)).toEqual([0, 1]);
    }

    // A bot that returns null passes, and that is no incident.
    const passing = new Table();
    passing.bot(2, 100, null);
    expect(passing.slot(2).answer).toMatchObject({ by: 'bot', action: null });
    expect(passing.seat(2).incidents).toBe(0);
  });

  it('18 match cap: the match stops and is ranked on the current state', () => {
    const table = new Table({ clock: { matchCapMs: 600_000 } });
    table.playTo(3);
    const state = table.h.state;
    expect(of(table.feed({ t: 'tick', now: T0 + 599_999 }), 'finish')).toEqual([]);
    const effects = table.feed({ t: 'tick', now: T0 + 600_000 });
    const finish = of(effects, 'finish');
    expect(finish.length).toBe(1);
    expect(finish[0]!.result).toMatchObject({ end: 'cap', at: T0 + 600_000, step: 3, seed: table.config.seed });
    expect(finish[0]!.result.outcome).toEqual(finalPlacements(tally.outcome(state), table.config.seats, []));
    expect(finish[0]!.result.facts).toEqual(tally.facts!(state, finish[0]!.result.outcome));
    expect(of(effects, 'schedule')).toEqual([]);
    expect(effects[effects.length - 1]!.t).toBe('finish');
    expect(table.h.phase).toBe('finished');
    expect(table.h.end).toMatchObject({ how: 'cap', at: T0 + 600_000 });
    expect(table.h.open).toBeNull();
    expect(table.h.state).toBe(state);
  });

  it('19 everyone left: the match ends at once, later leavers above earlier ones, the bot above both', () => {
    const table = new Table();
    table.playTo(3);
    const first = table.resign(0);
    expect(of(first, 'finish')).toEqual([]);
    expect(of(first, 'runBot').map((e) => [e.seat, e.bot])).toEqual([[0, 'standin']]);
    table.playTo(5);
    const effects = table.resign(1);
    expect(kinds(effects)).toEqual(['persistLeave', 'reply', 'send:seat', 'finish']);
    expect(of(effects, 'persistLeave')[0]!.record).toMatchObject({ seat: 1, how: 'resigned', step: 5 });
    const result = of(effects, 'finish')[0]!.result;
    expect(result).toMatchObject({ end: 'all-left', step: 5 });
    expect(placesBySeat(result.outcome.placements)).toEqual([3, 2, 1]);
    expect(result.seats.map((s) => s.left?.step ?? null)).toEqual([3, 5, null]);
    expect(table.h.phase).toBe('finished');
    expect(table.h.end!.how).toBe('all-left');
  });

  it('20 left in the same step: the leavers share a place', () => {
    const table = new Table();
    table.playTo(4);
    table.resign(0, 100);
    const effects = table.resign(1, 5000);
    const result = of(effects, 'finish')[0]!.result;
    expect(result.end).toBe('all-left');
    expect(placesBySeat(result.outcome.placements)).toEqual([2, 2, 1]);
  });

  it('21 never started: every human a no-show ends the match without a result', () => {
    const table = new Table({ acted: false });
    table.bot(2, 100);
    const effects = table.tick(50_000);
    expect(of(effects, 'persistLeave').map((e) => [e.record.seat, e.record.how, e.record.step])).toEqual([[0, 'noShow', 0], [1, 'noShow', 0]]);
    expect(of(effects, 'abort')).toEqual([{ t: 'abort', reason: 'never-started', at: table.now }]);
    expect(of(effects, 'finish')).toEqual([]);
    expect(of(effects, 'schedule')).toEqual([]);
    expect(effects[effects.length - 1]!.t).toBe('abort');
    const order = kinds(effects);
    expect(order.lastIndexOf('persistLeave')).toBeLessThan(order.indexOf('abort'));
    expect(table.h.phase).toBe('aborted');
    expect(table.h.end).toMatchObject({ how: 'aborted', reason: 'never-started' });
  });

  it('22 repeated command: the same reply, and the answer is taken once', () => {
    const table = new Table();
    const first = table.submit(0, 1000, 2, { cmdId: 'same', tag: 'one' });
    const second = table.submit(0, 1500, 2, { cmdId: 'same', tag: 'one' });
    expect(of(first, 'reply')).toEqual([{ t: 'reply', seat: 0, cmdId: 'same', reply: { ok: true } }]);
    expect(of(second, 'reply')).toEqual(of(first, 'reply'));
    expect(kinds(second)).toEqual(['reply', 'schedule']);     // no second `locked`
    expect(table.slot(0).answer).toMatchObject({ at: table.opened + 1000, cmdId: 'same' });

    // A refusal is repeated the same way.
    const bad = table.submit(1, 2000, 99, { cmdId: 'bad' });
    const again = table.submit(1, 2100, 2, { cmdId: 'bad' });
    expect(replyTo(bad, 1)).toMatchObject({ ok: false, code: 'ILLEGAL' });
    expect(of(again, 'reply')).toEqual(of(bad, 'reply'));
    expect(table.slot(1).answer).toBeNull();

    // Right after the step resolved, a resend still gets its first reply, not STALE_STEP.
    table.finishStep(3000);
    expect(table.h.step).toBe(1);
    const resent = table.feed({ t: 'submit', now: table.now, seat: 0, step: 0, cmdId: 'same', action: { n: 2, tag: 'one' } });
    expect(of(resent, 'reply')).toEqual(of(first, 'reply'));
    expect(table.steps[0]!.batch.filter((m) => m.seat === 0).length).toBe(1);
  });

  it('23 stale step: a submission for an earlier step changes nothing', () => {
    const table = new Table();
    table.playTo(1);
    const before = table.h;
    const effects = table.submit(0, 100, 2, { step: 0 });
    expect(replyTo(effects, 0)).toEqual({ ok: false, code: 'STALE_STEP' });
    expect(table.h.open).toEqual(before.open);
    expect(table.h.seats).toEqual(before.seats);
    expect(table.h.step).toBe(1);
    expect(replyTo(table.submit(0, 200, 2, { step: 2 }), 0)).toEqual({ ok: false, code: 'STALE_STEP' });
  });

  it('24 revision: the last submission counts, for the batch and for the bank', () => {
    const table = new Table({ options: { plan: { 0: { revisable: true } } } });
    table.bot(2, 100);
    const first = table.submit(0, 5000, 2, { tag: 'first' });
    const second = table.submit(0, 35_000, 4, { tag: 'second' });
    expect(replyTo(first, 0)).toEqual({ ok: true });
    expect(replyTo(second, 0)).toEqual({ ok: true });
    expect(sent([...first, ...second], 'locked').length).toBe(1);
    table.finishStep(35_000);
    expect(table.steps[0]!.batch.filter((m) => m.seat === 0)).toEqual([{ seat: 0, action: { n: 4, tag: 'second' }, by: 'player' }]);
    expect(table.ledger(1, 0).bankMs).toBe(20_000 - 5000 + 5000);

    // Without `revisable` the first accepted submission is final.
    const fixed = new Table();
    fixed.submit(0, 5000, 2, { tag: 'first' });
    expect(replyTo(fixed.submit(0, 6000, 4, { tag: 'second' }), 0)).toEqual({ ok: false, code: 'ALREADY_SUBMITTED' });
    expect(fixed.slot(0).answer!.action).toEqual({ n: 2, tag: 'first' });
  });

  it('25 restart: the match goes on from the snapshot, the later steps and the leaves', () => {
    const table = new Table({ options: { rounds: 40 } });
    table.playTo(26);
    table.resign(0, 500);
    table.playTo(28);
    const snapshot = table.snapshots[table.snapshots.length - 1]!;
    expect(snapshot.step).toBe(25);
    expect(snapshot.host.open).toBeNull();
    const steps = table.steps.filter((s) => s.step > 25);
    expect(steps.map((s) => s.step)).toEqual([26, 27, 28]);
    expect(table.leaves.length).toBe(1);

    const R = table.now + 60_000;
    const resumed = resumeHost(tally, { snapshot, steps, leaves: table.leaves, now: R });
    expect(resumed.h.state).toEqual(table.h.state);
    expect(resumed.h.step).toBe(28);
    expect(resumed.h.phase).toBe('running');
    expect(resumed.h.runningSince).toBe(table.h.runningSince);
    const durable = (seats: typeof table.h.seats): unknown[] => seats.map((s) => ({ ...s, connected: null, offlineSince: null }));
    expect(durable(resumed.h.seats)).toEqual(durable(table.h.seats));
    expect(resumed.h.seats[0]).toMatchObject({ controller: 'bot', left: { how: 'resigned', step: 26 }, connected: false, offlineSince: R });
    expect(resumed.h.seats[1]).toMatchObject({ controller: 'human', left: null, connected: false, offlineSince: R });
    expect(resumed.h.replies).toEqual({});

    // The decision is open as new: the full turn time from R, bots on their budget.
    expect(resumed.h.open!.openedAt).toBe(R);
    expect(resumed.h.open!.slots.map((s) => [s.seat, s.actor, s.turnEndsAt - R, s.dueAt - R, s.answer])).toEqual([
      [0, 'bot', 2000, 2000, null],
      [1, 'player', 30_000, 30_000 + table.h.seats[1]!.bankMs, null],
      [2, 'bot', 2000, 2000, null],
    ]);
    expect(kinds(resumed.effects)).toEqual(['runBot', 'runBot', 'schedule']);
    expect(of(resumed.effects, 'runBot').map((e) => [e.seat, e.bot, e.step])).toEqual([[0, 'standin', 28], [2, 'steady', 28]]);
    expect(of(resumed.effects, 'schedule')[0]!.at).toBe(R + 2000);

    // Played on with the same actions, both reach the same end.
    const after = new Table({ options: { rounds: 40 } });
    after.h = resumed.h;
    after.playTo(40);
    table.playTo(40);
    expect(after.h.state).toEqual(table.h.state);
    expect(of(after.all, 'finish')[0]!.result.outcome).toEqual(of(table.all, 'finish')[0]!.result.outcome);
  });

  it('25 restart: a turn shorter than resumeMinMs is raised to it, also for a window', () => {
    const table = new Table({ options: { rounds: 6, plan: { 2: { when: 'any', turnMs: 3000 }, 3: { turnMs: 4000 } } }, settings: { snapshotEvery: 2 } });
    table.playTo(2);
    const R = table.now + 1000;
    const window = resumeHost(tally, { snapshot: table.snapshots[table.snapshots.length - 1]!, steps: [], leaves: [], now: R });
    expect(window.h.open!.decision.resolveWhen).toBe('any');
    expect(window.h.open!.slots.map((s) => [s.turnEndsAt - R, s.dueAt - R])).toEqual([[15_000, 15_000], [15_000, 15_000], [15_000, 15_000]]);

    table.submit(0, 100);
    expect(table.h.step).toBe(3);
    const short = resumeHost(tally, { snapshot: table.snapshots[table.snapshots.length - 1]!, steps: table.steps.filter((s) => s.step > 2), leaves: [], now: R });
    expect(short.h.open!.slots.map((s) => [s.actor, s.turnEndsAt - R])).toEqual([['player', 15_000], ['player', 15_000], ['bot', 2000]]);
  });

  it('26 restart after the end: the same finish again', () => {
    const table = new Table({ options: { rounds: 7 }, settings: { snapshotEvery: 3 } });
    table.playTo(2);
    table.resign(0, 100);
    table.playTo(7);
    const live = of(table.all, 'finish');
    expect(live.length).toBe(1);
    expect(live[0]!.result.end).toBe('complete');
    expect(table.h.phase).toBe('finished');

    const R = table.now + 5000;
    for (const snapshot of table.snapshots) {
      const resumed = resumeHost(tally, { snapshot, steps: table.steps.filter((s) => s.step > snapshot.step), leaves: table.leaves, now: R });
      expect(kinds(resumed.effects)).toEqual(['finish']);
      const again = of(resumed.effects, 'finish')[0]!.result;
      expect(again.outcome).toEqual(live[0]!.result.outcome);
      expect(again.facts).toEqual(live[0]!.result.facts);
      expect(again.seats).toEqual(live[0]!.result.seats);
      expect({ ...again, at: 0 }).toEqual({ ...live[0]!.result, at: 0 });
      expect(again.at).toBe(R);
      expect(resumed.h.phase).toBe('finished');
      expect(resumed.h.state).toEqual(table.h.state);
    }
  });

  it('26 restart after the end: a match whose humans had all left finishes as all-left again', () => {
    const table = new Table();
    table.playTo(3);
    table.resign(0);
    table.playTo(5);
    table.resign(1);
    const live = of(table.all, 'finish')[0]!.result;
    const resumed = resumeHost(tally, { snapshot: table.snapshots[0]!, steps: table.steps, leaves: table.leaves, now: table.now + 1 });
    expect(kinds(resumed.effects)).toEqual(['finish']);
    const again = of(resumed.effects, 'finish')[0]!.result;
    expect(again.end).toBe('all-left');
    expect(again.outcome).toEqual(live.outcome);
    expect(again.facts).toEqual(live.facts);
    expect(again.seats).toEqual(live.seats);
  });

  it('26 restart after the end: a cap ending gives the same result, whatever the last decision had changed', () => {
    const table = new Table({ clock: { matchCapMs: 66_000 }, settings: { snapshotEvery: 2 } });
    table.playTo(3);                  // three answers in time: the banks stand at 35 s
    // The last decision: an accepted submission, a bot incident, a timeout, a reclaim. None is written.
    table.submit(0, 1000);
    table.tick(2000);
    table.tick(65_000);
    table.reclaim(1, 65_500);
    expect(table.seat(1)).toMatchObject({ bankMs: 0, controller: 'human' });
    expect(table.seat(2).incidents).toBe(1);
    expect(table.h.written[1]).toMatchObject({ bankMs: 35_000 });
    const effects = table.tick(66_000);
    const live = of(effects, 'finish')[0]!.result;
    expect(live.end).toBe('cap');
    expect(live.seats).toEqual(table.steps[2]!.seats.map((ledger) => ({ ...ledger, left: null })));

    for (const snapshot of table.snapshots) {
      const resumed = resumeHost(tally, { snapshot, steps: table.steps.filter((s) => s.step > snapshot.step), leaves: table.leaves, now: table.now + 9 });
      expect(kinds(resumed.effects)).toEqual(['finish']);
      expect({ ...of(resumed.effects, 'finish')[0]!.result, at: 0 }).toEqual({ ...live, at: 0 });
    }
  });

  it('26 restart after the end: all-left with a timeout, a reclaim, a bot incident and a submission in the last decision', () => {
    const table = new Table({ settings: { snapshotEvery: 2 } });
    table.playTo(3);
    table.submit(0, 1000);            // accepted, never resolved
    table.tick(2000);                 // the bot is late: an incident
    table.tick(65_000);               // seat 1 runs out of turn time and its 35 s bank: bank 0, autopilot
    expect(table.seat(1)).toMatchObject({ bankMs: 0, controller: 'autopilot' });
    table.reclaim(1, 65_500);
    expect(table.seat(1)).toMatchObject({ bankMs: 0, controller: 'human' });
    expect(table.seat(2).incidents).toBe(1);
    table.resign(1, 65_600);
    const effects = table.resign(0, 65_700);
    const live = of(effects, 'finish')[0]!.result;
    expect(live.end).toBe('all-left');
    // The seats are the ledgers written with step 3 plus the leaves, not what the last decision did to them.
    expect(live.seats).toEqual(table.steps[2]!.seats.map((ledger) => {
      const left = table.leaves.find((l) => l.seat === ledger.seat);
      return left === undefined ? { ...ledger, left: null } : { ...ledger, controller: 'bot', left: { how: left.how, step: 3, at: left.at, acted: true } };
    }));
    expect(live.seats[1]!.bankMs).toBe(table.steps[2]!.seats[1]!.bankMs);
    expect(live.seats[2]!.incidents).toBe(0);

    for (const snapshot of table.snapshots) {
      const resumed = resumeHost(tally, { snapshot, steps: table.steps.filter((s) => s.step > snapshot.step), leaves: table.leaves, now: table.now + 9 });
      expect(kinds(resumed.effects)).toEqual(['finish']);
      expect({ ...of(resumed.effects, 'finish')[0]!.result, at: 0 }).toEqual({ ...live, at: 0 });
    }
  });

  it('26 restart after the end: a player who submitted and left before the step resolved has acted', () => {
    // Nobody has acted before, and no step ever resolves: only the leave record knows of the submission.
    const table = new Table({ acted: false });
    expect(replyTo(table.submit(0, 1000), 0)).toEqual({ ok: true });
    const first = table.resign(0, 1500);
    expect(of(first, 'persistLeave')[0]!.record).toEqual({ seat: 0, how: 'resigned', step: 0, at: table.now, acted: true });
    const effects = table.resign(1, 1600);
    expect(of(effects, 'persistLeave')[0]!.record).toMatchObject({ seat: 1, acted: false });
    const live = of(effects, 'finish')[0]!.result;
    expect(live.end).toBe('all-left');
    expect(live.seats.map((s) => [s.controller, s.hasActed, s.left?.acted ?? null])).toEqual([['bot', true, true], ['bot', false, false], ['bot', false, null]]);

    const resumed = resumeHost(tally, { snapshot: table.snapshots[0]!, steps: [], leaves: table.leaves, now: table.now + 9 });
    expect(kinds(resumed.effects)).toEqual(['finish']);   // all-left again, not a never-started abort
    expect({ ...of(resumed.effects, 'finish')[0]!.result, at: 0 }).toEqual({ ...live, at: 0 });
    expect(resumed.h.seats[0]!.hasActed).toBe(true);

    // Without the submission the same leaves are a match nobody played, live and after a restart.
    const idle = new Table({ acted: false });
    idle.resign(0, 1500);
    const ended = idle.resign(1, 1600);
    expect(of(ended, 'abort')).toEqual([{ t: 'abort', reason: 'never-started', at: idle.now }]);
    const again = resumeHost(tally, { snapshot: idle.snapshots[0]!, steps: [], leaves: idle.leaves, now: idle.now + 9 });
    expect(again.effects).toEqual([{ t: 'abort', reason: 'never-started', at: idle.now + 9 }]);
  });

  it('26 restart after the end: a forfeit found after the last step is in the result both times', () => {
    const table = awaitingSeat0({ options: { rounds: 2 } });
    table.conn(0, false, 5000);
    table.tick(50_000);
    table.bot(0, 50_000);
    const effects = table.finishStep(100);
    expect(kinds(effects).slice(-7)).toEqual(['persistStep', 'persistLeave', 'send:step', 'send:step', 'send:step', 'send:seat', 'finish']);
    const live = of(effects, 'finish')[0]!.result;
    expect(live.end).toBe('complete');
    expect(table.steps[1]!.seats[0]).toMatchObject({ controller: 'autopilot', missed: 2 });
    expect(live.seats[0]).toMatchObject({ controller: 'bot', missed: 2, left: { how: 'forfeited', step: 2, acted: true } });
    expect(live.outcome.placements.find((p) => p.seat === 0)!.place).toBe(3);

    const resumed = resumeHost(tally, { snapshot: table.snapshots[0]!, steps: table.steps, leaves: table.leaves, now: table.now + 9 });
    expect(kinds(resumed.effects)).toEqual(['finish']);
    expect({ ...of(resumed.effects, 'finish')[0]!.result, at: 0 }).toEqual({ ...live, at: 0 });
  });

  it('27 clock steps back: an input from the past is handled at the latest time seen', () => {
    const table = new Table();
    const opened = table.opened;
    table.tick(10_000);
    const effects = table.feed({ t: 'submit', now: opened + 2000, seat: 0, step: 0, cmdId: 'back', action: { n: 2, tag: 'back' } });
    expect(replyTo(effects, 0)).toEqual({ ok: true });
    expect(table.h.now).toBe(opened + 10_000);
    expect(table.slot(0).answer!.at).toBe(opened + 10_000);

    // Time does not run backwards for timeouts either: what was due stays settled.
    const late = awaitingSeat0();
    late.tick(50_000);
    expect(replyTo(late.feed({ t: 'submit', now: late.opened + 100, seat: 0, step: 0, cmdId: 'x', action: { n: 2, tag: 'x' } }), 0))
      .toEqual({ ok: false, code: 'SEAT_NOT_CONTROLLED' });
  });

  it('28 game fault: a failing resolve aborts the match and writes nothing for the step', () => {
    const table = new Table({ options: { faults: { resolveAt: 1 } } });
    table.playTo(1);
    const state = table.h.state;
    const effects = table.finishStep(100);
    expect(of(effects, 'abort')).toEqual([{ t: 'abort', reason: 'game-fault', at: table.now, fault: { fn: 'resolve', message: 'fixture: resolve fails' } }]);
    expect(of(effects, 'persistStep')).toEqual([]);
    expect(of(effects, 'finish')).toEqual([]);
    expect(of(effects, 'schedule').length).toBe(2);   // from the two inputs before the last one
    expect(effects[effects.length - 1]!.t).toBe('abort');
    expect(sent(effects, 'step')).toEqual([]);
    expect(table.h.phase).toBe('aborted');
    expect(table.h.end).toMatchObject({ how: 'aborted', reason: 'game-fault' });
    expect(table.h.step).toBe(1);
    expect(table.h.state).toBe(state);
    expect(table.steps.length).toBe(1);

    const after = table.feed({ t: 'submit', now: table.now + 10, seat: 0, step: 1, cmdId: 'after', action: { n: 2, tag: 'after' } });
    expect(after).toEqual([{ t: 'reply', seat: 0, cmdId: 'after', reply: { ok: false, code: 'NOT_RUNNING' } }]);
  });

  it('29 too many steps: a decision still open after maxSteps steps aborts the match, and the step is not written', () => {
    const table = new Table({ def: { ...tally, maxSteps: () => 3 } });   // the fixture's 40 rounds go on after the third
    table.playTo(2);
    const state = table.h.state;
    const effects = table.finishStep(100);
    const aborts = of(effects, 'abort');
    expect(aborts).toEqual([{ t: 'abort', reason: 'game-fault', at: table.now, fault: { fn: 'maxSteps', message: expect.any(String) as string } }]);
    expect(aborts[0]!.fault!.message).toContain('3');   // the number of steps
    expect(of(effects, 'persistStep')).toEqual([]);
    expect(of(effects, 'snapshot')).toEqual([]);
    expect(of(effects, 'finish')).toEqual([]);
    expect(sent(effects, 'step')).toEqual([]);
    expect(effects[effects.length - 1]!.t).toBe('abort');
    expect(table.h.phase).toBe('aborted');
    expect(table.h.end).toEqual({ how: 'aborted', reason: 'game-fault', at: table.now });
    expect(table.h.step).toBe(2);
    expect(table.h.state).toBe(state);
    expect(table.steps.map((s) => s.step)).toEqual([1, 2]);
  });
});

describe('the host beyond the 28 cases', () => {
  it('starts in a countdown: the first view and startsAt, then the first decision', () => {
    const config = fixtureConfig({ settings: { countdownMs: 5000 } });
    const started = startHost(tally, { config, connected: [0, 1], now: T0 });
    expect(kinds(started.effects)).toEqual(['snapshot', 'send:step', 'send:step', 'send:step', 'schedule']);
    expect(started.h).toMatchObject({ v: 1, phase: 'countdown', step: 0, startedAt: T0, runningSince: null, open: null, end: null });
    const snapshot = of(started.effects, 'snapshot')[0]!.snapshot;
    expect(snapshot.step).toBe(0);
    expect(snapshot.host).toMatchObject({ phase: 'countdown', open: null, config });
    expect(sent(started.effects, 'step').map((s) => s.to)).toEqual([0, 1, 'spectator']);
    for (const { to, msg } of sent(started.effects, 'step')) {
      expect(msg).toEqual({ t: 'step', step: 0, events: [], view: tally.view(started.h.state, to as 0 | 1 | 'spectator'), decision: null, timedOut: [], startsAt: T0 + 5000 });
    }
    expect(of(started.effects, 'schedule')).toEqual([{ t: 'schedule', at: T0 + 5000 }]);

    // Submissions wait for the first decision; a bot answer for it is ignored.
    const early = reduceHost(started.h, { t: 'submit', now: T0 + 100, seat: 0, step: 0, cmdId: 'early', action: { n: 2, tag: 'e' } }, tally);
    expect(early.effects).toEqual([
      { t: 'reply', seat: 0, cmdId: 'early', reply: { ok: false, code: 'NOT_RUNNING' } },
      { t: 'schedule', at: T0 + 5000 },
    ]);
    expect(kinds(reduceHost(early.h, { t: 'botAction', now: T0 + 200, seat: 2, step: 0, action: { n: 1, tag: 'b' } }, tally).effects)).toEqual(['schedule']);

    // A late tick opens the first decision at the time it arrives.
    const opened = reduceHost(early.h, { t: 'tick', now: T0 + 5300 }, tally);
    expect(kinds(opened.effects)).toEqual(['send:step', 'send:step', 'send:step', 'runBot', 'schedule']);
    // The match runs from the planned end of the countdown, whenever the tick came.
    expect(opened.h).toMatchObject({ phase: 'running', runningSince: T0 + 5000, step: 0 });
    const decision = sent(opened.effects, 'step')[0]!.msg.decision;
    expect(decision).toEqual({
      seats: [0, 1, 2], resolveWhen: 'all', revisable: false, step: 0, openedAt: T0 + 5300,
      clocks: [
        { seat: 0, turnEndsAt: T0 + 35_300, dueAt: T0 + 55_300 },
        { seat: 1, turnEndsAt: T0 + 35_300, dueAt: T0 + 55_300 },
        { seat: 2, turnEndsAt: T0 + 7300, dueAt: T0 + 7300 },
      ],
    });
    for (const { msg } of sent(opened.effects, 'step')) expect('startsAt' in msg).toBe(false);
    expect(of(opened.effects, 'runBot')).toMatchObject([{ seat: 2, step: 0, bot: 'steady', budgetMs: 2000, rngSeed: deriveSeed(config.seed, 4, 0, 2) }]);
  });

  it('with no countdown, the start and the first decision are one result', () => {
    const table = new Table();
    expect(kinds(table.first)).toEqual(['snapshot', 'send:step', 'send:step', 'send:step', 'runBot', 'schedule']);
    for (const { msg } of sent(table.first, 'step')) {
      expect(msg.decision).not.toBeNull();
      expect(msg.step).toBe(0);
    }
    expect(table.h).toMatchObject({ phase: 'running', runningSince: T0 });
    expect(of(table.first, 'snapshot')[0]!.snapshot.host.open).toBeNull();
    expect(of(table.first, 'schedule')).toEqual([{ t: 'schedule', at: T0 + 2000 }]);
  });

  it('cancel ends a countdown or a running match with the given reason, and nothing after', () => {
    const table = new Table({ settings: { countdownMs: 5000 } });
    const effects = table.feed({ t: 'cancel', now: T0 + 1000, reason: 'owner-cancelled' });
    expect(effects).toEqual([{ t: 'abort', reason: 'owner-cancelled', at: T0 + 1000 }]);
    expect(table.h).toMatchObject({ phase: 'aborted', end: { how: 'aborted', reason: 'owner-cancelled', at: T0 + 1000 } });
    const before = table.h;
    expect(table.feed({ t: 'cancel', now: T0 + 2000, reason: 'again' })).toEqual([]);
    expect(table.feed({ t: 'tick', now: T0 + 9000 })).toEqual([]);
    expect(table.feed({ t: 'conn', now: T0 + 9000, seat: 0, up: false })).toEqual([]);
    expect(table.feed({ t: 'resign', now: T0 + 9000, seat: 0, cmdId: 'r' })).toEqual([{ t: 'reply', seat: 0, cmdId: 'r', reply: { ok: false, code: 'NOT_RUNNING' } }]);
    expect(table.h).toEqual(before);

    const running = new Table();
    running.playTo(2);
    expect(kinds(running.feed({ t: 'cancel', now: running.now + 5, reason: 'operator' }))).toEqual(['abort']);
    expect(running.h.phase).toBe('aborted');
  });

  it('resigning during the countdown is allowed; the last human to go ends a match nobody played', () => {
    const table = new Table({ settings: { countdownMs: 5000 }, acted: false });
    const first = table.resign(0, 100);
    expect(kinds(first)).toEqual(['persistLeave', 'reply', 'send:seat', 'schedule']);
    expect(table.h.phase).toBe('countdown');
    const second = table.resign(1, 200);
    expect(kinds(second)).toEqual(['persistLeave', 'reply', 'send:seat', 'abort']);
    expect(of(second, 'abort')[0]!.reason).toBe('never-started');
  });

  it('resign is refused for a bot seat and for a seat that already left', () => {
    const table = new Table();
    expect(replyTo(table.resign(2, 100), 2)).toEqual({ ok: false, code: 'SEAT_NOT_CONTROLLED' });
    expect(replyTo(table.resign(0, 200), 0)).toEqual({ ok: true });
    const again = table.resign(0, 300);
    expect(replyTo(again, 0)).toEqual({ ok: false, code: 'SEAT_NOT_CONTROLLED' });
    expect(of(again, 'persistLeave')).toEqual([]);
    expect(table.leaves.length).toBe(1);
  });

  it('a seat that resigned after answering keeps its answer; one that had not is played by the stand-in', () => {
    const answered = new Table();
    answered.submit(0, 1000, 3, { tag: 'mine' });
    const effects = answered.resign(0, 2000);
    expect(of(effects, 'runBot')).toEqual([]);
    expect(answered.slot(0)).toMatchObject({ actor: 'player', answer: { by: 'player', action: { n: 3, tag: 'mine' } } });

    const silent = new Table();
    const left = silent.resign(0, 500);
    expect(kinds(left)).toEqual(['persistLeave', 'reply', 'send:seat', 'runBot', 'schedule']);
    expect(silent.slot(0)).toMatchObject({ actor: 'bot', timedOut: false, dueAt: silent.opened + 2500 });
    expect(replyTo(silent.submit(0, 600), 0)).toEqual({ ok: false, code: 'SEAT_NOT_CONTROLLED' });
  });

  it('checks a submission in the published order', () => {
    const table = new Table({ options: { plan: { 0: { seats: [0, 2] } } } });
    const submit = (seat: number, step: number, action: unknown): unknown => replyTo(table.submit(seat, 100, 0, { step, action }), seat);
    expect(submit(1, 5, 'junk')).toEqual({ ok: false, code: 'STALE_STEP' });           // 2 before 3
    expect(submit(1, 0, 'junk')).toEqual({ ok: false, code: 'NOT_YOUR_TURN' });        // 3 before 6
    expect(submit(2, 0, 'junk')).toEqual({ ok: false, code: 'SEAT_NOT_CONTROLLED' });  // 4 before 6
    expect(submit(0, 0, 'junk')).toEqual({ ok: false, code: 'INVALID_ACTION' });
    expect(submit(0, 0, { n: 1.5, tag: 't' })).toEqual({ ok: false, code: 'INVALID_ACTION' });
    expect(submit(0, 0, { n: 9, tag: 't' })).toEqual({ ok: false, code: 'ILLEGAL', reason: 'TOO_HIGH', detail: { n: 9, limit: 5 } });
    expect(submit(0, 0, { n: 0, tag: 't' })).toEqual({ ok: false, code: 'ILLEGAL', reason: 'TOO_LOW', detail: { n: 0 } });
    expect(submit(0, 0, { n: 666, tag: 't' })).toEqual({ ok: false, code: 'INVALID_ACTION' });   // validate throws
    expect(table.slot(0).answer).toBeNull();
    expect(submit(0, 0, { n: 3, tag: 't', extra: 'dropped' })).toEqual({ ok: true });
    expect(table.slot(0).answer!.action).toEqual({ n: 3, tag: 't' });                   // the schema's output
    expect(submit(0, 0, 'junk')).toEqual({ ok: false, code: 'ALREADY_SUBMITTED' });     // 5 before 6
  });

  it('a first accepted submission sets hasActed, and firstTurnMs applies until then', () => {
    const table = new Table({ acted: false, clock: { firstTurnMs: 90_000 } });
    const opened = table.opened;
    expect(table.slot(0)).toMatchObject({ turnEndsAt: opened + 90_000, dueAt: opened + 110_000 });
    expect(table.slot(2)).toMatchObject({ turnEndsAt: opened + 2000, dueAt: opened + 2000 });
    table.submit(0, 1000);
    expect(table.seat(0).hasActed).toBe(true);
    table.bot(2, 1000);
    table.tick(110_000);                       // seat 1 never moved: a no-show
    expect(table.seat(1).left).toMatchObject({ how: 'noShow' });
    table.bot(1, 110_000);
    expect(table.h.step).toBe(1);
    expect(table.ledger(1, 0).hasActed).toBe(true);
    expect(table.slot(0).turnEndsAt - table.opened).toBe(30_000);
  });

  it('a decision with its own turn time uses it for every player slot', () => {
    const table = new Table({ acted: false, clock: { firstTurnMs: 90_000 }, options: { plan: { 0: { turnMs: 7000 } } } });
    expect(table.slot(0)).toMatchObject({ turnEndsAt: table.opened + 7000, dueAt: table.opened + 27_000 });
  });

  it('a player silent in a window is not counted; the window of a left seat is played by the stand-in', () => {
    const table = new Table({ options: { plan: { 0: { when: 'any', turnMs: 3000 } } } });
    const effects = table.resign(0, 500);
    expect(of(effects, 'runBot').map((e) => [e.seat, e.bot])).toEqual([[0, 'standin']]);
    expect(table.slot(0)).toMatchObject({ actor: 'bot', dueAt: table.opened + 3000 });   // the closing time stays
    // An illegal bot action in a window is an incident and no move.
    table.bot(2, 600, { n: 99, tag: 'bad' });
    expect(table.seat(2).incidents).toBe(1);
    table.tick(3000);
    expect(table.steps[0]!.batch).toEqual([]);
  });

  it('windows never count: no miss for a seat on autopilot, no increment for the seat that acts', () => {
    const table = awaitingSeat0({ options: { plan: { 1: { when: 'any', turnMs: 3000 }, 2: { when: 'any', turnMs: 3000 } } } });
    table.tick(50_000);
    table.bot(0, 50_000);
    expect(table.h.step).toBe(1);
    expect(table.seat(0)).toMatchObject({ controller: 'autopilot', missed: 1, missedTotal: 1 });
    expect(table.slot(0).actor).toBe('bot');           // the stand-in is asked in a window too
    table.tick(3000);
    expect(table.ledger(2, 0)).toMatchObject({ controller: 'autopilot', missed: 1, missedTotal: 1 });
    const bank = table.seat(1).bankMs;
    table.submit(1, 2999);
    expect(table.h.step).toBe(3);
    expect(table.ledger(3, 1).bankMs).toBe(bank);
    expect(table.ledger(3, 0)).toMatchObject({ missed: 1, missedTotal: 1 });
  });

  it('a window in which every seat has passed still closes on time', () => {
    const table = new Table({ options: { plan: { 0: { when: 'any', turnMs: 3000, seats: [2] } } } });
    const passed = table.bot(2, 100, null);
    expect(passed).toEqual([{ t: 'schedule', at: table.opened + 3000 }]);
    expect(table.h.step).toBe(0);
    expect(of(table.tick(3000), 'persistStep').map((e) => e.record.batch)).toEqual([[]]);
  });

  it('a bot answer after the reaction delay counts at once; of several held answers the lowest seat goes first', () => {
    const late = new Table({ options: { plan: { 0: { when: 'any', turnMs: 3000 } } } });
    const resolved = late.bot(2, 1500, { n: 2, tag: 'late-bot' });
    expect(late.h.step).toBe(1);
    expect(of(resolved, 'persistStep')[0]!.record.batch).toEqual([{ seat: 2, action: { n: 2, tag: 'late-bot' }, by: 'bot' }]);

    const seats = [
      { seat: 0, team: null, occupant: { kind: 'human' as const } },
      { seat: 1, team: null, occupant: { kind: 'bot' as const, bot: 'steady' } },
      { seat: 2, team: null, occupant: { kind: 'bot' as const, bot: 'steady' } },
    ];
    const both = new Table({ seats, options: { plan: { 0: { when: 'any', turnMs: 1000 } } } });
    both.bot(2, 10, { n: 2, tag: 'two' });
    both.bot(1, 20, { n: 2, tag: 'one' });
    expect(both.slot(1).answer!.at).toBe(both.opened + 500);   // half the window, as it is shorter than botReactMs
    both.tick(500);
    expect(both.steps[0]!.batch).toEqual([{ seat: 1, action: { n: 2, tag: 'one' }, by: 'bot' }]);
  });

  it('snapshots come at step 0 and every snapshotEvery steps, with no open decision and no replies', () => {
    const table = new Table({ options: { rounds: 9 }, settings: { snapshotEvery: 4 } });
    table.playTo(9);
    expect(table.snapshots.map((s) => s.step)).toEqual([0, 4, 8]);
    for (const snapshot of table.snapshots) {
      expect(snapshot.host.open).toBeNull();
      expect(snapshot.host.replies).toEqual({});
      expect(snapshot.host.step).toBe(snapshot.step);
      expect(snapshot.host.end).toBeNull();
    }
    expect(table.steps.map((s) => s.step)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('the last step sends the final view with no decision, then finishes', () => {
    const table = new Table({ options: { rounds: 2 } });
    table.playTo(1);
    const effects = table.finishStep(100);
    expect(kinds(effects).slice(-5)).toEqual(['persistStep', 'send:step', 'send:step', 'send:step', 'finish']);
    for (const { msg } of sent(effects, 'step')) expect(msg).toMatchObject({ step: 2, decision: null });
    const result = of(effects, 'finish')[0]!.result;
    expect(result).toMatchObject({ end: 'complete', step: 2, seed: table.config.seed });
    expect(result.outcome.reason).toBe('tallied');
    expect(result.facts!.length).toBe(3);
    expect(result.seats.map((s) => s.seat)).toEqual([0, 1, 2]);
    expect(table.h.end).toMatchObject({ how: 'complete' });
  });

  it('events reach only their audience', () => {
    const table = new Table();
    const effects = table.finishStep(100);
    const bySeat = new Map(sent(effects, 'step').map((s) => [s.to, s.msg.events]));
    const drewFor = (to: 0 | 1 | 'spectator'): number[] => bySeat.get(to)!.flatMap((e) => (e.kind === 'drew' ? [e.seat] : []));
    expect(drewFor(0)).toEqual([0]);
    expect(drewFor(1)).toEqual([1]);
    expect(drewFor('spectator')).toEqual([]);
    for (const to of [0, 1, 'spectator'] as const) expect(bySeat.get(to)!.filter((e) => e.kind === 'played').length).toBe(3);
  });

  it('teams: a team whose humans have all left goes below the teams still in', () => {
    const seats = [
      { seat: 0, team: 0, occupant: { kind: 'human' as const } },
      { seat: 1, team: 1, occupant: { kind: 'human' as const } },
      { seat: 2, team: 0, occupant: { kind: 'bot' as const, bot: 'steady' } },
      { seat: 3, team: 1, occupant: { kind: 'bot' as const, bot: 'steady' } },
    ];
    const table = new Table({ seats, options: { rounds: 3 } });
    table.playTo(1);
    table.resign(0, 100);
    table.playTo(3);
    const result = of(table.all, 'finish')[0]!.result;
    expect(result.end).toBe('complete');
    expect(placesBySeat(result.outcome.placements)).toEqual([3, 1, 3, 1]);
  });

  it('a match of bots only is never ended by the leaving rule', () => {
    const seats = [0, 1].map((seat) => ({ seat, team: null, occupant: { kind: 'bot' as const, bot: 'steady' } }));
    const table = new Table({ seats, options: { rounds: 3 } });
    expect(sent(table.first, 'step').map((s) => s.to)).toEqual(['spectator']);
    table.playTo(3);
    expect(of(table.all, 'finish')[0]!.result.end).toBe('complete');
  });

  it('other rules faults abort too: decision, view, an invalid decision, a bad outcome', () => {
    for (const faults of [{ decisionAt: 2 }, { viewAt: 2 }, { brokenDecisionAt: 2 }]) {
      const table = new Table({ options: { faults } });
      table.playTo(1);
      const effects = table.finishStep(0);
      expect(of(effects, 'abort').map((e) => e.reason)).toEqual(['game-fault']);
      expect(of(effects, 'persistStep')).toEqual([]);
      expect(table.h.step).toBe(1);
    }
    for (const outcome of ['invalid', 'throws'] as const) {
      const table = new Table({ options: { rounds: 2, faults: { outcome } } });
      table.playTo(1);
      const effects = table.finishStep(0);
      expect(of(effects, 'abort').map((e) => e.reason)).toEqual(['game-fault']);
      expect(of(effects, 'finish')).toEqual([]);
      expect(table.h.phase).toBe('aborted');
    }
  });

  it('hostSync gives a viewer its own picture', () => {
    const table = new Table({ options: { plan: { 0: { revisable: true } } } });
    table.submit(0, 1000, 4, { tag: 'mine' });
    const mine = hostSync(table.h, tally, 0);
    expect(mine).toEqual({
      phase: 'running', step: 0, view: tally.view(table.h.state, 0),
      decision: {
        seats: [0, 1, 2], resolveWhen: 'all', revisable: true, step: 0, openedAt: T0,
        clocks: table.h.open!.slots.map((s) => ({ seat: s.seat, turnEndsAt: s.turnEndsAt, dueAt: s.dueAt })),
      },
      startsAt: null,
      seats: [
        { seat: 0, controller: 'human', connected: true, left: null },
        { seat: 1, controller: 'human', connected: true, left: null },
        { seat: 2, controller: 'bot', connected: false, left: null },
      ],
      locked: [0], mine: { n: 4, tag: 'mine' }, end: null,
    });
    expect(hostSync(table.h, tally, 1)).toMatchObject({ locked: [0], mine: null, view: tally.view(table.h.state, 1) });
    expect(hostSync(table.h, tally, 'spectator')).toMatchObject({ locked: [0], mine: null, view: tally.view(table.h.state, 'spectator') });

    const waiting = new Table({ settings: { countdownMs: 5000 } });
    expect(hostSync(waiting.h, tally, 1)).toMatchObject({ phase: 'countdown', decision: null, startsAt: T0 + 5000, locked: [], mine: null });
  });

  it('hostSync after the end: the ending, and the omniscient view only then', () => {
    const table = new Table({ options: { rounds: 1 } });
    expect(() => hostSync(table.h, tally, 'omniscient')).toThrow(HostError);
    table.playTo(1);
    const all = hostSync(table.h, tally, 'omniscient');
    expect(all).toMatchObject({ phase: 'finished', step: 1, decision: null, end: { how: 'complete', reason: 'tallied' }, mine: null, locked: [] });
    expect(all.view.all).toEqual({ cards: table.h.state.cards, vault: table.h.state.vault });
    expect(hostSync(table.h, tally, 0).view.all).toBeNull();
  });

  it('throws HostError when a shell misuses it, and never because of what a player sent', () => {
    const table = new Table();
    expect(() => table.feed({ t: 'submit', now: T0, seat: 7, step: 0, cmdId: 'x', action: {} })).toThrow(HostError);
    expect(() => table.feed({ t: 'conn', now: T0, seat: -1, up: true })).toThrow(HostError);
    expect(() => table.feed({ t: 'tick', now: Number.NaN })).toThrow(HostError);
    expect(() => hostSync(table.h, tally, 9)).toThrow(HostError);
    expect(() => startHost(tally, { config: fixtureConfig(), connected: [5], now: T0 })).toThrow(HostError);
    expect(() => startHost(tally, { config: fixtureConfig({ seed: 'short' }), connected: [], now: T0 })).toThrow(HostError);
    expect(() => startHost(tally, { config: { ...fixtureConfig(), gameId: 'another' }, connected: [], now: T0 })).toThrow(HostError);
    expect(() => startHost(tally, { config: fixtureConfig({ clock: { turnMs: 0 } }), connected: [], now: T0 })).toThrow(HostError);

    for (const action of [undefined, null, 0, '', [], {}, { n: '1' }, { n: 1e400 }, { n: 2, tag: 7 }, { __proto__: null, n: 2 }]) {
      expect(() => table.feed({ t: 'submit', now: table.now + 1, seat: 0, step: 0, cmdId: table.cmd(), action })).not.toThrow();
    }
    for (const cmdId of ['', '__proto__', 'constructor', 'toString']) {
      const effects = table.feed({ t: 'reclaim', now: table.now + 1, seat: 0, cmdId });
      expect(of(effects, 'reply')).toEqual([{ t: 'reply', seat: 0, cmdId, reply: { ok: true } }]);
    }
  });

  it('resumeHost refuses stored data that does not fit together', () => {
    const table = new Table({ settings: { snapshotEvery: 2 } });
    table.playTo(5);
    const snapshot = table.snapshots[1]!;
    expect(() => resumeHost(tally, { snapshot, steps: table.steps.filter((s) => s.step > 3), leaves: [], now: table.now })).toThrow(HostError);
    expect(() => resumeHost(tally, { snapshot, steps: [], leaves: [{ seat: 9, how: 'resigned', step: 1, at: T0, acted: true }], now: table.now })).toThrow(HostError);
  });

  it('a match restarted in its countdown starts the countdown again', () => {
    const table = new Table({ settings: { countdownMs: 5000 } });
    const R = T0 + 60_000;
    const resumed = resumeHost(tally, { snapshot: table.snapshots[0]!, steps: [], leaves: [], now: R });
    expect(kinds(resumed.effects)).toEqual(['schedule']);
    expect(of(resumed.effects, 'schedule')[0]!.at).toBe(R + 5000);
    expect(resumed.h).toMatchObject({ phase: 'countdown', open: null, runningSince: null });
    expect(hostSync(resumed.h, tally, 0).startsAt).toBe(R + 5000);
    const opened = reduceHost(resumed.h, { t: 'tick', now: R + 5000 }, tally);
    expect(opened.h).toMatchObject({ phase: 'running', runningSince: R + 5000 });
  });

  it('a late countdown tick does not move the cap, live or after a restart', () => {
    const table = new Table({ settings: { countdownMs: 5000, snapshotEvery: 5 }, clock: { matchCapMs: 600_000 } });
    table.feed({ t: 'tick', now: T0 + 5400 });               // 400 ms late
    expect(table.h).toMatchObject({ phase: 'running', runningSince: T0 + 5000 });
    expect(table.opened).toBe(T0 + 5400);
    table.playTo(2);
    // Restarted from the step-0 snapshot, which was taken in the countdown: the same start.
    const resumed = resumeHost(tally, { snapshot: table.snapshots[0]!, steps: table.steps, leaves: [], now: T0 + 100_000 });
    expect(resumed.h.runningSince).toBe(T0 + 5000);
    let back = reduceHost(resumed.h, { t: 'conn', now: T0 + 100_001, seat: 0, up: true }, tally).h;
    back = reduceHost(back, { t: 'conn', now: T0 + 100_002, seat: 1, up: true }, tally).h;
    expect(of(reduceHost(back, { t: 'tick', now: T0 + 604_999 }, tally).effects, 'finish')).toEqual([]);
    expect(of(reduceHost(back, { t: 'tick', now: T0 + 605_000 }, tally).effects, 'finish')[0]!.result.end).toBe('cap');

    expect(of(table.feed({ t: 'tick', now: T0 + 604_999 }), 'finish')).toEqual([]);
    const live = of(table.feed({ t: 'tick', now: T0 + 605_000 }), 'finish')[0]!.result;
    expect(live.end).toBe('cap');
    const late = resumeHost(tally, { snapshot: table.snapshots[0]!, steps: table.steps, leaves: table.leaves, now: T0 + 605_000 });
    expect(of(late.effects, 'finish')[0]!.result).toEqual(live);
  });

  it('a match restarted before its first step starts over, also with no countdown', () => {
    const table = new Table({ clock: { matchCapMs: 600_000 } });
    table.submit(0, 1000);
    const R = T0 + 700_000;                                  // even past the cap of the first start
    const resumed = resumeHost(tally, { snapshot: table.snapshots[0]!, steps: [], leaves: [], now: R });
    expect(kinds(resumed.effects)).toEqual(['runBot', 'schedule']);
    expect(resumed.h).toMatchObject({ phase: 'running', startedAt: R, runningSince: R, step: 0 });
    expect(resumed.h.open!.openedAt).toBe(R);
    expect(resumed.h.open!.slots.every((s) => s.answer === null)).toBe(true);
  });

  it('remembers at most the 32 newest replies of a seat', () => {
    const table = new Table();
    const illegal = (seat: number, cmdId: string): unknown => replyTo(table.submit(seat, 100, 77, { cmdId }), seat);
    expect(illegal(1, 'theirs')).toMatchObject({ code: 'ILLEGAL' });
    for (let i = 1; i <= 33; i++) expect(illegal(0, `c${i}`)).toMatchObject({ code: 'ILLEGAL' });
    expect(Object.keys(table.h.replies).length).toBe(33);   // 32 of seat 0 and the one of seat 1
    expect(JSON.parse(JSON.stringify(table.h.replies))).toEqual(table.h.replies);

    // A recent command is still answered as it was the first time, whatever is sent with it now.
    expect(replyTo(table.submit(0, 200, 2, { cmdId: 'c33' }), 0)).toMatchObject({ code: 'ILLEGAL' });
    expect(replyTo(table.submit(0, 200, 2, { cmdId: 'c2' }), 0)).toMatchObject({ code: 'ILLEGAL' });
    expect(table.slot(0).answer).toBeNull();
    // Another seat's memory is its own.
    expect(replyTo(table.submit(1, 200, 2, { cmdId: 'theirs' }), 1)).toMatchObject({ code: 'ILLEGAL' });
    // The first one is forgotten: sent again it is a new command.
    expect(replyTo(table.submit(0, 300, 2, { cmdId: 'c1' }), 0)).toEqual({ ok: true });
    expect(Object.keys(table.h.replies).length).toBe(33);
  });

  it('after a restart a player has forfeitOfflineMs to come back, and the cap keeps its start', () => {
    const table = new Table({ clock: { matchCapMs: 600_000, turnMs: 400_000 }, settings: { snapshotEvery: 1 } });
    table.playTo(2);
    const R = T0 + 100_000;
    const resumed = resumeHost(tally, { snapshot: table.snapshots[2]!, steps: [], leaves: [], now: R });
    expect(resumed.h.runningSince).toBe(T0);
    let h = reduceHost(resumed.h, { t: 'conn', now: R + 1000, seat: 1, up: true }, tally).h;
    const gone = reduceHost(h, { t: 'tick', now: R + 180_000 }, tally);
    expect(of(gone.effects, 'persistLeave').map((e) => [e.record.seat, e.record.how])).toEqual([[0, 'forfeited']]);
    h = gone.h;
    const capped = reduceHost(h, { t: 'tick', now: T0 + 600_000 }, tally);
    expect(of(capped.effects, 'finish')[0]!.result.end).toBe('cap');

    const late = resumeHost(tally, { snapshot: table.snapshots[2]!, steps: [], leaves: [], now: T0 + 700_000 });
    expect(kinds(late.effects)).toEqual(['finish']);
    expect(of(late.effects, 'finish')[0]!.result.end).toBe('cap');
  });
});
