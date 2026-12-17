// Automated tap-target measurement at 360 px phone width (T027, spec FR-013 / SC-005).
// Verifies every shard (all 48, including Heartring) and every visible interactive control
// in the planning screen is at least 44 x 44 CSS px with no stolen taps.
//
//   node games/conquest/ui/scripts/measure-targets.ts   (after `bun run demo:build`)
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, '..', '..', '..', '..');
const demoDir = join(rootDir, 'apps', 'demo');
const requireFromDemo = createRequire(join(demoDir, 'package.json'));
const { chromium } = requireFromDemo('playwright-core') as typeof import('playwright-core');
const PORT = 5181;
const BASE = `http://127.0.0.1:${PORT}/`;

async function startPreview(): Promise<{ stop: () => void }> {
  const vite = [
    join(demoDir, 'node_modules', 'vite', 'bin', 'vite.js'),
    join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js'),
  ].find((p) => existsSync(p));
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
    child.on('exit', (code) => fail(new Error(`preview exited ${code}`)));
  });
  return { stop: () => child.kill() };
}

const server = await startPreview();
let browser = null;
try {
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await browser.newContext({
    viewport: { width: 360, height: 740 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const page = await ctx.newPage();
  await page.goto(BASE);
  await page.evaluate(() => document.fonts.ready);
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.waitForSelector('.match[data-phase="plan"]');

  const ids = await page.$$eval('[data-shard-id]', (els) => els.map((e) => Number(e.getAttribute('data-shard-id'))));
  const failures: string[] = [];
  let minShard = Infinity;
  let minShardId = -1;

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
    if (size < minShard) {
      minShard = size;
      minShardId = id;
    }
    if (size < 44) failures.push(`shard ${id} (${r.kind}): ${r.w.toFixed(1)}x${r.h.toFixed(1)} px (< 44 px)`);
    if (r.stolen.length) failures.push(`shard ${id} (${r.kind}): stolen taps ${r.stolen.join(' ')}`);
  }

  // Select the player's Haven so order controls are visible and measure every visible button.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.locator('.match .map [data-shard-id="0"]').click();
  const buttons = await page.evaluate(() => {
    const out: Array<{ label: string; w: number; h: number }> = [];
    for (const btn of document.querySelectorAll('.match button')) {
      const r = btn.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const label = (btn.getAttribute('aria-label') ?? btn.textContent ?? '').replace(/\s+/g, ' ').trim();
      out.push({ label, w: r.width, h: r.height });
    }
    return out;
  });

  let minBtn = Infinity;
  for (const b of buttons) {
    const size = Math.min(b.w, b.h);
    if (size < minBtn) minBtn = size;
    if (b.w < 44 || b.h < 44) {
      failures.push(`button "${b.label}": ${b.w.toFixed(1)}x${b.h.toFixed(1)} px (< 44 px)`);
    }
  }

  console.log(
    `[measure-targets] 360px: ${ids.length} shards (min ${minShard.toFixed(1)} px on shard ${minShardId}), ${buttons.length} visible buttons (min ${minBtn.toFixed(1)} px)`,
  );
  if (failures.length) {
    console.error('[measure-targets] FAILED:');
    for (const f of failures) console.error('  -', f);
    process.exitCode = 1;
  } else {
    console.log('[measure-targets] PASSED: every shard and control >= 44x44 px at 360 px width.');
  }
  await ctx.close();
} finally {
  await browser?.close();
  server.stop();
}
