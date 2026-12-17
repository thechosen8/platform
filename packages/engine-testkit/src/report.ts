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
  validate: 'validate and the schemas answer whatever they are given and never throw',
  bots: 'no bot of the entry fails or gives an answer the game refuses',
  frozenArguments: 'no rules function changes an argument: the match is the same with every argument frozen',
  nonInterference: 'no viewer can tell a state from its hidden variant, by its view, the decision or what the next step sends it',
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
  tableIndex: number;
  options: unknown;              // the game's options at that table
  seats: number;
  teams: (number | null)[];
  seed: string;                  // the match seed, 64 hex characters
  step: number;                  // steps resolved when it showed; the earliest the kit found
  message: string;
  reproduce: string;             // a shell command that checks this case alone
}

/** The environment variable through which a reproduce command names its case. */
export const REPLAY_VARIABLE = 'CHOSEN8_KIT_REPLAY';

const TOKEN = /([A-Za-z]+):(\d+):([0-9a-f]{64})/;

/** `<variable>=<property>:<table>:<seed> <command>`: the command, with the case to check in its environment. */
export function reproduceCommand(replay: Replay, command: string): string {
  return `${REPLAY_VARIABLE}=${replay.property}:${replay.table}:${replay.seed} ${command}`;
}

/** The case a reproduce command, or the value of its variable, names; null when the text names none. */
export function parseReplay(text: string): Replay | null {
  const found = TOKEN.exec(text);
  if (found === null) return null;
  const property = PROPERTIES.find((name) => name === found[1]);
  return property === undefined ? null : { property, table: Number(found[2]), seed: found[3]! };
}

export function formatFailure(failure: KitFailure): string {
  const teams = failure.teams.every((team) => team === null) ? 'no teams' : `teams ${failure.teams.join(' ')}`;
  return [
    `Property "${failure.property}" failed for ${failure.game.id} (rules version ${failure.game.rulesVersion}).`,
    `  expected:  ${PROPERTY_MEANING[failure.property]}`,
    `  found:     ${failure.message}`,
    `  table:     ${failure.table} (${failure.seats} seats, ${teams})`,
    `  options:   ${JSON.stringify(failure.options)}`,
    `  seed:      ${failure.seed}`,
    `  step:      step ${failure.step}`,
    `  reproduce: ${failure.reproduce}`,
  ].join('\n');
}
