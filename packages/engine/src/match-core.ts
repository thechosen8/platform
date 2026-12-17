// The match host, version 1.
// Published in specs/002-engine-core/contracts/match-state-machine.md.
//
// Only `HostSettings` is here so far, because `MatchConfig` (contract.ts) carries it. The host's other
// types and `startHost`, `reduceHost`, `resumeHost` and `hostSync` arrive with the host itself.

/** Host configuration. Copied into MatchConfig.settings at start; the same for the whole match. */
export interface HostSettings {
  countdownMs: number;        // default 5000; 0 starts the first decision at once
  botBudgetMs: number;        // default 2000; a bot answer later than this is replaced by the default action
  resumeMinMs: number;        // default 15000; after a restart the reopened decision runs at least this long
  botReactMs: number;         // default 1200; delay before a bot's answer counts in an 'any' window
  forfeitMissed: number;      // default 2
  forfeitOfflineMs: number;   // default 180000
  snapshotEvery: number;      // default 25
}
