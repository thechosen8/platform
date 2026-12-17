// The Adrift rules in play: standard bots almost never lose their last shard, so these matches
// seat hunters around one guild (the simulator's forced-Adrift scenario) and check Rekindle and
// re-entry on every Tide a guild spends Adrift.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SEATS,
  createMatch,
  createRng,
  emptyOrders,
  isAdrift,
  paramsOf,
  rekindleTargets,
  resolveTide,
  shardCount,
  validateOrders,
} from '@chosen8/conquest-rules';
import type { MatchState, Orders, TideEvent } from '@chosen8/conquest-rules';
import { hunterOf, planOrders, runBotMatch } from '../src/index.ts';
import type { BotKind } from '../src/index.ts';

const MATCHES = 40;

/** One standard guild (the prey) with two hunters on each side and three other standard bots. */
function huntLineup(prey: number): BotKind[] {
  const ps: BotKind[] = ['balanced', 'expander', 'cautious', 'balanced', 'expander', 'cautious', 'balanced', 'expander'];
  for (const d of [1, 2, SEATS - 1, SEATS - 2]) ps[(prey + d) % SEATS] = hunterOf(prey);
  return ps;
}

interface Step {
  before: MatchState;
  orders: Orders[];
  after: MatchState;
  events: TideEvent[];
}

function huntMatches(): Step[][] {
  const out: Step[][] = [];
  for (let m = 0; m < MATCHES; m++) {
    const steps: Step[] = [];
    runBotMatch(900 + m, huntLineup(m % SEATS), (before, orders, after, events) => {
      steps.push({ before, orders, after, events });
    });
    out.push(steps);
  }
  return out;
}

const matches = huntMatches();

test('the hunter gives valid raw plans and goes for its prey', () => {
  const s = createMatch(4);
  // Seat 1's right wing (shard 7) is linked to seat 2's left wing (shard 11): give seat 1 both a
  // neutral neighbour and a shard of its prey to choose from.
  s.shards[7] = { owner: 1, sparks: 6 };
  s.shards[11] = { owner: 2, sparks: 1 };
  const plan = planOrders(s, 1, hunterOf(2), createRng(1));
  assert.ok(validateOrders(s, 1, plan).ok);
  assert.ok(plan.drifts.some((d) => d.to === 11), 'the hunter attacks the prey first');
  for (const steps of matches) {
    for (const { before } of steps) {
      for (let seat = 0; seat < SEATS; seat++) {
        const raw = planOrders(before, seat, hunterOf((seat + 1) % SEATS), createRng(seat));
        assert.ok(validateOrders(before, seat, raw).ok, `raw hunter plan, Tide ${before.tide + 1}, seat ${seat}`);
      }
    }
  }
});

test('hunted matches do send guilds Adrift, and some of them re-enter', () => {
  let adrift = 0;
  let reentered = 0;
  for (const steps of matches) {
    const end = steps[steps.length - 1]?.after;
    assert.ok(end);
    adrift += end.tally.wentAdrift.filter(Boolean).length;
    reentered += end.tally.reentered.filter(Boolean).length;
  }
  assert.ok(adrift >= 10, `only ${adrift} guilds went Adrift in ${MATCHES} matches`);
  assert.ok(reentered >= 5, `only ${reentered} guilds re-entered`);
});

test('an Adrift guild gets the base income, gives only a Rekindle on a qualifying shard, and keeps its Glow', () => {
  let adriftTides = 0;
  for (const steps of matches) {
    for (const { before, orders, after, events } of steps) {
      const start = events.find((e) => e.type === 'tideStart');
      assert.ok(start && start.type === 'tideStart');
      for (let seat = 0; seat < SEATS; seat++) {
        assert.ok((after.glow[seat] ?? 0) >= (before.glow[seat] ?? 0), 'banked Glow is never lost');
        if (!isAdrift(before, seat)) continue;
        adriftTides++;
        const where = `seed ${before.seed}, Tide ${before.tide + 1}, seat ${seat}`;
        assert.equal(start.adrift[seat], true, where);
        assert.equal(start.income[seat], paramsOf(before).baseIncome, where);
        const o = orders[seat];
        assert.ok(o && o.rekindle !== null, `an Adrift bot always Rekindles: ${where}`);
        assert.deepEqual([o.kindles, o.drifts, o.braces], [[], [], []], where);
        assert.ok(rekindleTargets(before, seat).includes(o.rekindle.shard), where);
        assert.ok(validateOrders(before, seat, o).ok, where);
        const landed = events.find((e) => e.type === 'rekindle' && e.seat === seat);
        assert.ok(landed && landed.type === 'rekindle', where);
        assert.equal(landed.count, paramsOf(before).baseIncome, where);
        assert.equal(landed.shard, o.rekindle.shard, where);
      }
    }
  }
  assert.ok(adriftTides >= 10, `only ${adriftTides} guild-Tides Adrift`);
});

test('re-entry: the event, the tally and the map agree, and a guild that re-entered plays normal orders again', () => {
  let reentries = 0;
  for (const steps of matches) {
    const wasAdrift = new Array<boolean>(SEATS).fill(false);
    const cameBack = new Array<boolean>(SEATS).fill(false);
    for (const { before, orders, after, events } of steps) {
      for (let seat = 0; seat < SEATS; seat++) {
        const where = `seed ${before.seed}, Tide ${before.tide + 1}, seat ${seat}`;
        const lost = !isAdrift(before, seat) && isAdrift(after, seat);
        const back = isAdrift(before, seat) && !isAdrift(after, seat);
        assert.equal(events.some((e) => e.type === 'adrift' && e.seat === seat), lost, where);
        assert.equal(events.some((e) => e.type === 'reenter' && e.seat === seat), back, where);
        if (lost) wasAdrift[seat] = true;
        if (back) {
          reentries++;
          cameBack[seat] = true;
          // It re-enters on the shard it chose, and owns nothing else.
          const target = orders[seat]?.rekindle?.shard;
          assert.ok(target !== undefined);
          assert.equal(after.shards[target]?.owner, seat, where);
          assert.equal(shardCount(after.shards, seat), 1, where);
          assert.ok((after.shards[target]?.sparks ?? 0) <= paramsOf(before).baseIncome, where);
        }
        if (!isAdrift(before, seat)) assert.equal(orders[seat]?.rekindle ?? null, null, where);
      }
    }
    const end = steps[steps.length - 1]?.after;
    assert.ok(end);
    assert.deepEqual(end.tally.wentAdrift, wasAdrift);
    assert.deepEqual(end.tally.reentered, cameBack);
  }
  assert.ok(reentries >= 5, `only ${reentries} re-entries`);
});

test('trust boundary: a guild that owns a shard cannot Rekindle, and an Adrift guild can do nothing else', () => {
  let checked = 0;
  for (const steps of matches) {
    for (const { before } of steps) {
      for (let seat = 0; seat < SEATS; seat++) {
        if (isAdrift(before, seat)) {
          // Not on a shard outside rekindleTargets (another guild's well-held shard).
          const allowed = rekindleTargets(before, seat);
          const barred = before.shards.findIndex((_, id) => !allowed.includes(id));
          if (barred >= 0) {
            const r = validateOrders(before, seat, { ...emptyOrders(), rekindle: { shard: barred } });
            assert.ok(!r.ok && r.code === 'REKINDLE_BAD_TARGET');
          }
          // No Kindle while Adrift: it owns no shard to kindle on.
          const k = validateOrders(before, seat, { ...emptyOrders(), kindles: [{ shard: allowed[0] ?? 0, count: 1 }] });
          assert.ok(!k.ok);
          const all: Array<Orders | null> = new Array<Orders | null>(SEATS).fill(null);
          all[seat] = { ...emptyOrders(), kindles: [{ shard: allowed[0] ?? 0, count: 1 }] };
          assert.throws(() => resolveTide(before, all));
          checked++;
        } else if (checked > 0 && before.tide % 4 === 0) {
          const target = rekindleTargets(before, seat)[0];
          if (target === undefined) continue;
          const r = validateOrders(before, seat, { ...emptyOrders(), rekindle: { shard: target } });
          assert.ok(!r.ok && r.code === 'REKINDLE_NOT_ADRIFT');
        }
      }
    }
  }
  assert.ok(checked >= 10);
});
