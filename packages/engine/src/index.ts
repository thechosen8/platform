// Public API of @chosen8/engine.
// The contract: specs/002-engine-core/contracts/engine-contract.md and match-state-machine.md, version 1.

export type * from './contract.ts';
export type { StandardSchemaV1 } from './standard-schema.ts';
export type * from './match-core.ts';

export { createRng, deriveSeed, publicSeedOf } from './rng.ts';
export { checkOutcome, finalPlacements } from './placements.ts';
export type { OutcomeFault } from './placements.ts';
export { applyStep, checkConfig, initialState } from './replay.ts';
export type { ConfigFault } from './replay.ts';
export { DEFAULT_HOST_SETTINGS, HostError, hostGameState, hostSync, reduceHost, resumeHost, startHost } from './match-core.ts';
