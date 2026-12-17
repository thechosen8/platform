// The generic simulator (spec 002, Story 4; tasks T033): a run writes one hash per match, the same
// arguments give the same hash file on both runtimes, and a failing property ends the run with a
// failure and a line that plays the failing match again. The file runs unchanged under Vitest on
// Node and under `bun test`.
//
// The games here come from the registry. The simulator's source knows none of them.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { deriveSeed } from '@chosen8/engine';
import type { GameEntry, GameTypes } from '@chosen8/engine';
import { checkGolden, sha256Hex } from '@chosen8/engine-testkit';
import type { GoldenReplay } from '@chosen8/engine-testkit';
import { findGame, games } from '@chosen8/games-registry';
import { testingOf } from '@chosen8/games-registry/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { USAGE, chooseTables, main, matchesPerTable, parseArgs, runSeedOf } from '../match.ts';
import type { SimGames } from '../match.ts';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const RUNTIME = typeof process.versions['bun'] === 'string' ? 'bun' : 'node';
/** Output of this file's runs: under the repository's ignored scratch folder, removed at the end. */
const SCRATCH = join(ROOT, '.scratch', `sim-test-${RUNTIME}`);
afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

const refbid = findGame('refbid', 1)!;
const LONG = 60_000;

/** Six matches: the sealed tables without teams of two and of three seats, three matches each. */
const SMALL = ['--game', 'refbid', '--variant', 'sealed,teams=false', '--seats', '2-3', '--matches', '3', '--seed', '7'];
const HASH_LINE = /^refbid@1 (\d+) (\d+) ([0-9a-f]{64}) ([0-9a-f]{64})$/;

async function run(argv: readonly string[], from?: SimGames): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const code = await main(argv, from, (line) => lines.push(line));
  return { code, lines };
}

function linesOf(dir: string): string[] {
  return readFileSync(join(dir, 'hashes.txt'), 'utf8').split('\n').slice(0, -1);
}

/**
 * A registry whose one game is wrong in a way no game should be: `resolve` puts a `Math.random`
 * number into an event. Made from the registered entry, so the test needs no game of its own.
 */
const unseeded: GameEntry<GameTypes> = {
  ...refbid,
  definition: {
    ...refbid.definition,
    resolve(state, batch, rng) {
      const out = refbid.definition.resolve(state, batch, rng);
      return { state: out.state, events: [...out.events, { to: 'all', data: { type: 'noise', value: Math.random() } }] };
    },
  },
};
const broken: SimGames = { entries: [unseeded], testingOf: () => testingOf(refbid) };

describe('a run of the simulator', () => {
  it('writes one hash per match, with the match seeds derived from the run seed', async () => {
    const out = join(SCRATCH, 'one');
    const { code, lines } = await run([...SMALL, '--out', out]);
    expect(code).toBe(0);
    expect(lines[lines.length - 1]).toBe('sim: every match passed.');

    const hashes = linesOf(out).map((line) => HASH_LINE.exec(line)!);
    expect(hashes).toHaveLength(6);
    expect(hashes.every((found) => found !== null)).toBe(true);
    expect(hashes.map((found) => Number(found[1]))).toEqual([0, 1, 2, 3, 4, 5]);
    expect(hashes.map((found) => Number(found[2]))).toEqual([0, 0, 0, 2, 2, 2]);   // the tables' indexes in refbid's own list
    // Match i of a run has the seed deriveSeed(run seed, 100, i) (engine contract, section 5).
    expect(hashes.map((found) => found[3])).toEqual([0, 1, 2, 3, 4, 5].map((match) => deriveSeed(runSeedOf('7'), 100, match)));
    expect(new Set(hashes.map((found) => found[4])).size).toBe(6);

    const summary = JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8')) as { runs: Record<string, unknown>[] };
    expect(summary.runs).toHaveLength(1);
    expect(summary.runs[0]).toMatchObject({
      gameId: 'refbid', rulesVersion: 1, matches: 6, seed: runSeedOf('7'), hashes: 6, failures: [],
      tables: [{ table: 0, label: 'sealed, 2 seats', seatCount: 2, matches: 3 }, { table: 2, label: 'sealed, 3 seats', seatCount: 3, matches: 3 }],
      stats: { matches: 6, finished: 6, finishRate: 1, steps: { mean: 13, min: 13, max: 13 }, rejectedBotActions: 0, autopilotUses: 0 },
    });
    expect(String(summary.runs[0]!['runtime'])).toMatch(new RegExp(`^${RUNTIME} \\d`));
    // Every property looked at something, and both bots of the entry played.
    const bots = summary.runs[0]!['bots'] as Record<string, number>;
    expect(bots['random']! + bots['heuristic']!).toBe(15);
    expect(Math.min(bots['random']!, bots['heuristic']!)).toBeGreaterThan(0);
    expect((summary.runs[0]!['counts'] as { variants: number }).variants).toBeGreaterThan(100);
  }, LONG);

  it('gives the same hash file for the same arguments, byte for byte, and another for another seed', async () => {
    const one = join(SCRATCH, 'same-1');
    const two = join(SCRATCH, 'same-2');
    const other = join(SCRATCH, 'other-seed');
    expect((await run([...SMALL, '--out', one])).code).toBe(0);
    expect((await run([...SMALL, '--out', two])).code).toBe(0);
    expect((await run([...SMALL.slice(0, -1), '8', '--out', other])).code).toBe(0);
    const text = readFileSync(join(one, 'hashes.txt'), 'utf8');
    expect(readFileSync(join(two, 'hashes.txt'), 'utf8')).toBe(text);
    expect(readFileSync(join(other, 'hashes.txt'), 'utf8')).not.toBe(text);
    // Pinned: the same under Vitest on Node and under `bun test`. A change here is a change in what
    // refbid, its bots, the host, the driver or the hash produce.
    expect(sha256Hex(text)).toBe('fce7853d4a917cbe254b786d8be6a6864ff3edabadfd0d47373d20d0e27e59a0');
  }, LONG);

  it('gives the same hash file as a command on Bun and on Node', () => {
    const files = (['bun', 'node'] as const).map((runtime) => {
      const out = join(SCRATCH, `cli-${runtime}`);
      // Through the shell, as a person types it: on some machines `bun` is a script and no program.
      const typed = [runtime, 'tools/sim/match.ts', ...SMALL, '--out', relative(ROOT, out).split(sep).join('/')].join(' ');
      const done = spawnSync(typed, [], { cwd: ROOT, encoding: 'utf8', shell: true });
      expect(`${runtime}: ${done.status} ${done.stderr}`).toBe(`${runtime}: 0 `);
      expect(done.stdout).toContain(`sim: refbid rules version 1 on ${runtime} `);
      expect(done.stdout).toContain('sim: every match passed.');
      return readFileSync(join(out, 'hashes.txt'), 'utf8');
    });
    expect(files[0]).toBe(files[1]);
    expect(sha256Hex(files[0]!)).toBe('fce7853d4a917cbe254b786d8be6a6864ff3edabadfd0d47373d20d0e27e59a0');
  }, LONG);

  it('spreads --total evenly over the tables, the first tables one more', async () => {
    const out = join(SCRATCH, 'total');
    expect((await run(['--game', 'refbid', '--table', '0,3,14', '--total', '8', '--seed', '7', '--out', out])).code).toBe(0);
    expect(linesOf(out).map((line) => Number(HASH_LINE.exec(line)![2]))).toEqual([0, 0, 0, 3, 3, 3, 14, 14]);
  }, LONG);

  it('plays every registered entry for --game all', async () => {
    const { code, lines } = await run(['--game', 'all', '--seats', '2', '--matches', '1']);
    expect(code).toBe(0);
    for (const entry of games) expect(lines).toContain(`sim: ${entry.definition.id} rules version ${entry.definition.rulesVersion} on ${RUNTIME} ${process.versions[RUNTIME]}, run seed ${runSeedOf('1')}`);
  }, LONG);

  it('prints counts, hashes and seeds, and never a state, a view or an action', async () => {
    const { lines } = await run(['--game', 'refbid', '--table', '1,15', '--matches', '2', '--seed', '7']);
    expect(lines.length).toBeGreaterThan(5);
    // Nothing that looks like data: no object, no list, no quoted text.
    for (const line of lines) expect(line).not.toMatch(/[{}[\]"]/);
  }, LONG);
});

describe('a failing property', () => {
  it('ends the run with a failure, names the match and prints a line that plays it again', async () => {
    const out = join(SCRATCH, 'failing');
    const { code, lines } = await run(['--game', 'refbid', '--table', '0', '--matches', '2', '--seed', '7', '--out', out], broken);
    expect(code).toBe(1);
    expect(lines[lines.length - 1]).toBe('sim: 2 failures.');
    const seed = deriveSeed(runSeedOf('7'), 100, 1);
    const at = lines.findIndex((line) => line.startsWith(`FAILED: property "determinism" in match 1 (table 0: sealed, 2 seats), seed ${seed}, step 1: played a second time, the events of step 1 differ at `));
    expect(at).toBeGreaterThan(0);
    const reproduce = `${RUNTIME} tools/sim/match.ts --game refbid --rules-version 1 --table 0 --replay-seed ${seed} --properties determinism`;
    expect(lines[at + 1]).toBe(`  reproduce: ${reproduce}`);
    // The hash file is still written, one line per match, and the summary lists the failures.
    expect(linesOf(out)).toHaveLength(2);
    const summary = JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8')) as { runs: { failures: Record<string, unknown>[] }[] };
    expect(summary.runs[0]!.failures.map((failure) => [failure['match'], failure['property'], failure['step']])).toEqual([[0, 'determinism', 1], [1, 'determinism', 1]]);
    expect(summary.runs[0]!.failures[1]).toMatchObject({ table: 0, seed, reproduce });

    // The line's arguments play that one match and fail the same property at the same step.
    const again = await run(reproduce.split(' ').slice(2), broken);
    expect(again.code).toBe(1);
    expect(again.lines).toContain('sim: 1 table, 1 match, properties determinism');
    expect(again.lines.filter((line) => line.startsWith('FAILED'))).toEqual([lines[at]!.replace('in match 1', 'in match 0')]);
    expect(again.lines).toContain(`  reproduce: ${reproduce}`);
    expect(again.lines[again.lines.length - 1]).toBe('sim: 1 failure.');
    // The same line against the game as registered finds nothing wrong.
    expect((await run(reproduce.split(' ').slice(2))).code).toBe(0);
  }, LONG);

  it('a replayed match is the match the run played: the same bots in the same seats, the same hash', async () => {
    const whole = join(SCRATCH, 'replay-run');
    const alone = join(SCRATCH, 'replay-one');
    expect((await run(['--game', 'refbid', '--table', '3,9', '--matches', '3', '--seed', '7', '--out', whole])).code).toBe(0);
    const fifth = HASH_LINE.exec(linesOf(whole)[4]!)!;
    expect(fifth[2]).toBe('9');
    expect((await run(['--game', 'refbid', '--table', '9', '--replay-seed', fifth[3]!, '--out', alone])).code).toBe(0);
    expect(linesOf(alone)).toEqual([`refbid@1 0 9 ${fifth[3]} ${fifth[4]}`]);
  }, LONG);
});

describe('golden replays from the simulator', () => {
  it('writes each match as a golden replay that the rules replay exactly', async () => {
    const dir = join(SCRATCH, 'golden');
    const { code, lines } = await run(['--game', 'refbid', '--table', '0,15', '--matches', '1', '--seed', '7', '--golden', dir]);
    expect(code).toBe(0);
    expect(lines).toContain(`sim: 2 golden replays in ${dir}`);
    const files = readdirSync(dir, { withFileTypes: true }).map((file) => file.name).sort();
    expect(files).toEqual([0, 1].map((match) => `refbid-v1-table${match === 0 ? '00' : '15'}-${deriveSeed(runSeedOf('7'), 100, match).slice(0, 8)}.json`));
    for (const file of files) {
      const golden = JSON.parse(readFileSync(join(dir, file), 'utf8')) as GoldenReplay<GameTypes>;
      expect(checkGolden(refbid.definition, golden)).toBeNull();
      expect(golden.config.seats.every((seat) => seat.occupant.kind === 'bot')).toBe(true);
    }
    // No hash file unless asked for.
    expect(existsSync(join(dir, 'hashes.txt'))).toBe(false);
  }, LONG);
});

describe('the arguments', () => {
  it('are read into a run: the tables by variant and seats, or by index', () => {
    const testing = testingOf(refbid);
    const labels = (argv: string[]): string[] => chooseTables(parseArgs(['--game', 'refbid', ...argv]), refbid, testing).map(({ table }) => table.label);
    expect(labels([])).toHaveLength(27);
    expect(labels(['--variant', 'all'])).toHaveLength(27);
    expect(labels(['--variant', 'sealed', '--seats', '6'])).toEqual(['sealed, 6 seats', 'sealed, 6 seats in teams 0 1 2 0 1 2']);
    expect(labels(['--variant', 'variant=sequential,teams=false', '--seats', '2,7-8'])).toEqual(['sequential, 2 seats', 'sequential, 7 seats', 'sequential, 8 seats']);
    expect(labels(['--variant', 'teams=true', '--seats', '5'])).toEqual(['sealed, 5 seats in teams 0 0 0 1 1', 'sequential, 5 seats in teams 0 0 0 1 1']);
    expect(labels(['--table', '26,0'])).toEqual(['sealed, 2 seats', 'sequential, 8 seats in teams 0 0 0 0 0 0 0 0']);
    expect(() => labels(['--variant', 'open'])).toThrow(/no table for --variant open/);
    expect(() => labels(['--table', '27'])).toThrow(/tables 0 to 26, not 27/);
  });

  it('give the run seed as 64 hex characters, from a whole number or as it is', () => {
    expect(runSeedOf('1')).toBe(`${'0'.repeat(63)}1`);
    expect(runSeedOf('255')).toBe(`${'0'.repeat(62)}ff`);
    expect(runSeedOf('ab'.repeat(32))).toBe('ab'.repeat(32));
    expect(parseArgs(['--game', 'refbid']).seed).toBe(runSeedOf('1'));
    expect(() => runSeedOf('AB'.repeat(32))).toThrow(/--seed/);
    expect(() => runSeedOf('-1')).toThrow(/--seed/);
  });

  it('give each table its matches: --matches each, or --total spread evenly', () => {
    expect(matchesPerTable(parseArgs(['--game', 'refbid']), 3)).toEqual([10, 10, 10]);
    expect(matchesPerTable(parseArgs(['--game', 'refbid', '--matches', '100']), 2)).toEqual([100, 100]);
    expect(matchesPerTable(parseArgs(['--game', 'refbid', '--total', '10000']), 27)).toEqual([...Array.from({ length: 10 }, () => 371), ...Array.from({ length: 17 }, () => 370)]);
    expect(matchesPerTable(parseArgs(['--game', 'refbid', '--total', '2']), 3)).toEqual([1, 1, 0]);
  });

  it('that cannot be played end the run with code 2 and the usage, before any match', async () => {
    const refused: [string[], RegExp][] = [
      [[], /--game is needed/],
      [['--game', 'nothing'], /No registered game is called "nothing" \(registered: refbid\)/],
      [['--game', 'refbid', '--rules-version', '2'], /refbid has no rules version 2/],
      [['--game', 'refbid', '--speed', '3'], /Unknown argument "--speed"/],
      [['--game', 'refbid', '--matches'], /--matches needs a value/],
      [['--game', 'refbid', '--matches', '0'], /--matches takes a whole number of at least 1/],
      [['--game', 'refbid', '--matches', '2', '--total', '9'], /give one of them/],
      [['--game', 'refbid', '--seats', '9'], /no table for --variant all and --seats 9/],
      [['--game', 'refbid', '--seats', '8-2'], /runs backwards/],
      [['--game', 'refbid', '--table', '1', '--seats', '2'], /leave out --variant and --seats/],
      [['--game', 'refbid', '--seed', 'one'], /--seed takes a whole number or 64 lower-case hex characters/],
      [['--game', 'refbid', '--properties', 'luck'], /"luck" is no property of the kit/],
      [['--game', 'refbid', '--replay-seed', 'abc'], /--replay-seed takes a match seed/],
      [['--game', 'refbid', '--seats', '6', '--replay-seed', 'ab'.repeat(32)], /4 tables are chosen: name it with --table/],
      [['--game', 'all', '--table', '0'], /name one game/],
    ];
    for (const [argv, says] of refused) {
      const { code, lines } = await run(argv);
      expect(code).toBe(2);
      expect(lines[0]).toMatch(says);
      expect(lines.slice(1)).toEqual([USAGE]);
    }
    // A game whose hooks give no tables cannot be simulated, and the run says so.
    const bare = await run(['--game', 'refbid'], { entries: [refbid], testingOf: () => ({ hiddenVariant: () => null }) });
    expect(bare.code).toBe(2);
    expect(bare.lines[0]).toBe('sim: refbid gives the simulator no tables to play (GameTesting.tables).');
  });
});
