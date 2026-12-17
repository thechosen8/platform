// The 7 invariants of the host contract (match-state-machine.md, section 13), checked on every result
// of scripted and generated input sequences, and the negative cases of the trust boundary: what a seat
// must not see, what a spectator must not see, what a client must not be able to send.
//
// The generated sequences come from the engine's own random source with fixed seeds, so a failure
// names its sequence and repeats exactly. Every host state and input is frozen deeply before it is
// handed over, so a host function that changed an argument would throw.
import { describe, expect, it } from 'vitest';
import type { MatchConfig, Rng, Seat } from '../src/contract.ts';
import { hostSync, reduceHost, resumeHost, startHost } from '../src/match-core.ts';
import type { HostInput, HostResult, HostState, LeaveRecord, MatchResult, Snapshot, StepRecord } from '../src/match-core.ts';
import { checkOutcome } from '../src/placements.ts';
import { applyStep, initialState } from '../src/replay.ts';
import { createRng, deriveSeed } from '../src/rng.ts';
import { fixtureConfig, tally } from './fixture-game.ts';
import type { Ask, Tally, TallyAction, TallyOptions, TallyState } from './fixture-game.ts';
import { deepFreeze, kinds, of, replyTo, sent, T0, Table } from './host-harness.ts';
import type { Effect } from './host-harness.ts';

const RUN_SEED = 'a11ce0000000000000000000000000000000000000000000000000000000b0b5';

type Config = MatchConfig<TallyOptions>;

function humansOf(config: Config): Seat[] {
  return config.seats.filter((s) => s.occupant.kind === 'human').map((s) => s.seat);
}

/** Section 9 written out again, apart from the engine's `finalPlacements`: is this the leaver ordering? */
function checkLeaverOrdering(result: MatchResult<Tally>, config: Config, game: { seat: Seat; place: number }[]): void {
  const place = new Map(result.outcome.placements.map((p) => [p.seat, p.place]));
  const gamePlace = new Map(game.map((p) => [p.seat, p.place]));
  const sideOf = (seat: Seat): string => {
    const team = config.seats[seat]!.team;
    return team === null ? `s${seat}` : `t${team}`;
  };
  const outStep = (seat: Seat): number | null => {
    const mates = config.seats.filter((s) => sideOf(s.seat) === sideOf(seat) && s.occupant.kind === 'human');
    if (mates.length === 0) return null;
    const steps = mates.map((s) => result.seats[s.seat]!.left?.step ?? null);
    return steps.every((s) => s !== null) ? Math.max(...(steps as number[])) : null;
  };
  const seats = config.seats.map((s) => s.seat);
  for (const a of seats) {
    for (const b of seats) {
      const outA = outStep(a);
      const outB = outStep(b);
      if (outA === null && outB !== null) expect(place.get(a)!).toBeLessThan(place.get(b)!);
      if (outA !== null && outB !== null) {
        if (outA > outB) expect(place.get(a)!).toBeLessThan(place.get(b)!);
        if (outA === outB) expect(place.get(a)!).toBe(place.get(b)!);
      }
      if (outA === null && outB === null) {
        // Seats still in keep the game's order among themselves.
        expect(Math.sign(place.get(a)! - place.get(b)!)).toBe(Math.sign(gamePlace.get(a)! - gamePlace.get(b)!));
      }
    }
  }
}

/** Follows one match and checks every result against the invariants. */
class Watch {
  readonly config: Config;
  readonly seed: string;
  h: HostState<Tally>;
  steps: StepRecord<TallyAction>[] = [];
  leaves: LeaveRecord[] = [];
  snapshots: Snapshot<Tally>[] = [];
  ended = 0;
  schedule: number | null = null;
  pendingBots: { seat: Seat; step: number }[] = [];
  readonly trace: string[] = [];               // JSON of every state and effect list, for invariant 7
  readonly publicTags = new Set<string>();     // tags of actions that were resolved
  readonly allTags = new Set<string>();        // tags of every action ever handed in
  readonly cards = new Map<string, Seat>();    // every hidden card seen in a state, with its seat
  readonly inputs: HostInput[] = [];
  readonly connected: Seat[];
  finish: MatchResult<Tally> | null = null;
  aborted: string | null = null;
  unwrittenAtEnd = false;                      // the last decision changed a ledger that no step wrote
  private replayed: TallyState;                // the state rebuilt from the config and the step records alone

  constructor(config: Config, connected: Seat[], now: number) {
    this.config = config;
    this.connected = connected;
    this.seed = config.seed;
    const result = startHost(tally, deepFreeze({ config, connected, now }));
    this.h = result.h;
    this.replayed = initialState(tally, config);
    this.noteCards(result.h);
    this.check(null, result);
  }

  feed(input: HostInput): Effect[] {
    this.inputs.push(input);
    if (input.t === 'submit' || input.t === 'botAction') {
      const tag = (input.action as { tag?: unknown } | null)?.tag;
      if (typeof tag === 'string' && tag !== '') this.allTags.add(tag);
    }
    const before = deepFreeze(this.h);
    const result = reduceHost(before, deepFreeze(input), tally);
    this.h = result.h;
    this.noteCards(result.h);
    this.check(before, result);
    return result.effects;
  }

  private noteCards(h: HostState<Tally>): void {
    h.state.cards.forEach((card, seat) => this.cards.set(card, seat));
  }

  private check(before: HostState<Tally> | null, result: HostResult<Tally>): void {
    const { h, effects } = result;
    const order = kinds(effects);
    this.trace.push(JSON.stringify(h), JSON.stringify(effects));
    const live = h.phase === 'countdown' || h.phase === 'running';

    // 1. One schedule at the end while the match goes on, none after.
    const schedules = of(effects, 'schedule');
    if (live) {
      expect(schedules.length).toBe(1);
      expect(order[order.length - 1]).toBe('schedule');
      expect(Number.isSafeInteger(schedules[0]!.at)).toBe(true);
      expect(schedules[0]!.at).toBeGreaterThan(h.now);   // nothing due is left unsettled
      this.schedule = schedules[0]!.at;
    } else {
      expect(schedules).toEqual([]);
      this.schedule = null;
    }
    if (before !== null) expect(h.now).toBeGreaterThanOrEqual(before.now);

    // 6. finish or abort at most once per run, never both; nothing but refusals afterwards.
    const endings = of(effects, 'finish').length + of(effects, 'abort').length;
    if (before !== null && (before.phase === 'finished' || before.phase === 'aborted')) {
      expect(endings).toBe(0);
      expect(order.every((k) => k === 'reply')).toBe(true);
      expect(h).toEqual(before);
    }
    this.ended += endings;
    expect(this.ended).toBeLessThanOrEqual(1);
    expect(this.ended).toBe(live ? 0 : 1);
    if (!live) expect(h.end).not.toBeNull();
    if (endings === 1) {
      // The end is the last thing that happens; only the refusal of a command that came too late may follow it.
      const end = order.findIndex((k) => k === 'finish' || k === 'abort');
      expect(order.slice(end + 1).every((k) => k === 'reply')).toBe(true);
      expect(order.length - end - 1).toBeLessThanOrEqual(1);
    }

    effects.forEach((effect, index) => {
      // 3. Steps without gaps; a snapshot at step 0 and at every multiple of snapshotEvery, and only there.
      if (effect.t === 'persistStep') {
        expect(effect.record.step).toBe(this.steps.length + 1);
        this.steps.push(effect.record);
        this.replayed = applyStep(tally, this.config, this.replayed, effect.record).state;
        expect(effect.record.seats.map((s) => s.seat)).toEqual(this.config.seats.map((s) => s.seat));
        expect(effect.record.batch.map((m) => m.seat)).toEqual(effect.record.batch.map((m) => m.seat).sort((a, b) => a - b));
        for (const move of effect.record.batch) this.publicTags.add(move.action.tag);
        const due = effect.record.step % this.config.settings.snapshotEvery === 0;
        const next = effects[index + 1];
        expect(next?.t === 'snapshot' && next.snapshot.step === effect.record.step).toBe(due);
      }
      if (effect.t === 'snapshot') {
        const prev = effects[index - 1];
        if (before === null) expect([index, effect.snapshot.step]).toEqual([0, 0]);
        else expect(prev?.t === 'persistStep' && prev.record.step === effect.snapshot.step).toBe(true);
        expect(effect.snapshot.host.open).toBeNull();
        expect(effect.snapshot.host.step).toBe(effect.snapshot.step);
        expect(effect.snapshot.host.replies).toEqual({});
        this.snapshots.push(effect.snapshot);
      }

      // 2. What is written comes first.
      if (effect.t === 'send' && effect.msg.t === 'step' && effect.msg.step > 0) {
        const step = effect.msg.step;
        const written = effects.findIndex((e) => e.t === 'persistStep' && e.record.step === step);
        expect(written).toBeGreaterThanOrEqual(0);
        expect(written).toBeLessThan(index);
      }
      if (effect.t === 'persistLeave') {
        expect(this.leaves.some((l) => l.seat === effect.record.seat)).toBe(false);   // a seat leaves once
        expect(this.config.seats[effect.record.seat]!.occupant.kind).toBe('human');
        expect(effect.record.step).toBe(this.steps.length);
        this.leaves.push(effect.record);
        // The record says whether the player had acted by then: what the host knew just before.
        const acted = (before ?? h).seats[effect.record.seat]!.hasActed;
        expect(effect.record.acted).toBe(acted);
        expect(h.seats[effect.record.seat]!.left).toEqual({ how: effect.record.how, step: effect.record.step, at: effect.record.at, acted });
      }
      if (effect.t === 'send' && effect.msg.t === 'seat' && effect.msg.seat.left !== null) {
        const leaver = effect.msg.seat.seat;
        expect(this.leaves.some((l) => l.seat === leaver)).toBe(true);
      }
      if (effect.t === 'finish') {
        const left = h.seats.filter((s) => s.left !== null).map((s) => s.seat).sort();
        expect(this.leaves.map((l) => l.seat).sort()).toEqual(left);

        // 5. A valid outcome with the leaver ordering.
        const { result: res } = effect;
        this.finish = res;
        expect(checkOutcome(res.outcome, this.config.seats)).toEqual({ ok: true });
        checkLeaverOrdering(res, this.config, tally.outcome(h.state).placements);
        expect(res.seed).toBe(this.seed);
        expect(res.step).toBe(this.steps.length);
        expect(res.facts!.length).toBe(this.config.seats.length);
        expect(res.seats.map((s) => s.left)).toEqual(h.seats.map((s) => s.left));
        // Section 9: the seats are the ledgers written with the last step, plus the leaves.
        const lastWritten = this.steps.length > 0 ? this.steps[this.steps.length - 1]!.seats : this.snapshots[0]!.host.written;
        expect(h.written).toEqual(lastWritten);
        expect(res.seats).toEqual(lastWritten.map((ledger) => {
          const left = this.leaves.find((l) => l.seat === ledger.seat);
          if (left === undefined) return { ...ledger, left: null };
          return { ...ledger, controller: 'bot', hasActed: ledger.hasActed || left.acted, left: { how: left.how, step: left.step, at: left.at, acted: left.acted } };
        }));
        this.unwrittenAtEnd = h.seats.some((s, at) => s.left === null && (s.bankMs !== lastWritten[at]!.bankMs || s.controller !== lastWritten[at]!.controller || s.incidents !== lastWritten[at]!.incidents || s.hasActed !== lastWritten[at]!.hasActed));
        expect(h.phase).toBe('finished');
        if (res.end === 'all-left') {
          expect(humansOf(this.config).every((seat) => h.seats[seat]!.left !== null)).toBe(true);
          expect(humansOf(this.config).some((seat) => h.written[seat]!.hasActed || h.seats[seat]!.left!.acted)).toBe(true);
        }
      }
      if (effect.t === 'abort') {
        expect(h.phase).toBe('aborted');
        this.aborted = effect.reason;
        if (effect.reason === 'never-started') {
          expect(humansOf(this.config).every((seat) => h.seats[seat]!.left !== null && !h.seats[seat]!.left!.acted && !h.written[seat]!.hasActed)).toBe(true);
        }
      }

      // 4. Nothing hidden leaves: not the seed, not the vault, not another seat's card, not an
      // answer that has not been resolved. Bot requests are held to the same rule.
      if (effect.t === 'send' || effect.t === 'reply' || effect.t === 'runBot') {
        const text = JSON.stringify(effect);
        const audience: Seat | 'spectator' | 'all' = effect.t === 'send' ? effect.to : effect.seat;
        expect(text.includes(this.seed)).toBe(false);
        expect(text.includes(h.state.vault)).toBe(false);
        expect(text.includes('vault-')).toBe(false);
        for (const [card, seat] of this.cards) {
          if (audience !== seat && text.includes(card)) throw new Error(`a card of seat ${seat} went to ${audience}: ${text}`);
        }
        for (const tag of this.allTags) {
          if (!this.publicTags.has(tag) && text.includes(`"${tag}"`)) throw new Error(`an unresolved answer left the host: ${text}`);
        }
      }
      if (effect.t === 'runBot') {
        expect(effect.rngSeed).toBe(deriveSeed(this.seed, 4, effect.step, effect.seat));
        expect(effect.step).toBe(this.steps.length);
        expect(effect.view).toEqual(tally.view(this.replayed, effect.seat));   // the seat's view when it was asked
        this.pendingBots.push({ seat: effect.seat, step: effect.step });
      }
    });

    // The open decision always has something to wait for, and no slot is both unanswered and overdue.
    if (h.phase === 'running') {
      expect(h.open).not.toBeNull();
      expect(h.open!.slots.map((s) => s.seat)).toEqual(h.open!.decision.seats);
      if (h.open!.decision.resolveWhen === 'all') expect(h.open!.slots.some((s) => s.answer === null)).toBe(true);
      for (const slot of h.open!.slots) if (slot.answer === null) expect(slot.dueAt).toBeGreaterThan(h.now);
    } else {
      expect(h.open).toBeNull();
    }
    expect(h.step).toBe(this.steps.length);
    expect(h.state).toEqual(this.replayed);   // replay equals live, at every result
  }
}

function pick<T>(rng: Rng, items: readonly T[]): T {
  return items[rng.int(items.length)]!;
}

function chance(rng: Rng, percent: number): boolean {
  return rng.int(100) < percent;
}

function generatedConfig(rng: Rng, index: number): Config {
  const seatCount = 2 + rng.int(4);
  const withTeams = seatCount === 4 && chance(rng, 40);
  const seats: Config['seats'] = Array.from({ length: seatCount }, (_, seat) => ({
    seat,
    team: withTeams ? seat % 2 : null,
    occupant: chance(rng, 65) ? { kind: 'human' } : { kind: 'bot', bot: 'steady' },
  }));
  const rounds = 3 + rng.int(20);
  const plan: Record<string, Ask> = {};
  for (let round = 0; round < rounds; round++) {
    const ask: Ask = {};
    if (chance(rng, 20)) { ask.when = 'any'; ask.turnMs = 1000 + rng.int(4000); }
    else if (chance(rng, 30)) ask.revisable = true;
    if (chance(rng, 30)) ask.seats = seats.map((s) => s.seat).filter((seat) => seat === 0 || chance(rng, 50));
    if (ask.when !== 'any' && chance(rng, 15)) ask.turnMs = 500 + rng.int(60_000);
    if (Object.keys(ask).length > 0) plan[String(round)] = ask;
  }
  const clock: Partial<Config['clock']> = {};
  if (chance(rng, 30)) clock.firstTurnMs = 45_000;
  if (chance(rng, 20)) clock.matchCapMs = 60_000 + rng.int(600_000);
  if (chance(rng, 20)) clock.bankMs = 0;
  return fixtureConfig({
    seats,
    seed: deriveSeed(RUN_SEED, 101, index),
    options: {
      rounds,
      plan,
      defaultMode: pick(rng, ['legal', 'legal', 'pass', 'illegal', 'throws'] as const),
      faults: chance(rng, 8) ? { resolveAt: rng.int(rounds) } : chance(rng, 4) ? { outcome: 'invalid' } : {},
    },
    clock,
    settings: {
      countdownMs: chance(rng, 50) ? 0 : 5000,
      snapshotEvery: 1 + rng.int(6),
      forfeitOfflineMs: chance(rng, 50) ? 180_000 : 20_000,
    },
  });
}

/** One generated match: random inputs first, then ticks until it ends. Returns what was watched. */
function runGenerated(index: number): Watch {
  const rng = createRng(deriveSeed(RUN_SEED, 100, index));
  const config = generatedConfig(rng, index);
  const humans = humansOf(config);
  let now = T0;
  const watch = new Watch(config, humans.filter(() => chance(rng, 85)), now);
  const usedCmds: { seat: Seat; cmdId: string }[] = [];
  let counter = 0;
  const everySeat = config.seats.map((s) => s.seat);

  // A second host that differs from the first only in one seat's unresolved submission.
  let twin: { h: HostState<Tally>; seat: Seat } | null = null;

  const feed = (input: HostInput): void => {
    const before = watch.h;
    const effects = watch.feed(input);
    if (twin !== null) {
      if (input.t === 'submit' && input.seat === twin.seat) { twin = null; return; }
      const other = reduceHost(deepFreeze(twin.h), input, tally);
      const resolvedOrEnded = effects.some((e) => e.t === 'persistStep' || e.t === 'finish' || e.t === 'abort');
      if (resolvedOrEnded) { twin = null; return; }
      // Until the step resolves, nobody can tell the two apart: every effect is the same.
      expect(other.effects).toEqual(effects);
      for (const viewer of [...everySeat, 'spectator' as const]) {
        if (viewer !== twin.seat) expect(hostSync(other.h, tally, viewer)).toEqual(hostSync(watch.h, tally, viewer));
      }
      twin = { h: other.h, seat: twin.seat };
      return;
    }
    // Start a twin on an accepted submission to an 'all' decision that stays open.
    if (input.t === 'submit' && watch.h.phase === 'running' && watch.h.step === before.step && replyTo(effects, input.seat)?.ok === true) {
      const mine = watch.h.open?.slots.find((s) => s.seat === input.seat)?.answer;
      const had = before.open?.slots.find((s) => s.seat === input.seat)?.answer;
      if (mine !== had && mine?.cmdId === input.cmdId && mine.action !== null) {
        const variant = { n: mine.action.n === 1 ? 2 : 1, tag: `twin-${counter++}` };
        watch.allTags.add(variant.tag);
        const other = reduceHost(before, { ...input, action: variant }, tally);
        expect(other.effects).toEqual(effects);
        expect(hostSync(other.h, tally, input.seat).mine).toEqual(variant);
        twin = { h: other.h, seat: input.seat };
      }
    }
  };

  for (let i = 0; i < 260 && (watch.h.phase === 'countdown' || watch.h.phase === 'running'); i++) {
    const roll = rng.int(100);
    now += pick(rng, [0, 0, 1, 50, 400, 1500, 6000]);
    const step = watch.h.step;
    if (roll < 34 && humans.length > 0) {
      const seat = pick(rng, humans);
      const kind = rng.int(100);
      let action: unknown = { n: 1 + rng.int(5), tag: `t${counter++}` };
      if (kind < 8) action = { n: 6 + rng.int(5), tag: `t${counter++}` };            // illegal
      else if (kind < 14) action = pick(rng, [null, 'x', 5, {}, { n: 'two' }, [1], { n: 666, tag: `t${counter++}` }]);
      const repeat = usedCmds.length > 0 && chance(rng, 8);
      const used = repeat ? pick(rng, usedCmds) : null;
      const cmdId = used?.cmdId ?? `c${counter++}`;
      const from = used?.seat ?? seat;
      if (!repeat) usedCmds.push({ seat: from, cmdId });
      feed({ t: 'submit', now, seat: from, step: chance(rng, 6) ? step + pick(rng, [-1, 1]) : step, cmdId, action });
    } else if (roll < 62) {
      // Mostly the newest request for the open decision, sometimes an old one that no longer counts.
      const current = watch.pendingBots.findIndex((p) => p.step === step);
      const asked = current >= 0 && chance(rng, 85) ? watch.pendingBots.splice(current, 1)[0] : watch.pendingBots.shift();
      if (asked === undefined) { feed({ t: 'tick', now }); continue; }
      if (chance(rng, 10)) continue;                                                  // the bot threw: the shell feeds nothing
      const action = chance(rng, 8) ? { n: 9, tag: `b${counter++}` } : chance(rng, 6) ? null : chance(rng, 4) ? 'junk' : { n: 1 + rng.int(5), tag: `b${counter++}` };
      feed({ t: 'botAction', now, seat: asked.seat, step: asked.step, action });
    } else if (roll < 80) {
      if (watch.schedule !== null && chance(rng, 80)) now = Math.max(now, watch.schedule + pick(rng, [0, 0, 1, 250]));
      feed({ t: 'tick', now });
    } else if (roll < 87 && humans.length > 0) {
      feed({ t: 'conn', now, seat: pick(rng, everySeat), up: chance(rng, 55) });
    } else if (roll < 90 && humans.length > 0) {
      feed({ t: 'resign', now, seat: pick(rng, everySeat), cmdId: `c${counter++}` });
    } else if (roll < 96) {
      feed({ t: 'reclaim', now, seat: pick(rng, everySeat), cmdId: `c${counter++}` });
    } else if (roll < 97 && chance(rng, 25)) {
      feed({ t: 'cancel', now, reason: 'operator' });
    } else {
      feed({ t: 'tick', now: now - rng.int(5000) });                                  // a clock that stepped back
    }
  }

  // No match can stall: fed nothing but the ticks it asks for (and its bots' answers), it ends.
  for (let i = 0; watch.h.phase === 'countdown' || watch.h.phase === 'running'; i++) {
    if (i > 4000) throw new Error(`sequence ${index} does not end`);
    const asked = watch.pendingBots.shift();
    if (asked !== undefined) feed({ t: 'botAction', now, seat: asked.seat, step: asked.step, action: { n: 1, tag: `b${counter++}` } });
    else { now = Math.max(now, watch.schedule!); feed({ t: 'tick', now }); }
  }
  // After the end: commands are refused, everything else is ignored.
  feed({ t: 'tick', now: now + 1000 });
  feed({ t: 'submit', now: now + 1000, seat: 0, step: watch.h.step, cmdId: `c${counter++}`, action: { n: 1, tag: `t${counter++}` } });
  return watch;
}

/**
 * Invariant 6, last sentence: from every snapshot of an ended match, `resumeHost` gives the same
 * `finish` (or `never-started` abort) as the match played straight through, in everything but `at`.
 */
function checkResume(watch: Watch, tallies: Map<string, number>): void {
  const bump = (key: string): void => { tallies.set(key, (tallies.get(key) ?? 0) + 1); };
  const live = watch.h.end!;
  for (const snapshot of watch.snapshots) {
    const stored = { snapshot, steps: watch.steps.filter((s) => s.step > snapshot.step), leaves: watch.leaves, now: watch.h.now + 1 };
    const resumed = resumeHost(tally, deepFreeze(stored));
    expect(resumed.h.state).toEqual(watch.h.state);
    expect(resumed.h.step).toBe(watch.h.step);
    expect(sent(resumed.effects, 'step')).toEqual([]);
    for (const effect of resumed.effects) expect(['runBot', 'schedule', 'finish', 'abort']).toContain(effect.t);

    // The cap of a match that never resolved a step is the one ending a restart does not repeat:
    // such a match starts over (section 11, step 6).
    const startsOver = live.how === 'cap' && watch.steps.length === 0;
    if (live.how !== 'aborted' && !startsOver) {
      expect(kinds(resumed.effects)).toEqual(['finish']);
      expect({ ...of(resumed.effects, 'finish')[0]!.result, at: 0 }).toEqual({ ...watch.finish!, at: 0 });
      expect(resumed.h.end).toEqual({ ...live, at: watch.h.now + 1 });
      bump(`resumed:${live.how}`);
      if (watch.unwrittenAtEnd) bump(`unwritten:${live.how}`);
    } else if (startsOver) {
      expect(of(resumed.effects, 'finish')).toEqual([]);
      expect(resumed.h.startedAt).toBe(watch.h.now + 1);
    } else if (live.reason === 'never-started') {
      expect(resumed.effects).toEqual([{ t: 'abort', reason: 'never-started', at: watch.h.now + 1 }]);
      bump('resumed:never-started');
    }
  }
}

const SEQUENCES = 240;
const PER_TEST = 40;

describe('host contract section 13: the 7 invariants on generated input sequences', () => {
  const ends = new Map<string, number>();

  for (let from = 0; from < SEQUENCES; from += PER_TEST) {
    it(`sequences ${from} to ${from + PER_TEST - 1}: invariants 1 to 6 on every result`, () => {
      for (let index = from; index < from + PER_TEST; index++) {
        let watch: Watch;
        try {
          watch = runGenerated(index);
        } catch (error) {
          throw new Error(`generated sequence ${index} (run seed ${RUN_SEED}): ${error instanceof Error ? error.message : String(error)}`, { cause: error });
        }
        const end = watch.h.end!;
        const key = end.how === 'aborted' ? `aborted:${end.reason}` : end.how;
        ends.set(key, (ends.get(key) ?? 0) + 1);
        expect(watch.snapshots[0]!.step).toBe(0);
        try {
          checkResume(watch, ends);
        } catch (error) {
          throw new Error(`resuming generated sequence ${index} (run seed ${RUN_SEED}): ${error instanceof Error ? error.message : String(error)}`, { cause: error });
        }
      }
    }, 120_000);
  }

  it('the sequences reach every ending', () => {
    for (const key of ['complete', 'cap', 'all-left', 'aborted:never-started', 'aborted:game-fault', 'aborted:operator']) {
      expect([key, ends.get(key) ?? 0]).not.toEqual([key, 0]);
    }
    // And the restart check met every ending that gives a result, also with a last decision that
    // had changed things no step wrote.
    for (const key of ['resumed:complete', 'resumed:cap', 'resumed:all-left', 'resumed:never-started', 'unwritten:cap', 'unwritten:all-left']) {
      expect([key, ends.get(key) ?? 0]).not.toEqual([key, 0]);
    }
  });

  it('7 determinism: the same inputs from the same start give the same states and effects', () => {
    for (const index of [0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144]) {
      const first = runGenerated(index);
      const second = runGenerated(index);
      expect(second.trace).toEqual(first.trace);
      // And fed again, input by input, to a fresh start.
      let h = startHost(tally, { config: first.config, connected: first.connected, now: T0 }).h;
      const trace: string[] = [];
      for (const input of first.inputs) {
        const result = reduceHost(h, input, tally);
        h = result.h;
        trace.push(JSON.stringify(result.h), JSON.stringify(result.effects));
      }
      expect(trace).toEqual(first.trace.slice(2));
    }
  }, 120_000);
});

describe('the invariants on the scripted cases', () => {
  it('a scripted match with every kind of input keeps all of them', () => {
    const config = fixtureConfig({ options: { rounds: 8, plan: { 1: { when: 'any', turnMs: 3000 }, 2: { revisable: true } } }, settings: { snapshotEvery: 3, countdownMs: 5000 } });
    const watch = new Watch(config, [0, 1], T0);
    let now = T0;
    const play = (input: Record<string, unknown> & { t: HostInput['t'] }, ms = 0): Effect[] => {
      now += ms;
      return watch.feed({ now, ...input } as HostInput);
    };
    play({ t: 'submit', seat: 0, step: 0, cmdId: 'c-early', action: { n: 1, tag: 'too-early' } }, 100);
    play({ t: 'tick' }, 5000);
    play({ t: 'submit', seat: 0, step: 0, cmdId: 'a', action: { n: 2, tag: 'a0' } }, 100);
    play({ t: 'submit', seat: 1, step: 0, cmdId: 'b', action: { n: 9, tag: 'b-illegal' } }, 100);
    play({ t: 'submit', seat: 1, step: 0, cmdId: 'c', action: { n: 3, tag: 'b0' } }, 100);
    play({ t: 'botAction', seat: 2, step: 0, action: { n: 1, tag: 'bot0' } }, 100);
    play({ t: 'botAction', seat: 2, step: 1, action: { n: 1, tag: 'bot1-held' } }, 10);
    play({ t: 'submit', seat: 1, step: 1, cmdId: 'd', action: { n: 2, tag: 'b1' } }, 100);
    play({ t: 'submit', seat: 0, step: 2, cmdId: 'e', action: { n: 2, tag: 'a2-draft' } }, 100);
    play({ t: 'submit', seat: 0, step: 2, cmdId: 'f', action: { n: 4, tag: 'a2' } }, 100);
    play({ t: 'conn', seat: 1, up: false }, 100);
    play({ t: 'tick' }, 60_000);
    while (watch.pendingBots.length > 0) {
      const asked = watch.pendingBots.shift()!;
      play({ t: 'botAction', seat: asked.seat, step: asked.step, action: { n: 1, tag: `bot-${asked.seat}-${asked.step}` } });
    }
    play({ t: 'reclaim', seat: 1, cmdId: 'g' }, 100);
    play({ t: 'conn', seat: 1, up: true }, 100);
    play({ t: 'reclaim', seat: 1, cmdId: 'h' }, 100);
    play({ t: 'resign', seat: 0, cmdId: 'i' }, 100);
    for (let i = 0; i < 200 && watch.h.phase === 'running'; i++) {
      const asked = watch.pendingBots.shift();
      if (asked !== undefined) play({ t: 'botAction', seat: asked.seat, step: asked.step, action: { n: 1, tag: `bot-${asked.seat}-${asked.step}-${i}` } });
      else play({ t: 'tick' }, Math.max(0, watch.schedule! - now));
    }
    expect(watch.h.phase).toBe('finished');
    expect(watch.steps.length).toBe(8);
    expect(watch.snapshots.map((s) => s.step)).toEqual([0, 3, 6]);
    // The draft that was revised away and the held bot answer that lost its window never became public.
    expect(watch.publicTags.has('a2-draft')).toBe(false);
    expect(watch.publicTags.has('bot1-held')).toBe(false);
    expect(watch.publicTags.has('a2')).toBe(true);
  });
});

describe('what must not leave a room, and what a client must not be able to send', () => {
  it('two hosts that differ only in one seat\'s unresolved submission send everyone else the same', () => {
    const start = (): Table => new Table({ options: { plan: { 0: { revisable: true } } } });
    const a = start();
    const b = start();
    const ea = a.submit(0, 1000, 2, { cmdId: 'x', tag: 'secret-a' });
    const eb = b.submit(0, 1000, 5, { cmdId: 'x', tag: 'secret-b' });
    expect(eb).toEqual(ea);                                            // also what seat 0 itself is sent
    expect(a.slot(0).answer!.action).not.toEqual(b.slot(0).answer!.action);

    const both = (run: (table: Table) => Effect[]): void => {
      const one = run(a);
      const two = run(b);
      expect(two).toEqual(one);
      for (const viewer of [1, 2, 'spectator'] as const) expect(hostSync(b.h, tally, viewer)).toEqual(hostSync(a.h, tally, viewer));
      for (const effect of [...one, ...two]) {
        expect(JSON.stringify(effect)).not.toContain('secret-');
      }
    };
    both((t) => t.tick(1100));
    both((t) => t.conn(1, false, 1200));
    both((t) => t.conn(1, true, 1300));
    both((t) => t.submit(1, 1400, 3, { cmdId: 'y', tag: 'other' }));
    both((t) => t.submit(1, 1500, 9, { cmdId: 'z', tag: 'other-illegal' }));
    both((t) => t.reclaim(1, 1600));
    both((t) => t.submit(0, 1700, 2, { cmdId: 'x', tag: 'resend' }));   // a resend of the first command
    // Only the seat itself is told what it has in.
    expect(hostSync(a.h, tally, 0).mine).toEqual({ n: 2, tag: 'secret-a' });
    expect(hostSync(b.h, tally, 0).mine).toEqual({ n: 5, tag: 'secret-b' });
    expect(hostSync(a.h, tally, 1).mine).toEqual({ n: 3, tag: 'other' });

    // After the step resolves the answers are public, and now the two differ.
    const ra = a.bot(2, 1800);
    const rb = b.bot(2, 1800);
    expect(a.h.step).toBe(1);
    expect(JSON.stringify(ra)).toContain('secret-a');
    expect(JSON.stringify(rb)).toContain('secret-b');
  });

  it('a seat is never sent another seat\'s card, a spectator none, and nobody the vault or the seed', () => {
    const table = new Table({ options: { rounds: 4 } });
    const everyCard = new Map<string, Seat>();
    const note = (): void => table.h.state.cards.forEach((card, seat) => everyCard.set(card, seat));
    note();
    while (table.h.phase === 'running') { table.finishStep(0); note(); }
    expect(everyCard.size).toBe(3 * 5);
    const out = table.all.filter((e) => e.t === 'send' || e.t === 'reply');
    expect(out.length).toBeGreaterThan(20);
    let ownCardsSeen = 0;
    for (const effect of out) {
      const text = JSON.stringify(effect);
      const audience = effect.t === 'send' ? effect.to : effect.t === 'reply' ? effect.seat : null;
      expect(text).not.toContain(table.config.seed);
      expect(text).not.toContain(table.h.state.vault);
      for (const [card, seat] of everyCard) {
        if (audience === seat) ownCardsSeen += text.includes(card) ? 1 : 0;
        else expect(text).not.toContain(card);
      }
    }
    expect(ownCardsSeen).toBeGreaterThan(0);   // the check can see a card when one is there
    // The finish effect is where the seed becomes public; it is not a send.
    expect(of(table.all, 'finish')[0]!.result.seed).toBe(table.config.seed);
  });

  it('a bot is given its seat\'s view and a derived seed, never the state or the match seed', () => {
    const table = new Table();
    table.playTo(2);
    const asks = of(table.all, 'runBot');
    expect(asks.length).toBe(3);
    for (const ask of asks) {
      expect(Object.keys(ask).sort()).toEqual(['bot', 'budgetMs', 'rngSeed', 'seat', 'step', 't', 'view']);
      expect(ask.rngSeed).not.toBe(table.config.seed);
      expect(ask.view.all).toBeNull();
      expect(JSON.stringify(ask)).not.toContain(table.config.seed);
    }
    expect(new Set(asks.map((a) => a.rngSeed)).size).toBe(3);
  });

  it('a message to everyone says who has answered, never what', () => {
    const table = new Table();
    const effects = [...table.submit(0, 100, 4, { tag: 'hidden-four' }), ...table.submit(1, 200, 5, { tag: 'hidden-five' })];
    const locked = sent(effects, 'locked');
    expect(locked.map((l) => l.msg.seats)).toEqual([[0], [0, 1]]);
    for (const { msg } of locked) expect(Object.keys(msg).sort()).toEqual(['seats', 'step', 't']);
    expect(JSON.stringify(effects)).not.toContain('hidden-');
  });

  it('a client cannot act for a seat it does not control, for another step, twice, or with a malformed action', () => {
    const table = new Table({ options: { plan: { 1: { seats: [1] } } } });
    const before = table.h;
    const refused = (effects: Effect[], seat: Seat, code: string): void => {
      expect(replyTo(effects, seat)).toMatchObject({ ok: false, code });
      expect(of(effects, 'persistStep')).toEqual([]);
      expect(sent(effects, 'locked')).toEqual([]);
    };
    refused(table.submit(2, 0), 2, 'SEAT_NOT_CONTROLLED');                 // a bot's seat
    refused(table.submit(0, 0, 2, { step: 1 }), 0, 'STALE_STEP');          // a step that is not open
    refused(table.submit(0, 0, 2, { action: { n: 2, tag: 7 } }), 0, 'INVALID_ACTION');
    refused(table.submit(0, 0, 77), 0, 'ILLEGAL');
    expect(table.h.open).toEqual(before.open);
    table.submit(0, 0);
    refused(table.submit(0, 0, 3), 0, 'ALREADY_SUBMITTED');
    table.finishStep(0);
    refused(table.submit(0, 0), 0, 'NOT_YOUR_TURN');                       // not asked in this decision
    table.resign(0, 0);
    table.finishStep(0);
    refused(table.submit(0, 0), 0, 'SEAT_NOT_CONTROLLED');                 // a seat that was left
    expect(replyTo(table.reclaim(0, 0), 0)).toEqual({ ok: false, code: 'SEAT_NOT_CONTROLLED' });
  });

  it('a bot answer cannot stand in for a player, for another step or for an answered slot', () => {
    const table = new Table();
    const before = table.h.open;
    expect(kinds(table.bot(0, 100))).toEqual(['schedule']);          // seat 0 is answered by its player
    expect(kinds(table.bot(2, 100, { n: 1, tag: 'b' }, 3))).toEqual(['schedule']);   // another step
    expect(table.h.open).toEqual(before);
    table.bot(2, 100, { n: 1, tag: 'first' });
    expect(kinds(table.bot(2, 200, { n: 5, tag: 'second' }))).toEqual(['schedule']);
    expect(table.slot(2).answer!.action).toEqual({ n: 1, tag: 'first' });
  });

  it('a reply remembered for one seat is not given to another seat that uses the same command id', () => {
    const table = new Table();
    const mine = table.submit(0, 100, 77, { cmdId: 'shared' });
    expect(replyTo(mine, 0)).toMatchObject({ code: 'ILLEGAL', detail: { n: 77, limit: 5 } });
    const theirs = table.submit(1, 200, 3, { cmdId: 'shared' });
    expect(replyTo(theirs, 1)).toEqual({ ok: true });
  });
});
