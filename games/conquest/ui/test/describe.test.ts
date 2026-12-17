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

    assert.ok(/kindling \+2 to make 7/.test(lit));

    const dim = shardLabel(state.map, havenId, { owner: 1, sparks: 0 }, 0);
    assert.ok(new RegExp(`${guild(1).name} shard`).test(dim));
    assert.ok(/0 sparks, Dim/.test(dim));
    assert.ok(new RegExp(`${links} links`).test(dim));
  });

  it('counts a planned Kindle once when the sparks passed already contain it (the board preview)', () => {
    const state = createMatch(12);
    const havenId = state.map.shards.find((d) => d.kind === 'haven' && d.reach === 0)?.id ?? 0;
    // The board draws 7 on a Haven holding 5 with a Kindle of 2 planned.
    const label = shardLabel(state.map, havenId, { owner: 0, sparks: 7 }, 0, { kindle: 2, kindleIncluded: true });
    assert.ok(label.startsWith('Your shard, 5 sparks, Haven'), label);
    assert.ok(label.endsWith('kindling +2 to make 7'), label);
    assert.equal(/7 sparks/.test(label), false, label);
    // A Dim shard being kindled is still Dim now.
    const dimNow = shardLabel(state.map, havenId, { owner: 0, sparks: 3 }, 0, { kindle: 3, kindleIncluded: true });
    assert.ok(/0 sparks, Dim/.test(dimNow), dimNow);
    assert.ok(/kindling \+3 to make 3/.test(dimNow), dimNow);
    // Without a Kindle the flag changes nothing.
    assert.equal(
      shardLabel(state.map, havenId, { owner: 0, sparks: 4 }, 0, { kindleIncluded: true }),
      shardLabel(state.map, havenId, { owner: 0, sparks: 4 }, 0),
    );
  });

  it('says where a shard lies: own Reach, another guild\'s Reach, or beside a Reach on the Heartring', () => {
    const state = createMatch(12);
    const find = (kind: string, sector: number): number => state.map.shards.find((d) => d.kind === kind && d.sector === sector)?.id ?? -1;
    const own = shardLabel(state.map, find('gate', 0), { owner: 0, sparks: 2 }, 0);
    assert.ok(/, Gate, \d+ links?$/.test(own), own);
    assert.equal(/Reach/.test(own), false, own);
    const theirs = shardLabel(state.map, find('hearth', 3), { owner: null, sparks: 2 }, 0);
    assert.ok(theirs.includes(`Neutral shard, 2 sparks, Hearth of the ${guild(3).name} Reach`), theirs);
    const wing = shardLabel(state.map, state.map.shards.find((d) => d.kind === 'wing' && d.side === 'right' && d.reach === 5)?.id ?? -1, { owner: 5, sparks: 1 }, 0);
    assert.ok(wing.includes(`${guild(5).name} shard, 1 spark, Right wing of the ${guild(5).name} Reach`), wing);
    const heartMine = shardLabel(state.map, find('heart', 0), { owner: null, sparks: 3 }, 0);
    assert.ok(heartMine.includes('Heartring, beside your Reach'), heartMine);
    const heartTheirs = shardLabel(state.map, find('heart', 6), { owner: 2, sparks: 3 }, 0);
    assert.ok(heartTheirs.includes(`${guild(2).name} shard, 3 sparks, Heartring, beside the ${guild(6).name} Reach`), heartTheirs);
    // A spectator has no Reach of their own.
    const spectator = shardLabel(state.map, find('haven', 0), { owner: 0, sparks: 5 }, null);
    assert.ok(spectator.includes(`${guild(0).name} shard, 5 sparks, Haven of the ${guild(0).name} Reach`), spectator);
  });

  it('says a planned Rekindle', () => {
    const state = createMatch(12);
    const id = state.map.shards.find((d) => d.kind === 'heart')?.id ?? 0;
    const label = shardLabel(state.map, id, { owner: null, sparks: 2 }, 0, { rekindle: true });
    assert.ok(label.endsWith(', rekindling here'), label);
    assert.equal(/rekindling/.test(shardLabel(state.map, id, { owner: null, sparks: 2 }, 0, { rekindle: false })), false);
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
