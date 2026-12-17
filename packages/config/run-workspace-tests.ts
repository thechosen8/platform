import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, '..', '..');

interface RootPkg {
  workspaces?: string[];
}

interface WorkspacePkg {
  name?: string;
  scripts?: Record<string, string>;
}

// Expands simple workspace path globs (e.g. "apps/*", "games/*/*") into
// sorted directory paths relative to rootDir.
function expandGlob(baseDir: string, segments: readonly string[]): string[] {
  if (segments.length === 0) {
    return existsSync(join(baseDir, 'package.json')) ? [baseDir] : [];
  }
  const [head, ...rest] = segments;
  if (head === '*') {
    if (!existsSync(baseDir)) return [];
    const results: string[] = [];
    for (const entry of readdirSync(baseDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name.startsWith('.')) {
        continue;
      }
      results.push(...expandGlob(join(baseDir, entry.name), rest));
    }
    return results;
  }
  if (head === undefined) return [];
  const next = join(baseDir, head);
  return existsSync(next) ? expandGlob(next, rest) : [];
}

const rootPkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')) as RootPkg;
const workspaceDirs = new Set<string>();
for (const pattern of rootPkg.workspaces ?? []) {
  for (const dir of expandGlob(rootDir, pattern.split('/'))) {
    workspaceDirs.add(dir);
  }
}

const sortedDirs = [...workspaceDirs].sort();
let failed = false;

for (const dir of sortedDirs) {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as WorkspacePkg;
  if (!pkg.scripts?.test) continue;

  const label = pkg.name ?? dir;
  console.log(`\n=== ${label} ===`);
  const result = spawnSync('bun', ['run', '--cwd', dir, 'test'], {
    cwd: rootDir,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    failed = true;
  }
}

// Also run non-workspace game script tests (e.g. games/conquest/scripts/test/*.test.ts)
// sequentially with the same two-worker cap.
const gamesDir = join(rootDir, 'games');
if (existsSync(gamesDir)) {
  const gameNames = readdirSync(gamesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  for (const game of gameNames) {
    const scriptTestDir = join(gamesDir, game, 'scripts', 'test');
    if (!existsSync(scriptTestDir)) continue;
    const testFiles = readdirSync(scriptTestDir)
      .filter((name) => name.endsWith('.test.ts'))
      .sort()
      .map((name) => join(scriptTestDir, name));
    if (testFiles.length === 0) continue;

    console.log(`\n=== games/${game}/scripts ===`);
    const result = spawnSync('node', ['--test', '--test-concurrency=2', ...testFiles], {
      cwd: rootDir,
      stdio: 'inherit',
    });
    if (result.status !== 0) {
      failed = true;
    }
  }
}

process.exit(failed ? 1 : 0);
