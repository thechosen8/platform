// @chosen8/engine-testkit: the shared property kit for games built on the engine contract
// (specs/002-engine-core, Story 3). Development only: games import it in their tests, and the
// simulator plays its matches through the same driver.
//
//   runGameProperties(entry, testing, config)   the properties of spec FR-029, for any game
//   playMatch(entry, input)                     one whole match through the real host, simulated time
//   checkMatchProperties(entry, testing, input) the same properties on one match; the simulator's call
//   stateHash(value)                            SHA-256 of canonical JSON, the same on Bun and Node
//   goldenOf(run), checkGolden(def, golden)     golden replays: a recorded match, and its check

export { canonicalJson, plainJsonFault, sha256Hex, stateHash } from './canonical-hash.ts';
export type { PlainJsonFault } from './canonical-hash.ts';
export { deepFreeze, difference, fingerprint, reorderKeys } from './compare.ts';
export { withAmbient } from './ambient.ts';
export type { Ambient } from './ambient.ts';
export { DriverError, START_TIME, matchConfig, messagesFor, playMatch, resumeMatch } from './driver.ts';
export type { BotCall, MatchEnd, MatchRun, PlayInput, RulesFault, RulesFn, Script, TableSpec } from './driver.ts';
export { checkGolden, goldenOf, goldenText } from './golden.ts';
export type { GoldenReplay, GoldenStep } from './golden.ts';
export { KitError, checkGameProperties, checkMatchProperties, formatReport, runGameProperties } from './properties.ts';
export type { KitConfig, KitCounts, KitReport, MatchCheck, MatchCheckInput } from './properties.ts';
export { PROPERTIES, PROPERTY_MEANING, REPLAY_VARIABLE, formatFailure, parseReplay, reproduceCommand, reproducePowerShell } from './report.ts';
export type { KitFailure, PropertyName, Replay } from './report.ts';
