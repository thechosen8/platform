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
      timeout: 15000,
    },
  );
  if (!proc.stdout.trim()) {
    throw new Error(`depcruise produced no stdout (status=${proc.status}):\n${proc.stderr}`);
  }
  const report = JSON.parse(proc.stdout) as DepCruiseReport;
  return { status: proc.status, report };
}

describe('FR-009 import boundary rules (dependency-cruiser)', () => {
  it('reports every fixture violation with file, import and rule name, and allows type-only api-client server import', () => {
    const { report } = runDepCruise(fixturesDir, ['apps', 'packages', 'games']);
    expect(report.summary.error).toBeGreaterThan(0);

    // Also confirm the CLI exits non-zero when violations exist (default err output).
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
      { cwd: fixturesDir, encoding: 'utf8', timeout: 15000 },
    );
    expect(cliProc.status).not.toBe(0);

    const violations = report.summary.violations;
    const findViolation = (fromSuffix: string, toSuffix: string, ruleName: string) =>
      violations.find(
        (v) =>
          v.from.endsWith(fromSuffix) &&
          v.to.endsWith(toSuffix) &&
          v.rule.name === ruleName,
      );

    // 1. Game rules importing a non-engine package
    expect(
      findViolation(
        'games/alpha/rules/src/bad.ts',
        'packages/platform/src/index.ts',
        'game-rules-only-engine',
      ),
    ).toBeDefined();

    // 2. Game bots importing another game
    expect(
      findViolation(
        'games/alpha/bots/src/bad.ts',
        'games/beta/rules/src/index.ts',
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
  });

  it('passes cleanly on the real repository', () => {
    const { status, report } = runDepCruise(rootDir, ['apps', 'packages', 'games', 'tools']);
    expect(status).toBe(0);
    expect(report.summary.violations).toEqual([]);
  });
});

describe('FR-010 Bun global lint rule (ESLint)', () => {
  it('fails on the Bun-outside-adapter fixture naming file, line, Bun and rule', () => {
    const badBunFixture = resolve(fixturesDir, 'apps', 'server', 'src', 'bad-bun.ts');
    const proc = spawnSync(
      process.execPath,
      [
        eslintBin,
        '--config',
        resolve(rootDir, 'eslint.config.js'),
        '--no-ignore',
        badBunFixture,
      ],
      {
        cwd: rootDir,
        encoding: 'utf8',
        timeout: 15000,
      },
    );

    expect(proc.status).toBe(1);
    const output = `${proc.stdout}\n${proc.stderr}`;
    expect(output).toContain('bad-bun.ts');
    expect(output).toContain('2:31');
    expect(output).toContain('no-restricted-globals');
    expect(output).toContain('Bun');
  });

  it('allows the Bun global inside apps/server/src/runtime/bun.ts', () => {
    const bunAdapter = resolve(rootDir, 'apps', 'server', 'src', 'runtime', 'bun.ts');
    const proc = spawnSync(
      process.execPath,
      [eslintBin, '--config', resolve(rootDir, 'eslint.config.js'), bunAdapter],
      {
        cwd: rootDir,
        encoding: 'utf8',
        timeout: 15000,
      },
    );
    expect(proc.status).toBe(0);
  });
});
