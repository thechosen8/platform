// What the kit's own tests play: the reference game from the registry's parts, a made-up run seed,
// and a small set of tables that still reaches both variants, teams and several seat counts.
import type { GameEntry } from '@chosen8/engine';
import { heuristicBot, randomBot } from '@chosen8/refbid-bots';
import { refbid, refbidTable } from '@chosen8/refbid-rules';
import type { RefbidTypes } from '@chosen8/refbid-rules';
import type { KitConfig } from '../src/index.ts';

/** A made-up run seed. */
export const RUN_SEED = '7e57c0de00112233445566778899aabbccddeeff0123456789abcdef7e57c0de';

export const refbidEntry: GameEntry<RefbidTypes> = {
  definition: refbid,
  bots: { random: randomBot, heuristic: heuristicBot },
  standInBot: 'heuristic',
};

export const smallConfig: KitConfig<RefbidTypes> & Required<Pick<KitConfig<RefbidTypes>, 'tables'>> = {
  seed: RUN_SEED,
  tables: [
    refbidTable('sealed', 3),
    refbidTable('sequential', 4),
    refbidTable('sequential', [0, 1, 0, 1, 0]),
  ],
  matches: 2,
  fuzzRuns: 40,
  command: 'bun run --filter @chosen8/engine-testkit test',
};
