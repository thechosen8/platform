import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { purityBlocks } from './packages/config/eslint-purity.js';

const here = dirname(fileURLToPath(import.meta.url));
const requireFromConfig = createRequire(new URL('./packages/config/package.json', import.meta.url));
const tsParser = requireFromConfig('@typescript-eslint/parser');

function loadGitignorePatterns() {
  const gitignorePath = resolve(here, '.gitignore');
  if (!existsSync(gitignorePath)) return [];
  return readFileSync(gitignorePath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#') && !line.startsWith('!'))
    .flatMap((pattern) => {
      const cleaned = pattern.replace(/^\/+/, '').replace(/\/+$/, '');
      if (cleaned.includes('/')) {
        return [cleaned, `${cleaned}/**`];
      }
      return [`**/${cleaned}`, `**/${cleaned}/**`];
    });
}

// What every file is held to (FR-010). The purity blocks below repeat the list of globals for the
// files they cover, because a later block's rule replaces an earlier one's.
const BUN_GLOBAL = {
  name: 'Bun',
  message: 'FR-010: the Bun global may only be used in apps/server/src/runtime/bun.ts.',
};
const BUN_ON_GLOBAL_THIS = {
  selector: "MemberExpression[object.name='globalThis'][property.name='Bun']",
  message: 'FR-010: globalThis.Bun may only be used in apps/server/src/runtime/bun.ts.',
};

export default [
  {
    ignores: [
      ...loadGitignorePatterns(),
      '.claude/**',
      '**/.claude/**',
      'packages/config/test/fixtures/**',
    ],
  },
  {
    files: ['**/*.ts', '**/*.mts', '**/*.cts', '**/*.js', '**/*.mjs', '**/*.cjs'],
    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2023,
      sourceType: 'module',
    },
    rules: {
      'no-restricted-globals': ['error', BUN_GLOBAL],
      'no-restricted-syntax': ['error', BUN_ON_GLOBAL_THIS],
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'bun',
              message: "FR-010: 'bun' imports may only be used in apps/server/src/runtime/bun.ts.",
            },
            {
              name: 'hono/bun',
              message: "FR-010: 'hono/bun' imports may only be used in apps/server/src/runtime/bun.ts.",
            },
          ],
          patterns: [
            {
              group: ['bun:*'],
              message: "FR-010: 'bun:*' built-in imports may only be used in apps/server/src/runtime/bun.ts.",
            },
          ],
        },
      ],
    },
  },
  // Rules and the engine read no clock, draw no randomness of their own and start no timer (T050).
  ...purityBlocks({ globals: [BUN_GLOBAL] }),
  {
    files: ['apps/server/src/runtime/bun.ts'],
    rules: {
      'no-restricted-globals': 'off',
      'no-restricted-syntax': 'off',
      'no-restricted-imports': 'off',
    },
  },
];
