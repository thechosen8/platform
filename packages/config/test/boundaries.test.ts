import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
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

/** Room for the JSON report of the whole repository, which grows with it. */
const DEPCRUISE_MAX_BUFFER = 64 * 1024 * 1024;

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
      // The JSON report of the whole repository passes Node's default 1 MiB, and a cut-off
      // report fails to parse (seen on Windows while reviewing PR #43).
      maxBuffer: DEPCRUISE_MAX_BUFFER,
    },
  );
  if (proc.error) throw proc.error;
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

      // 4f. The registry's interface entry point (004 T025, research R17): for the web app and the
      // demo, and for nothing else. A server, a tool or a package that imported it would load a
      // game's Svelte interface
      const ui = 'registry-ui-only-web-and-demo';
      expect(findViolation('apps/server/src/bad-registry-ui.ts', '@chosen8/games-registry/ui', ui)).toBeDefined();
      expect(findViolation('tools/sim/bad-registry-ui.ts', 'packages/games-registry/src/ui.ts', ui)).toBeDefined();
      expect(findViolation('packages/platform/src/bad-registry-ui.ts', 'packages/games-registry/src/ui.ts', ui)).toBeDefined();
      expect(violations.filter((v) => v.rule.name === ui)).toHaveLength(3);
      expect(violations.filter((v) => v.from.endsWith('good-registry-ui.ts'))).toEqual([]);

      // 4g. The registry's server-side source loads no interface code (review of PR #45): only its
      // `src/ui.ts` may import a game's interface; nothing else in its source may import one, the
      // interface kit or svelte, by name or by path
      const serverSide = 'registry-source-no-interface-code';
      expect(findViolation('packages/games-registry/src/bad-interface-by-name.ts', '@chosen8/refbid-ui', serverSide)).toBeDefined();
      expect(findViolation('packages/games-registry/src/bad-interface-kit.ts', '@chosen8/ui-kit/match', serverSide)).toBeDefined();
      expect(findViolation('packages/games-registry/src/bad-interface-svelte.ts', 'svelte', serverSide)).toBeDefined();
      expect(findViolation('packages/games-registry/src/bad-interface-by-path.ts', 'games/refbid/ui/src/index.ts', serverSide)).toBeDefined();
      expect(findViolation('packages/games-registry/src/bad-interface-by-path.ts', 'packages/ui-kit/src/testing/html.ts', serverSide)).toBeDefined();
      expect(violations.filter((v) => v.rule.name === serverSide)).toHaveLength(5);
      expect(violations.filter((v) => v.from.endsWith('packages/games-registry/src/ui.ts'))).toEqual([]);

      // 4h. The kit's test helpers are for tests (review of PR #45)
      const helpers = 'uikit-testing-only-tests';
      expect(findViolation('apps/web/src/bad-uikit-testing.ts', '@chosen8/ui-kit/testing', helpers)).toBeDefined();
      expect(findViolation('packages/platform/src/bad-uikit-testing.ts', 'packages/ui-kit/src/testing/html.ts', helpers)).toBeDefined();
      expect(findViolation('packages/games-registry/src/bad-interface-by-path.ts', 'packages/ui-kit/src/testing/html.ts', helpers)).toBeDefined();
      expect(violations.filter((v) => v.rule.name === helpers)).toHaveLength(3);
      expect(violations.filter((v) => v.from.endsWith('good-uikit-testing.ts'))).toEqual([]);

      // 4d. The engine imports nothing but itself (SC-008): no npm package, no built-in, no workspace package
      const alone = 'engine-imports-nothing';
      expect(findViolation('packages/engine/src/bad-npm.ts', 'zod', alone)).toBeDefined();
      expect(findViolation('packages/engine/src/bad-builtin.ts', 'crypto', alone)).toBeDefined();
      expect(findViolation('packages/engine/src/bad-workspace.ts', '@chosen8/engine-testkit', alone)).toBeDefined();
      expect(violations.filter((v) => v.rule.name === alone)).toHaveLength(3);
      expect(violations.filter((v) => v.from.endsWith('packages/engine/src/good.ts'))).toEqual([]);

      // 4e. The protocol imports only zod and itself (004 T001): no other npm package, no built-in,
      // no workspace package by name or by path
      const zodOnly = 'protocol-imports-only-zod';
      expect(findViolation('packages/protocol/src/bad-workspace.ts', '@chosen8/engine', zodOnly)).toBeDefined();
      expect(findViolation('packages/protocol/src/bad-relative.ts', 'packages/engine/src/good.ts', zodOnly)).toBeDefined();
      expect(findViolation('packages/protocol/src/bad-npm.ts', 'hono', zodOnly)).toBeDefined();
      expect(findViolation('packages/protocol/src/bad-builtin.ts', 'crypto', zodOnly)).toBeDefined();
      expect(violations.filter((v) => v.rule.name === zodOnly)).toHaveLength(4);
      expect(violations.filter((v) => v.from.endsWith('packages/protocol/src/good.ts'))).toEqual([]);
      expect(violations.filter((v) => v.from.endsWith('packages/protocol/src/own.ts'))).toEqual([]);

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

describe('T050 purity lint: no clock, own randomness, timer or crypto in a game\'s rules or the engine (ESLint)', () => {
  interface LintMessage { readonly ruleId: string | null; readonly line: number; readonly message: string }

  /**
   * What ESLint says of the fixtures, by file, as `line rule name` for the forbidden name each message
   * is about. One run for all of them: starting ESLint is most of the cost.
   */
  let lint: Map<string, string[]> | undefined;
  function reported(...segments: string[]): string[] | undefined {
    if (lint === undefined) {
      const targets = [resolve(fixturesDir, 'games', 'alpha'), resolve(fixturesDir, 'packages', 'engine')];
      const args = [eslintBin, '--config', resolve(rootDir, 'eslint.config.js'), '--no-ignore', '--format', 'json', ...targets];
      const proc = spawnSync(process.execPath, args, { cwd: rootDir, encoding: 'utf8', timeout: SPAWN_TIMEOUT_MS });
      expect(proc.status).toBe(1);
      const files = JSON.parse(proc.stdout) as { readonly filePath: string; readonly messages: readonly LintMessage[] }[];
      lint = new Map(files.map((file) => [resolve(file.filePath), file.messages.map((message) => {
        const name = /no \`([A-Za-z.]+)\`/.exec(message.message)?.[1] ?? /'([A-Za-z.]+)'/.exec(message.message)?.[1] ?? '?';
        return `${message.line} ${message.ruleId} ${name}`;
      })]));
    }
    return lint.get(resolve(fixturesDir, ...segments));
  }
  const GLOBAL = 'no-restricted-globals';
  const MEMBER = 'no-restricted-properties';

  const fixtures: readonly (readonly [string, readonly string[]])[] = [
    ['impure-random.ts', [`2 ${MEMBER} Math.random`, `3 ${MEMBER} Math.random`, `4 ${MEMBER} Math.random`]],
    ['impure-clock.ts', [`2 ${GLOBAL} Date`, `3 ${GLOBAL} Date`, `4 ${GLOBAL} performance`, `5 ${MEMBER} Date`, `5 ${MEMBER} performance`]],
    ['impure-timers.ts', [
      `3 ${GLOBAL} setTimeout`, `4 ${GLOBAL} setInterval`, `5 ${GLOBAL} setImmediate`, `6 ${GLOBAL} clearTimeout`,
      `7 ${GLOBAL} clearInterval`, `8 ${GLOBAL} clearImmediate`, `9 ${GLOBAL} queueMicrotask`, `10 ${MEMBER} setTimeout`,
    ]],
    ['impure-crypto.ts', [`2 ${GLOBAL} crypto`, `3 ${MEMBER} crypto`]],
  ];
  for (const [fileName, expected] of fixtures) {
    it(
      `reports every use in a game's rules: ${fileName}`,
      () => {
        expect(reported('games', 'alpha', 'rules', 'src', fileName)).toEqual(expected);
      },
      PROCESS_TEST_TIMEOUT_MS,
    );
  }

  it(
    'reports them in the engine\'s source too, and the Bun global still',
    () => {
      expect(reported('packages', 'engine', 'src', 'impure.ts')).toEqual([
        `2 ${GLOBAL} Date`, `3 ${MEMBER} Math.random`, `4 ${GLOBAL} setTimeout`, `5 ${GLOBAL} crypto`, `6 ${GLOBAL} performance`, `8 ${GLOBAL} Bun`,
      ]);
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  it(
    'leaves pure rules alone, and does not reach a game\'s bots',
    () => {
      expect(reported('games', 'alpha', 'rules', 'src', 'pure.ts')).toEqual([]);
      expect(reported('games', 'alpha', 'bots', 'src', 'clock-allowed.ts')).toEqual([]);
      expect(reported('games', 'alpha', 'rules', 'src', 'bad.ts')).toEqual([]);
    },
    PROCESS_TEST_TIMEOUT_MS,
  );

  it(
    'passes on every game\'s rules and on the engine as they are',
    () => {
      const proc = spawnSync(
        process.execPath,
        [eslintBin, '--config', resolve(rootDir, 'eslint.config.js'), 'games/conquest/rules/src', 'games/refbid/rules/src', 'packages/engine/src'],
        { cwd: rootDir, encoding: 'utf8', timeout: SPAWN_TIMEOUT_MS },
      );
      expect(`${proc.status} ${proc.stdout}`).toBe('0 ');
    },
    PROCESS_TEST_TIMEOUT_MS,
  );
});

describe('SC-008 the engine has no dependencies', () => {
  it('its package.json names none of any kind', () => {
    const pkg = JSON.parse(readFileSync(resolve(rootDir, 'packages', 'engine', 'package.json'), 'utf8')) as Record<string, unknown>;
    for (const kind of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'bundledDependencies', 'bundleDependencies']) {
      expect(pkg[kind], kind).toBeUndefined();
    }
  });
});
