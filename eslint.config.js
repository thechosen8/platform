import { createRequire } from 'node:module';

const requireFromConfig = createRequire(new URL('./packages/config/package.json', import.meta.url));
const tsParser = requireFromConfig('@typescript-eslint/parser');

export default [
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/.svelte-kit/**',
      '**/.shots/**',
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
      'no-restricted-globals': [
        'error',
        {
          name: 'Bun',
          message: 'FR-010: the Bun global may only be used in apps/server/src/runtime/bun.ts.',
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[object.name='globalThis'][property.name='Bun']",
          message: 'FR-010: globalThis.Bun may only be used in apps/server/src/runtime/bun.ts.',
        },
      ],
    },
  },
  {
    files: ['apps/server/src/runtime/bun.ts'],
    rules: {
      'no-restricted-globals': 'off',
      'no-restricted-syntax': 'off',
    },
  },
];
