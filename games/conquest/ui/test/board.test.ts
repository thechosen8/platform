// Render tests of the board and the panels that name guilds: what a screen reader is told per
// shard (T035), the one tab stop (T030), and guild identity without colour (T034, FR-016).
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { createMatch, emptyOrders, incomeBreakdownOf, ranking } from '@chosen8/conquest-rules';
import type { MatchState, ShardState } from '@chosen8/conquest-rules';
import { buildGeometry } from '../src/geometry.ts';
import { GUILDS, SIGILS, guild } from '../src/guilds.ts';
import { summarise } from '../src/planner.ts';
import type { ConquestSession, ScoreRow } from '../src/types.ts';
import { attrValues, cleanup, renderComponent, visibleText } from './render.ts';

after(cleanup);

const state = createMatch(12);
const haven = (seat: number): number => state.map.shards.find((d) => d.kind === 'haven' && d.reach === seat)?.id ?? -1;

/** The opening tag of each shard, by id. */
function shardTags(html: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const m of html.matchAll(/<g class="shard[^>]*data-shard-id="(\d+)"[^>]*>/g)) out.set(Number(m[1]), m[0]);
  return out;
}
const labelOf = (tag: string | undefined): string => attrValues(tag ?? '', 'aria-label')[0] ?? '';

/** How often a sigil's first path is drawn. */
const sigilCount = (html: string, seat: number): number => html.split(`d="${SIGILS[guild(seat).sigil][0]?.d}"`).length - 1;

function board(props: Record<string, unknown>): Promise<string> {
  return renderComponent('Board', { map: state.map, seed: state.seed, viewSeat: 0, me: 0, shards: state.shards, ...props });
}

describe('shard labels on the board (T035)', () => {
  it('says a planned Kindle once: the sparks on the shard now, then the Kindle and its total', async () => {
    const id = haven(0);
    const now = state.shards[id]?.sparks ?? 0;
    // What the match screen passes while planning: the preview numeral (sparks after kindling) and the Kindle.
    const shards: ShardState[] = state.shards.map((s, i) => (i === id ? { owner: s.owner, sparks: s.sparks + 2 } : s));
    const kindles = state.shards.map((_, i) => (i === id ? 2 : 0));
    const html = await board({ shards, kindles, interactive: true });
    const label = labelOf(shardTags(html).get(id));
    assert.ok(label.startsWith(`Your shard, ${now} sparks, Haven`), label);
    assert.ok(label.includes(`kindling +2 to make ${now + 2}`), label);
    assert.equal(label.includes(`${now + 2} sparks`), false, label);
    // The numeral drawn on the shard is the preview.
    assert.ok(new RegExp(`data-shard-id="${id}"[^>]*data-sparks="${now + 2}"`).test(html) || new RegExp(`data-sparks="${now + 2}"[^>]*data-shard-id="${id}"`).test(html));
  });

  it('says a planned Rekindle on its shard only, and marks Rekindle targets', async () => {
    const targets = [haven(3), haven(4)];
    const html = await board({ me: 0, targets, targetKind: 'rekindle', rekindle: haven(3), interactive: true });
    const tags = shardTags(html);
    const planned = labelOf(tags.get(haven(3)));
    assert.ok(planned.includes(', rekindling here, Rekindle target'), planned);
    assert.ok((tags.get(haven(3)) ?? '').includes('data-rekindle'), tags.get(haven(3)));
    const other = labelOf(tags.get(haven(4)));
    assert.ok(other.endsWith(', Rekindle target'), other);
    assert.equal(other.includes('rekindling here'), false, other);
    assert.equal([...tags.values()].filter((t) => t.includes('data-rekindle')).length, 1);
    // Without the prop nothing is said.
    const none = await board({ targets, targetKind: 'rekindle', interactive: true });
    assert.equal(none.includes('rekindling here'), false);
  });

  it('names the owner, the role and the Reach of every shard, and braces and drifts', async () => {
    const id = haven(0);
    const to = state.map.shards[id]?.links[0] ?? 0;
    const braced = state.shards.map((_, i) => i === haven(0));
    const html = await board({ braced, drifts: [{ from: id, to, count: 2 }], interactive: true });
    const tags = shardTags(html);
    assert.equal(tags.size, 48);
    assert.ok(labelOf(tags.get(id)).includes('braced, 1 drift planned'), labelOf(tags.get(id)));
    assert.ok(labelOf(tags.get(haven(5))).startsWith(`${guild(5).name} shard, 5 sparks, Haven of the ${guild(5).name} Reach`), labelOf(tags.get(haven(5))));
    for (const [sid, tag] of tags) assert.ok(/^(Your|Neutral|\w+) shard, \d+ sparks?, /.test(labelOf(tag)), `shard ${sid}: ${labelOf(tag)}`);
  });

  it('is one tab stop while interactive and none otherwise (T030)', async () => {
    const live = [...shardTags(await board({ interactive: true })).values()];
    assert.equal(live.filter((t) => t.includes('tabindex="0"')).length, 1);
    assert.equal(live.filter((t) => t.includes('tabindex="-1"')).length, 47);
    assert.ok(live.find((t) => t.includes('tabindex="0"'))?.includes(`data-shard-id="${haven(0)}"`), 'the tab stop starts on the player\'s Haven');
    const still = [...shardTags(await board({ interactive: false })).values()];
    assert.equal(still.filter((t) => t.includes('tabindex')).length, 0);
  });
});

describe('guild identity never rests on colour alone (T034, FR-016)', () => {
  it('gives each guild its own glyph: eight sigils, no two drawn alike', () => {
    const shapes = GUILDS.map((g) => SIGILS[g.sigil].map((p) => `${p.mode}:${p.d}`).join('|'));
    assert.equal(new Set(shapes).size, 8);
    assert.equal(new Set(GUILDS.map((g) => g.name)).size, 8);
    for (const s of shapes) assert.ok(s.length > 20, s);
  });

  it('the map draws the owner\'s sigil on every owned shard, in a shape that does not depend on the hue', async () => {
    // Seat 2 holds three shards, seat 6 two; the rest as at the start.
    const extra2 = state.map.shards[haven(2)]?.links ?? [];
    const extra6 = (state.map.shards[haven(6)]?.links ?? []).slice(0, 1);
    const shards: ShardState[] = state.shards.map((s, i) => (extra2.includes(i) ? { owner: 2, sparks: 1 } : extra6.includes(i) ? { owner: 6, sparks: 0 } : s));
    const html = await board({ shards });
    const plain = await board({ shards: state.shards.map(() => ({ owner: null, sparks: 1 })) });
    for (let seat = 0; seat < 8; seat++) {
      const owned = shards.filter((s) => s.owner === seat).length;
      // The sigils on a board nobody holds are the Reach labels on the rim: one per guild.
      assert.equal(sigilCount(plain, seat), 1, `rim sigil of seat ${seat}`);
      assert.equal(sigilCount(html, seat) - sigilCount(plain, seat), owned, `sigils on the shards of seat ${seat}`);
    }
    // A Dim shard keeps its sigil (seat 6's second shard has no sparks).
    assert.equal(shards.filter((s) => s.owner === 6).length, 2);
  });

  it('the map writes every guild\'s name beside its sigil on the rim of its Reach', async () => {
    const html = await board({});
    const names = [...html.matchAll(/<text class="guild-name[^"]*"[^>]*data-guild-name="(\d)"[^>]*>\s*(?:<!--[^>]*-->)*\s*<textPath[^>]*>([^<]+)<\/textPath>/g)].map((m) => [Number(m[1]), (m[2] ?? '').trim()] as const);
    assert.equal(names.length, 8, html.slice(html.indexOf('guild-names'), html.indexOf('guild-names') + 600));
    for (const [seat, name] of names) assert.equal(name, guild(seat).name);
    // Each name sits on the rim outside its own Haven: the arc's midpoint points the same way as the Haven.
    const geom = buildGeometry(state.map, state.seed, 0);
    for (let seat = 0; seat < 8; seat++) {
      const arc = new RegExp(`id="name-arc-${seat}" d="M(-?[\\d.]+) (-?[\\d.]+)A[^"]* (-?[\\d.]+) (-?[\\d.]+)"`).exec(html);
      assert.ok(arc, `arc of seat ${seat}`);
      const mid = { x: (Number(arc[1]) + Number(arc[3])) / 2, y: (Number(arc[2]) + Number(arc[4])) / 2 };
      const h = geom.shards[haven(seat)]?.c ?? { x: 0, y: 0 };
      const cos = (mid.x * h.x + mid.y * h.y) / (Math.hypot(mid.x, mid.y) * Math.hypot(h.x, h.y));
      assert.ok(cos > 0.98, `name of seat ${seat} is not by its Haven (cos ${cos})`);
      assert.ok(Math.hypot(mid.x, mid.y) > Math.hypot(h.x, h.y), `name of seat ${seat} is not outside its Haven`);
    }
  });

  it('the scoreboard shows sigil and name in every row', async () => {
    const rows: ScoreRow[] = ranking(state).map((p) => ({ seat: p.seat, place: p.place, glow: p.glow, shards: p.shards, gain: null, breakdown: null }));
    const html = await renderComponent('Scoreboard', { rows, me: 0 });
    const text = visibleText(html);
    for (let seat = 0; seat < 8; seat++) {
      assert.ok(text.includes(guild(seat).name), `${guild(seat).name} missing in the scoreboard`);
      assert.equal(sigilCount(html, seat), 1, `sigil of seat ${seat} in the scoreboard`);
    }
  });

  it('the end screen shows sigil and name in every row of the ranking', async () => {
    const over: MatchState = { ...state, tide: 16 };
    const session = {
      mode: 'play',
      me: 0,
      viewSeat: 0,
      state: over,
      phase: 'over',
      rules: over.params,
      orders: emptyOrders(),
      plan: summarise(over, 0, emptyOrders()),
      income: incomeBreakdownOf(over, 0),
    } as unknown as ConquestSession;
    const html = await renderComponent('EndScreen', { session, onrestart: () => {}, onleave: () => {} });
    const list = html.slice(html.indexOf('aria-label="Final ranking"'), html.indexOf('</ol>', html.indexOf('aria-label="Final ranking"')));
    const text = visibleText(`<ol ${list}`);
    for (let seat = 0; seat < 8; seat++) {
      assert.ok(text.includes(guild(seat).name), `${guild(seat).name} missing in the final ranking`);
      assert.equal(sigilCount(list, seat), 1, `sigil of seat ${seat} in the final ranking`);
    }
  });
});
