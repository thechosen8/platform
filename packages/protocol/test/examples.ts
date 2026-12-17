// One valid example of every message of protocol version 1 (contracts/realtime-protocol.md, sections 4 and 5)
// and of every HTTP payload (section 1). Every identity, code, seed and ticket here is made up.

export const NOW = 1_800_000_000_000;
export const SEED = '5eed00112233445566778899aabbccddeeff00112233445566778899aabbccdd';   // made up
export const TICKET = 'A'.repeat(43);                                                      // made up

const you = { userId: 'u_ada', handle: 'ada', role: 'player', seat: 0, host: true, removed: false };
const human = { kind: 'human', userId: 'u_ada', handle: 'ada' };
const bot = { kind: 'bot', botId: 'steady', label: 'Steady' };
const decision = {
  seats: [0, 1], resolveWhen: 'all', revisable: true, turnMs: 20_000, step: 3, openedAt: NOW,
  clocks: [
    { seat: 0, turnEndsAt: NOW + 20_000, dueAt: NOW + 80_000 },
    { seat: 1, turnEndsAt: NOW + 20_000, dueAt: NOW + 65_000 },
  ],
};
const seatInfos = [
  { seat: 0, controller: 'human', connected: true, left: null },
  { seat: 1, controller: 'bot', connected: false, left: 'forfeited' },
];

/** Client to server, by `t`. */
export const CLIENT_EXAMPLES: Record<string, unknown> = {
  'sync': { id: 'c1', t: 'sync', d: {} },
  'lobby.seat': { id: 'c2', t: 'lobby.seat', d: { seat: 3 } },
  'lobby.leave': { id: 'c3', t: 'lobby.leave', d: {} },
  'lobby.bot': { id: 'c4', t: 'lobby.bot', d: { seat: 2, botId: 'steady' } },
  'lobby.remove': { id: 'c5', t: 'lobby.remove', d: { userId: 'u_bo' } },
  'lobby.settings': { id: 'c6', t: 'lobby.settings', d: { options: { variant: 'sealed' }, clockPreset: 'quick', spectatorsAllowed: false } },
  'start': { id: 'c7', t: 'start', d: {} },
  'act': { id: 'c8', t: 'act', d: { step: 3, action: { bid: 4 } } },
  'resign': { id: 'c9', t: 'resign', d: {} },
  'reclaim': { id: 'c10', t: 'reclaim', d: {} },
  'chat.send': { id: 'c11', t: 'chat.send', d: { channel: 'players', phrase: 'gl' } },
  'ping': { id: 'c12', t: 'ping', d: { t0: 1234.5 } },
};

/** Server to client, by `t`. */
export const SERVER_EXAMPLES: Record<string, unknown> = {
  'ack': { t: 'ack', re: 'c1', now: NOW, d: {} },
  'err': { t: 'err', re: 'c8', now: NOW, d: { code: 'ILLEGAL', message: 'The game refused the action.', reason: 'bid-too-low', detail: { least: 5 } } },
  'lobby.state': {
    t: 'lobby.state', now: NOW,
    d: {
      you,
      code: 'K7QM2W', gameId: 'refbid', rulesVersion: 1, seatCount: 3,
      seats: [
        { seat: 0, occupant: human, team: null },
        { seat: 1, occupant: bot, team: null },
        { seat: 2, occupant: null, team: null },
      ],
      options: { variant: 'sealed' }, clockPreset: 'quick', spectatorsAllowed: true,
      closesAt: NOW + 1_800_000,
    },
  },
  'lobby.closed': { t: 'lobby.closed', now: NOW, d: { reason: 'idle' } },
  'match.sync': {
    t: 'match.sync', now: NOW,
    d: {
      you,
      gameId: 'refbid', rulesVersion: 1,
      players: [
        { seat: 0, occupant: human, team: 0 },
        { seat: 1, occupant: bot, team: 1 },
      ],
      phase: 'running', step: 3, view: { hand: [1, 2, 3] },
      decision, startsAt: null,
      seats: seatInfos, locked: [1],
      mine: { bid: 4 },
      end: null,
    },
  },
  'match.step': { t: 'match.step', now: NOW, d: { step: 3, events: [{ kind: 'bid-open' }], view: { hand: [1, 2, 3] }, decision, timedOut: [1], startsAt: NOW + 5000 } },
  'match.locked': { t: 'match.locked', now: NOW, d: { step: 3, seats: [1] } },
  'match.seat': { t: 'match.seat', now: NOW, d: { seat: 1, controller: 'autopilot', connected: false, left: null } },
  'match.end': { t: 'match.end', now: NOW, d: { end: 'complete', step: 12, outcome: { placements: [{ seat: 0, place: 1 }, { seat: 1, place: 2 }], reason: 'points' }, seed: SEED } },
  'chat.msg': { t: 'chat.msg', now: NOW, d: { channel: 'spectators', from: { seat: null, handle: 'bo' }, phrase: 'wp', at: NOW } },
  'pong': { t: 'pong', re: 'c12', now: NOW, d: { t0: 1234.5 } },
};

/** Further valid shapes of messages that have more than one. */
export const SERVER_VARIANTS: Record<string, unknown> = {
  'err without re': { t: 'err', now: NOW, d: { code: 'BAD_MESSAGE', message: 'The frame could not be read.' } },
  'match.end aborted': { t: 'match.end', now: NOW, d: { end: 'aborted', reason: 'game-fault' } },
  'match.end cap': { t: 'match.end', now: NOW, d: { end: 'cap', step: 40, outcome: null, seed: SEED } },
  'match.step with no decision': { t: 'match.step', now: NOW, d: { step: 0, events: [], view: null, decision: null, timedOut: [] } },
  'match.sync of a finished match for a spectator': {
    t: 'match.sync', now: NOW,
    d: {
      you: { userId: 'u_cy', handle: 'cy', role: 'spectator', seat: null, host: false, removed: false },
      gameId: 'refbid', rulesVersion: 1,
      players: [{ seat: 0, occupant: human, team: null }, { seat: 1, occupant: bot, team: null }],
      phase: 'finished', step: 12, view: {}, decision: null, startsAt: null,
      seats: seatInfos, locked: [], mine: null,
      end: { how: 'complete', reason: 'points' },
    },
  },
};

const config = {
  v: 1, gameId: 'refbid', rulesVersion: 1,
  seats: [
    { seat: 0, team: null, occupant: { kind: 'human' } },
    { seat: 1, team: null, occupant: { kind: 'bot', bot: 'steady' } },
  ],
  options: { variant: 'sealed' },
  clock: { turnMs: 20_000, bankMs: 60_000, incrementMs: 2000, firstTurnMs: 40_000 },
  seed: SEED,
  standInBot: 'steady',
  settings: { countdownMs: 5000, botBudgetMs: 2000, resumeMinMs: 15_000, botReactMs: 1200, forfeitMissed: 2, forfeitOfflineMs: 180_000, snapshotEvery: 25 },
};
const ledger = (seat: number) => ({ seat, controller: 'human', bankMs: 60_000, missed: 0, missedTotal: 0, hasActed: true, incidents: 0 });

/** HTTP payloads, by schema name. */
export const HTTP_EXAMPLES: Record<string, unknown> = {
  CreateRoomRequest: { gameId: 'refbid', options: { variant: 'sealed' }, seatCount: 4, clockPreset: 'quick', spectatorsAllowed: true },
  CreateRoomResponse: { matchId: '01JF0000000000000000000000', code: 'K7QM2W', url: '/r/K7QM2W' },
  RoomLookupResponse: { matchId: '01JF0000000000000000000000', gameId: 'refbid', status: 'waiting', seatsFree: 2, spectatorsAllowed: true },
  ConnectResponse: { url: 'wss://play.example/ws/m/a/01JF0000000000000000000000', ticket: TICKET, expiresAt: NOW + 30_000 },
  ReplayResponse: {
    config,
    steps: [{ step: 1, at: NOW, batch: [{ seat: 0, action: { bid: 4 }, by: 'player' }, { seat: 1, action: { bid: 2 }, by: 'bot' }], seats: [ledger(0), ledger(1)] }],
    leaves: [{ seat: 1, how: 'resigned', step: 1, at: NOW, acted: true }],
    end: { end: 'complete', step: 1, outcome: { placements: [{ seat: 0, place: 1 }, { seat: 1, place: 2 }], reason: 'points' }, seed: SEED },
  },
  RoomInvalidDetail: { field: 'seatCount' },
  ErrorBody: { code: 'ROOM_INVALID', message: 'The room could not be made.', detail: { field: 'seatCount' } },
};
