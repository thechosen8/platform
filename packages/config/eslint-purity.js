// Lint for impurity in rules (spec 002, tasks T050; constitution: rules are pure and deterministic).
// A game's rules and the engine read no clock, draw no randomness of their own and start no timer:
// time is an input of the match host, and randomness comes from the `Rng` the engine builds from the
// match seed (engine contract, section 3, rule 1). The property kit finds a game that breaks this
// when a match is played; this finds it when the line is written.
//
// The root eslint.config.js adds these blocks after its own, and a later block's rule replaces an
// earlier one's, so the lists the root config gives every file are passed in and kept.

/** Where the rules apply: every game's rules source and the engine's source. Tests are not included. */
export const PURE_FILES = ['**/games/*/rules/src/**', '**/packages/engine/src/**'];

const WHY = 'Rules and the engine are pure (engine contract, section 3, rule 1)';

/** Globals that read a clock, start a timer or draw randomness, each with what to use instead. */
const IMPURE_GLOBALS = [
  ['Date', 'time is an input: the host is given `now`, and a game needs none.'],
  ['performance', 'time is an input: the host is given `now`, and a game needs none.'],
  ['setTimeout', 'the host asks its shell for a wake-up with a `schedule` effect.'],
  ['setInterval', 'the host asks its shell for a wake-up with a `schedule` effect.'],
  ['setImmediate', 'the host asks its shell for a wake-up with a `schedule` effect.'],
  ['clearTimeout', 'the host asks its shell for a wake-up with a `schedule` effect.'],
  ['clearInterval', 'the host asks its shell for a wake-up with a `schedule` effect.'],
  ['clearImmediate', 'the host asks its shell for a wake-up with a `schedule` effect.'],
  ['queueMicrotask', 'rules answer at once, in the call that asked.'],
  ['crypto', 'randomness comes from the `Rng` the engine hands in; the engine\'s own generator is written out in rng.ts.'],
];

/**
 * The blocks to add to a flat config. `globals` and `properties` are the entries every file already
 * has for `no-restricted-globals` and `no-restricted-properties`. Destructuring (`const { random } = Math`)
 * is reported by `no-restricted-properties` as well.
 */
export function purityBlocks({ globals = [], properties = [] } = {}) {
  return [
    {
      files: PURE_FILES,
      rules: {
        'no-restricted-globals': [
          'error',
          ...globals,
          ...IMPURE_GLOBALS.map(([name, instead]) => ({ name, message: `${WHY}: no \`${name}\`; ${instead}` })),
        ],
        'no-restricted-properties': [
          'error',
          ...properties,
          { object: 'Math', property: 'random', message: `${WHY}: no \`Math.random\`; randomness comes from the \`Rng\` the engine hands in.` },
          // The same globals reached through the global object.
          ...['globalThis', 'window', 'self', 'global'].flatMap((object) =>
            IMPURE_GLOBALS.map(([name, instead]) => ({ object, property: name, message: `${WHY}: no \`${name}\`; ${instead}` }))),
        ],
      },
    },
  ];
}
