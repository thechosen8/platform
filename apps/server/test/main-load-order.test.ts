import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// A start that fails on the environment must fail at once (review of PR #33, finding 7): the
// authentication library, the database client and the mail library took over two seconds to
// load on Node, which the fail-fast tests of env.test.ts then waited for. main.ts therefore
// loads them only after `loadEnv()`.

describe('main.ts load order', () => {
  const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');

  it('imports nothing but the environment check before it has run (types aside)', () => {
    const staticImports = source
      .split('\n')
      .filter((line) => /^import\s/.test(line) && !/^import type\s/.test(line))
      .map((line) => /from '([^']+)'/.exec(line)?.[1]);
    expect(staticImports).toEqual(['./env.ts']);
  });

  it('checks the environment before the first dynamic import', () => {
    const check = source.indexOf('loadEnv()');
    const firstLoad = source.indexOf('import(');
    expect(check).toBeGreaterThan(0);
    expect(firstLoad).toBeGreaterThan(check);
  });
});
