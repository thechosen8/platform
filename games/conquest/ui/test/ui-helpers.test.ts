import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { createMatch, emptyOrders, resolveTide } from '@chosen8/conquest-rules';
import { buildGeometry } from '../src/geometry.ts';
import { GUILDS, guild } from '../src/guilds.ts';
import { attempt, setBrace, setKindle, summarise } from '../src/planner.ts';
import { buildSteps, tollWindow } from '../src/playback.ts';

// Found from this file's own location, not the working directory.
const uiSrcDir = resolve(import.meta.dirname, '..', 'src');

describe('@chosen8/conquest-ui extracted helpers', () => {
  it('builds finite geometry for all 48 shards', () => {
    const state = createMatch(42);
    const geom = buildGeometry(state.map, state.seed, 0);
    assert.equal(geom.shards.length, 48);
    for (const s of geom.shards) {
      assert.ok(Number.isFinite(s.c.x) && Number.isFinite(s.c.y));
    }
  });

  it('defines 8 distinct guilds with unique names, colours and sigils', () => {
    assert.equal(GUILDS.length, 8);
    const names = new Set(Array.from({ length: 8 }, (_, i) => guild(i).name));
    const colors = new Set(Array.from({ length: 8 }, (_, i) => guild(i).color));
    const sigils = new Set(Array.from({ length: 8 }, (_, i) => guild(i).sigil));
    assert.equal(names.size, 8);
    assert.equal(colors.size, 8);
    assert.equal(sigils.size, 8);
  });

  it('plans valid kindle and brace orders and summarises remaining income', () => {
    const state = createMatch(7);
    const owned = state.shards.findIndex((s) => s.owner === 0);
    assert.ok(owned >= 0);

    const k = attempt(state, 0, setKindle(emptyOrders(), owned, 1));
    assert.equal(k.ok, true);
    if (!k.ok) return;

    const b = attempt(state, 0, setBrace(k.orders, owned, true));
    assert.equal(b.ok, true);
    if (!b.ok) return;

    const sum = summarise(state, 0, b.orders);
    assert.equal(sum.actions, 1);
    assert.ok(sum.left < sum.income);
  });

  it('turns a resolved Tide into playback steps and keeps tollWindow inside [0, 1]', () => {
    const before = createMatch(99);
    const allOrders = Array.from({ length: 8 }, () => emptyOrders());
    const { events } = resolveTide(before, allOrders);
    const steps = buildSteps(before, events, 0);
    assert.ok(steps.length >= 1);

    for (let n = 1; n <= 8; n++) {
      for (let i = 0; i < n; i++) {
        const w = tollWindow(i, n);
        assert.ok(w.start >= 0 && w.start < w.end && w.end <= 1.0001);
      }
    }
  });

  it('never imports from apps/*, session.svelte, or @chosen8/conquest-bots', () => {
    const files = readdirSync(uiSrcDir, { withFileTypes: true })
      .filter((e) => e.isFile() && (e.name.endsWith('.ts') || e.name.endsWith('.svelte')))
      .map((e) => e.name);
    assert.ok(files.length >= 15);
    const forbidden = [/from\s+['"][^'"]*apps\//, /from\s+['"][^'"]*session\.svelte/, /from\s+['"]@chosen8\/conquest-bots['"]/];
    for (const file of files) {
      const text = readFileSync(join(uiSrcDir, file), 'utf8');
      for (const pattern of forbidden) {
        assert.equal(pattern.test(text), false, `${file} matches forbidden import ${pattern}`);
      }
    }
  });
});
