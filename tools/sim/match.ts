// The generic headless simulator (spec 002, Story 4, FR-031 to FR-033; tasks T034): bot-only
// matches of any registered game, played through the real match host by the property kit's driver,
// each one checked by the kit's properties and hashed. The same arguments give the same hash file,
// byte for byte, on Bun and on Node.
//
//   bun  tools/sim/match.ts --game refbid --variant sealed --seats 2-8 --matches 100 --seed 1 --out .scratch/sim-bun
//   node tools/sim/match.ts --game refbid --variant sealed --seats 2-8 --matches 100 --seed 1 --out .scratch/sim-node
//
// This file knows no game. Games come from the registry, their tables from `GameTesting.tables`, and
// a variant is named by a value of the game's own options. The other entry point of this folder,
// `run.ts` (`bun run sim`), is the balance simulator of one game and shares nothing with this one.
//
// It prints counts, hashes and the seeds of matches that have ended, and never a state, a view or
// an action. Its own choices (the match seeds, which bot sits where) are drawn from the run seed
// through the engine's `deriveSeed`; it reads no clock and calls no `Math.random`.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRng, deriveSeed } from '@chosen8/engine';
import type { GameEntry, GameTesting, GameTypes, TestTable } from '@chosen8/engine';
import { DriverError, KitError, PROPERTIES, checkMatchProperties, goldenOf, goldenText, stateHash } from '@chosen8/engine-testkit';
import type { KitCounts, MatchRun, PropertyName } from '@chosen8/engine-testkit';
import { games as registeredGames } from '@chosen8/games-registry';
import { testingOf as registeredTestingOf } from '@chosen8/games-registry/testing';
import { addMatch, formatStats, runStats, tableStats } from './stats.ts';
import type { MatchFacts, RunStats } from './stats.ts';

type Entry = GameEntry<GameTypes>;
type Testing = GameTesting<GameTypes>;
type Table = TestTable<unknown>;

/** Where the simulator finds games and their testing hooks: the registry, or a test's own. */
export interface SimGames {
  entries: readonly Entry[];
  testingOf(entry: Entry): Testing | undefined;
}

const REGISTRY: SimGames = { entries: registeredGames, testingOf: registeredTestingOf };

// Seeds the simulator derives. Domains from 100 are for tools (engine contract, section 5); the
// property kit uses 110 to 117.
const D_MATCH = 100;   // a = the match's number in the run: its match seed
const D_BOTS = 101;    // from the match seed: which bot the deal starts with

/** Host settings of a simulated match, as the kit plays its own: snapshots often enough to restart from. */
const SETTINGS = { snapshotEvery: 5 };

/**
 * Hidden variants, and other batches, asked of the game for each state and viewer of a match. The
 * kit asks for three because it plays two matches at a table; a run here plays many, so one each
 * reaches more of them at a third of the cost.
 */
const DRAWS = 1;

const SEED_FORMAT = /^[0-9a-f]{64}$/;

export const USAGE = [
  'Usage: bun|node tools/sim/match.ts --game <id|all> [options]',
  '  --game <id|all>        a registered game (its newest rules version), or every registered entry',
  '  --rules-version <n>    that rules version of the game',
  '  --variant <v|all>      tables whose options have the value v, or k=v for the option k; several with commas',
  '  --seats <n|a-b|a,b>    tables with that many seats; the game needs a table for every count named',
  '  --table <n|a,b>        tables by their index in the game\'s list, instead of --variant and --seats',
  '  --matches <n>          matches per table (default 10)',
  '  --total <n>            matches in the whole run, spread evenly over the tables, instead of --matches',
  '  --seed <n|hex>         the run seed: a whole number, or 64 lower-case hex characters (default 1)',
  '  --replay-seed <hex>    play the one match with this match seed, at the one table chosen',
  '  --properties <a,b>     only these properties of the kit (default: all)',
  '  --fuzz-runs <n>        generated actions per match for the validate property (default 20)',
  '  --out <dir>            write hashes.txt and summary.json there',
  '  --golden <dir>         write every match without a problem there as a golden replay',
].join('\n');

/** The simulator was asked for a run it cannot play. */
export class SimError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SimError';
  }
}

export interface SimArgs {
  game: string;                         // a game id, or 'all'
  rulesVersion: number | null;          // null: the newest
  variant: string[];                    // terms `value` or `key=value`; empty: every variant
  seats: number[] | null;               // null: every seat count
  tables: number[] | null;              // indexes into the game's tables; null: chosen by variant and seats
  matches: number | null;               // per table
  total: number | null;                 // for the whole run
  seed: string;                         // the run seed, 64 lower-case hex characters
  replaySeed: string | null;
  properties: PropertyName[];
  fuzzRuns: number;
  out: string | null;
  golden: string | null;
}

const FLAGS = ['game', 'rules-version', 'variant', 'seats', 'table', 'matches', 'total', 'seed', 'replay-seed', 'properties', 'fuzz-runs', 'out', 'golden'] as const;
type Flag = typeof FLAGS[number];

function whole(text: string, flag: string, least: number): number {
  if (!/^\d{1,9}$/.test(text) || Number(text) < least) throw new SimError(`--${flag} takes a whole number of at least ${least}, not "${text}".`);
  return Number(text);
}

/** `6`, `2-8` and `2,5,8`, also mixed: the numbers named, ascending, each once. */
function numberList(text: string, flag: string): number[] {
  const found = new Set<number>();
  for (const part of text.split(',')) {
    const range = /^(\d{1,4})-(\d{1,4})$/.exec(part);
    if (range === null) {
      found.add(whole(part, flag, 0));
      continue;
    }
    const from = Number(range[1]);
    const to = Number(range[2]);
    if (from > to) throw new SimError(`--${flag}: the range "${part}" runs backwards.`);
    for (let n = from; n <= to; n++) found.add(n);
  }
  return [...found].sort((a, b) => a - b);
}

/** The run seed from `--seed`: 64 hex characters as they are, a whole number as that number in 64 hex digits. */
export function runSeedOf(text: string): string {
  if (SEED_FORMAT.test(text)) return text;
  if (!/^\d{1,15}$/.test(text)) throw new SimError(`--seed takes a whole number or 64 lower-case hex characters, not "${text}".`);
  return Number(text).toString(16).padStart(64, '0');
}

/** The arguments of a run. Throws `SimError` for anything it does not understand. */
export function parseArgs(argv: readonly string[]): SimArgs {
  const given = new Map<Flag, string>();
  for (let index = 0; index < argv.length; index += 2) {
    const word = argv[index]!;
    const flag = FLAGS.find((name) => `--${name}` === word);
    if (flag === undefined) throw new SimError(`Unknown argument "${word}".`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new SimError(`${word} needs a value.`);
    if (given.has(flag)) throw new SimError(`${word} is given twice.`);
    given.set(flag, value);
  }
  const game = given.get('game');
  if (game === undefined || game === '') throw new SimError('--game is needed: a registered game\'s id, or "all".');
  const text = (flag: Flag): string | null => given.get(flag) ?? null;
  const number = (flag: Flag, least: number): number | null => (given.has(flag) ? whole(given.get(flag)!, flag, least) : null);

  const properties = (text('properties') ?? PROPERTIES.join(',')).split(',').map((name) => {
    const property = PROPERTIES.find((known) => known === name);
    if (property === undefined) throw new SimError(`--properties: "${name}" is no property of the kit (${PROPERTIES.join(', ')}).`);
    return property;
  });
  const variant = text('variant');
  const replaySeed = text('replay-seed');
  if (replaySeed !== null && !SEED_FORMAT.test(replaySeed)) throw new SimError('--replay-seed takes a match seed of 64 lower-case hex characters.');
  const args: SimArgs = {
    game,
    rulesVersion: number('rules-version', 1),
    variant: variant === null || variant === 'all' ? [] : variant.split(','),
    seats: given.has('seats') ? numberList(given.get('seats')!, 'seats') : null,
    tables: given.has('table') ? numberList(given.get('table')!, 'table') : null,
    matches: number('matches', 1),
    total: number('total', 1),
    seed: runSeedOf(text('seed') ?? '1'),
    replaySeed,
    properties: PROPERTIES.filter((name) => properties.includes(name)),
    fuzzRuns: number('fuzz-runs', 0) ?? 20,
    out: text('out'),
    golden: text('golden'),
  };
  if (args.matches !== null && args.total !== null) throw new SimError('--matches is per table and --total for the whole run: give one of them.');
  if (args.tables !== null && (args.variant.length > 0 || args.seats !== null)) throw new SimError('--table names tables by index: leave out --variant and --seats.');
  if (args.replaySeed !== null && (args.matches !== null || args.total !== null)) throw new SimError('--replay-seed plays one match: leave out --matches and --total.');
  if (args.game === 'all' && (args.rulesVersion !== null || args.tables !== null || args.replaySeed !== null)) {
    throw new SimError('--game all plays every registered entry: name one game for --rules-version, --table or --replay-seed.');
  }
  return args;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whether a table is of a variant. A variant is named by the game's own options: the term `v` fits a
 * table one of whose options has the value v, the term `k=v` one whose option k has it. Values are
 * compared as text, so `teams=true` names a true option.
 */
function fitsVariant(table: Table, terms: readonly string[]): boolean {
  const options = isRecord(table.options) ? table.options : {};
  return terms.every((term) => {
    const at = term.indexOf('=');
    if (at < 0) return Object.keys(options).some((key) => String(options[key]) === term);
    const key = term.slice(0, at);
    return Object.hasOwn(options, key) && String(options[key]) === term.slice(at + 1);
  });
}

/** The entries a run plays: the newest version of the named game, the named version, or every entry. */
export function chooseEntries(args: SimArgs, games: SimGames): Entry[] {
  if (args.game === 'all') return [...games.entries];
  const ofGame = games.entries.filter((entry) => entry.definition.id === args.game);
  if (ofGame.length === 0) {
    const known = [...new Set(games.entries.map((entry) => entry.definition.id))].join(', ');
    throw new SimError(`No registered game is called "${args.game}" (registered: ${known}).`);
  }
  const wanted = args.rulesVersion ?? Math.max(...ofGame.map((entry) => entry.definition.rulesVersion));
  const entry = ofGame.find((candidate) => candidate.definition.rulesVersion === wanted);
  if (entry === undefined) throw new SimError(`${args.game} has no rules version ${wanted}.`);
  return [entry];
}

/** The tables of a game a run plays, with their indexes in the game's own list. */
export function chooseTables(args: SimArgs, entry: Entry, testing: Testing | undefined): { index: number; table: Table }[] {
  const id = entry.definition.id;
  if (testing === undefined) throw new SimError(`${id} has no testing hooks in the registry.`);
  const all = testing.tables ?? [];
  if (all.length === 0) throw new SimError(`${id} gives the simulator no tables to play (GameTesting.tables).`);
  const indexed = all.map((table, index) => ({ index, table }));
  if (args.tables !== null) {
    const missing = args.tables.find((index) => all[index] === undefined);
    if (missing !== undefined) throw new SimError(`${id} has tables 0 to ${all.length - 1}, not ${missing}.`);
    return args.tables.map((index) => indexed[index]!);
  }
  const variant = args.variant.join(',') || 'all';
  const ofVariant = indexed.filter(({ table }) => fitsVariant(table, args.variant));
  if (ofVariant.length === 0) throw new SimError(`${id} has no table for --variant ${variant}.`);
  if (args.seats === null) return ofVariant;
  // Every seat count named is played, or the run is refused: a range that reaches past the game's
  // tables is not cut short without a word.
  const has = [...new Set(ofVariant.map(({ table }) => table.teams.length))].sort((a, b) => a - b);
  const missing = args.seats.filter((count) => !has.includes(count));
  if (missing.length > 0) throw new SimError(`${id} has no table of ${missing.join(', ')} seats for --variant ${variant} (it has tables of ${has.join(', ')} seats).`);
  const { seats } = args;
  return ofVariant.filter(({ table }) => seats.includes(table.teams.length));
}

/** How many matches each of `tables` tables gets: `matches` each, or `total` spread evenly, the first tables one more. */
export function matchesPerTable(args: SimArgs, tables: number): number[] {
  if (args.replaySeed !== null) return Array.from({ length: tables }, () => 1);
  if (args.total === null) return Array.from({ length: tables }, () => args.matches ?? 10);
  const each = Math.floor(args.total / tables);
  return Array.from({ length: tables }, (_, index) => each + (index < args.total! % tables ? 1 : 0));
}

export interface SimFailure {
  match: number;       // the match's number in the run
  table: number;       // index in the game's tables
  property: string;    // a property of the kit; `match` for a match that could not be played, `hash` or
                       // `golden` for one that could not be written
  seed: string;        // the match seed
  step: number;
  message: string;
  reproduce: string;   // one line that plays this match alone; the same in a POSIX shell and in PowerShell
}

/** What one game's part of a run produced (data-model.md, SimulationRun). */
export interface SimulationRun {
  gameId: string;
  rulesVersion: number;
  tables: { table: number; label: string; options: unknown; seatCount: number; matches: number }[];
  matches: number;
  seed: string;                               // the run seed; match i uses deriveSeed(seed, 100, i)
  runtime: string;                            // `bun` or `node`, and its version
  properties: PropertyName[];
  hashes: { match: number; table: number; seed: string; sha256: string }[];
  stats: RunStats;
  counts: KitCounts;                          // what the kit's checks looked at
  bots: Record<string, number>;               // every bot of the entry: the seats it played
  failures: SimFailure[];
}

/** The runtime this process runs on: its name is also the first word of a reproduce line. */
function runtimeOf(): { name: 'bun' | 'node'; version: string } {
  const { versions } = process;
  return typeof versions['bun'] === 'string' ? { name: 'bun', version: versions['bun'] } : { name: 'node', version: versions['node'] ?? '' };
}

/**
 * The hash of one match: the last state, every step's batch and events, and how the match ended.
 * So two runtimes that agree on every hash agree on the whole course of every match, not only on
 * where it ended.
 */
export function matchHash(run: MatchRun<GameTypes>): string {
  return stateHash({
    state: run.states.length === 0 ? null : run.states[run.states.length - 1],
    steps: run.steps.map((record) => record.batch),
    events: run.events,
    end: run.end,
  });
}

/**
 * What the statistics take from a match: whether it ended by the game's own end, its length, the
 * place of every seat when it gave a result, and the host's two counts of answers that were not a
 * seat's own (summed over the seats, from the result or else from the last step written).
 */
export function factsOf<G extends GameTypes>(run: MatchRun<G>): MatchFacts {
  const result = run.end.how === 'finished' ? run.end.result : null;
  const ledgers = result?.seats ?? run.steps[run.steps.length - 1]?.seats ?? [];
  let places: number[] | null = null;
  if (result !== null) {
    places = run.config.seats.map(() => 0);
    for (const { seat, place } of result.outcome.placements) places[seat] = place;
  }
  return {
    finished: result !== null && result.end === 'complete',
    steps: run.steps.length,
    places,
    rejectedBotActions: ledgers.reduce((sum, ledger) => sum + ledger.incidents, 0),
    autopilotUses: ledgers.reduce((sum, ledger) => sum + ledger.missedTotal, 0),
  };
}

/** Plays one game's part of a run. Nothing is printed or written here. */
export async function simulateGame(args: SimArgs, entry: Entry, testing: Testing | undefined): Promise<{ run: SimulationRun; golden: { name: string; text: string }[] }> {
  const def = entry.definition;
  if (testing === undefined) throw new SimError(`${def.id} has no testing hooks in the registry.`);
  const chosen = chooseTables(args, entry, testing);
  if (args.replaySeed !== null && chosen.length !== 1) {
    throw new SimError(`--replay-seed plays one match at one table, and ${chosen.length} tables are chosen: name it with --table.`);
  }
  const counts = matchesPerTable(args, chosen.length);
  const botIds = Object.keys(entry.bots);
  const runtime = runtimeOf();
  const perTable = chosen.map(({ index, table }) => tableStats(index, table.label, table.teams.length));
  const kit: KitCounts = { variants: 0, throughNextStep: 0, hiddenBatches: 0, publicParts: 0, defaultActions: 0 };
  const run: SimulationRun = {
    gameId: def.id, rulesVersion: def.rulesVersion,
    tables: chosen.map(({ index, table }, at) => ({ table: index, label: table.label, options: table.options, seatCount: table.teams.length, matches: counts[at]! })),
    matches: counts.reduce((sum, count) => sum + count, 0),
    seed: args.seed, runtime: `${runtime.name} ${runtime.version}`, properties: args.properties,
    hashes: [], stats: runStats([]), counts: kit, bots: Object.fromEntries(botIds.map((id) => [id, 0])), failures: [],
  };
  const golden: { name: string; text: string }[] = [];
  const reproduce = (table: number, seed: string, property: string): string => [
    `${runtime.name} tools/sim/match.ts --game ${def.id} --rules-version ${def.rulesVersion} --table ${table} --replay-seed ${seed}`,
    ...(PROPERTIES.some((name) => name === property) ? [`--properties ${property}`] : []),
    ...(args.fuzzRuns === 20 ? [] : [`--fuzz-runs ${args.fuzzRuns}`]),
  ].join(' ');

  let match = 0;
  for (const [at, { index, table }] of chosen.entries()) {
    for (let n = 0; n < counts[at]!; n++, match++) {
      const seed = args.replaySeed ?? deriveSeed(args.seed, D_MATCH, match);
      // Every bot of the entry gets its turn: the deal starts with a bot the match seed picks, so a
      // match replayed from its seed alone seats the same bots.
      const first = createRng(deriveSeed(seed, D_BOTS)).int(botIds.length);
      const failed = (property: string, step: number, message: string): void => {
        run.failures.push({ match, table: index, property, seed, step, message, reproduce: reproduce(index, seed, property) });
      };
      let checked: Awaited<ReturnType<typeof checkMatchProperties<GameTypes>>>;
      try {
        checked = await checkMatchProperties(entry, testing, {
          play: { table, seed, bots: botIds.map((_, turn) => botIds[(first + turn) % botIds.length]!), settings: SETTINGS },
          only: args.properties, fuzzRuns: args.fuzzRuns, draws: DRAWS, tables: testing.tables ?? [], counts: kit,
        });
      } catch (error) {
        // A match the driver or the kit cannot play (a `maxSteps` that throws, a match that stalls)
        // is a failure of that match, with its line like any other. The run goes on.
        if (!(error instanceof DriverError || error instanceof KitError)) throw error;
        failed('match', 0, `the match cannot be played: ${error.message}`);
        addMatch(perTable[at]!, { finished: false, steps: 0, places: null, rejectedBotActions: 0, autopilotUses: 0 });
        run.hashes.push({ match, table: index, seed, sha256: 'unplayable' });
        continue;
      }
      const played = checked.baseline;
      for (const { occupant } of played.config.seats) if (occupant.kind === 'bot') run.bots[occupant.bot] = (run.bots[occupant.bot] ?? 0) + 1;
      addMatch(perTable[at]!, factsOf(played));
      for (const problem of checked.problems) failed(problem.property, problem.step, problem.message);
      let sha256 = 'unhashable';
      try {
        sha256 = matchHash(played);
      } catch (error) {
        failed('hash', played.steps.length, `the match cannot be hashed: ${String(error)}`);
      }
      run.hashes.push({ match, table: index, seed, sha256 });
      if (args.golden !== null && checked.problems.length === 0) {
        try {
          golden.push({ name: `${def.id}-v${def.rulesVersion}-table${String(index).padStart(2, '0')}-${seed.slice(0, 8)}.json`, text: goldenText(goldenOf(played)) });
        } catch (error) {
          failed('golden', played.steps.length, `the match cannot be kept as a golden replay: ${String(error)}`);
        }
      }
    }
  }
  run.stats = runStats(perTable);
  return { run, golden };
}

/** The lines of the hash file for one game's run: one per match. */
export function hashLines(run: SimulationRun): string[] {
  return run.hashes.map((hash) => `${run.gameId}@${run.rulesVersion} ${hash.match} ${hash.table} ${hash.seed} ${hash.sha256}`);
}

function report(run: SimulationRun, print: (line: string) => void): void {
  print(`sim: ${run.gameId} rules version ${run.rulesVersion} on ${run.runtime}, run seed ${run.seed}`);
  print(`sim: ${run.tables.length} ${run.tables.length === 1 ? 'table' : 'tables'}, ${run.matches} ${run.matches === 1 ? 'match' : 'matches'}, properties ${run.properties.join(' ') || 'none'}`);
  for (const line of formatStats(run.stats)) print(line);
  const { counts } = run;
  print(
    `checked: hidden variants ${counts.variants} (${counts.throughNextStep} through the next step), hidden batches ${counts.hiddenBatches}, `
    + `public parts ${counts.publicParts}, default actions ${counts.defaultActions}; bots seated: ${Object.keys(run.bots).map((id) => `${id} ${run.bots[id]}`).join(', ')}`,
  );
  const shown = run.failures.slice(0, 20);
  for (const failure of shown) {
    const label = run.tables.find((table) => table.table === failure.table)?.label ?? '';
    print(`FAILED: property "${failure.property}" in match ${failure.match} (table ${failure.table}: ${label}), seed ${failure.seed}, step ${failure.step}: ${failure.message}`);
    print(`  reproduce: ${failure.reproduce}`);
  }
  if (run.failures.length > shown.length) print(`FAILED: ${run.failures.length - shown.length} more; all of them are in summary.json with --out.`);
}

/**
 * Runs the simulator and returns its exit code: 0 when every match passed every property asked
 * for, 1 when one failed (each failure is printed with its reproduce line), 2 for arguments it
 * cannot play.
 */
export async function main(argv: readonly string[], games: SimGames = REGISTRY, print: (line: string) => void = console.log): Promise<number> {
  const runs: SimulationRun[] = [];
  const golden: { name: string; text: string }[] = [];
  let args: SimArgs;
  try {
    args = parseArgs(argv);
    const entries = chooseEntries(args, games);
    // Everything that can refuse the run does so before a folder is made or a match played: the
    // tables of every game first, then the folders, so a run is not played to find at its end that
    // it cannot be written.
    for (const entry of entries) chooseTables(args, entry, games.testingOf(entry));
    for (const [flag, dir] of [['out', args.out], ['golden', args.golden]] as const) {
      if (dir === null) continue;
      try {
        mkdirSync(dir, { recursive: true });
      } catch (error) {
        throw new SimError(`--${flag}: the folder ${dir} cannot be made: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    for (const entry of entries) {
      const made = await simulateGame(args, entry, games.testingOf(entry));
      runs.push(made.run);
      golden.push(...made.golden);
    }
  } catch (error) {
    // A run that cannot be played: the simulator's own refusal. What the driver or the kit refuses
    // is one match's failure, recorded where the match is played.
    if (!(error instanceof SimError)) throw error;
    print(`sim: ${error.message}`);
    print(USAGE);
    return 2;
  }
  for (const run of runs) report(run, print);
  const failures = runs.reduce((sum, run) => sum + run.failures.length, 0);
  if (args.out !== null) {
    writeFileSync(join(args.out, 'hashes.txt'), runs.flatMap(hashLines).map((line) => `${line}\n`).join(''));
    // The hashes are in their own file, which is the one two runtimes are compared by.
    writeFileSync(join(args.out, 'summary.json'), `${JSON.stringify({ runs: runs.map(({ hashes, ...rest }) => ({ ...rest, hashes: hashes.length })) }, null, 2)}\n`);
    print(`sim: ${runs.reduce((sum, run) => sum + run.hashes.length, 0)} hashes in ${join(args.out, 'hashes.txt')}, the summary in ${join(args.out, 'summary.json')}`);
  }
  if (args.golden !== null) {
    for (const file of golden) writeFileSync(join(args.golden, file.name), file.text);
    print(`sim: ${golden.length} golden ${golden.length === 1 ? 'replay' : 'replays'} in ${args.golden}`);
  }
  print(failures === 0 ? 'sim: every match passed.' : `sim: ${failures} ${failures === 1 ? 'failure' : 'failures'}.`);
  return failures === 0 ? 0 : 1;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
