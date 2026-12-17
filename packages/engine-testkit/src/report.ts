// Failure reports (spec FR-030): the game, the table with its options and seat count, the match
// seed and the step, and a command that runs exactly the failing case again.

/** The properties of spec FR-029, in the order the kit checks them. */
export const PROPERTIES = [
  'determinism', 'roundTrip', 'resume', 'termination', 'placements', 'validate', 'bots', 'frozenArguments',
  'nonInterference', 'publicSeed',
] as const;

export type PropertyName = typeof PROPERTIES[number];

/** What each property says of a game. */
export const PROPERTY_MEANING: Readonly<Record<PropertyName, string>> = Object.freeze({
  determinism: 'the same seed and table give the same match, whatever the clock and Math.random say',
  roundTrip: 'everything is plain JSON, and the match is the same when each state is stored as JSON and read back with its keys in another order',
  resume: 'a match restarted from a snapshot and its later records ends as the match played straight through',
  termination: 'the match ends within maxSteps steps, and no rules function fails on the way',
  placements: 'outcome gives a valid ranking on every state of the match',
  validate: 'validate, defaultAction and the schemas answer whatever they are given and never throw, and a default action is one validate accepts',
  bots: 'every bot of the entry plays, and none fails or gives an answer the game refuses',
  frozenArguments: 'no rules function changes an argument: the match is the same with every argument frozen',
  nonInterference: 'no viewer can tell a state from its hidden variant, or the batch of a step from another the game calls hidden, by its view, the decision or what the step sends it',
  publicSeed: 'what setup shows from public randomness depends on the public seed alone',
});

/** One case of one property: a table of the run, and a match seed. */
export interface Replay {
  property: PropertyName;
  table: number;     // index into the run's tables
  seed: string;      // the match seed
}

export interface KitFailure {
  property: PropertyName;
  game: { id: string; rulesVersion: number };
  table: string;                 // the table's label
  tableIndex: number;            // -1: the failure is about the whole run, and `seed` is the run seed
  options: unknown;              // the game's options at that table
  seats: number;
  teams: (number | null)[];
  seed: string;                  // the match seed, 64 hex characters
  step: number;                  // steps resolved when it showed; the earliest the kit found
  message: string;
  reproduce: string;             // a command for a POSIX shell that checks this case alone
  reproducePowerShell: string;   // the same for PowerShell
}

/** The environment variable through which a reproduce command names its case. */
export const REPLAY_VARIABLE = 'CHOSEN8_KIT_REPLAY';

const TOKEN = /([A-Za-z]+):(\d+):([0-9a-f]{64})/;

/** `<variable>=<property>:<table>:<seed> <command>`: the command, with the case to check in its environment. */
export function reproduceCommand(replay: Replay, command: string): string {
  return `${REPLAY_VARIABLE}=${replay.property}:${replay.table}:${replay.seed} ${command}`;
}

/** The same for PowerShell, which has no `VAR=value command`: the variable is set, the command run, the variable removed. */
export function reproducePowerShell(replay: Replay, command: string): string {
  return `$env:${REPLAY_VARIABLE}='${replay.property}:${replay.table}:${replay.seed}'; ${command}; Remove-Item Env:${REPLAY_VARIABLE}`;
}

/** The case a reproduce command, or the value of its variable, names; null when the text names none. */
export function parseReplay(text: string): Replay | null {
  const found = TOKEN.exec(text);
  if (found === null) return null;
  const property = PROPERTIES.find((name) => name === found[1]);
  return property === undefined ? null : { property, table: Number(found[2]), seed: found[3]! };
}

export function formatFailure(failure: KitFailure): string {
  const head = [
    `Property "${failure.property}" failed for ${failure.game.id} (rules version ${failure.game.rulesVersion}).`,
    `  expected:  ${PROPERTY_MEANING[failure.property]}`,
    `  found:     ${failure.message}`,
  ];
  if (failure.tableIndex < 0) {
    return [...head, `  table:     none, this is about ${failure.table}`, `  run seed:  ${failure.seed}`, `  reproduce: ${failure.reproduce}`].join('\n');
  }
  const teams = failure.teams.every((team) => team === null) ? 'no teams' : `teams ${failure.teams.join(' ')}`;
  return [
    ...head,
    `  table:     ${failure.table} (${failure.seats} seats, ${teams})`,
    `  options:   ${JSON.stringify(failure.options)}`,
    `  seed:      ${failure.seed}`,
    `  step:      step ${failure.step}`,
    `  reproduce: ${failure.reproduce}`,
    `             PowerShell: ${failure.reproducePowerShell}`,
  ].join('\n');
}
