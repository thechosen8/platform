// End-to-end check of the Lanternreach demo in the installed Microsoft Edge (headless).
// Builds nothing: run `npm run demo:build` first. Starts `vite preview` on 127.0.0.1:5180,
// plays a full match through the interface, watches a bot match, takes screenshots into
// apps/demo/.shots/, and fails on any console error or uncaught exception.
//
//   node apps/demo/scripts/verify.ts          (from the repository root)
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
    const drifts = page.locator('ul[aria-label="Planned orders"] li:has(button)');
    const n = await drifts.count();
    if (n > 0) return `kindle ${kindle} on ${m.id}, drift ${m.id} -> ${target.id} (${n} order chips)`;
  }
  return null;
}

/** One Tide planned with the keyboard only: Tab to the board, arrows, Enter, Tab to the controls. */
async function keyboardTide(page: Page): Promise<string> {
  const active = () =>
    page.evaluate(() => {
      const a = document.activeElement as (HTMLElement & SVGElement) | null;
      if (!a) return { shard: null as number | null, label: '' };
      const id = a.getAttribute('data-shard-id');
      return { shard: id === null ? null : Number(id), label: (a.getAttribute('aria-label') ?? a.textContent ?? '').trim() };
    });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  let tabs = 0;
  while ((await active()).shard === null) {
    await page.keyboard.press('Tab');
    if (++tabs > 40) throw new Error('keyboard: Tab never reached the board');
  }
  const stops = await page.locator('.match .map [data-shard-id][tabindex="0"]').count();
  if (stops !== 1) throw new Error(`keyboard: expected one board tab stop, found ${stops}`);
  const start = (await active()).shard as number;
  const shards = await readShards(page);
  if (shards[start]?.owner !== '0') throw new Error(`keyboard: board tab stop ${start} is not the player's shard`);
  await page.keyboard.press('Enter');
  if ((await page.getAttribute(`.match .map [data-shard-id="${start}"]`, 'aria-pressed')) !== 'true') throw new Error('keyboard: Enter did not select');
  // Test letter shortcut 'k' (Kindle +1) directly on the board, then Escape to deselect and Enter to re-select.
  await page.keyboard.press('k');
  await page.keyboard.press('Escape');
  if ((await page.getAttribute(`.match .map [data-shard-id="${start}"]`, 'aria-pressed')) !== 'false') throw new Error('keyboard: Escape did not deselect');
  await page.keyboard.press('Enter');
  // Tab on to "Kindle one more" and press it once more.
  for (let i = 0; i < 6 && (await active()).label !== 'Kindle one more'; i++) await page.keyboard.press('Tab');
  if ((await active()).label !== 'Kindle one more') throw new Error('keyboard: Kindle control not reachable by Tab');
  await page.keyboard.press('Enter');
  // Back to the board with Shift+Tab (it returns to the selected shard).
  for (let i = 0; i < 6 && (await active()).shard === null; i++) await page.keyboard.press('Shift+Tab');
  if ((await active()).shard !== start) throw new Error('keyboard: Shift+Tab did not return to the selected shard');
  // Walk with the arrow keys to a linked shard we do not own, then Enter to drift there.
  const target = (shards[start]?.links ?? []).map((id) => shards[id]).find((t) => t && t.owner !== '0');
  if (!target) throw new Error('keyboard: no drift target next to the start shard');
  const centre = async (id: number) => {
    const b = await page.locator(`.match .map [data-shard-id="${id}"] .hit`).boundingBox();
    return b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : { x: 0, y: 0 };
  };
  const path: string[] = [];
  for (let i = 0; i < 12; i++) {
    const cur = (await active()).shard;
    if (cur === target.id) break;
    if (cur === null) throw new Error('keyboard: focus left the board while using arrows');
    const a = await centre(cur);
    const b = await centre(target.id);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const key = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'ArrowRight' : 'ArrowLeft') : dy > 0 ? 'ArrowDown' : 'ArrowUp';
    path.push(key.replace('Arrow', ''));
    await page.keyboard.press(key);
  }
  if ((await active()).shard !== target.id) throw new Error(`keyboard: arrows did not reach shard ${target.id} (${path.join(' ')})`);
  await page.keyboard.press('Enter');
  const orders = await page.locator('ul[aria-label="Planned orders"] li:has(button)').allTextContents();
  if (!orders.some((o) => o.startsWith('Drift'))) throw new Error('keyboard: no drift planned');
  // Tab on to Lock in.
  let n = 0;
  while ((await active()).label !== 'Lock in') {
    await page.keyboard.press('Tab');
    if (++n > 30) throw new Error('keyboard: Lock in not reachable by Tab');
  }
  await page.screenshot({ path: join(shots, '15-keyboard-tide.png') });
  await page.keyboard.press('Enter');
  await phase(page, 'playback', 10000);
  return `Tab x${tabs} to shard ${start}, Enter, Tab to Kindle +, Enter, Space, Shift+Tab back, arrows ${path.join(' ')} to ${target.id}, Enter, Tab x${n} to Lock in, Enter (${orders.map((o) => o.replace('×', '').trim()).join('; ')})`;
}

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
    const p = await page.getAttribute('.match', 'data-phase');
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

async function desktop(browser: Browser): Promise<void> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  watchErrors(page, 'desktop');
  await page.goto(BASE);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1800);
  await page.screenshot({ path: join(shots, '01-opening.png') });

  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await phase(page, 'plan');

  // Tide 1: manual orders by clicking shards.
  const t1 = await manualOrders(page, 2);
  if (!t1) throw new Error('Tide 1: could not plan a manual drift');
  log('Tide 1 manual:', t1);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(shots, '02-planning-drift.png') });
  await page.getByRole('button', { name: 'Lock in' }).click();
  await phase(page, 'playback');
  await page.waitForSelector('[data-battle-shard]', { timeout: 20000 });
  await page.locator('[data-battle-shard]').first().hover();
  await page.waitForSelector('[data-battle-note]', { timeout: 3000 });
  const note = (await page.textContent('[data-battle-note]'))?.trim();
  log('desktop battle note on hover:', note);
  await page.screenshot({ path: join(shots, '03-playback-battle.png') });
  await page.mouse.move(5, 5);
  await phase(page, 'plan', 30000);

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
  await page.getByRole('button', { name: 'Lock in' }).click();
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

  // Tide 3: keyboard only.
  await phase(page, 'plan', 10000);
  log('keyboard Tide 3:', await keyboardTide(page));
  await page.getByRole('button', { name: '2×' }).click();

  // Tides 3-15 with Suggest; stop before the last Bell to capture it.
  for (let guard = 0; guard < 40; guard++) {
    const tide = Number(await page.getAttribute('.match', 'data-tide'));
    const p = await page.getAttribute('.match', 'data-phase');
    if (p === 'plan' && tide === 16) break;
    if (p === 'plan') {
      await page.getByRole('button', { name: 'Suggest' }).click();
      await page.getByRole('button', { name: 'Lock in' }).click();
      await page.getByRole('button', { name: 'Skip' }).click().catch(() => undefined);
    } else if (p === 'bell') await finishBell(page);
    await page.waitForFunction(() => document.querySelector('.match')?.getAttribute('data-phase') !== 'playback', null, { timeout: 30000 });
  }
  await page.getByRole('button', { name: 'Suggest' }).click();
  await page.getByRole('button', { name: 'Lock in' }).click();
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
    const p = await page.getAttribute('.match', 'data-phase');
    if (p === 'over') break;
    if (Date.now() - started > 25000) await page.getByRole('button', { name: 'Skip' }).click({ timeout: 2000 }).catch(() => undefined);
    await page.waitForTimeout(400);
  }
  await phase(page, 'over', 5000);
  const watched = await endSummary(page);
  log(`Watch a match finished in ${Math.round((Date.now() - started) / 1000)} s; winner row: ${watched[0]}`);
  await ctx.close();
}

async function phone(browser: Browser): Promise<void> {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  watchErrors(page, 'phone');
  await page.goto(BASE);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(shots, '09-phone-opening.png') });
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await phase(page, 'plan');
  const tt = await measureTapTargets(page);
  log(`phone tap targets: ${tt.count} shards, smallest hit area ${tt.min.toFixed(1)} px (shard ${tt.minId}); no taps stolen`);
  const t1 = await manualOrders(page, 1);
  if (!t1) throw new Error('phone: could not plan a manual drift');
  log('phone Tide 1 manual:', t1);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, '06-phone-planning.png') });
  await page.getByRole('button', { name: 'Lock in' }).click();
  await page.waitForSelector('[data-battle-shard]', { timeout: 20000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  const full = await page.locator('[data-chip="full"]').count();
  const markers = await page.locator('[data-chip="marker"]').count();
  log(`phone chips: ${full} full (the player's battles), ${markers} compact markers`);
  await page.screenshot({ path: join(shots, '10-phone-playback.png') });
  const chip = page.locator(full ? '[data-chip="full"]' : '[data-chip="marker"]').first();
  await chip.tap();
  await page.waitForSelector('[data-battle-note]', { timeout: 3000 });
  const stepBefore = await page.getAttribute('.match', 'data-step');
  await page.waitForTimeout(1500);
  const stepAfter = await page.getAttribute('.match', 'data-step');
  log(`phone note: "${(await page.textContent('[data-battle-note] p'))?.trim()}"; playback held: ${stepBefore === stepAfter}`);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: join(shots, '12-phone-battle.png') });
  await page.getByRole('button', { name: 'Close battle note' }).tap();
  await page.getByRole('button', { name: 'Skip' }).click().catch(() => undefined);
  await page.waitForFunction(() => document.querySelector('.match')?.getAttribute('data-phase') !== 'playback', null, { timeout: 30000 });
  await playOut(page, 'phone');
  await phase(page, 'over', 20000);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(shots, '07-phone-end.png'), fullPage: true });
  await ctx.close();
}

/** Reduced motion: each playback step is a still frame held long enough to read; the Bell is still a moment. */
async function reduced(browser: Browser): Promise<void> {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  watchErrors(page, 'reduced');
  await page.goto(BASE);
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  const dwell: string[] = [];
  let shortest = Infinity;
  for (let tide = 1; tide <= 2; tide++) {
    await phase(page, 'plan', 60000);
    await page.getByRole('button', { name: 'Suggest' }).click();
    await page.getByRole('button', { name: 'Lock in' }).click();
    // Sample the step attribute, caption, and running CSS animations until playback ends.
    const nextStepVisible = await page.getByRole('button', { name: 'Next step' }).isVisible().catch(() => false);
    if (!nextStepVisible) throw new Error('reduced: Next step manual stepping button not visible during playback');
    const samples = await page.evaluate(async () => {
      const out: Array<{ step: string; at: number; caption: string; runningAnims: number }> = [];
      const t0 = performance.now();
      let last = '';
      for (;;) {
        const m = document.querySelector('.match');
        const ph = m?.getAttribute('data-phase');
        const st = ph === 'playback' ? `${m?.getAttribute('data-step')}` : `#${ph}`;
        const runningAnims =
          ph === 'playback'
            ? document.getAnimations().filter((a) => a.playState === 'running').length
            : 0;
        if (st !== last) {
          out.push({
            step: st,
            at: performance.now() - t0,
            caption: document.querySelector('.bar .caption')?.textContent?.trim() ?? '',
            runningAnims,
          });
          last = st;
        }
        if (ph !== 'playback') break;
        await new Promise((r) => setTimeout(r, 50));
      }
      return out;
    });
    for (let i = 0; i + 1 < samples.length; i++) {
      const a = samples[i]!;
      const ms = samples[i + 1]!.at - a.at;
      if (i > 0 || ms > 200) {
        dwell.push(`${a.step} ${Math.round(ms)}ms`);
        shortest = Math.min(shortest, ms);
      }
      if (!a.caption) throw new Error(`reduced: step ${a.step} had no caption`);
      if (a.runningAnims > 0) throw new Error(`reduced: ${a.runningAnims} running CSS animation(s) during step ${a.step}`);
    }
    if (tide === 2) {
      await phase(page, 'bell', 10000);
      await page.waitForSelector('.match[data-bell-phase="count"]', { timeout: 20000 });
      await page.waitForTimeout(1200);
      await page.screenshot({ path: join(shots, '11-reduced-motion-bell.png') });
      await page.waitForSelector('.match[data-bell-phase="toll"]', { timeout: 20000 });
      await page.waitForTimeout(1000);
      await page.screenshot({ path: join(shots, '11b-reduced-motion-toll.png') });
    }
  }
  log(`reduced motion step dwell: ${dwell.join(', ')}; shortest ${Math.round(shortest)} ms`);
  if (shortest < 2000) throw new Error(`reduced: a playback step lasted only ${Math.round(shortest)} ms`);
  await ctx.close();
}

/** Tablet and desktop sizes: the map fills the area (elliptical layout); one playback screenshot each. */
async function sizes(browser: Browser): Promise<void> {
  const minBySize = new Map<string, number>();
  for (const [w, h] of [
    [1440, 900],
    [1920, 1080],
    [1024, 768],
    [820, 1180],
  ] as const) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    watchErrors(page, `${w}x${h}`);
    await page.goto(BASE);
    await page.evaluate(() => document.fonts.ready);
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await phase(page, 'plan');
    // Tide 1 is quiet; play Tide 1 quickly, then watch Tide 2 (drifts and battles) at normal speed.
    await page.getByRole('button', { name: 'Suggest' }).click();
    await page.getByRole('button', { name: 'Lock in' }).click();
    await page.getByRole('button', { name: 'Skip' }).click().catch(() => undefined);
    await phase(page, 'plan', 20000);
    await page.getByRole('button', { name: 'Suggest' }).click();
    await page.getByRole('button', { name: 'Lock in' }).click();
    await page.waitForSelector('.match[data-step="depart"]', { timeout: 10000 }).catch(() => undefined);
    await page.waitForTimeout(700);
    await page.screenshot({ path: join(shots, `16-size-${w}x${h}-drift.png`) });
    await page.waitForSelector('[data-battle-shard]', { timeout: 20000 });
    await page.waitForTimeout(300);
    const m = await page.evaluate(() => {
      const svg = document.querySelector('.match .map svg.board') as SVGSVGElement;
      const box = svg.getBoundingClientRect();
      const pts = [...document.querySelectorAll('.match .map [data-shard-id] .hit')].map((c) => {
        const r = c.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      let min = Infinity;
      for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) min = Math.min(min, Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.y - pts[j]!.y));
      const xs = pts.map((p) => p.x);
      const ys = pts.map((p) => p.y);
      return {
        box: `${Math.round(box.width)}x${Math.round(box.height)}`,
        spread: `${Math.round(Math.max(...xs) - Math.min(...xs))}x${Math.round(Math.max(...ys) - Math.min(...ys))}`,
        min: Math.round(min),
        full: document.querySelectorAll('[data-chip="full"]').length,
        markers: document.querySelectorAll('[data-chip="marker"]').length,
      };
    });
    minBySize.set(`${w}x${h}`, m.min);
    log(`${w}x${h}: board ${m.box}, shards span ${m.spread} px, closest shard centres ${m.min} px, chips ${m.full} full / ${m.markers} markers`);
    await page.screenshot({ path: join(shots, `16-size-${w}x${h}-battle.png`) });
    await ctx.close();
  }
  const small = minBySize.get('1024x768') ?? 0;
  const large = minBySize.get('1920x1080') ?? 0;
  if (large <= small) {
    throw new Error(`sizes: expected 1920x1080 closest shard centre (${large} px) > 1024x768 (${small} px)`);
  }
}

const server = await startServer();
let browser: Browser | null = null;
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const which = process.argv[2] ?? 'all';
  if (which === 'all' || which === 'desktop') await desktop(browser);
  if (which === 'all' || which === 'phone') await phone(browser);
  if (which === 'all' || which === 'reduced') await reduced(browser);
  if (which === 'all' || which === 'sizes') await sizes(browser);
} catch (e) {
  problems.push(`script failure: ${(e as Error).stack ?? String(e)}`);
} finally {
  await browser?.close();
  server.stop();
}

if (problems.length) {
  console.error('[verify] FAILED');
  for (const p of problems) console.error('  - ' + p);
  process.exitCode = 1;
} else {
  log('PASSED: no console errors, no uncaught exceptions. Screenshots in', shots);
}
