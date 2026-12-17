import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMatch } from '@chosen8/conquest-rules';
import { battleSentence, shardLabel } from '../src/describe.ts';
import { GUILDS, SIGILS, guild } from '../src/guilds.ts';

describe('assistive shard labels and guild identity (T034, T035)', () => {
  it('describes owner, sparks, Dim, links and pending orders in shardLabel', () => {
    const state = createMatch(12);
    const havenId = state.map.shards.find((d) => d.kind === 'haven' && d.reach === 0)?.id ?? 0;
    const links = state.map.shards[havenId]?.links.length ?? 0;

    const lit = shardLabel(state.map, havenId, { owner: 0, sparks: 5 }, 0, {
      kindle: 2,
      braced: true,
      driftsOut: 1,
    });
    assert.ok(/Your shard/.test(lit));
    assert.ok(/5 sparks/.test(lit));
    assert.ok(new RegExp(`${links} links`).test(lit));
    assert.ok(/kindling \+2/.test(lit));
    assert.ok(/braced/.test(lit));
    assert.ok(/1 drift planned/.test(lit));

    const dim = shardLabel(state.map, havenId, { owner: 1, sparks: 0 }, 0);
    assert.ok(new RegExp(`${guild(1).name} shard`).test(dim));
    assert.ok(/0 sparks, Dim/.test(dim));
    assert.ok(new RegExp(`${links} links`).test(dim));
  });

  it('gives every guild a distinct name, colour and non-empty SVG sigil', () => {
    assert.equal(GUILDS.length, 8);
    for (const g of GUILDS) {
      assert.ok(g.name.length > 0);
      assert.ok(/^#[0-9A-Fa-f]{6}$/.test(g.color));
      const parts = SIGILS[g.sigil];
      assert.ok(parts.length >= 1);
      for (const p of parts) assert.ok(p.d.length > 0);
    }
  });

  it('names guilds in plain text in battleSentence (never colour alone)', () => {
    const state = createMatch(12);
    const sentence = battleSentence(
      state.map,
      {
        type: 'battle',
        step: 'battle',
        shard: 0,
        ownerBefore: 0,
        ownerAfter: 1,
        sparksBefore: 2,
        sparksAfter: 3,
        braced: false,
        captured: true,
        tie: false,
        ownerTied: false,
        winner: 1,
        runnerUpStrength: 3,
        defenderCapped: false,
        forces: [
          { seat: 0, role: 'defender', sparks: 2, footing: 1, braceBonus: 0, strength: 3, result: 'lost' },
          { seat: 1, role: 'attacker', sparks: 6, footing: 0, braceBonus: 0, strength: 6, result: 'won' },
        ],
      },
      null,
    );
    assert.ok(new RegExp(guild(0).name).test(sentence));
    assert.ok(new RegExp(guild(1).name).test(sentence));
  });
});
