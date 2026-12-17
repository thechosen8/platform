// The protocol's match payloads are the host's types, written out again (contracts/realtime-protocol.md,
// section 5; 002's match-state-machine.md, section 2). The package's source may not import the engine, so
// this file holds the two side by side: every line of `fits` is checked by the compiler (`bun run typecheck`),
// in both directions. A field added to the host's messages, or a schema that drifts, fails the type check.
// The file runs unchanged under Vitest on Node and under `bun test`.
import type {
  DecisionInfo as HostDecisionInfo, GameTypes, HostMessage, LeaveRecord as HostLeaveRecord, MatchConfig as HostMatchConfig,
  MatchResult, ReplyCode, SeatInfo as HostSeatInfo, StepRecord as HostStepRecord, SyncInfo,
} from '@chosen8/engine';
import { describe, expect, it } from 'vitest';
import type {
  DecisionInfo, HostReplyCode, LeaveRecord, MatchConfig, MatchEnd, MatchLocked, MatchStep, MatchSync, SeatInfo, StepRecord,
} from '../src/index.ts';
import { HOST_REPLY_CODES, MatchSync as MatchSyncSchema } from '../src/index.ts';

/** `true` when each type is assignable to the other; otherwise `never`, and the line that uses it does not compile. */
type Fits<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
/** `true` when the two have exactly the same keys (an extra optional key would still be assignable). */
type SameKeys<A, B> = Fits<keyof A, keyof B>;

type Host = HostMessage<GameTypes>;
type HostStep = Omit<Extract<Host, { t: 'step' }>, 't'>;
type HostLocked = Omit<Extract<Host, { t: 'locked' }>, 't'>;
type HostSeat = Extract<Host, { t: 'seat' }>['seat'];
type HostSync = SyncInfo<GameTypes>;
/** The part of `match.sync` that is the host's. */
type SyncPart = Omit<MatchSync, 'you' | 'gameId' | 'rulesVersion' | 'players'>;
type RankedEnd = Extract<MatchEnd, { step: number }>;
type Result = MatchResult<GameTypes>;

const fits: true[] = [
  true satisfies Fits<DecisionInfo, HostDecisionInfo>,
  true satisfies SameKeys<DecisionInfo, HostDecisionInfo>,
  true satisfies Fits<SeatInfo, HostSeatInfo>,
  true satisfies SameKeys<SeatInfo, HostSeatInfo>,
  true satisfies Fits<SeatInfo, HostSeat>,
  true satisfies Fits<MatchStep, HostStep>,
  true satisfies SameKeys<MatchStep, HostStep>,
  true satisfies Fits<MatchLocked, HostLocked>,
  true satisfies SameKeys<MatchLocked, HostLocked>,
  true satisfies Fits<SyncPart, HostSync>,
  true satisfies SameKeys<SyncPart, HostSync>,
  true satisfies Fits<HostReplyCode, ReplyCode>,
  // match.end carries the kind, the step and the seed of the host's result
  true satisfies Fits<RankedEnd['end'], Result['end']>,
  true satisfies Fits<RankedEnd['step'], Result['step']>,
  true satisfies Fits<RankedEnd['seed'], Result['seed']>,
  // the replay's records (section 1)
  true satisfies Fits<MatchConfig, HostMatchConfig>,
  true satisfies SameKeys<MatchConfig, HostMatchConfig>,
  true satisfies Fits<StepRecord, HostStepRecord<unknown>>,
  true satisfies SameKeys<StepRecord, HostStepRecord<unknown>>,
  true satisfies Fits<LeaveRecord, HostLeaveRecord>,
  true satisfies SameKeys<LeaveRecord, HostLeaveRecord>,
];

describe('the protocol fits the engine', () => {
  it('type for type (checked by the compiler; this test only counts the checks)', () => {
    expect(fits).toHaveLength(21);
    expect(HOST_REPLY_CODES).toHaveLength(7);
  });

  it('a value typed as the host\'s sync, with who is connected added, parses unchanged', () => {
    const sync: HostSync = {
      phase: 'running', step: 2, view: { pot: 3 },
      decision: {
        seats: [1], resolveWhen: 'any', revisable: false, step: 2, openedAt: 1_800_000_000_000,
        clocks: [{ seat: 1, turnEndsAt: 1_800_000_010_000, dueAt: 1_800_000_040_000 }],
      },
      startsAt: null,
      seats: [{ seat: 0, controller: 'human', connected: true, left: null }, { seat: 1, controller: 'autopilot', connected: false, left: null }],
      locked: [], mine: null, end: null,
    };
    const message: MatchSync = {
      you: { userId: 'u_ada', handle: 'ada', role: 'player', seat: 0, host: false, removed: false },
      gameId: 'refbid', rulesVersion: 1,
      players: [
        { seat: 0, occupant: { kind: 'human', userId: 'u_ada', handle: 'ada' }, team: null },
        { seat: 1, occupant: { kind: 'human', userId: 'u_bo', handle: 'bo' }, team: null },
      ],
      ...sync,
    };
    expect(MatchSyncSchema.parse(JSON.parse(JSON.stringify(message)))).toEqual(message);
  });
});
