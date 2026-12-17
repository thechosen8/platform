// Replay: the functions that rebuild a match from what is stored (engine contract, sections 2 and 9).
// `initialState` and `applyStep` are the same functions the host uses, so a replay cannot drift from
// live play. `checkConfig` tests a match config against its game before the host starts on it.
// Pure, like everything in the engine.

import type {
  GameDefinition, GameEntry, GameEvent, GameTypes, MatchConfig, Move, SeatSetup, Verdict,
} from './contract.ts';
import { createRng, deriveSeed, publicSeedOf } from './rng.ts';
import type { StandardSchemaV1 } from './standard-schema.ts';

/** Why `checkConfig` refused a config. */
export type ConfigFault =
  | 'CONFIG_SHAPE'      // not an object with the members of `MatchConfig`
  | 'CONFIG_VERSION'    // `v` is not engine protocol version 1
  | 'CONFIG_GAME'       // another game id or rules version than the entry's
  | 'CONFIG_SEATS'      // seats not numbered 0, 1, 2 ... in order, outside the game's range, or an unknown occupant
  | 'CONFIG_TEAMS'      // teams where the game has none, missing where it needs them, or only for some seats
  | 'CONFIG_BOTS'       // a bot or a stand-in the entry does not have
  | 'CONFIG_OPTIONS'    // options the game's schema refuses
  | 'CONFIG_CLOCK'      // a clock value out of range
  | 'CONFIG_SEED'       // not 64 lower-case hex characters
  | 'CONFIG_SETTINGS';  // a host setting out of range

const SEED_FORMAT = /^[0-9a-f]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function refuse(code: ConfigFault, detail: unknown): Verdict {
  return { ok: false, code, detail };
}

/** A whole number of at least `min` that every runtime holds exactly. */
function isWhole(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
}

/**
 * Runs a Standard Schema and requires a synchronous result (engine contract, section 2).
 * A schema that throws, returns a promise or reports issues has refused the value.
 */
export function parseWith<T>(schema: StandardSchemaV1<unknown, T>, value: unknown): { ok: true; value: T } | { ok: false } {
  try {
    const result: unknown = schema['~standard'].validate(value);
    if (!isRecord(result) || typeof result['then'] === 'function') return { ok: false };
    if (result['issues'] !== undefined && result['issues'] !== null) return { ok: false };
    if (!('value' in result)) return { ok: false };
    return { ok: true, value: result['value'] as T };
  } catch {
    return { ok: false };
  }
}

/** The seats of a config as a game sees them. */
export function seatSetups(config: MatchConfig): SeatSetup[] {
  return config.seats.map(({ seat, team }) => ({ seat, team }));
}

/**
 * Tests a config against a game definition. `bots` are the bot ids the config may name, or null
 * when they are not known: the host has only the definition, so `startHost` checks everything but
 * whether the named bots exist (it still requires them to be named).
 * Never throws, whatever it is given.
 */
export function checkConfigFor<G extends GameTypes>(
  def: GameDefinition<G>, config: MatchConfig, bots: Readonly<Record<string, unknown>> | null,
): Verdict {
  try {
    return configVerdict(def, config, bots);
  } catch {
    // Only a config with members that throw when read gets here.
    return refuse('CONFIG_SHAPE', { expected: 'plain JSON' });
  }
}

function configVerdict<G extends GameTypes>(
  def: GameDefinition<G>, config: MatchConfig, bots: Readonly<Record<string, unknown>> | null,
): Verdict {
  const given: unknown = config;
  if (!isRecord(given) || !Array.isArray(given['seats']) || !isRecord(given['clock']) || !isRecord(given['settings'])) {
    return refuse('CONFIG_SHAPE', { expected: 'MatchConfig' });
  }
  if (given['v'] !== 1) return refuse('CONFIG_VERSION', { expected: 1 });
  if (given['gameId'] !== def.id || given['rulesVersion'] !== def.rulesVersion) {
    return refuse('CONFIG_GAME', { expected: { gameId: def.id, rulesVersion: def.rulesVersion } });
  }

  const seats: unknown[] = given['seats'];
  if (seats.length < def.seats.min || seats.length > def.seats.max || seats.length < 2 || seats.length > 8) {
    return refuse('CONFIG_SEATS', { count: seats.length, min: def.seats.min, max: def.seats.max });
  }
  const hasBot = (bot: unknown): boolean =>
    typeof bot === 'string' && bot !== '' && (bots === null || Object.prototype.hasOwnProperty.call(bots, bot));
  let withTeam = 0;
  for (let index = 0; index < seats.length; index++) {
    const entry = seats[index];
    if (!isRecord(entry) || entry['seat'] !== index || !isRecord(entry['occupant'])) return refuse('CONFIG_SEATS', { index });
    const kind = entry['occupant']['kind'];
    if (kind !== 'human' && kind !== 'bot') return refuse('CONFIG_SEATS', { index });
    const team = entry['team'];
    if (team !== null && !isWhole(team, 0)) return refuse('CONFIG_TEAMS', { seat: index });
    if (team !== null) withTeam++;
  }
  if (withTeam !== 0 && withTeam !== seats.length) return refuse('CONFIG_TEAMS', { expected: 'a team for every seat or for none' });
  if (withTeam !== 0 && def.teams === 'ffa') return refuse('CONFIG_TEAMS', { expected: 'no teams' });
  if (withTeam === 0 && def.teams === 'teams') return refuse('CONFIG_TEAMS', { expected: 'a team for every seat' });
  for (let index = 0; index < seats.length; index++) {
    const occupant = (seats[index] as { occupant: Record<string, unknown> }).occupant;
    if (occupant['kind'] === 'bot' && !hasBot(occupant['bot'])) return refuse('CONFIG_BOTS', { seat: index });
  }
  if (!hasBot(given['standInBot'])) return refuse('CONFIG_BOTS', { standInBot: given['standInBot'] });

  if (!parseWith(def.optionsSchema, given['options']).ok) return refuse('CONFIG_OPTIONS', {});

  const clock = given['clock'];
  if (!isWhole(clock['turnMs'], 1)) return refuse('CONFIG_CLOCK', { field: 'turnMs' });
  if (!isWhole(clock['bankMs'], 0)) return refuse('CONFIG_CLOCK', { field: 'bankMs' });
  if (!isWhole(clock['incrementMs'], 0)) return refuse('CONFIG_CLOCK', { field: 'incrementMs' });
  if (clock['firstTurnMs'] !== undefined && !isWhole(clock['firstTurnMs'], 1)) return refuse('CONFIG_CLOCK', { field: 'firstTurnMs' });
  if (clock['matchCapMs'] !== undefined && !isWhole(clock['matchCapMs'], 1)) return refuse('CONFIG_CLOCK', { field: 'matchCapMs' });

  if (typeof given['seed'] !== 'string' || !SEED_FORMAT.test(given['seed'])) return refuse('CONFIG_SEED', {});

  const settings = given['settings'];
  const least: [string, number][] = [
    ['countdownMs', 0], ['botBudgetMs', 1], ['resumeMinMs', 0], ['botReactMs', 0],
    ['forfeitMissed', 1], ['forfeitOfflineMs', 1], ['snapshotEvery', 1],
  ];
  for (const [field, min] of least) {
    if (!isWhole(settings[field], min)) return refuse('CONFIG_SETTINGS', { field });
  }
  return { ok: true };
}

/**
 * Tests a match config against its game entry: the protocol version, the game and its rules version,
 * the seats (numbered from 0, within the game's range, teams for all or none as the game allows), the
 * bots and the stand-in (keys of the entry's bots), the options (the game's schema), the clock, the
 * seed and the host settings (data-model.md gives the ranges). A shell runs it on the finished config
 * before `startHost`. It never throws.
 */
export function checkConfig<G extends GameTypes>(entry: GameEntry<G>, config: MatchConfig): Verdict {
  let def: GameDefinition<G>;
  let bots: Readonly<Record<string, unknown>>;
  try {
    def = entry.definition;
    bots = entry.bots;
    if (!isRecord(def) || !isRecord(bots)) return refuse('CONFIG_SHAPE', { expected: 'GameEntry' });
  } catch {
    return refuse('CONFIG_SHAPE', { expected: 'GameEntry' });
  }
  return checkConfigFor(def, config, bots);
}

/**
 * The state a match starts from: `setup` with the seats, the stored options, the public seed and the
 * two random sources of engine contract section 5. The game never gets the match seed.
 */
export function initialState<G extends GameTypes>(def: GameDefinition<G>, config: MatchConfig<G['options']>): G['state'] {
  const publicSeed = publicSeedOf(config.seed);
  return def.setup({
    seats: seatSetups(config),
    options: config.options,
    publicSeed,
    publicRng: createRng(publicSeed),
    secretRng: createRng(deriveSeed(config.seed, 2)),
  });
}

/**
 * Resolves one step: `resolve` with the batch and the step's own random stream. The batch may be a
 * stored one (with who acted): the game is handed only seat and action, as it was in live play.
 */
export function applyStep<G extends GameTypes>(
  def: GameDefinition<G>, config: MatchConfig<G['options']>, state: G['state'],
  step: { step: number; batch: readonly Move<G['action']>[] },
): { state: G['state']; events: GameEvent<G['event']>[] } {
  const batch: Move<G['action']>[] = step.batch.map(({ seat, action }) => ({ seat, action }));
  return def.resolve(state, batch, createRng(deriveSeed(config.seed, 3, step.step)));
}
