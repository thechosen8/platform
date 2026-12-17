// The nightly workflow names each game it simulates by hand: one step per game, with its own number
// of matches, and one name per game in the loop that compares the two runtimes' hash files. A game
// added to the registry and forgotten there would be left out in silence, so this holds the workflow
// to the registry: every registered game id has its simulate step, writes to its own folder, and is
// compared.
// The file runs unchanged under Vitest on Node and under `bun test`.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { games } from '@chosen8/games-registry';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const workflow = readFileSync(resolve(ROOT, '.github', 'workflows', 'nightly.yml'), 'utf8');

/** The simulate commands of the workflow: the game each plays and the folder it writes to. */
function simulateSteps(text: string): { game: string; out: string }[] {
  return [...text.matchAll(/^\s*run: \$\{\{ matrix\.runtime \}\} tools\/sim\/match\.ts (.*)$/gm)].map((line) => {
    const args = line[1]!;
    return { game: / --game (\S+)/.exec(` ${args}`)?.[1] ?? '', out: / --out (.+)$/.exec(args.trim())?.[1] ?? '' };
  });
}

/** The names the comparison loop goes through. */
function comparedGames(text: string): string[] {
  const loop = /^\s*for game in ([^;\n]+); do$/m.exec(text);
  return loop === null ? [] : loop[1]!.trim().split(/\s+/);
}

/** What is wrong with a workflow text for these game ids; empty when every game is simulated and compared. */
function missing(text: string, ids: readonly string[]): string[] {
  const steps = simulateSteps(text);
  const compared = comparedGames(text);
  const problems: string[] = [];
  for (const id of ids) {
    const mine = steps.filter((step) => step.game === id);
    if (mine.length !== 1) problems.push(`${id}: ${mine.length} simulate steps`);
    else if (mine[0]!.out !== `sim-out/\${{ matrix.runtime }}/${id}`) problems.push(`${id}: writes to ${mine[0]!.out}`);
    if (!compared.includes(id)) problems.push(`${id}: not in the comparison loop`);
  }
  for (const step of steps) if (!ids.includes(step.game)) problems.push(`${step.game}: simulated, and no registered game`);
  for (const name of compared) if (!ids.includes(name)) problems.push(`${name}: compared, and no registered game`);
  return problems;
}

describe('the nightly workflow', () => {
  const ids = [...new Set(games.map((entry) => entry.definition.id))];

  it('simulates every registered game in a step of its own and compares its hash files', () => {
    expect(ids).toEqual(['refbid', 'conquest-prototype']);
    expect(simulateSteps(workflow).map((step) => step.game)).toEqual(ids);
    expect(comparedGames(workflow)).toEqual(ids);
    expect(missing(workflow, ids)).toEqual([]);
    // The loop compares the folders the steps write: the artifact of a runtime is its whole folder.
    expect(workflow).toContain('cmp "sim-out/sim-nightly-bun/$game/hashes.txt" "sim-out/sim-nightly-node/$game/hashes.txt"');
    expect(workflow).toContain('path: sim-out/${{ matrix.runtime }}/');
  });

  it('would be caught leaving a game out: a new id, a dropped step, a name dropped from the loop', () => {
    expect(missing(workflow, [...ids, 'newgame'])).toEqual(['newgame: 0 simulate steps', 'newgame: not in the comparison loop']);
    const noStep = workflow.split('\n').filter((line) => !line.includes('--game conquest-prototype')).join('\n');
    expect(missing(noStep, ids)).toEqual(['conquest-prototype: 0 simulate steps']);
    const noName = workflow.replace('for game in refbid conquest-prototype; do', 'for game in refbid; do');
    expect(noName).not.toBe(workflow);
    expect(missing(noName, ids)).toEqual(['conquest-prototype: not in the comparison loop']);
    const sameFolder = workflow.replace('/conquest-prototype\n', '/refbid\n');
    expect(missing(sameFolder, ids)).toEqual(['conquest-prototype: writes to sim-out/${{ matrix.runtime }}/refbid']);
    expect(missing(workflow.replace('--game refbid', '--game all'), ids)).toEqual(['refbid: 0 simulate steps', 'all: simulated, and no registered game']);
  });
});
