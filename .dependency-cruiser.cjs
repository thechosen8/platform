/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'engine-imports-nothing',
      comment: 'SC-008: the engine has no dependencies. Its source imports only its own modules: no npm package, no Node or Bun built-in, no other workspace package.',
      severity: 'error',
      from: {
        path: '^packages/engine/src/',
      },
      to: {
        pathNot: '^packages/engine/src/',
      },
    },
    {
      name: 'protocol-imports-only-zod',
      comment: '004 T001: the protocol is the language-neutral contract a client in another language is generated from. Its source imports only zod and its own modules: no other npm package, no Node or Bun built-in, no other workspace package.',
      severity: 'error',
      from: {
        path: '^packages/protocol/src/',
      },
      to: {
        pathNot: [
          '^packages/protocol/src/',
          '^zod($|/)',
          '(^|/)node_modules/zod/',
        ],
      },
    },
    {
      name: 'game-rules-only-engine',
      comment: 'FR-009: game rules may import only the engine contract package and their own internal modules.',
      severity: 'error',
      from: {
        path: '^games/([^/]+)/rules/src/',
      },
      to: {
        pathNot: [
          '^games/$1/rules/',
          '^packages/engine/',
          '^@chosen8/engine($|/)',
        ],
      },
    },
    {
      name: 'game-bots-only-own-rules-and-engine',
      comment: 'FR-009: a game\'s bots may import only that game\'s rules, the engine, and their own internal modules.',
      severity: 'error',
      from: {
        path: '^games/([^/]+)/bots/src/',
      },
      to: {
        pathNot: [
          '^games/$1/bots/',
          '^games/$1/rules/',
          '^packages/engine/',
          '^@chosen8/$1-rules($|/)',
          '^@chosen8/engine($|/)',
        ],
      },
    },
    {
      name: 'game-ui-only-own-rules-uikit-and-engine',
      comment: 'FR-009: a game\'s UI may import only that game\'s rules, the shared UI kit, the engine, and UI libraries (never apps, other games, or platform packages).',
      severity: 'error',
      from: {
        path: '^games/([^/]+)/ui/src/',
      },
      to: {
        path: '^(apps/|games/|packages/|@chosen8/)',
        pathNot: [
          '^games/$1/ui/',
          '^games/$1/rules/',
          '^packages/ui-kit/',
          '^packages/engine/',
          '^@chosen8/$1-rules($|/)',
          '^@chosen8/ui-kit($|/)',
          '^@chosen8/engine($|/)',
        ],
      },
    },
    {
      name: 'packages-no-game-imports',
      comment: 'FR-009: engine and platform packages must not import any game. The registry does by design; the property kit\'s own tests (never its source) play the reference game and its broken copies, and only that game (see testkit-tests-only-reference-game).',
      severity: 'error',
      from: {
        path: '^packages/',
        pathNot: [
          '^packages/games-registry/',
          '^packages/engine-testkit/test/',
          '^packages/config/test/fixtures/',
        ],
      },
      to: {
        path: '^(games/|@chosen8/[^/]+-(rules|bots|ui)($|/))',
      },
    },
    {
      name: 'testkit-tests-only-reference-game',
      comment: 'FR-009: the property kit\'s own tests are exempt from packages-no-game-imports for the reference game alone. They may import no other game.',
      severity: 'error',
      from: {
        path: '^packages/engine-testkit/test/',
      },
      to: {
        path: '^(games/|@chosen8/[^/]+-(rules|bots|ui)($|/))',
        pathNot: '^(games/refbid/|@chosen8/refbid-(rules|bots)($|/))',
      },
    },
    {
      name: 'registry-testing-only-tools-and-tests',
      comment: 'FR-009: the registry\'s testing hooks (@chosen8/games-registry/testing) are for tools and for tests. Nothing under apps/ and no package\'s or game\'s source may import them, so no server loads a game\'s testing hooks.',
      severity: 'error',
      from: {
        pathNot: [
          '^tools/',
          '^(packages/[^/]+|games/[^/]+/[^/]+)/test/',
          '^packages/games-registry/src/testing\\.ts$',
        ],
      },
      to: {
        path: '^(packages/games-registry/src/testing(\\.ts)?$|@chosen8/games-registry/testing($|/))',
      },
    },
    {
      name: 'registry-ui-only-web-and-demo',
      comment: '004 T025 (research R17): the registry\'s interface entry point (@chosen8/games-registry/ui) loads a game\'s Svelte interface. Only the web app and the demo may import it, so no server, worker, tool or package loads interface code. The registry\'s own tests may.',
      severity: 'error',
      from: {
        pathNot: [
          '^apps/(web|demo)/',
          '^packages/games-registry/src/ui\\.ts$',
          '^packages/games-registry/test/',
        ],
      },
      to: {
        path: '^(packages/games-registry/src/ui(\\.ts)?$|@chosen8/games-registry/ui($|/))',
      },
    },
    {
      name: 'registry-source-no-interface-code',
      comment: '004 (review of PR #45): the registry is exempt from packages-no-game-imports because it names every game, and a server imports its root entry point. So its source, other than src/ui.ts, may import no game\'s interface, no part of the interface kit and not svelte: a server would load them.',
      severity: 'error',
      from: {
        path: '^packages/games-registry/src/',
        pathNot: '^packages/games-registry/src/ui\\.ts$',
      },
      to: {
        path: '^(games/[^/]+/ui/|@chosen8/[^/]+-ui($|/)|packages/ui-kit/|@chosen8/ui-kit($|/)|svelte($|/))|(^|/)node_modules/svelte/',
      },
    },
    {
      name: 'uikit-testing-only-tests',
      comment: '004 (review of PR #45): the kit\'s markup helpers (@chosen8/ui-kit/testing) are for tests. No app and no package\'s or game\'s source may import them.',
      severity: 'error',
      from: {
        pathNot: [
          '^(packages/[^/]+|games/[^/]+/[^/]+)/test/',
          '^packages/ui-kit/src/testing/',
        ],
      },
      to: {
        path: '^(packages/ui-kit/src/testing/|@chosen8/ui-kit/testing($|/))',
      },
    },
    {
      name: 'packages-no-app-imports',
      comment: 'FR-009: no package may import from an app (except a type-only import of server route types by packages/api-client).',
      severity: 'error',
      from: {
        path: '^(packages|games)/',
        pathNot: [
          '^packages/api-client/',
          '^packages/config/test/fixtures/',
        ],
      },
      to: {
        path: '^(apps/|@chosen8/(server|worker|web|demo)($|/))',
      },
    },
    {
      name: 'api-client-only-type-only-server-import',
      comment: 'FR-009: packages/api-client may import from apps/server only as a type-only import.',
      severity: 'error',
      from: {
        path: '^packages/api-client/',
      },
      to: {
        path: '^(apps/|@chosen8/(server|worker|web|demo)($|/))',
        dependencyTypesNot: ['type-only'],
      },
    },
  ],
  options: {
    doNotFollow: {
      path: 'node_modules',
    },
    exclude: {
      path: [
        'node_modules',
        'packages/config/test/fixtures',
        'dist',
        'build',
        '\\.svelte-kit',
      ],
    },
    tsPreCompilationDeps: true,
    tsConfig: {
      fileName: 'tsconfig.json',
    },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.json'],
    },
  },
};
