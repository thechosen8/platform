// @chosen8/refbid-rules: refbid, the reference game, as a definition under engine contract version 1.
// The rules are in games/refbid/RULES.md; this package imports only the engine.

import type { GameDefinition } from '@chosen8/engine';
import { decision } from './decision.ts';
import { maxSteps, outcome } from './outcome.ts';
import { resolve } from './resolve.ts';
import { setup } from './setup.ts';
import { actionSchema, optionsSchema } from './state.ts';
import type { RefbidTypes } from './state.ts';
import { defaultAction, validate } from './validate.ts';
import { view } from './view.ts';

export const refbid: GameDefinition<RefbidTypes> = {
  id: 'refbid',
  rulesVersion: 1,

  seats: { min: 2, max: 8 },
  teams: 'both',
  optionsSchema,
  actionSchema,
  clockPresets: {
    standard: { turnMs: 30_000, bankMs: 60_000, incrementMs: 0 },
  },
  maxSteps,

  setup,
  decision,
  view,
  validate,
  defaultAction,
  resolve,
  outcome,
};

export { CARDS } from './state.ts';
export type {
  RefbidAction, RefbidEvent, RefbidOptions, RefbidRefusal, RefbidState, RefbidTypes, RefbidVariant, RefbidView, RoundResult,
} from './state.ts';
