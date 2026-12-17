import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { DEFAULT_PARAMS, createMatch } from '@chosen8/conquest-rules';
import type { BattleEvent, BellEvent, TideEvent } from '@chosen8/conquest-rules';
import { battleSentence, bellBreakdown, bellRecap, recapFor } from '../src/describe.ts';
import { buildTollSummary } from '../src/playback.ts';

describe('Tide recap, battle explanations, Dim/Toll and Tailwind accessibility (T038, T039, T071-T073)', () => {
  it('explains braced defenders, Footing and ties in battleSentence (T038)', () => {
    const state = createMatch(12);
    const bracedHold: BattleEvent = {
      type: 'battle',
      step: 'battle',
      shard: 0,
      ownerBefore: 0,
      ownerAfter: 0,
      sparksBefore: 4,
      sparksAfter: 2,
      braced: true,
      captured: false,
      tie: false,
      ownerTied: false,
      winner: 0,
      runnerUpStrength: 5,
      defenderCapped: false,
      forces: [
        { seat: 0, role: 'defender', sparks: 4, footing: 1, braceBonus: 3, strength: 8, result: 'won' },
        { seat: 1, role: 'attacker', sparks: 5, footing: 0, braceBonus: 0, strength: 5, result: 'lost' },
      ],
    };
    const holdText = battleSentence(state.map, bracedHold, 0);
    assert.ok(/held/.test(holdText));
    assert.ok(/\+1 Footing/.test(holdText));
    assert.ok(/\+3 Brace/.test(holdText));

    const tieBattle: BattleEvent = {
      type: 'battle',
      step: 'battle',
      shard: 1,
      ownerBefore: 0,
      ownerAfter: 0,
      sparksBefore: 3,
      sparksAfter: 0,
      braced: false,
      captured: false,
      tie: true,
      ownerTied: true,
      winner: null,
      runnerUpStrength: 4,
      defenderCapped: false,
      forces: [
        { seat: 0, role: 'defender', sparks: 3, footing: 1, braceBonus: 0, strength: 4, result: 'tied' },
        { seat: 2, role: 'attacker', sparks: 4, footing: 0, braceBonus: 0, strength: 4, result: 'tied' },
      ],
    };
    const tieText = battleSentence(state.map, tieBattle, 0);
    assert.ok(/^Tie at /.test(tieText));
    assert.ok(/goes Dim/.test(tieText));
  });

  it('includes Scatter and shard links in recapFor (T039)', () => {
    const state = createMatch(12);
    const events: TideEvent[] = [
      { type: 'scatter', step: 'scatter', shard: 0, lost: 2, sparksAfter: 8 },
      { type: 'scatter', step: 'scatter', shard: 6, lost: 1, sparksAfter: 8 }, // owned by seat 1, not seat 0
    ];
    const lines = recapFor(state.map, events, 0, state.shards);
    assert.equal(lines.length, 1);
    assert.equal(lines[0]?.shard, 0);
    assert.ok(/Scatter/.test(lines[0]?.text ?? ''));
    assert.ok(/2 sparks lost/.test(lines[0]?.text ?? ''));
  });

  it('explains Dim shards, unlit Reaches and Toll with shard links (T071, T072)', () => {
    const state = createMatch(12);
    const bell: BellEvent = {
      type: 'bell',
      step: 'bell',
      tide: 2,
      bell: 1,
      scores: Array.from({ length: 8 }, (_, seat) => ({
        seat,
        shards: seat === 0 ? 5 : 2,
        scoringShards: seat === 0 ? 4 : 2,
        dimShards: seat === 0 ? 1 : 0,
        shardGlow: seat === 0 ? 4 : 2,
        heartring: 0,
        scoringHeartring: 0,
        heartringGlow: 0,
        completeReaches: [],
        unlitReaches: seat === 0 ? [0] : [],
        reachGlow: 0,
        subtotal: seat === 0 ? 4 : 2,
        multiplier: 1,
        glow: seat === 0 ? 4 : 2,
        total: seat === 0 ? 4 : 2,
      })),
      toll: [
        { shard: 0, owner: 0, sparksBefore: 1, lost: 1, sparksAfter: 0, dimmed: true },
        { shard: 1, owner: 0, sparksBefore: 3, lost: 1, sparksAfter: 2, dimmed: false },
      ],
    };

    const bd = bellBreakdown(bell.scores[0]!, 0);
    assert.ok(/1 Dim/.test(bd));
    assert.ok(/unlit, no bonus/.test(bd));

    const recap = bellRecap(state.map, bell, 0, DEFAULT_PARAMS);
    assert.ok(recap.some((l) => /Dim and scored nothing/.test(l.text)));
    assert.ok(recap.some((l) => /Dim shard cost its/.test(l.text)));
    const tollLine = recap.find((l) => /The Toll took/.test(l.text));
    assert.ok(tollLine);
    assert.equal(tollLine?.shard, 0);

    const summary = buildTollSummary(state.map, bell, 0);
    assert.equal(summary.paid, 2);
    assert.deepEqual(summary.dimmedShards, [0]);
    assert.ok(/You give 2 sparks to the Toll/.test(summary.caption));
    assert.ok(/goes Dim/.test(summary.caption));
  });

  it('renders Tailwind reason visibly without hover tooltip in OrderTray.svelte (T073)', () => {
    const src = readFileSync(resolve('src', 'OrderTray.svelte'), 'utf8');
    assert.equal(/title=\{tailwindReason/.test(src), false, 'Tailwind reason must not rely on a hover-only title attribute');
    assert.ok(/\{tailwindReason\(inc\.catchUp\)\}/.test(src), 'Tailwind reason must render visibly in the DOM');
  });
});
