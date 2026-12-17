// Tap-target measurement at a 360 px wide phone (T027, spec FR-013 / SC-005).
// Every interactive element of the board must be at least 44 x 44 CSS px and receive the taps
// aimed at it: all 48 shards (the Heartring included), the map's centre (tap to zoom), and every
// control of the planning screen with a Kindle, a Drift and a Brace planned (their remove buttons
// included) and of the playback screen with a battle note open.
//
//   node apps/demo/scripts/measure-targets.ts [--seed <n>]     (after `bun run demo:build`)
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import type { Browser, Page } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
const demoDir = resolve(here, '..');
const rootDir = resolve(demoDir, '..', '..');
const PORT = 5181;
const MIN = 44;

function readSeed(): number {
  const argv = process.argv.slice(2);
  const i = argv.indexOf('--seed');
  const raw = i >= 0 ? argv[i + 1] : (argv.find((a) => a.startsWith('--seed='))?.slice(7) ?? process.env['VERIFY_SEED']);
  if (raw === undefined || raw === '') return 1 + Math.floor(Math.random() * 0x7ffffffe);
  if (!/^\d{1,10}$/.test(raw) || Number(raw) > 0xffffffff) throw new Error(`measure-targets: the seed must be a whole number up to 4294967295, got "${raw}"`);
  return Number(raw);
}
const SEED = readSeed();
const BASE = `http://127.0.0.1:${PORT}/?seed=${SEED}`;
const log = (...a: unknown[]): void => console.log('[measure-targets]', ...a);

async function startPreview(): Promise<{ stop: () => void }> {
  const vite = [join(demoDir, 'node_modules', 'vite', 'bin', 'vite.js'), join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js')].find((p) => existsSync(p));
  if (!vite) throw new Error('Could not locate vite/bin/vite.js');
  const child = spawn(process.execPath, [vite, 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
    cwd: demoDir,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise<void>((ok, fail) => {
    const timer = setTimeout(() => fail(new Error('preview server did not start')), 20000);
    child.stdout?.on('data', (b: Buffer) => {
      if (b.toString().includes(String(PORT))) {
        clearTimeout(timer);
        ok();
      }
    });
    child.stderr?.on('data', (b: Buffer) => process.stderr.write(b));
    child.on('exit', (code) => fail(new Error(`preview exited ${code}`)));
  });
  return { stop: () => child.kill() };
}

const failures: string[] = [];

/** All 48 shards: hit area at least 44 px and the taps at its centre and 21 px out land on it. */
async function measureShards(page: Page): Promise<string> {
  const ids = await page.$$eval('.match .map [data-shard-id]', (els) => els.map((e) => Number(e.getAttribute('data-shard-id'))));
  let min = Infinity;
  let minId = -1;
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
        .filter((x): x is string => x !== null);
      return { w: b.width, h: b.height, stolen, kind: g.getAttribute('data-kind') };
    }, id);
    if (!r) {
      failures.push(`shard ${id}: missing`);
      continue;
    }
    const size = Math.min(r.w, r.h);
    if (size < min) {
      min = size;
      minId = id;
    }
    if (size < MIN) failures.push(`shard ${id} (${r.kind}): ${r.w.toFixed(1)}x${r.h.toFixed(1)} px`);
    if (r.stolen.length) failures.push(`shard ${id} (${r.kind}): taps go elsewhere ${r.stolen.join(' ')}`);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  return `${ids.length} shards, smallest ${min.toFixed(1)} px (shard ${minId})`;
}

/**
 * Every visible control inside the match (buttons, summaries, the map's centre): at least 44 x 44 px,
 * its centre receives the tap, and it does not overlap another control.
 */
async function measureControls(page: Page, screen: string): Promise<string> {
  const found = await page.evaluate(() => {
    const out: Array<{ label: string; w: number; h: number; l: number; t: number; taken: string | null }> = [];
    const els = [...document.querySelectorAll('.match button, .match summary, .match .map .heart-zoom')];
    for (const el of els) {
      if (el.closest('details:not([open])') && el.tagName !== 'SUMMARY') continue;
      let r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const label = (el.getAttribute('aria-label') ?? el.textContent ?? '').replace(/\s+/g, ' ').trim() || el.getAttribute('class') || el.tagName;
      // Bring it into view (the order chips scroll sideways; the tray is a sheet stuck to the bottom,
      // so a control of the page above it is scrolled clear of the sheet, as a player would).
      let taken: string | null = null;
      for (const block of ['center', 'start', 'end'] as const) {
        el.scrollIntoView({ block, inline: 'center', behavior: 'instant' });
        r = el.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        taken = top && (top === el || el.contains(top)) ? null : `<${top?.tagName.toLowerCase()} class="${top?.getAttribute('class') ?? ''}">`;
        if (taken === null) break;
      }
      out.push({ label, w: r.width, h: r.height, l: r.left + window.scrollX, t: r.top + window.scrollY, taken });
    }
    window.scrollTo(0, 0);
    return out;
  });
  let min = Infinity;
  for (const b of found) {
    min = Math.min(min, b.w, b.h);
    if (b.w < MIN || b.h < MIN) failures.push(`${screen}: "${b.label}" is ${b.w.toFixed(1)}x${b.h.toFixed(1)} px`);
    if (b.taken) failures.push(`${screen}: a tap on "${b.label}" lands on ${b.taken}`);
  }
  return `${found.length} controls, smallest side ${min.toFixed(1)} px (${found.map((b) => b.label).join(' | ')})`;
}

const server = await startPreview();
let browser: Browser | null = null;
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => failures.push(`uncaught: ${e.message}`));
  await page.goto(BASE);
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.waitForSelector('.match[data-phase="plan"]');
  log(`sky seed ${SEED}, 360 px wide`);
  log('shards:', await measureShards(page));

  // Plan a Kindle, a Drift and a Brace, so their order chips (with remove buttons) and the Drift stepper are drawn.
  const shards = await page.$$eval('.match .map [data-shard-id]', (els) =>
    els.map((e) => ({ id: Number(e.getAttribute('data-shard-id')), owner: e.getAttribute('data-owner'), links: (e.getAttribute('data-links') ?? '').split(',').map(Number) })),
  );
  const home = shards.find((s) => s.owner === '0');
  if (!home) throw new Error('the player holds no shard');
  const target = home.links[0] as number;
  const tap = (id: number) => page.locator(`.match .map [data-shard-id="${id}"]`).click();
  await tap(home.id);
  await page.getByRole('button', { name: 'Kindle one more' }).click();
  await tap(target);
  // Take the Tide, so the player holds a second shard to brace next Tide while the first one drifts.
  await page.getByRole('button', { name: 'Lock in' }).click();
  await page.getByRole('button', { name: 'Skip' }).click();
  await page.waitForSelector('.match[data-phase="plan"]');
  const mine = (await page.$$eval('.match .map [data-shard-id]', (els) => els.filter((e) => e.getAttribute('data-owner') === '0').map((e) => Number(e.getAttribute('data-shard-id'))))).filter((id) => id !== home.id);
  if (mine.length === 0) throw new Error('measure-targets: the first drift did not take a shard, so no Brace can be planned beside a Drift; try another seed');
  const second = mine[0] as number;
  const next = (shards[second]?.links ?? []).find((id) => id !== home.id) ?? home.id;
  await tap(second);
  await page.getByRole('button', { name: 'Kindle one more' }).click();
  await page.getByRole('button', { name: 'Kindle one more' }).click();
  await tap(next);
  await page.getByRole('button', { name: 'Done' }).click();
  await tap(home.id);
  await page.getByRole('button', { name: 'Brace' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await tap(second);
  await tap(next);
  const chips = (await page.locator('ul[aria-label="Planned orders"] li:has(button) > span').allTextContents()).map((t) => t.trim());
  for (const kind of ['Kindle', 'Drift', 'Brace']) if (!chips.some((c) => c.startsWith(kind))) throw new Error(`measure-targets: no ${kind} order is planned (${chips.join('; ')})`);
  if ((await page.getByRole('button', { name: 'Drift one more' }).count()) !== 1) throw new Error('measure-targets: the Drift stepper is not shown');
  log(`planning, with ${chips.join('; ')}:`, await measureControls(page, 'planning'));

  // Playback: probe real behaviour of battle labels/markers on the map at 360 px (T037 / FR-013).
  // Any map battle label smaller than 44 x 44 px must be non-interactive (a real tap must NOT open a battle note).
  await page.getByRole('button', { name: 'Lock in' }).click();
  await page.waitForSelector('.match .map [data-battle-shard]', { timeout: 20000 });
  const chipInfo = await page.$$eval('.match .map [data-battle-shard]', (els) =>
    els.map((e) => {
      const r = (e.querySelector('.chip-bg, .marker-hit') ?? e).getBoundingClientRect();
      return { shard: e.getAttribute('data-battle-shard'), kind: e.getAttribute('data-chip'), w: r.width, h: r.height };
    }),
  );
  const firstSmall = chipInfo.find((c) => c.w < MIN || c.h < MIN);
  if (firstSmall) {
    await page.locator(`.match .map [data-battle-shard="${firstSmall.shard}"]`).tap({ force: true });
    if ((await page.locator('[data-battle-note]').count()) > 0) {
      failures.push(
        `playback: tapping sub-${MIN}px battle ${firstSmall.kind} on shard ${firstSmall.shard} (${firstSmall.w.toFixed(1)}x${firstSmall.h.toFixed(1)} px) opened a battle note`,
      );
    } else {
      log(
        `battle labels on map (360 px): ${chipInfo.length} total, real tap on sub-${MIN}px label (shard ${firstSmall.shard}) opened no note (All battles list provides >= ${MIN} px targets)`,
      );
    }
  } else {
    log(`battle labels on map (360 px): ${chipInfo.length} total, all >= ${MIN} px`);
  }
  const allBattles = page.locator('details.all > summary').first();
  if ((await allBattles.count()) > 0) {
    await allBattles.tap({ timeout: 2500 });
  }
  log('playback controls:', await measureControls(page, 'playback'));
  await ctx.close();
} catch (e) {
  failures.push(`script failure: ${(e as Error).stack ?? String(e)}`);
} finally {
  await browser?.close();
  server.stop();
}

if (failures.length) {
  console.error(`[measure-targets] FAILED on sky seed ${SEED}:`);
  for (const f of failures) console.error('  -', f);
  process.exitCode = 1;
} else {
  log(`PASSED on sky seed ${SEED}: every shard and every control is at least ${MIN} x ${MIN} px at 360 px width and takes its own taps.`);
}
