// End-to-end check of the Lanternreach demo in the installed Microsoft Edge (headless).
// Builds nothing: run `bun run demo:build` first. Starts `vite preview` on 127.0.0.1:5180,
// plays full matches through the interface (by pointer, by keyboard only, on a phone, with reduced
// motion), watches a bot match, takes screenshots into apps/demo/.shots/ (not committed), and fails
// on any console error or uncaught exception.
//
//   bun run demo:verify                         every scenario, on a random sky (the seed is printed)
//   bun run demo:verify -- --seed 12345         the same run again on that sky
//   node apps/demo/scripts/verify.ts phone --seed 12345      one scenario
//
// Scenarios: desktop, keyboard, rekindle, phone, reduced, sizes. The seed can also come from the
// environment (VERIFY_SEED). The rekindle scenario always plays its own fixed sky (see REKINDLE).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import type { Browser, Page } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, '..');
const rootDir = resolve(appDir, '..', '..');
const shots = join(appDir, '.shots');
const BASE = 'http://127.0.0.1:5180/';
mkdirSync(shots, { recursive: true });

const SCENARIOS = ['desktop', 'keyboard', 'rekindle', 'phone', 'reduced', 'sizes'] as const;

function readArgs(): { which: string; seed: number } {
  const argv = process.argv.slice(2);
  let which = 'all';
  let raw: string | undefined = process.env['VERIFY_SEED'];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === '--') continue;
    if (a === '--seed') raw = argv[++i];
    else if (a.startsWith('--seed=')) raw = a.slice('--seed='.length);
    else if (a === 'all' || (SCENARIOS as readonly string[]).includes(a)) which = a;
    else throw new Error(`verify: unknown argument "${a}" (scenarios: all, ${SCENARIOS.join(', ')}; option: --seed <number>)`);
  }
  if (raw === undefined || raw === '') return { which, seed: 1 + Math.floor(Math.random() * 0x7ffffffe) };
  if (!/^\d{1,10}$/.test(raw) || Number(raw) > 0xffffffff) throw new Error(`verify: the seed must be a whole number up to 4294967295, got "${raw}"`);
  return { which, seed: Number(raw) };
}
const { which, seed: SEED } = readArgs();
/** The demo with a chosen sky: the page reads `?seed=`. */
const urlFor = (seed: number): string => `${BASE}?seed=${seed}`;

const problems: string[] = [];
const log = (...a: unknown[]): void => console.log('[verify]', ...a);

function watchErrors(page: Page, label: string): void {
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`${label} console error: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`${label} uncaught: ${e.message}`));
}

async function startServer(): Promise<{ stop: () => void }> {
  const vite = [
    join(appDir, 'node_modules', 'vite', 'bin', 'vite.js'),
    join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js'),
  ].find((p) => existsSync(p));
  if (!vite) throw new Error('Could not locate vite/bin/vite.js in app or root node_modules');
  const child = spawn(process.execPath, [vite, 'preview', '--host', '127.0.0.1', '--port', '5180', '--strictPort'], {
    cwd: appDir,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  log(`preview server pid ${child.pid}`);
  await new Promise<void>((ok, fail) => {
    const timer = setTimeout(() => fail(new Error('preview server did not start')), 20000);
    const onData = (b: Buffer): void => {
      if (b.toString().includes('5180')) {
        clearTimeout(timer);
        ok();
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', (b: Buffer) => process.stderr.write(b));
    child.on('exit', (code) => fail(new Error(`preview exited ${code}`)));
  });
  return { stop: () => child.kill() };
}

interface ShardInfo {
  id: number;
  owner: string;
  sparks: number;
  links: number[];
}

async function readShards(page: Page): Promise<ShardInfo[]> {
  return page.$$eval('[data-shard-id]', (els) =>
    els.map((e) => {
      const d = (e as HTMLElement | SVGElement).dataset;
      return { id: Number(d['shardId']), owner: d['owner'] ?? 'none', sparks: Number(d['sparks']), links: (d['links'] ?? '').split(',').map(Number) };
    }),
  );
}

const phase = (page: Page, p: string, timeout = 60000) => page.waitForSelector(`.match[data-phase="${p}"]`, { timeout });
const shard = (page: Page, id: number) => page.locator(`.match .map [data-shard-id="${id}"]`);


async function expectSeed(page: Page, seed: number, label: string): Promise<void> {
  const got = await page.getAttribute('.match', 'data-seed');
  if (got !== String(seed)) throw new Error(`${label}: asked for sky ${seed}, the match runs on ${got}`);
}

/** Open the demo on a sky and start a match by pointer. */
async function startMatch(page: Page, seed: number, label: string): Promise<void> {
  await page.goto(urlFor(seed));
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await phase(page, 'plan');
  await expectSeed(page, seed, label);
}

/** Texts of the planned-order chips, e.g. "Kindle +2 · your Haven". */
async function orderChips(page: Page): Promise<string[]> {
  const all = await page.locator('ul[aria-label="Planned orders"] li:has(button) > span').allTextContents();
  return all.map((t) => t.replace(/\s+/g, ' ').trim());
}

/** Plan Kindle + Drift by clicking shards. Returns a description, or null if no drift was possible. */
async function manualOrders(page: Page, kindle: number): Promise<string | null> {
  const shards = await readShards(page);
  const mine = shards.filter((s) => s.owner === '0').sort((a, b) => b.sparks - a.sparks);
  for (const m of mine) {
    const target = m.links.map((id) => shards[id]).find((t) => t && t.owner !== '0');
    if (!target) continue;
    await shard(page, m.id).click();
    for (let i = 0; i < kindle; i++) {
      const plus = page.getByRole('button', { name: 'Kindle one more' });
      if (await plus.isEnabled()) await plus.click();
    }
    await shard(page, target.id).click();
    const n = (await orderChips(page)).length;
    if (n > 0) return `kindle ${kindle} on ${m.id}, drift ${m.id} -> ${target.id} (${n} order chips)`;
  }
  return null;
}

// ------------------------------------------------------------------------------------ keyboard

interface Focus {
  shard: number | null;
  label: string;
}

/** Keyboard driver: every action is a key press, and the presses are counted. */
function keys(page: Page) {
  let presses = 0;
  const active = (): Promise<Focus> =>
    page.evaluate(() => {
      const a = document.activeElement as (HTMLElement & SVGElement) | null;
      if (!a || a === document.body) return { shard: null as number | null, label: '' };
      const id = a.getAttribute('data-shard-id');
      return { shard: id === null ? null : Number(id), label: (a.getAttribute('aria-label') ?? a.textContent ?? '').replace(/\s+/g, ' ').trim() };
    });
  const press = async (key: string): Promise<void> => {
    presses++;
    await page.keyboard.press(key);
  };
  const matches = (label: string, want: string | RegExp): boolean => (typeof want === 'string' ? label === want : want.test(label));
  /** Tab (or Shift+Tab) until the focus is on the control with this label. */
  const tabTo = async (want: string | RegExp, key = 'Tab', max = 80): Promise<number> => {
    for (let n = 0; n <= max; n++) {
      if (matches((await active()).label, want)) return n;
      await press(key);
    }
    throw new Error(`keyboard: "${String(want)}" not reachable with ${key}`);
  };
  /** Tab until the focus is on a shard of the map; the map must be one tab stop. */
  const tabToBoard = async (): Promise<number> => {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    let tabs = 0;
    while ((await active()).shard === null) {
      await press('Tab');
      if (++tabs > 40) throw new Error('keyboard: Tab never reached the board');
    }
    const stops = await page.locator('.match .map [data-shard-id][tabindex="0"]').count();
    if (stops !== 1) throw new Error(`keyboard: expected one board tab stop, found ${stops}`);
    const here = (await active()).shard as number;
    // One more Tab leaves the map: the other 47 shards are not tab stops.
    await press('Tab');
    if ((await active()).shard !== null) throw new Error('keyboard: a second Tab stayed on the map');
    await press('Shift+Tab');
    if ((await active()).shard !== here) throw new Error("keyboard: Shift+Tab did not return to the map's tab stop");
    return here;
  };
  const centre = async (id: number): Promise<{ x: number; y: number }> => {
    const b = await page.locator(`.match .map [data-shard-id="${id}"] .hit`).boundingBox();
    if (!b) throw new Error(`keyboard: shard ${id} has no box`);
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  /** Walk the focus to a shard with the arrow keys: the arrow of the larger offset first, the other when that does not help. */
  const arrowTo = async (target: number, max = 12): Promise<string[]> => {
    const path: string[] = [];
    const seen = new Set<number>();
    for (let i = 0; i < max; i++) {
      const cur = (await active()).shard;
      if (cur === target) return path;
      if (cur === null) throw new Error('keyboard: focus left the board while using arrows');
      seen.add(cur);
      const a = await centre(cur);
      const b = await centre(target);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const horizontal = dx > 0 ? 'ArrowRight' : 'ArrowLeft';
      const vertical = dy > 0 ? 'ArrowDown' : 'ArrowUp';
      const order = Math.abs(dx) > Math.abs(dy) ? [horizontal, vertical] : [vertical, horizontal];
      let moved = false;
      for (const key of order) {
        await press(key);
        const now = (await active()).shard;
        if (now !== null && now !== cur && !seen.has(now)) {
          path.push(key.replace('Arrow', ''));
          moved = true;
          break;
        }
        // Not useful: go back to where we were before trying the other arrow.
        if (now !== cur && now !== null) await page.locator(`.match .map [data-shard-id="${cur}"]`).focus();
      }
      if (!moved) throw new Error(`keyboard: stuck on shard ${cur} on the way to ${target} (${path.join(' ')})`);
    }
    if ((await active()).shard !== target) throw new Error(`keyboard: arrows did not reach shard ${target} in ${max} presses (${path.join(' ')})`);
    return path;
  };
  return { active, press, tabTo, tabToBoard, arrowTo, count: () => presses };
}
type Keys = ReturnType<typeof keys>;

const pressed = (page: Page, id: number) => page.getAttribute(`.match .map [data-shard-id="${id}"]`, 'aria-pressed');
const shardLabelOf = async (page: Page, id: number): Promise<string> => (await page.getAttribute(`.match .map [data-shard-id="${id}"]`, 'aria-label')) ?? '';
const phaseNow = (page: Page) => page.getAttribute('.match', 'data-phase');

/** After Lock in: get through playback and a Bell with the keyboard (Skip, Continue) until planning or the end. */
async function keyboardResolve(page: Page, kb: Keys): Promise<void> {
  for (let guard = 0; guard < 200; guard++) {
    const p = await phaseNow(page);
    if (p === 'plan' || p === 'over') return;
    const want = p === 'bell' && (await page.getByRole('button', { name: 'Continue' }).count()) > 0 ? 'Continue' : 'Skip';
    try {
      await kb.tabTo(want);
      await kb.press('Enter');
    } catch (e) {
      // The phase moved on while tabbing (the button went away): look again. Anything else is a failure.
      if ((await phaseNow(page)) === p && (await page.getByRole('button', { name: want }).count()) > 0) throw e;
    }
    await page.waitForTimeout(80);
  }
  throw new Error('keyboard: the Tide did not resolve');
}

/**
 * A full match without a pointer (T028, SC-006): Tab, arrows, Enter, the letter shortcuts and the
 * tray's controls. Tide 1 checks the effect of K, D and B, the Drift amount and removing an order;
 * Tide 2 keeps a Brace; every later Tide is planned with Suggest, still by keyboard.
 */
async function keyboard(browser: Browser): Promise<void> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  watchErrors(page, 'keyboard');
  // Proof that no pointer is used: count every pointer, mouse and touch press the page receives.
  await page.addInitScript(() => {
    const w = window as unknown as { __pointerPresses: number };
    w.__pointerPresses = 0;
    for (const t of ['pointerdown', 'mousedown', 'touchstart']) window.addEventListener(t, () => w.__pointerPresses++, true);
  });
  await page.goto(urlFor(SEED));
  await page.evaluate(() => document.fonts.ready);
  const kb = keys(page);
  await kb.tabTo('Play');
  await kb.press('Enter');
  await phase(page, 'plan');
  await expectSeed(page, SEED, 'keyboard');

  // ---- Tide 1: the letter shortcuts, each with its effect.
  const start = await kb.tabToBoard();
  const shards = await readShards(page);
  if (shards[start]?.owner !== '0') throw new Error(`keyboard: the board's tab stop ${start} is not the player's shard`);
  const before = shards[start]?.sparks ?? 0;

  await kb.press('k');
  if (!(await orderChips(page)).some((o) => o.startsWith('Kindle +1 '))) throw new Error('keyboard: K did not plan a Kindle of 1');
  if ((await pressed(page, start)) !== 'true') throw new Error('keyboard: K did not select the shard');
  await kb.press('K');
  if (!(await orderChips(page)).some((o) => o.startsWith('Kindle +2 '))) throw new Error('keyboard: a second K did not make the Kindle 2');
  const kindled = await shardLabelOf(page, start);
  if (!kindled.includes(`${before} spark`) || !kindled.includes(`kindling +2 to make ${before + 2}`)) throw new Error(`keyboard: the shard's label does not say the Kindle once: "${kindled}"`);

  await kb.press('d');
  if ((await pressed(page, start)) !== 'true') throw new Error('keyboard: D on the selected shard deselected it');
  if ((await orderChips(page)).some((o) => o.startsWith('Drift'))) throw new Error('keyboard: D on the selected shard planned a drift');

  await kb.press('b');
  if (!(await orderChips(page)).some((o) => o.startsWith('Brace '))) throw new Error('keyboard: B did not plan a Brace');
  if (!(await shardLabelOf(page, start)).includes('braced')) throw new Error("keyboard: the braced shard's label does not say so");
  await kb.press('b');
  if ((await orderChips(page)).some((o) => o.startsWith('Brace '))) throw new Error('keyboard: a second B did not lift the Brace');

  await kb.press('Escape');
  if ((await pressed(page, start)) !== 'false') throw new Error('keyboard: Escape did not deselect');
  await kb.press('Enter');
  if ((await pressed(page, start)) !== 'true') throw new Error('keyboard: Enter did not select');
  await kb.press(' ');
  if ((await pressed(page, start)) !== 'false') throw new Error('keyboard: Space did not deselect');
  await kb.press('d');
  if ((await pressed(page, start)) !== 'true') throw new Error('keyboard: D on an own shard did not select it as the origin');

  // Arrows to a linked shard the player does not hold, then D drifts there.
  const target = (shards[start]?.links ?? []).map((id) => shards[id]).find((t) => t && t.owner !== '0');
  if (!target) throw new Error('keyboard: no drift target next to the start shard');
  const path = await kb.arrowTo(target.id);
  await kb.press('d');
  const drift = (await orderChips(page)).find((o) => o.startsWith('Drift '));
  if (!drift) throw new Error('keyboard: D on a linked shard did not plan a drift');
  if ((await kb.active()).shard !== target.id) throw new Error('keyboard: the focus left the drift target');
  const amount = Number(/^Drift (\d+)/.exec(drift)?.[1]);

  // The Drift amount, from the tray's stepper.
  await kb.tabTo('Drift one fewer');
  await kb.press('Enter');
  const fewer = (await orderChips(page)).find((o) => o.startsWith('Drift '));
  if (amount < 2 || !fewer?.startsWith(`Drift ${amount - 1} `)) throw new Error(`keyboard: "Drift one fewer" did not change ${amount} to ${amount - 1} (${fewer})`);
  await kb.tabTo('Drift one more');
  await kb.press('Enter');
  if (!(await orderChips(page)).some((o) => o.startsWith(`Drift ${amount} `))) throw new Error(`keyboard: "Drift one more" did not bring the drift back to ${amount}`);

  // Removing an order: the Kindle goes, the drift stays, and the focus stays in the tray.
  // (The drift first comes down to what the shard holds without the Kindle, or the rules refuse.)
  await kb.tabTo('Drift one fewer', 'Shift+Tab');
  for (let n = amount; n > Math.max(1, before - 1); n--) await kb.press('Enter');
  await kb.tabTo(/^Remove kindle on /);
  await kb.press('Enter');
  const left = await orderChips(page);
  if (left.some((o) => o.startsWith('Kindle'))) throw new Error('keyboard: removing the Kindle left it planned');
  if (!left.some((o) => o.startsWith('Drift '))) throw new Error('keyboard: removing the Kindle also removed the drift');
  if ((await kb.active()).label !== 'Planned orders') throw new Error(`keyboard: after removing an order the focus is on "${(await kb.active()).label}", not on the list of orders`);

  const tabs = await kb.tabTo('Lock in');
  await page.screenshot({ path: join(shots, '15-keyboard-tide.png') });
  await kb.press('Enter');
  await phase(page, 'playback', 10000);
  log(
    `keyboard Tide 1: Tab to shard ${start}; K, K (Kindle +2), D (stays selected), B, B (Brace on and off), Escape, Enter, Space, D (origin); arrows ${path.join(' ')} to ${target.id}; D (${drift}); Drift one fewer, one more; Remove kindle; Tab x${tabs} to Lock in; Enter`,
  );
  await keyboardResolve(page, kb);

  // ---- Tide 2: a Brace that stays (from the map with B, then off and on again with the tray's toggle), then the first Bell.
  let tides = 1;
  if ((await phaseNow(page)) === 'plan') {
    const home = await kb.tabToBoard();
    await kb.press('b');
    const braces = (await orderChips(page)).filter((o) => o.startsWith('Brace '));
    if (braces.length !== 1) throw new Error('keyboard: B on the map did not plan the Brace of Tide 2');
    await kb.tabTo('Brace');
    await kb.press(' ');
    if ((await orderChips(page)).some((o) => o.startsWith('Brace '))) throw new Error("keyboard: the tray's Brace toggle did not lift the Brace");
    await kb.press('Enter');
    if (!(await orderChips(page)).some((o) => o.startsWith('Brace '))) throw new Error("keyboard: the tray's Brace toggle did not brace");
    await kb.tabTo('Lock in');
    await kb.press('Enter');
    tides++;
    log(`keyboard Tide 2: Tab to shard ${home}, B (${braces[0]}), Tab to the Brace toggle, Space (off), Enter (on), Tab to Lock in, Enter`);
    await keyboardResolve(page, kb);
  }

  // ---- Every later Tide: Suggest and Lock in, by keyboard.
  for (let guard = 0; guard < 40 && (await phaseNow(page)) === 'plan'; guard++) {
    await kb.tabTo('Suggest');
    await kb.press('Enter');
    await kb.tabTo('Lock in');
    await kb.press('Enter');
    tides++;
    await keyboardResolve(page, kb);
  }
  await phase(page, 'over', 5000);
  const total = Number(await page.getAttribute('.match', 'data-tide'));
  if (tides !== total) throw new Error(`keyboard: planned ${tides} Tides, the match has ${total}`);
  const pointer = await page.evaluate(() => (window as unknown as { __pointerPresses: number }).__pointerPresses);
  if (pointer !== 0) throw new Error(`keyboard: ${pointer} pointer presses reached the page in the keyboard-only match`);
  const ranking = await endSummary(page);
  log(`keyboard-only full match: ${tides} Tides, ${kb.count()} key presses, 0 pointer presses; winner row: ${ranking[0]}`);
  await ctx.close();
}

/**
 * Rekindle by keyboard. An idle player on this sky has lost every shard after Tide 7 (found by
 * playing the rules and the demo's bots with empty orders over seeds 1 to 1500), and a Rekindle on
 * shard 2 then takes hold. If the bots change and this stops being true, search again.
 */
const REKINDLE = { seed: 753, target: 2, by: 7 };

async function rekindle(browser: Browser): Promise<void> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  watchErrors(page, 'rekindle');
  await page.goto(urlFor(REKINDLE.seed));
  await page.evaluate(() => document.fonts.ready);
  const kb = keys(page);
  await kb.tabTo('Play');
  await kb.press('Enter');
  await phase(page, 'plan');
  await expectSeed(page, REKINDLE.seed, 'rekindle');
  const adrift = async (): Promise<boolean> => (await page.locator('.tray .adrift').count()) > 0;
  let idle = 0;
  while (!(await adrift())) {
    if (idle >= REKINDLE.by + 2 || (await phaseNow(page)) !== 'plan') throw new Error(`rekindle: on sky ${REKINDLE.seed} an idle player is not Adrift after ${idle} Tides (did the bots change? see REKINDLE)`);
    await kb.tabTo('Lock in');
    await kb.press('Enter');
    idle++;
    await keyboardResolve(page, kb);
  }
  const told = ((await page.textContent('.tray .adrift')) ?? '').replace(/\s+/g, ' ').trim();
  const first = await kb.tabToBoard();
  if ((await page.locator('.match .map .target-ring.rekindle').count()) === 0) throw new Error('rekindle: no Rekindle target is marked on the map');
  // The other letters do nothing while Adrift.
  for (const key of ['k', 'b', 'd']) await kb.press(key);
  if ((await orderChips(page)).length > 0 || (await page.locator('.tray .sel-title').count()) > 0) throw new Error('rekindle: K, B or D planned something while Adrift');
  const path = await kb.arrowTo(REKINDLE.target);
  await kb.press('r');
  const planned = ((await page.textContent('.tray .sel-title')) ?? '').trim();
  if (!planned.startsWith('Rekindle on ')) throw new Error(`rekindle: R did not plan a Rekindle (tray says "${planned}")`);
  const label = await shardLabelOf(page, REKINDLE.target);
  if (!label.includes('rekindling here')) throw new Error(`rekindle: the shard's label does not say the Rekindle: "${label}"`);
  if ((await page.locator('.match .map [data-rekindle]').count()) !== 1) throw new Error('rekindle: the planned Rekindle is not marked on exactly one shard');
  await kb.press('r');
  if ((await page.locator('.tray .sel-title').count()) !== 1) throw new Error('rekindle: a second R took the Rekindle back');
  await page.screenshot({ path: join(shots, '18-keyboard-rekindle.png') });
  await kb.tabTo('Lock in');
  await kb.press('Enter');
  await keyboardResolve(page, kb);
  const owner = (await readShards(page))[REKINDLE.target]?.owner;
  if (owner !== '0') throw new Error(`rekindle: after the Rekindle, shard ${REKINDLE.target} belongs to ${owner}`);
  log(`keyboard Rekindle (sky ${REKINDLE.seed}): Adrift after ${idle} idle Tides ("${told}"); Tab to shard ${first}, K B D (nothing), arrows ${path.join(' ') || 'none'} to ${REKINDLE.target}, R ("${planned}"), R (kept), Lock in; back on the map on shard ${REKINDLE.target}`);
  await ctx.close();
}

// ------------------------------------------------------------------------------------ phone

/** Phone: every shard's hit area must be at least 44 px and receive taps at its centre and 21 px out. */
async function measureTapTargets(page: Page): Promise<{ min: number; minId: number; count: number }> {
  const ids = (await readShards(page)).map((s) => s.id);
  let min = Infinity;
  let minId = -1;
  const failures: string[] = [];
  for (const id of ids) {
    const r = await page.evaluate((sid) => {
      const g = document.querySelector(`.match .map [data-shard-id="${sid}"]`);
      const hit = g?.querySelector('.hit');
      if (!g || !hit) return null;
      hit.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const b = hit.getBoundingClientRect();
      const cx = b.left + b.width / 2;
      const cy = b.top + b.height / 2;
      const probes: Array<[number, number]> = [
        [0, 0],
        [21, 0],
        [-21, 0],
        [0, 21],
        [0, -21],
      ];
      const stolen = probes
        .map(([dx, dy]) => {
          const el = document.elementFromPoint(cx + dx, cy + dy);
          const got = el?.closest('[data-shard-id]')?.getAttribute('data-shard-id');
          return got === String(sid) ? null : `${dx},${dy}->${got ?? el?.tagName ?? 'nothing'}`;
        })
        .filter((x) => x !== null);
      return { w: b.width, h: b.height, stolen, kind: g.getAttribute('data-kind') };
    }, id);
    if (!r) {
      failures.push(`shard ${id}: not found`);
      continue;
    }
    const size = Math.min(r.w, r.h);
    if (size < min) {
      min = size;
      minId = id;
    }
    if (size < 44) failures.push(`shard ${id} (${r.kind}) hit area ${size.toFixed(1)} px`);
    if (r.stolen.length) failures.push(`shard ${id} (${r.kind}) taps go elsewhere: ${r.stolen.join(' ')}`);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  if (failures.length) throw new Error(`tap targets: ${failures.slice(0, 6).join('; ')}`);
  return { min, minId, count: ids.length };
}

/** Phone: a tap on the centre of the Heartring zooms the map in on it, a second tap zooms back out (T029). */
async function heartringZoom(page: Page): Promise<string> {
  const centre = page.locator('.match .map .heart-zoom');
  if ((await centre.count()) !== 1) throw new Error('Heartring zoom: the map has no tap area at its centre');
  const heart = (await page.$$eval('.match .map [data-kind="heart"]', (els) => els.map((e) => Number(e.getAttribute('data-shard-id')))))[0];
  if (heart === undefined) throw new Error('Heartring zoom: no Heartring shard found');
  const read = () =>
    page.evaluate((hid) => {
      const zone = document.querySelector('.match .map .heart-zoom') as SVGCircleElement;
      const z = zone.getBoundingClientRect();
      const cx = z.left + z.width / 2;
      const cy = z.top + z.height / 2;
      const top = document.elementFromPoint(cx, cy);
      const h = (document.querySelector(`.match .map [data-shard-id="${hid}"] .hit`) as SVGCircleElement).getBoundingClientRect();
      // No hit circle of a shard may reach into the centre's circle.
      let overlap = 0;
      for (const c of document.querySelectorAll('.match .map [data-shard-id] .hit')) {
        const b = c.getBoundingClientRect();
        const d = Math.hypot(b.left + b.width / 2 - cx, b.top + b.height / 2 - cy);
        overlap = Math.max(overlap, z.width / 2 + b.width / 2 - d);
      }
      return { size: Math.min(z.width, z.height), cx, cy, onTop: top === zone, heartHit: h.width, overlap, vw: window.innerWidth, vh: window.innerHeight };
    }, heart);
  await centre.scrollIntoViewIfNeeded();
  const a = await read();
  if (a.size < 44) throw new Error(`Heartring zoom: the centre's tap area is ${a.size.toFixed(1)} px, under 44`);
  if (!a.onTop) throw new Error("Heartring zoom: something lies over the centre's tap area");
  if (a.overlap > 0.5) throw new Error(`Heartring zoom: a shard's tap area reaches ${a.overlap.toFixed(1)} px into the centre's`);
  const corner = page.locator('.match .map .zoom-heart');
  await centre.tap();
  await page.waitForSelector('.match .map .zoom-heart[aria-pressed="true"]', { timeout: 3000 });
  await page.waitForTimeout(150);
  const b = await read();
  const grew = b.heartHit / a.heartHit;
  if (grew < 1.2 || grew > 1.3) throw new Error(`Heartring zoom: a tap on the centre changed the Heartring's size by x${grew.toFixed(2)}, expected x1.25`);
  if (Math.abs(b.cx - b.vw / 2) > 24 || b.cy < 0.2 * b.vh || b.cy > 0.8 * b.vh) throw new Error(`Heartring zoom: after zooming the centre is at ${Math.round(b.cx)},${Math.round(b.cy)} in a ${b.vw}x${b.vh} screen`);
  await page.screenshot({ path: join(shots, '19-phone-heartring-zoom.png') });
  // The zoomed Heartring still gives every shard its own tap area.
  const zoomed = await measureTapTargets(page);
  await centre.scrollIntoViewIfNeeded();
  await centre.tap();
  await page.waitForSelector('.match .map .zoom-heart[aria-pressed="false"]', { timeout: 3000 });
  await page.waitForTimeout(150);
  const c = await read();
  if (Math.abs(c.heartHit - a.heartHit) > 0.5) throw new Error('Heartring zoom: a second tap did not zoom back out');
  // The corner button is the second way in (keyboard and assistive technology).
  await page.evaluate(() => window.scrollTo(0, 0));
  await corner.tap();
  await page.waitForSelector('.match .map .heart-zoom[data-zoomed="true"]', { timeout: 3000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await corner.tap();
  await page.waitForSelector('.match .map .heart-zoom[data-zoomed="false"]', { timeout: 3000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  return `centre tap area ${a.size.toFixed(0)} px; Heartring hit area ${a.heartHit.toFixed(1)} -> ${b.heartHit.toFixed(1)} px (x${grew.toFixed(2)}), smallest hit area while zoomed ${zoomed.min.toFixed(1)} px; second tap and the corner button zoom back`;
}

/**
 * While playback is live, every battle chip must receive a tap at its own centre. The page waits
 * for the chips and probes them in the same task, so the result does not depend on timing.
 */
async function chipsReceiveTaps(page: Page): Promise<{ chips: number; covered: string[]; live: boolean }> {
  return page.evaluate(async () => {
    const t0 = performance.now();
    while (document.querySelectorAll('.match .map [data-battle-shard]').length === 0) {
      if (performance.now() - t0 > 20000) return { chips: 0, covered: ['no battle chips appeared'], live: false };
      await new Promise((r) => requestAnimationFrame(r));
    }
    const covered: string[] = [];
    const chips = [...document.querySelectorAll('.match .map [data-battle-shard]')];
    for (const chip of chips) {
      chip.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const b = (chip.querySelector('.chip-bg, .marker-bg') ?? chip).getBoundingClientRect();
      const el = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      if (el?.closest('[data-battle-shard]') !== chip) {
        const other = el?.closest('[data-battle-shard]');
        covered.push(
          `chip at shard ${chip.getAttribute('data-battle-shard')} (${chip.getAttribute('data-chip')}) is under ${other ? `the chip of shard ${other.getAttribute('data-battle-shard')}` : `<${el?.tagName.toLowerCase()} class="${el?.getAttribute('class') ?? ''}">`}`,
        );
      }
    }
    window.scrollTo(0, 0);
    return { chips: chips.length, covered, live: document.querySelector('.match')?.getAttribute('data-phase') === 'playback' };
  });
}

/** The standings rows must sit in their own slots: inside the list, none drawn over another. */
async function scoreboardTidy(page: Page, label: string): Promise<void> {
  const bad = await page.$$eval('ol.rows > li', (els) => {
    const out: string[] = [];
    // The phone and desktop layouts each have a list; judge every drawn one on its own.
    for (const ol of new Set(els.map((e) => e.parentElement))) {
      const list = ol?.getBoundingClientRect();
      if (!ol || !list || list.height === 0) continue;
      const r = Array.from(ol.children).map((e) => e.getBoundingClientRect());
      r.forEach((a, i) => {
        if (a.top < list.top - 1 || a.bottom > list.bottom + 1) out.push(`row ${i} outside the list`);
        for (let j = i + 1; j < r.length; j++) {
          const b = r[j]!;
          if (Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) out.push(`rows ${i} and ${j} overlap`);
        }
      });
    }
    return out;
  });
  if (bad.length) throw new Error(`${label}: scoreboard rows out of place: ${bad.join('; ')}`);
  log(`${label}: scoreboard rows in place`);
}

async function finishBell(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Skip' }).click().catch(() => undefined);
  await page.getByRole('button', { name: 'Continue' }).click({ timeout: 15000 });
}

/** Play from the current Tide to the end with Suggest / Lock in / Skip. */
async function playOut(page: Page, label: string): Promise<number> {
  let tides = 0;
  for (let guard = 0; guard < 40; guard++) {
    const p = await phaseNow(page);
    if (p === 'over') break;
    if (p === 'plan') {
      await page.getByRole('button', { name: 'Suggest' }).click();
      await page.getByRole('button', { name: 'Lock in' }).click();
      tides++;
      await page.getByRole('button', { name: 'Skip' }).click().catch(() => undefined);
    } else if (p === 'bell') {
      await finishBell(page);
    }
    await page.waitForFunction(() => document.querySelector('.match')?.getAttribute('data-phase') !== 'playback', null, { timeout: 30000 });
  }
  log(`${label}: played ${tides} more Tides with Suggest`);
  return tides;
}

async function endSummary(page: Page): Promise<string[]> {
  return page.$$eval('ol[aria-label="Final ranking"] li', (els) => els.map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim()));
}

/** A screenshot with the colour taken out, for the greyscale review of guild identity (T034). */
async function greyShot(page: Page, name: string, fullPage = false): Promise<void> {
  const style = await page.addStyleTag({ content: 'html { filter: grayscale(1) !important; }' });
  await page.screenshot({ path: join(shots, name), fullPage });
  await style.evaluate((el) => el.remove());
}

/** Every guild's name is drawn on the map (once per Reach, on the rim), with a sigil on each owned shard. */
async function guildNamesOnMap(page: Page, label: string): Promise<void> {
  const r = await page.evaluate(() => {
    const names = [...document.querySelectorAll('.match .map .guild-name')].map((t) => {
      const b = t.getBoundingClientRect();
      return { text: (t.textContent ?? '').trim(), size: parseFloat(getComputedStyle(t).fontSize) * ((t as SVGTextElement).getScreenCTM()?.a ?? 1), w: Math.max(b.width, b.height) };
    });
    const owned = [...document.querySelectorAll('.match .map [data-shard-id]')].filter((g) => g.getAttribute('data-owner') !== 'none');
    const noSigil = owned.filter((g) => g.querySelectorAll('.lift g[aria-hidden="true"] path').length === 0).length;
    return { names, owned: owned.length, noSigil };
  });
  if (r.names.length !== 8 || new Set(r.names.map((n) => n.text)).size !== 8 || r.names.some((n) => n.text.length < 3 || n.w < 20)) throw new Error(`${label}: the map does not draw eight guild names (${r.names.map((n) => `${n.text} ${Math.round(n.w)} px long`).join(', ')})`);
  if (r.noSigil > 0) throw new Error(`${label}: ${r.noSigil} of ${r.owned} owned shards carry no sigil`);
  const size = Math.min(...r.names.map((n) => n.size));
  if (size < 10) throw new Error(`${label}: the guild names on the map are ${size.toFixed(1)} px, too small to read`);
  log(`${label}: 8 guild names on the map (${r.names.map((n) => n.text).join(', ')}) at ${size.toFixed(1)} px; all ${r.owned} owned shards carry a sigil`);
}

async function desktop(browser: Browser): Promise<void> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  // Instrument AudioContext before page scripts run so we can prove no sound starts before the first gesture (FR-041, T092).
  await ctx.addInitScript(() => {
    const g = window as unknown as {
      __audioCtxCreated?: number;
      AudioContext?: typeof AudioContext;
      webkitAudioContext?: typeof AudioContext;
    };
    g.__audioCtxCreated = 0;
    const Orig = g.AudioContext ?? g.webkitAudioContext;
    if (Orig) {
      const Wrapped = function (this: unknown, ...args: ConstructorParameters<typeof AudioContext>) {
        g.__audioCtxCreated = (g.__audioCtxCreated ?? 0) + 1;
        return new Orig(...args);
      } as unknown as typeof AudioContext;
      Wrapped.prototype = Orig.prototype;
      g.AudioContext = Wrapped;
      g.webkitAudioContext = Wrapped;
    }
  });
  const page = await ctx.newPage();
  watchErrors(page, 'desktop');
  await page.goto(urlFor(SEED));
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1800);
  await page.screenshot({ path: join(shots, '01-opening.png') });

  // Sound checks on opening screen (T091, T092, FR-041, FR-045):
  // 1) Zero AudioContext instances created before the first click/tap.
  const ctxBeforeGesture = await page.evaluate(() => (window as unknown as { __audioCtxCreated?: number }).__audioCtxCreated ?? 0);
  if (ctxBeforeGesture !== 0) {
    throw new Error(`desktop: AudioContext was created ${ctxBeforeGesture} time(s) before any user gesture (FR-041)`);
  }
  // 2) Mute toggle is visible on the opening screen, defaults to Sound: On, persists Sound: Off across reload.
  const openingToggle = page.locator('[data-sound]');
  if ((await openingToggle.getAttribute('data-sound')) !== 'on') {
    throw new Error('desktop: opening screen sound toggle must default to on (FR-041)');
  }
  await openingToggle.click();
  if ((await openingToggle.getAttribute('data-sound')) !== 'off') {
    throw new Error('desktop: clicking sound toggle did not mute sound');
  }
  await page.reload();
  await page.evaluate(() => document.fonts.ready);
  if ((await page.locator('[data-sound]').getAttribute('data-sound')) !== 'off') {
    throw new Error('desktop: muted sound preference did not persist across reload (FR-041)');
  }
  // 3) Unmuting via click restores Sound: On and lazily unlocks exactly one AudioContext.
  await page.locator('[data-sound]').click();
  if ((await page.locator('[data-sound]').getAttribute('data-sound')) !== 'on') {
    throw new Error('desktop: clicking sound toggle a second time did not unmute sound');
  }
  const ctxAfterGesture = await page.evaluate(() => (window as unknown as { __audioCtxCreated?: number }).__audioCtxCreated ?? 0);
  if (ctxAfterGesture !== 1) {
    throw new Error(`desktop: expected 1 lazily created AudioContext after gesture, got ${ctxAfterGesture}`);
  }
  log('desktop sound: 0 AudioContext before gesture, mute persisted across reload, 1 AudioContext created on gesture');

  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await phase(page, 'plan');
  if ((await page.locator('header.top [data-sound]').count()) !== 1) {
    throw new Error('desktop: match header must display the SoundToggle button (T091)');
  }
  await expectSeed(page, SEED, 'desktop');
  await guildNamesOnMap(page, 'desktop');

  // Tide 1: manual orders by clicking shards.
  const t1 = await manualOrders(page, 2);
  if (!t1) throw new Error('Tide 1: could not plan a manual drift');
  log('Tide 1 manual:', t1);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, '02-planning-drift.png') });
  await page.getByRole('button', { name: 'Lock in' }).click();
  await phase(page, 'playback');
  const probe = await chipsReceiveTaps(page);
  if (probe.covered.length) throw new Error(`desktop: ${probe.covered.join('; ')}`);
  await page.locator('[data-battle-shard]').first().click();
  await page.waitForSelector('[data-battle-note]', { timeout: 3000 });
  const note = (await page.textContent('[data-battle-note] p'))?.trim();
  const stepBefore = await page.getAttribute('.match', 'data-step-index');
  await page.waitForTimeout(1500);
  const stepAfter = await page.getAttribute('.match', 'data-step-index');
  if (stepBefore !== stepAfter || (await phaseNow(page)) !== 'playback') throw new Error('desktop: playback did not hold while the battle note was pinned');
  const close = page.getByRole('button', { name: 'Close battle note' });
  const cb = await close.boundingBox();
  if (!cb || cb.width < 44 || cb.height < 44) throw new Error(`desktop: the battle note close button is ${cb?.width}x${cb?.height} px`);
  log('desktop battle note pinned (held playback, close button >= 44 px):', note);
  await page.screenshot({ path: join(shots, '03-playback-battle.png') });
  await close.click();
  await phase(page, 'plan', 30000);

  // Recap shard link must exist, spotlight its shard without planning any order, and re-trigger on a second click (Findings 2, 4 & round-3 #7).
  const recapLink = page.locator('[data-recap-shard]').first();
  if ((await recapLink.count()) === 0) throw new Error('desktop: expected at least one Recap shard link after Tide 1 battle');
  const recapTarget = await recapLink.getAttribute('data-recap-shard');
  await shard(page, 0).click();
  const ordersBefore = await page.locator('ul[aria-label="Planned orders"] li:has(button)').count();
  await recapLink.click();
  const ordersAfter = await page.locator('ul[aria-label="Planned orders"] li:has(button)').count();
  if (ordersAfter !== ordersBefore) throw new Error(`desktop: clicking a Recap link changed planned orders (${ordersBefore} -> ${ordersAfter})`);
  const lit = await page.getAttribute(`.match .map [data-shard-id="${recapTarget}"]`, 'data-highlighted');
  if (lit !== 'true') throw new Error(`desktop: Recap link did not spotlight shard ${recapTarget}`);
  // Wait for the first click's live-region announcement before testing the second click's clear -> re-announce cycle (round-5 #1).
  await page.waitForFunction(
    () => (document.querySelector('.sr-only[aria-live="polite"]')?.textContent ?? '').includes('Showing '),
    null,
    { timeout: 2000 },
  );
  // Move focus away and click the same Recap link a second time: spotlight must re-trigger focus and live announcement (round-3 #7, round-4 #6, round-5 #1).
  await page.getByRole('button', { name: 'Done' }).click();
  await page.evaluate(() => window.scrollTo(0, 300));
  // Record every live-region text change from before the second click so we prove it clears to '' then re-sets the message.
  await page.evaluate(() => {
    const el = document.querySelector('.sr-only[aria-live="polite"]');
    const seq: string[] = [];
    (window as unknown as { __liveSeq: string[] }).__liveSeq = seq;
    if (!el) return;
    const mo = new MutationObserver(() => {
      seq.push((el.textContent ?? '').trim());
    });
    mo.observe(el, { childList: true, characterData: true, subtree: true });
    (window as unknown as { __liveMo?: MutationObserver }).__liveMo = mo;
  });
  await recapLink.click();
  const refocused = await page.evaluate(
    (tid) => document.activeElement?.closest(`[data-shard-id="${tid}"]`) !== null,
    recapTarget,
  );
  if (!refocused) throw new Error(`desktop: clicking the same Recap link a second time did not re-trigger spotlight on shard ${recapTarget}`);
  await page.waitForFunction(
    () => {
      const seq = (window as unknown as { __liveSeq?: string[] }).__liveSeq ?? [];
      const clearedAt = seq.indexOf('');
      return clearedAt !== -1 && seq.slice(clearedAt + 1).some((t) => t.includes('Showing '));
    },
    null,
    { timeout: 2000 },
  );
  const liveSeq = await page.evaluate(() => {
    (window as unknown as { __liveMo?: MutationObserver }).__liveMo?.disconnect();
    return (window as unknown as { __liveSeq?: string[] }).__liveSeq ?? [];
  });
  const announced = liveSeq[liveSeq.length - 1] ?? '';
  log(`desktop Recap link: spotlighted shard ${recapTarget} twice without modifying orders (live transitions: ${JSON.stringify(liveSeq)}, final: "${announced}")`);

  // Tide 2: manual orders again, then watch the first Bell.
  const t2 = await manualOrders(page, 1);
  if (!t2) throw new Error('Tide 2: could not plan a manual drift');
  log('Tide 2 manual:', t2);
  const banner = (await page.textContent('.bell-ahead'))?.replace(/\s+/g, ' ').trim();
  log('Tide 2 Bell banner:', banner);
  const forecast = await page.$$eval('[data-forecast]', (els) => els.map((e) => e.getAttribute('data-forecast')));
  log('Tide 2 forecast badges:', forecast.join(','));
  if (!banner || forecast.length === 0) throw new Error('Tide 2: no Bell banner or forecast');
  await page.mouse.move(5, 5);
  await page.screenshot({ path: join(shots, '14-bell-tide-planning.png') });
  // Re-click a Recap link right before Lock in so data-highlighted is actually active, then confirm Lock in clears it (round-4 #5).
  await page.locator('[data-recap-shard]').first().click();
  if ((await page.locator('.match .map [data-highlighted="true"]').count()) === 0) {
    throw new Error('desktop: Recap link did not activate data-highlighted before Lock in');
  }
  await page.getByRole('button', { name: 'Lock in' }).click();
  await page.waitForFunction(() => document.querySelector('.match')?.getAttribute('data-phase') !== 'plan', null, { timeout: 10000 });
  if ((await page.locator('.match .map [data-highlighted="true"]').count()) > 0) {
    throw new Error('desktop: Recap spotlight data-highlighted did not clear after Lock in');
  }
  await page.getByRole('button', { name: 'Skip' }).click().catch(() => undefined);
  await phase(page, 'bell', 30000);
  await page.waitForSelector('.match[data-bell-phase="count"]', { timeout: 20000 });
  await page.waitForTimeout(1300);
  await page.screenshot({ path: join(shots, '04-bell.png') });
  await page.waitForSelector('.match[data-bell-phase="toll"]', { timeout: 20000 });
  await page.waitForTimeout(900);
  await page.screenshot({ path: join(shots, '13-bell-toll.png') });
  await scoreboardTidy(page, 'Bell 1 toll');
  const tollCaption = (await page.textContent('.bell-cap'))?.replace(/\s+/g, ' ').trim();
  log('toll caption:', tollCaption);
  await page.getByRole('button', { name: 'Continue' }).click({ timeout: 15000 });
  await phase(page, 'plan', 10000);
  // Tide 3 (non-Bell Tide right after Bell 1's Toll): Dim shards must still be marked as scoring nothing (T071 / Finding 9),
  // and clicking multiple distinct Recap shard links/pills must each spotlight their own shard (Finding 5).
  const postTollDim = await page.locator('[data-forecast="dim"]').count();
  if (postTollDim === 0) throw new Error('desktop Tide 3 (non-Bell): expected Dim shards from Bell 1 Toll to show data-forecast="dim"');
  const recapButtons = page.locator('[data-recap-shard]');
  const recapCount = await recapButtons.count();
  if (recapCount < 2) throw new Error(`desktop Tide 3: expected >= 2 Recap shard links after Bell 1 Toll, found ${recapCount}`);
  const seenTargets = new Set<string>();
  for (let i = 0; i < Math.min(recapCount, 3); i++) {
    const btn = recapButtons.nth(i);
    const tid = await btn.getAttribute('data-recap-shard');
    if (!tid) continue;
    await btn.click();
    const hl = await page.getAttribute(`.match .map [data-shard-id="${tid}"]`, 'data-highlighted');
    if (hl !== 'true') throw new Error(`desktop Tide 3: Recap button ${i} did not spotlight shard ${tid}`);
    seenTargets.add(tid);
  }
  if (seenTargets.size < 2) throw new Error(`desktop Tide 3: expected Recap buttons to spotlight distinct shards, saw ${[...seenTargets].join(',')}`);
  log(`desktop Tide 3 (non-Bell): ${postTollDim} Dim shard(s) marked, ${seenTargets.size} distinct Recap shard links verified`);

  // Tides 3 to the one before last with Suggest at double speed; stop before the last Bell to capture it.
  const last = Number(((await page.textContent('.top .tide .of')) ?? '').replace(/\D+/g, ''));
  for (let guard = 0; guard < 60; guard++) {
    const tide = Number(await page.getAttribute('.match', 'data-tide'));
    const p = await phaseNow(page);
    if (p === 'plan' && tide === last) break;
    if (p === 'plan') {
      await page.getByRole('button', { name: 'Suggest' }).click();
      await page.getByRole('button', { name: 'Lock in' }).click();
      await page.getByRole('button', { name: '2×' }).click().catch(() => undefined);
      await page.getByRole('button', { name: 'Skip' }).click().catch(() => undefined);
    } else if (p === 'bell') await finishBell(page);
    await page.waitForFunction(() => document.querySelector('.match')?.getAttribute('data-phase') !== 'playback', null, { timeout: 30000 });
  }
  // Greyscale review (T034): the map late in the match, with every guild's sigils and names, and the scoreboard.
  await page.mouse.move(5, 5);
  await guildNamesOnMap(page, 'desktop, last Tide');
  await greyShot(page, '17-greyscale-map.png');
  await page.getByRole('button', { name: 'Suggest' }).click();
  await page.getByRole('button', { name: 'Lock in' }).click();
  await page.waitForSelector('[data-battle-shard]', { timeout: 20000 }).catch(() => undefined);
  await greyShot(page, '17-greyscale-battles.png');
  await page.getByRole('button', { name: 'Skip' }).click().catch(() => undefined);
  await phase(page, 'bell', 30000);
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(shots, '04b-last-bell.png') });
  await scoreboardTidy(page, 'last Bell count');
  await page.getByRole('button', { name: 'Skip' }).click().catch(() => undefined);
  await page.getByRole('button', { name: 'Continue' }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(800);
  await scoreboardTidy(page, 'last Bell reordered');
  await finishBell(page);
  await phase(page, 'over', 20000);
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(shots, '05-end.png') });
  await greyShot(page, '17-greyscale-end.png');
  const ranking = await endSummary(page);
  log('Full match (play) final ranking:');
  for (const r of ranking) log('  ' + r);

  // Watch a match to the end.
  await page.getByRole('button', { name: 'Title', exact: true }).click();
  await page.getByRole('button', { name: 'Watch a match' }).click();
  await phase(page, 'playback', 20000);
  await page.waitForSelector('[data-battle-shard]', { timeout: 30000 });
  await page.screenshot({ path: join(shots, '08-watch.png') });
  const started = Date.now();
  // Let it play by itself for a while, then skip ahead to finish within the time budget.
  for (let guard = 0; guard < 400; guard++) {
    const p = await phaseNow(page);
    if (p === 'over') break;
    if (Date.now() - started > 25000) await page.getByRole('button', { name: 'Skip' }).click({ timeout: 2000 }).catch(() => undefined);
    await page.waitForTimeout(400);
  }
  await phase(page, 'over', 5000);
  const watched = await endSummary(page);
  log(`Watch a match finished in ${Math.round((Date.now() - started) / 1000)} s; winner row: ${watched[0]}`);
  await ctx.close();
}

interface Layout {
  /** The area the map may use (the map container without its padding). */
  areaW: number;
  areaH: number;
  /** The drawn board. */
  boxW: number;
  boxH: number;
  /** Extent of the shard centres. */
  spanW: number;
  spanH: number;
  /** Closest pair of shard centres, and the mean distance from a shard to its nearest neighbour. */
  closest: number;
  nearestMean: number;
}

async function measureLayout(page: Page): Promise<Layout> {
  return page.evaluate(() => {
    const map = document.querySelector('.match .map') as HTMLElement;
    const cs = getComputedStyle(map);
    const svg = (document.querySelector('.match .map svg.board') as SVGSVGElement).getBoundingClientRect();
    const pts = [...document.querySelectorAll('.match .map [data-shard-id] .hit')].map((c) => {
      const r = c.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    let closest = Infinity;
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      let near = Infinity;
      for (let j = 0; j < pts.length; j++) if (i !== j) near = Math.min(near, Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.y - pts[j]!.y));
      closest = Math.min(closest, near);
      sum += near;
    }
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    return {
      areaW: map.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
      areaH: map.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom),
      boxW: svg.width,
      boxH: svg.height,
      spanW: Math.max(...xs) - Math.min(...xs),
      spanH: Math.max(...ys) - Math.min(...ys),
      closest,
      nearestMean: sum / pts.length,
    };
  });
}

async function phone(browser: Browser): Promise<void> {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  watchErrors(page, 'phone');
  await page.goto(urlFor(SEED));
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(shots, '09-phone-opening.png') });
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await phase(page, 'plan');
  await expectSeed(page, SEED, 'phone');
  const tt = await measureTapTargets(page);
  log(`phone tap targets: ${tt.count} shards, smallest hit area ${tt.min.toFixed(1)} px (shard ${tt.minId}); no taps stolen`);
  // The phone keeps its own layout (T085): a round map as wide as the screen or wider, never stretched.
  const lay = await measureLayout(page);
  if (Math.abs(lay.boxW / lay.boxH - 1) > 0.01) throw new Error(`phone: the board is ${Math.round(lay.boxW)}x${Math.round(lay.boxH)} px, not square`);
  if (Math.abs(lay.spanW / lay.spanH - 1) > 0.03) throw new Error(`phone: the shards span ${Math.round(lay.spanW)}x${Math.round(lay.spanH)} px: the phone layout is stretched`);
  if (lay.boxW < lay.areaW - 1) throw new Error(`phone: the board (${Math.round(lay.boxW)} px) is narrower than the screen area (${Math.round(lay.areaW)} px)`);
  if (lay.closest < 44 || lay.closest > 46.5) throw new Error(`phone: closest shard centres are ${lay.closest.toFixed(1)} px apart; the phone board zooms until they are 45 px apart`);
  log(
    `390x844: area ${Math.round(lay.areaW)} px wide, board ${Math.round(lay.boxW)}x${Math.round(lay.boxH)} px (square, pans sideways), shards span ${Math.round(lay.spanW)}x${Math.round(lay.spanH)} px, closest shard centres ${lay.closest.toFixed(1)} px, mean distance to the nearest shard ${lay.nearestMean.toFixed(1)} px`,
  );
  await guildNamesOnMap(page, 'phone');
  log('phone Heartring zoom:', await heartringZoom(page));
  await greyShot(page, '17-greyscale-phone.png', true);

  const t1 = await manualOrders(page, 1);
  if (!t1) throw new Error('phone: could not plan a manual drift');
  log('phone Tide 1 manual:', t1);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, '06-phone-planning.png') });

  // On a phone, battle labels and numbered markers on the map are non-interactive visual indicators
  // (T037 / FR-013); probe real behaviour: while playback is live, tapping a map label must NOT open
  // a battle note, and the battle list entry n must match the battle under marker n (Finding 3).
  await page.getByRole('button', { name: 'Lock in' }).click();
  await page.waitForSelector('.match .map [data-battle-shard]', { timeout: 20000 });
  if ((await phaseNow(page)) !== 'playback') throw new Error('phone: playback already ended before probing map battle label tap');
  const mapChips = await page.$$eval('.match .map [data-battle-shard]', (els) =>
    els.map((e) => {
      const sid = Number(e.getAttribute('data-battle-shard'));
      const shardEl = document.querySelector(`.match .map [data-shard-id="${sid}"]`);
      return {
        shard: sid,
        kind: e.getAttribute('data-chip'),
        index: Number(e.getAttribute('data-battle-index')),
        shardLabel: shardEl?.getAttribute('aria-label') ?? '',
      };
    }),
  );
  // Probe real tap behaviour on the first map battle label while playback is still live.
  await page.locator('.match .map [data-battle-shard]').first().tap({ force: true });
  if ((await page.locator('[data-battle-note]').count()) > 0) {
    throw new Error('phone: tapping a map battle label opened a battle note (must be non-interactive at phone width)');
  }
  const full = mapChips.filter((c) => c.kind === 'full').length;
  const markers = mapChips.filter((c) => c.kind === 'marker').length;
  log(`phone battle labels: ${full} full (the player's battles), ${markers} numbered markers (live tap probed: opens nothing)`);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: join(shots, '10-phone-playback.png') });
  // Open the battle list (during playback or the persistent Last Tide battles list once playback finishes).
  const listSummary = page.locator('details.all > summary').first();
  await listSummary.tap({ timeout: 5000 });
  const items = await page.locator('details.all ol.battle-list li').allTextContents();
  if (items.length !== mapChips.length) {
    throw new Error(`phone: battle list has ${items.length} entries, expected ${mapChips.length} to match map labels`);
  }
  const sortedChips = [...mapChips].sort((a, b) => a.index - b.index);
  for (let i = 0; i < items.length; i++) {
    const raw = items[i]?.trim() ?? '';
    const m = /^(\d+)\.\s+(.+)$/.exec(raw);
    if (!m || Number(m[1]) !== i + 1) {
      throw new Error(`phone: battle list entry ${i} ("${raw}") does not have exact index "${i + 1}."`);
    }
    const chip = sortedChips[i]!;
    if (chip.index !== i + 1) throw new Error(`phone: map chip ${i} has index ${chip.index}, expected ${i + 1}`);
    // Verify entry n refers to the shard under marker n (role name appears in both shard aria-label and battle sentence).
    const roleMatch = /(Haven|Left wing|Right wing|Hearth|Gate|Heartring)/.exec(chip.shardLabel);
    if (roleMatch && !m[2]!.includes(roleMatch[1]!)) {
      throw new Error(`phone: battle list entry ${i + 1} ("${m[2]}") does not match shard ${chip.shard} (${roleMatch[1]}) under marker ${chip.index}`);
    }
  }
  log(`phone battle list: ${items.length} entries verified 1..${items.length} matching map markers (first: "${items[0]?.trim()}")`);
  await page.screenshot({ path: join(shots, '12-phone-battle.png') });
  await page.getByRole('button', { name: 'Skip' }).click().catch(() => undefined);
  await page.waitForFunction(() => document.querySelector('.match')?.getAttribute('data-phase') !== 'playback', null, { timeout: 30000 });
  await playOut(page, 'phone');
  await phase(page, 'over', 20000);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(shots, '07-phone-end.png'), fullPage: true });
  await ctx.close();
}

// ------------------------------------------------------------------------------------ reduced motion

/**
 * Reduced motion (T028, T033): the resolution is a row of still frames with captions. Nothing
 * moves on by a timer: each playback step, then the Bell's score and its toll, stay until "Next
 * step". From Lock in to the end of the Bell no animation may run, sampled the whole time.
 */
async function reduced(browser: Browser): Promise<void> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  watchErrors(page, 'reduced');
  await startMatch(page, SEED, 'reduced');
  // Sample running animations every 20 ms: CSS animations, script-driven ones and transitions.
  await page.evaluate(() => {
    const w = window as unknown as { __motion: Record<string, number> };
    w.__motion = {};
    setInterval(() => {
      const ph = document.querySelector('.match')?.getAttribute('data-phase') ?? 'none';
      for (const a of document.getAnimations()) {
        if (a.playState !== 'running') continue;
        const css = a as Animation & { animationName?: string; transitionProperty?: string };
        const target = (a.effect as KeyframeEffect | null)?.target;
        const what = css.animationName ? `animation ${css.animationName}` : css.transitionProperty ? `transition of ${css.transitionProperty}` : 'script animation';
        const key = `${ph}: ${what} on ${target?.tagName.toLowerCase() ?? '?'}.${(target?.getAttribute('class') ?? '').split(' ')[0]}`;
        w.__motion[key] = (w.__motion[key] ?? 0) + 1;
      }
    }, 20);
  });
  const nextStep = page.getByRole('button', { name: 'Next step' });
  const frame = async (): Promise<string> => `${await phaseNow(page)}/${await page.getAttribute('.match', 'data-step-index')}/${await page.getAttribute('.match', 'data-bell-phase')}`;
  /** The frame must still be there after `ms`: no timer moved it on. */
  const stays = async (ms: number, what: string): Promise<void> => {
    const a = await frame();
    await page.waitForTimeout(ms);
    const b = await frame();
    if (a !== b) throw new Error(`reduced: ${what} moved on by itself after ${ms} ms (${a} -> ${b})`);
  };
  const rows = () => page.$$eval('ol.rows > li', (els) => els.map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim()).join('|'));
  const frames: string[] = [];
  for (let tide = 1; tide <= 2; tide++) {
    await phase(page, 'plan', 60000);
    await page.getByRole('button', { name: 'Suggest' }).click();
    await page.getByRole('button', { name: 'Lock in' }).click();
    await phase(page, 'playback', 5000);
    for (let i = 0; (await phaseNow(page)) === 'playback'; i++) {
      if (i > 20) throw new Error('reduced: playback has more than 20 frames');
      if (!(await nextStep.isVisible())) throw new Error('reduced: no "Next step" button during playback');
      const kind = await page.getAttribute('.match', 'data-step');
      const caption = (await page.textContent('.bar .caption'))?.trim() ?? '';
      if (!caption) throw new Error(`reduced: step ${kind} has no caption`);
      // The first frame of each Tide is held longer than any automatic step ever lasted; the others get a short look.
      await stays(i === 0 ? 5000 : 400, `playback step ${kind}`);
      frames.push(`T${tide} ${kind}`);
      if (tide === 1 && i === 0) await page.screenshot({ path: join(shots, '11a-reduced-motion-step.png') });
      await nextStep.click();
    }
    if (tide === 2) {
      await phase(page, 'bell', 5000);
      if ((await page.getAttribute('.match', 'data-bell-phase')) !== 'count') throw new Error('reduced: the Bell does not open on its score frame');
      const gains = await rows();
      // Longer than the whole animated Bell (5.3 s).
      await stays(6500, "the Bell's score frame");
      if (gains !== (await rows())) throw new Error("reduced: the scoreboard changed while the Bell's score frame was held");
      const scoreCaption = (await page.textContent('.bell-cap'))?.replace(/\s+/g, ' ').trim() ?? '';
      if (!scoreCaption.includes('Glow')) throw new Error(`reduced: the Bell's score frame has no caption ("${scoreCaption}")`);
      frames.push('Bell score');
      await page.screenshot({ path: join(shots, '11-reduced-motion-bell.png') });
      await nextStep.click();
      await page.waitForSelector('.match[data-bell-phase="toll"]', { timeout: 3000 });
      const tollCaption = (await page.textContent('.bell-cap'))?.replace(/\s+/g, ' ').trim() ?? '';
      if (!tollCaption.startsWith('The Toll.')) throw new Error(`reduced: the toll frame has no caption ("${tollCaption}")`);
      const tolled = (await page.textContent('.match .map .toll-count'))?.trim() ?? '';
      if (!/^\d+ tolled$/.test(tolled)) throw new Error(`reduced: the toll frame does not show the toll as paid ("${tolled}")`);
      await stays(3000, 'the toll frame');
      frames.push(`Toll (${tolled})`);
      await page.screenshot({ path: join(shots, '11b-reduced-motion-toll.png') });
      await nextStep.click();
      await page.waitForSelector('.match[data-bell-phase="settled"]', { timeout: 3000 });
      if (await nextStep.isVisible()) throw new Error('reduced: "Next step" is still offered on the settled Bell');
      await page.waitForTimeout(700);
      frames.push('Bell settled');
      await page.getByRole('button', { name: 'Continue' }).click();
    }
  }
  await phase(page, 'plan', 5000);
  const motion = await page.evaluate(() => (window as unknown as { __motion: Record<string, number> }).__motion);
  const during = Object.entries(motion).filter(([k]) => k.startsWith('playback:') || k.startsWith('bell:'));
  // A colour fade on a control the pointer is on is not motion; anything that moves, grows or pulses is.
  const harmless = (k: string): boolean => /transition of ([\w-]*color|background|box-shadow|stroke|stroke-opacity|fill)$/.test(k.replace(/ on \S+$/, ''));
  const moving = during.filter(([k]) => !harmless(k));
  if (moving.length) throw new Error(`reduced: animations ran during playback or the Bell: ${moving.map(([k, n]) => `${k} (${n} samples)`).join('; ')}`);
  log(
    `reduced motion: ${frames.length} still frames stepped by hand (${frames.join(', ')}); none moved on by itself; no animation ran from Lock in to the end of the Bell${during.length ? ` (colour fades only: ${during.map(([k]) => k).join('; ')})` : ''}`,
  );
  await ctx.close();
}

// ------------------------------------------------------------------------------------ sizes

/** Largest stretch of the map along one axis (Board.svelte MAX_STRETCH). */
const MAX_STRETCH = 1.75;

/**
 * Tablet and desktop (T085): the map fills the area it is given, as an ellipse of the area's
 * proportions (up to 1.75 to 1), and the distance between shards grows with the area.
 */
async function sizes(browser: Browser): Promise<void> {
  const bySize = new Map<string, Layout>();
  for (const [w, h] of [
    [1440, 900],
    [1920, 1080],
    [1024, 768],
    [820, 1180],
  ] as const) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const name = `${w}x${h}`;
    watchErrors(page, name);
    await startMatch(page, SEED, name);
    const m = await measureLayout(page);
    bySize.set(name, m);
    // The board takes the proportions of its area (within the largest stretch) ...
    const areaRatio = m.areaW / m.areaH;
    const wantRatio = Math.min(MAX_STRETCH, Math.max(1 / MAX_STRETCH, areaRatio));
    const boxRatio = m.boxW / m.boxH;
    if (Math.abs(boxRatio / wantRatio - 1) > 0.04) {
      throw new Error(
        `sizes ${name}: the board is ${Math.round(m.boxW)}x${Math.round(m.boxH)} px (ratio ${boxRatio.toFixed(2)}) in an area of ${Math.round(m.areaW)}x${Math.round(m.areaH)} px (ratio ${areaRatio.toFixed(2)}): it does not take the area's proportions`,
      );
    }
    // ... and fills it: all of the tighter side, and the other side as far as the proportions allow.
    const fillW = m.boxW / m.areaW;
    const fillH = m.boxH / m.areaH;
    const stretchLimited = areaRatio > MAX_STRETCH || areaRatio < 1 / MAX_STRETCH;
    if (Math.max(fillW, fillH) < 0.985 || (!stretchLimited && Math.min(fillW, fillH) < 0.95)) throw new Error(`sizes ${name}: the board fills ${(fillW * 100).toFixed(0)}% of the area's width and ${(fillH * 100).toFixed(0)}% of its height`);
    // The shards use the board: their centres span most of it both ways.
    if (m.spanW < 0.78 * m.boxW || m.spanH < 0.78 * m.boxH) throw new Error(`sizes ${name}: the shards span ${Math.round(m.spanW)}x${Math.round(m.spanH)} px of a ${Math.round(m.boxW)}x${Math.round(m.boxH)} px board`);
    log(
      `${name}: area ${Math.round(m.areaW)}x${Math.round(m.areaH)} px, board ${Math.round(m.boxW)}x${Math.round(m.boxH)} px (${(fillW * 100).toFixed(0)}% x ${(fillH * 100).toFixed(0)}% of the area), shards span ${Math.round(m.spanW)}x${Math.round(m.spanH)} px, closest shard centres ${m.closest.toFixed(1)} px, mean distance to the nearest shard ${m.nearestMean.toFixed(1)} px`,
    );

    // Tide 1 is quiet; play it quickly, then photograph Tide 2 (drifts and battles) at normal speed.
    await page.screenshot({ path: join(shots, `16-size-${name}-planning.png`) });
    await page.getByRole('button', { name: 'Suggest' }).click();
    await page.getByRole('button', { name: 'Lock in' }).click();
    await page.getByRole('button', { name: 'Skip' }).click().catch(() => undefined);
    await phase(page, 'plan', 20000);
    await page.getByRole('button', { name: 'Suggest' }).click();
    await page.getByRole('button', { name: 'Lock in' }).click();
    await page.waitForSelector('.match[data-step="depart"]', { timeout: 10000 }).catch(() => undefined);
    await page.waitForTimeout(700);
    await page.screenshot({ path: join(shots, `16-size-${name}-drift.png`) });
    await page.waitForSelector('[data-battle-shard]', { timeout: 20000 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shots, `16-size-${name}-battle.png`) });
    await ctx.close();
  }
  // The distance between shards grows with the area (same sky at every size).
  const order = ['1024x768', '1440x900', '1920x1080'];
  for (let i = 0; i + 1 < order.length; i++) {
    const a = bySize.get(order[i]!)!;
    const b = bySize.get(order[i + 1]!)!;
    if (b.nearestMean <= a.nearestMean * 1.05 || b.closest <= a.closest) {
      throw new Error(
        `sizes: from ${order[i]} to ${order[i + 1]} the shards did not move apart (closest ${a.closest.toFixed(1)} -> ${b.closest.toFixed(1)} px, mean nearest ${a.nearestMean.toFixed(1)} -> ${b.nearestMean.toFixed(1)} px)`,
      );
    }
  }
}

log(`sky seed ${SEED}; repeat this run with: bun run demo:verify -- --seed ${SEED}`);
const server = await startServer();
let browser: Browser | null = null;
const ran: string[] = [];
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const scenarios = { desktop, keyboard, rekindle, phone, reduced, sizes };
  for (const name of SCENARIOS) {
    if (which !== 'all' && which !== name) continue;
    await scenarios[name](browser);
    ran.push(name);
  }
} catch (e) {
  problems.push(`script failure: ${(e as Error).stack ?? String(e)}`);
} finally {
  await browser?.close();
  server.stop();
}

if (problems.length) {
  console.error(`[verify] FAILED on sky seed ${SEED} (passed before the failure: ${ran.join(', ') || 'nothing'})`);
  for (const p of problems) console.error('  - ' + p);
  process.exitCode = 1;
} else {
  log(`PASSED on sky seed ${SEED} (${ran.join(', ')}): no console errors, no uncaught exceptions. Screenshots in`, shots);
}
