// What every broken game starts from: refbid's real definition, bots and testing hooks, with one
// member replaced. So the copies stay in step with refbid, and each has exactly one thing wrong.
import type { BotDefinition, GameDefinition, GameEntry, GameTesting } from '@chosen8/engine';
import { heuristicBot, randomBot } from '@chosen8/refbid-bots';
import { refbid, refbidTesting } from '@chosen8/refbid-rules';
import type { RefbidTypes } from '@chosen8/refbid-rules';
import type { PropertyName } from '../../src/index.ts';

export type Rules = GameDefinition<RefbidTypes>;
export type Bot = BotDefinition<RefbidTypes>;

export interface BrokenGame {
  name: string;
  wrong: string;            // the one thing that is wrong, in a sentence
  fails: PropertyName;      // the one property that must catch it
  found: { step: number; says: RegExp };   // where the kit first sees it in the tests' run, and what it reports
  entry: GameEntry<RefbidTypes>;
  testing: GameTesting<RefbidTypes>;
}

export function broken(
  name: string, fails: PropertyName, wrong: string, found: BrokenGame['found'], over: Partial<Rules>,
  moreBots: Record<string, Bot> = {},
): BrokenGame {
  return {
    name,
    wrong,
    fails,
    found,
    entry: {
      definition: { ...refbid, ...over },
      bots: { random: randomBot, heuristic: heuristicBot, ...moreBots },
      standInBot: 'heuristic',
    },
    testing: refbidTesting,
  };
}
