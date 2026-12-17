import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const configDir = resolve(here, '..');
const rootDir = resolve(configDir, '..', '..');
const fixturesDir = resolve(here, 'fixtures', 'violations');
const ts6Hook = pathToFileURL(resolve(configDir, 'ts6-hook.mjs')).href;
const depcruiseBin = resolve(
  configDir,
  'node_modules',
  'dependency-cruiser',
  'bin',
  'dependency-cruiser.mjs',
);
const eslintBin = resolve(configDir, 'node_modules', 'eslint', 'bin', 'eslint.js');

const PROCESS_TEST_TIMEOUT_MS = 30_000;
const SPAWN_TIMEOUT_MS = 25_000;

interface DepCruiseViolation {
  readonly from: string;
  readonly to: string;
  readonly rule: { readonly name: string; readonly severity: string };
}

interface DepCruiseReport {
  readonly summary: {
    readonly error: number;
    readonly violations: readonly DepCruiseViolation[];
  };
}

function runDepCruise(cwd: string, targets: readonly string[]): {
  status: number | null;
  report: DepCruiseReport;
} {
  const proc = spawnSync(
    process.execPath,
    [
      '--import',
      ts6Hook,
      depcruiseBin,
      '--config',
      resolve(rootDir, '.dependency-cruiser.cjs'),
      '--output-type',
      'json',
      ...targets,
    ],
    {
      cwd,
      encoding: 'utf8',
      timeout: SPAWN_TIMEOUT_MS,
    },
  );
  if (!proc.stdout.trim()) {
    throw new Error(`depcruise produced no stdout (status=${proc.status}):\n${proc.stderr}`);
  }
  const report = JSON.parse(proc.stdout) as DepCruiseReport;
  return { status: proc.status, report };
}

function runEslint(filePath: string, noIgnore: boolean) {
  const args = [eslintBin, '--config', resolve(rootDir, 'eslint.config.js')];
  if (noIgnore) args.push('--no-ignore');
  args.push(filePath);
  return spawnSync(process.execPath, args, {
    cwd: rootDir,
    encoding: 'utf8',
    timeout: SPAWN_TIMEOUT_MS,
  });
}

describe('FR-009 import boundary rules (dependency-cruiser)', () => {
  it(
    'reports every fixture violation (relative, workspace, npm and Node built-in) and allows type-only api-client server import',
    () => {
      const { report } = runDepCruise(fixturesDir, ['apps', 'packages', 'games', 'tools']);
      expect(report.summary.error).toBeGreaterThan(0);

      // Confirm the CLI exits non-zero when violations exist (default err output).
      const cliProc = spawnSync(
        process.execPath,
        [
          '--import',
          ts6Hook,
          depcruiseBin,
          '--config',
          resolve(rootDir, '.dependency-cruiser.cjs'),
          'apps',
          'packages',
          'games',
        ],
        { cwd: fixturesDir, encoding: 'utf8', timeout: SPAWN_TIMEOUT_MS },
      );
      expect(cliProc.status).not.toBe(0);

      const violations = report.summary.violations;
      const findViolation = (fromSuffix: string, toMatch: string, ruleName: string) =>
        violations.find(
          (v) =>
            v.from.endsWith(fromSuffix) &&
            (v.to.endsWith(toMatch) || v.to === toMatch) &&
            v.rule.name === ruleName,
        );

      // 1. Game rules importing non-engine targets (relative, workspace package, npm package, Node built-in)
      expect(
        findViolation(
          'games/alpha/rules/src/bad.ts',
          'packages/platform/src/index.ts',
          'game-rules-only-engine',
        ),
      ).toBeDefined();
      expect(
        findViolation(
          'games/alpha/rules/src/bad-workspace.ts',
          '@chosen8/conquest-bots',
          'game-rules-only-engine',
        ),
      ).toBeDefined();
      expect(
        findViolation('games/alpha/rules/src/bad-npm.ts', 'zod', 'game-rules-only-engine'),
      ).toBeDefined();
      expect(
        findViolation('games/alpha/rules/src/bad-builtin.ts', 'fs', 'game-rules-only-engine'),
      ).toBeDefined();

      // 2. Game bots importing another game (relative and workspace package name)
      expect(
        findViolation(
          'games/alpha/bots/src/bad.ts',
          'games/beta/rules/src/index.ts',
          'game-bots-only-own-rules-and-engine',
        ),
      ).toBeDefined();
      expect(
        findViolation(
          'games/alpha/bots/src/bad-workspace.ts',
          '@chosen8/beta-rules',
          'game-bots-only-own-rules-and-engine',
        ),
      ).toBeDefined();

      // 3. Game UI importing the server
      expect(
        findViolation(
          'games/alpha/ui/src/bad.ts',
          'apps/server/src/app.ts',
          'game-ui-only-own-rules-uikit-and-engine',
        ),
      ).toBeDefined();

      // 4. Platform package importing a game
      expect(
        findViolation(
          'packages/platform/src/bad.ts',
          'games/alpha/rules/src/index.ts',
          'packages-no-game-imports',
        ),
      ).toBeDefined();

      // 4b. The property kit: its source may not import a game; its own tests may import the
      // reference game and no other
      expect(
        findViolation(
          'packages/engine-testkit/src/bad.ts',
          'games/alpha/rules/src/index.ts',
          'packages-no-game-imports',
        ),
      ).toBeDefined();
      expect(violations.filter((v) => v.from.endsWith('packages/engine-testkit/test/good.ts'))).toEqual([]);
      expect(
        findViolation(
          'packages/engine-testkit/test/bad.ts',
          'games/alpha/rules/src/index.ts',
          'testkit-tests-only-reference-game',
        ),
      ).toBeDefined();

      // 4c. The registry's testing hooks: for tools and for tests outside apps/, and for nothing
      // else (an app or a package's source that imported them would load every game's hooks)
      const hooks = 'registry-testing-only-tools-and-tests';
      expect(findViolation('apps/server/src/bad-registry-testing.ts', '@chosen8/games-registry/testing', hooks)).toBeDefined();
      expect(findViolation('apps/web/test/bad-registry-testing.ts', 'packages/games-registry/src/testing.ts', hooks)).toBeDefined();
      expect(findViolation('packages/platform/src/bad-registry-testing.ts', 'packages/games-registry/src/testing.ts', hooks)).toBeDefined();
      expect(violations.filter((v) => v.rule.name === hooks)).toHaveLength(3);
      expect(violations.filter((v) => v.from.endsWith('good-registry-testing.ts'))).toEqual([]);

      // 5. Non-api-client package importing an app
      expect(
        findViolation(
          'packages/db/src/bad.ts',
          'apps/server/src/app.ts',
          'packages-no-app-imports',
        ),
      ).toBeDefined();

      // 6. api-client value import from server is rejected
      expect(
        findViolation(
          'packages/api-client/src/bad-value.ts',
          'apps/server/src/app.ts',
          'api-client-only-type-only-server-import',
        ),
      ).toBeDefined();

      // 7. Allowed exception: api-client type-only import of server types produces 0 violations
      const goodTypeViolations = violations.filter((v) =>
        v.from.endsWith('packages/api-client/src/good-type.ts'),
      );
      expect(goodTypeViolations).toEqual([]);
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  it(
    'passes cleanly on the real repository',
    () => {
      const { status, report } = runDepCruise(rootDir, ['apps', 'packages', 'games', 'tools']);
      expect(status).toBe(0);
      expect(report.summary.violations).toEqual([]);
    },
    PROCESS_TEST_TIMEOUT_MS,
  );
});

describe('FR-010 Bun runtime lint rules (ESLint)', () => {
  it(
    'fails on the Bun-global fixture naming file, line, Bun and rule',
    () => {
      const badBunFixture = resolve(fixturesDir, 'apps', 'server', 'src', 'bad-bun.ts');
      const proc = runEslint(badBunFixture, true);
      expect(proc.status).toBe(1);
      const output = `${proc.stdout}\n${proc.stderr}`;
      expect(output).toContain('bad-bun.ts');
      expect(output).toContain('2:31');
      expect(output).toContain('no-restricted-globals');
      expect(output).toContain('Bun');
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  for (const [fileName, moduleName] of [
    ['bad-bun-import.ts', 'bun'],
    ['bad-bun-builtin.ts', 'bun:sqlite'],
    ['bad-hono-bun.ts', 'hono/bun'],
  ] as const) {
    it(
      `fails on ${fileName} importing '${moduleName}' outside the Bun adapter`,
      () => {
        const fixture = resolve(fixturesDir, 'apps', 'server', 'src', fileName);
        const proc = runEslint(fixture, true);
        expect(proc.status).toBe(1);
        const output = `${proc.stdout}\n${proc.stderr}`;
        expect(output).toContain(fileName);
        expect(output).toContain('no-restricted-imports');
        expect(output).toContain(moduleName);
      },
      PROCESS_TEST_TIMEOUT_MS,
    );
  }

  it(
    'allows the Bun global and hono/bun inside apps/server/src/runtime/bun.ts',
    () => {
      const bunAdapter = resolve(rootDir, 'apps', 'server', 'src', 'runtime', 'bun.ts');
      const proc = runEslint(bunAdapter, false);
      expect(proc.status).toBe(0);
    },
    PROCESS_TEST_TIMEOUT_MS,
  );
});
