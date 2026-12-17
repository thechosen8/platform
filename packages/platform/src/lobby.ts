// The lobby of a private room (spec 004, FR-001 to FR-007; research R5), as a pure reducer: a lobby
// and one input give the next lobby and an answer. No clock, no random call and no I/O: the time of
// every input and the seed of the match are handed in. The room (apps/server) holds the lobby while
// the match waits, stores it after every change and sends it to the connections; from `start` on the
// engine's match host takes over.
//
// The lobby holds everything the protocol's `LobbyState` shows (contracts/realtime-protocol.md,
// section 5) and everything the `matches` and `match_seats` rows store before a match starts
// (data-model.md), so storing and sending it add no field. It knows no game: what it needs of one
// it reads from the game's registry entry, which the caller passes in.

import { checkConfig, DEFAULT_HOST_SETTINGS, initialState } from '@chosen8/engine';
import type { ClockSpec, HostSettings, MatchConfig, StandardSchemaV1 } from '@chosen8/engine';
import { games, newestOf, offeredOf } from '@chosen8/games-registry';
import type { AnyGameEntry } from '@chosen8/games-registry';

/** A waiting room closes this long after the last change of its lobby (FR-006). */
export const LOBBY_IDLE_MS = 30 * 60 * 1000;

/** The lobby refusals of the protocol (contracts/realtime-protocol.md, section 6). */
export type LobbyCode =
  | 'NOT_HOST' | 'NOT_SEATED' | 'SEAT_TAKEN' | 'SEAT_INVALID' | 'REMOVED'
  | 'MATCH_STARTED' | 'SEATS_EMPTY' | 'ROOM_INVALID' | 'BOT_UNKNOWN';

/** Who has a seat: the protocol's `Occupant`. */
export type LobbyOccupant =
  | { kind: 'human'; userId: string; handle: string }
  | { kind: 'bot'; botId: string; label: string };

export interface LobbySeat {
  seat: number;
  occupant: LobbyOccupant | null;
  /** The seat's team in the table the options ask for; null at a table without teams. */
  team: number | null;
  /** When the occupant sat down in this room (`match_seats.joined_at`); null for an empty seat. */
  joinedAt: number | null;
}

/** Why a room closed without a match: the protocol's `lobby.closed` reasons. */
export type LobbyClosed = 'empty' | 'idle';

/** The lobby of one room. Plain JSON; every time is epoch milliseconds. */
export interface Lobby {
  matchId: string;
  code: string;
  gameId: string;
  rulesVersion: number;
  /** A private room's match is never rated (FR-007). */
  rated: false;
  /** `started`: the match host has the match now. `closed`: the room closed without a match. */
  status: 'waiting' | 'started' | 'closed';
  closed: LobbyClosed | null;
  /** The host, who is always a seated player while the room waits; null once the room is empty. */
  hostUserId: string | null;
  /** Fixed when the room is made. */
  seatCount: number;
  /** One entry per seat, in seat order. */
  seats: LobbySeat[];
  /** The output of the game's options schema. */
  options: unknown;
  clockPreset: string;
  /** The preset copied in full, as the match config and `matches.clock` take it. */
  clock: ClockSpec;
  spectatorsAllowed: boolean;
  /** 0 for a private unrated match (FR-025). */
  spectatorDelaySteps: number;
  /** Identities the host removed, in order; none of them takes a seat here again (FR-004). */
  removedUserIds: string[];
  createdAt: number;
  /** The last change of the lobby (`matches.lobby_changed_at`). */
  changedAt: number;
  /** `changedAt` plus `LOBBY_IDLE_MS`: when `tick` closes a room nobody changed. */
  closesAt: number;
  startedAt: number | null;
}

export interface CreateLobbyInput {
  matchId: string;
  code: string;
  host: { userId: string; handle: string };
  options: unknown;
  seatCount: number;
  clockPreset: string;
  /** Spectators may watch unless this is false. */
  spectatorsAllowed?: boolean;
  now: number;
}

/** The field of a room's settings that was refused: the `detail` of `ROOM_INVALID`. */
export type RoomField = 'options' | 'seatCount' | 'clockPreset' | 'spectatorsAllowed';

export type CreateLobbyResult =
  | { ok: true; lobby: Lobby }
  | { ok: false; code: 'ROOM_INVALID'; message: string; detail: { field: RoomField } };

/** `by` is the public id of the identity that sent the command; `now` the server's time. */
export type LobbyInput =
  | { t: 'seat'; now: number; by: string; handle: string; seat: number }
  | { t: 'leave'; now: number; by: string }
  | { t: 'bot'; now: number; by: string; seat: number; botId: string | null }
  | { t: 'remove'; now: number; by: string; userId: string }
  | { t: 'settings'; now: number; by: string; options?: unknown; clockPreset?: string; spectatorsAllowed?: boolean }
  | { t: 'start'; now: number; by: string; seed: string; settings?: HostSettings }
  | { t: 'tick'; now: number };

/**
 * The answer to one input. Accepted: the next lobby; `changed` is false when the command asked for
 * what was already so (the lobby is then the same object); `closed` says that this input closed the
 * room and why; `config` is the match config of an accepted `start`. Refused: the lobby as it was,
 * and the protocol's code with a text for a developer.
 */
export type LobbyResult =
  | { ok: true; lobby: Lobby; changed: boolean; closed: LobbyClosed | null; config: MatchConfig | null }
  | { ok: false; lobby: Lobby; code: LobbyCode; message: string; detail?: unknown };

/** A bot level a host can choose. */
export interface BotLevel { botId: string; label: string; strength: number }

// ---------------------------------------------------------------------------------------------
// What the lobby reads from a game
// ---------------------------------------------------------------------------------------------

/**
 * The newest rules version of a game among the entries a room may be made for: those offered to
 * players, and with `toolGames` also those registered for tools (research R15).
 */
export function roomEntryOf(entries: readonly AnyGameEntry[], gameId: string, toolGames: boolean): AnyGameEntry | undefined {
  return newestOf(toolGames === true ? entries : offeredOf(entries), gameId);
}

/**
 * The registered entry a room for this game is made with, or undefined when there is none: an
 * unknown game, or one registered for tools while tool games are off (the server setting
 * `ROOM_TOOL_GAMES`; contracts/realtime-protocol.md, section 9).
 */
export function roomEntry(gameId: string, toolGames: boolean): AnyGameEntry | undefined {
  return roomEntryOf(games, gameId, toolGames);
}

/** The bot levels of a game for the lobby: weakest first, equally strong ones by their key. */
export function botLevels(entry: AnyGameEntry): BotLevel[] {
  return Object.keys(entry.bots)
    .map((botId) => ({ botId, label: entry.bots[botId]!.label, strength: entry.bots[botId]!.strength }))
    .sort((a, b) => a.strength - b.strength || (a.botId < b.botId ? -1 : a.botId > b.botId ? 1 : 0));
}

/** Any valid seed: whether a game sets a table up does not depend on it. */
const PROBE_SEED = '0'.repeat(64);

/**
 * The team of every seat for a table of this game, or null when the game sets up no table the
 * lobby can lay out. The lobby has two layouts: no teams, and two teams that alternate by seat
 * (seat 0 in team 0, seat 1 in team 1, seat 2 in team 0 ...). A game without teams gets the first,
 * a game with teams only the second. A game that has both says which one the options ask for the
 * only way the contract lets it (engine contract, section 13): its `setup` throws for a table that
 * disagrees with its options. So the layouts are tried in that order and the first one the game
 * sets up is the table. `options` are the output of the game's options schema.
 */
export function tableTeams(entry: AnyGameEntry, options: unknown, seatCount: number): (number | null)[] | null {
  const definition = entry.definition;
  const none = Array.from({ length: seatCount }, (): number | null => null);
  const two = Array.from({ length: seatCount }, (_, seat): number | null => seat % 2);
  const layouts = definition.teams === 'ffa' ? [none] : definition.teams === 'teams' ? [two] : [none, two];
  for (const layout of layouts) {
    const probe: MatchConfig = {
      v: 1,
      gameId: definition.id,
      rulesVersion: definition.rulesVersion,
      seats: layout.map((team, seat) => ({ seat, team, occupant: { kind: 'human' } })),
      options,
      clock: { turnMs: 1, bankMs: 0, incrementMs: 0 },
      seed: PROBE_SEED,
      standInBot: entry.standInBot,
      settings: { ...DEFAULT_HOST_SETTINGS },
    };
    try {
      initialState(definition, probe);
      return layout;
    } catch {
      // The game refuses this table; the next layout is tried.
    }
  }
  return null;
}

/** Runs the game's options schema; a schema that throws, answers later or reports issues has refused. */
function parseOptions(schema: StandardSchemaV1<unknown, unknown>, value: unknown): { ok: true; value: unknown } | { ok: false } {
  try {
    const result: unknown = schema['~standard'].validate(value);
    if (typeof result !== 'object' || result === null || result instanceof Promise) return { ok: false };
    const answer = result as { issues?: unknown; value?: unknown };
    if (answer.issues !== undefined && answer.issues !== null) return { ok: false };
    if (!('value' in answer)) return { ok: false };
    return { ok: true, value: answer.value };
  } catch {
    return { ok: false };
  }
}

/** The options as the game stores them and the teams of their table, or the reason there are none. */
function tableFor(entry: AnyGameEntry, options: unknown, seatCount: number): { options: unknown; teams: (number | null)[] } | null {
  const parsed = parseOptions(entry.definition.optionsSchema, options);
  if (!parsed.ok) return null;
  const teams = tableTeams(entry, parsed.value, seatCount);
  return teams === null ? null : { options: parsed.value, teams };
}

function presetOf(entry: AnyGameEntry, name: unknown): ClockSpec | null {
  const presets = entry.definition.clockPresets;
  if (typeof name !== 'string' || !Object.hasOwn(presets, name)) return null;
  return { ...presets[name]! };
}

// ---------------------------------------------------------------------------------------------
// Making a room
// ---------------------------------------------------------------------------------------------

function invalid(field: RoomField, message: string): { ok: false; code: 'ROOM_INVALID'; message: string; detail: { field: RoomField } } {
  return { ok: false, code: 'ROOM_INVALID', message, detail: { field } };
}

/**
 * The lobby of a new room, with the caller on seat 0 as host (`POST /api/rooms`). `entry` is what
 * `roomEntry` gave for the game. Refused with the failing field when the seat count is outside the
 * game's range, the options fail the game's schema or ask for a table the game does not set up, or
 * the pace is not one of the game's presets.
 */
export function createLobby(entry: AnyGameEntry, input: CreateLobbyInput): CreateLobbyResult {
  const definition = entry.definition;
  const { seatCount } = input;
  const least = Math.max(2, definition.seats.min);
  const most = Math.min(8, definition.seats.max);
  if (!Number.isInteger(seatCount) || seatCount < least || seatCount > most) {
    return invalid('seatCount', `This game is played with ${least} to ${most} seats.`);
  }
  const table = tableFor(entry, input.options, seatCount);
  if (table === null) return invalid('options', 'The game refuses these options.');
  const clock = presetOf(entry, input.clockPreset);
  if (clock === null) return invalid('clockPreset', 'The game has no such pace.');
  const spectatorsAllowed = input.spectatorsAllowed === undefined ? true : input.spectatorsAllowed;
  if (typeof spectatorsAllowed !== 'boolean') return invalid('spectatorsAllowed', 'Spectators are allowed or they are not.');

  const seats: LobbySeat[] = table.teams.map((team, seat) => ({ seat, occupant: null, team, joinedAt: null }));
  seats[0] = { seat: 0, occupant: { kind: 'human', userId: input.host.userId, handle: input.host.handle }, team: table.teams[0]!, joinedAt: input.now };
  return {
    ok: true,
    lobby: {
      matchId: input.matchId,
      code: input.code,
      gameId: definition.id,
      rulesVersion: definition.rulesVersion,
      rated: false,
      status: 'waiting',
      closed: null,
      hostUserId: input.host.userId,
      seatCount,
      seats,
      options: table.options,
      clockPreset: input.clockPreset,
      clock,
      spectatorsAllowed,
      spectatorDelaySteps: 0,
      removedUserIds: [],
      createdAt: input.now,
      changedAt: input.now,
      closesAt: input.now + LOBBY_IDLE_MS,
      startedAt: null,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The reducer
// ---------------------------------------------------------------------------------------------

function refuse(lobby: Lobby, code: LobbyCode, message: string, detail?: unknown): LobbyResult {
  return detail === undefined ? { ok: false, lobby, code, message } : { ok: false, lobby, code, message, detail };
}

/** Accepted, and nothing had to change. */
function asItWas(lobby: Lobby): LobbyResult {
  return { ok: true, lobby, changed: false, closed: null, config: null };
}

/** Accepted with a change: the 30 minutes of the idle limit start again. */
function changedTo(lobby: Lobby, now: number, fields: Partial<Lobby>): LobbyResult {
  const next: Lobby = { ...lobby, ...fields, changedAt: now, closesAt: now + LOBBY_IDLE_MS };
  return { ok: true, lobby: next, changed: true, closed: next.closed, config: null };
}

function isSeat(lobby: Lobby, seat: unknown): seat is number {
  return typeof seat === 'number' && Number.isInteger(seat) && seat >= 0 && seat < lobby.seatCount;
}

function seatOf(lobby: Lobby, userId: string): LobbySeat | null {
  return lobby.seats.find((seat) => seat.occupant?.kind === 'human' && seat.occupant.userId === userId) ?? null;
}

/** The seats with some of them replaced. */
function withSeats(lobby: Lobby, ...changed: LobbySeat[]): LobbySeat[] {
  return lobby.seats.map((seat) => changed.find((other) => other.seat === seat.seat) ?? seat);
}

function emptied(seat: LobbySeat): LobbySeat {
  return { seat: seat.seat, occupant: null, team: seat.team, joinedAt: null };
}

/** The player who joined earliest, the lower seat first among those who joined at the same time (FR-006). */
function earliestPlayer(seats: readonly LobbySeat[]): string | null {
  let earliest: LobbySeat | null = null;
  for (const seat of seats) {
    if (seat.occupant?.kind !== 'human') continue;
    if (earliest === null || seat.joinedAt! < earliest.joinedAt!) earliest = seat;
  }
  return earliest?.occupant?.kind === 'human' ? earliest.occupant.userId : null;
}

const NOT_HOST = 'Only the host of the room does this.';

function seat(lobby: Lobby, input: Extract<LobbyInput, { t: 'seat' }>): LobbyResult {
  if (lobby.removedUserIds.includes(input.by)) return refuse(lobby, 'REMOVED', 'The host removed you from this room.');
  if (!isSeat(lobby, input.seat)) return refuse(lobby, 'SEAT_INVALID', 'The room has no such seat.');
  const target = lobby.seats[input.seat]!;
  const current = seatOf(lobby, input.by);
  if (current !== null && current.seat === target.seat) return asItWas(lobby);
  if (target.occupant !== null) return refuse(lobby, 'SEAT_TAKEN', 'The seat is taken.');
  const occupant: LobbyOccupant = { kind: 'human', userId: input.by, handle: input.handle };
  if (current === null) {
    return changedTo(lobby, input.now, { seats: withSeats(lobby, { ...target, occupant, joinedAt: input.now }) });
  }
  // A seated player moves: the old seat is freed in the same step, and the time they joined stays.
  return changedTo(lobby, input.now, {
    seats: withSeats(lobby, emptied(current), { ...target, occupant, joinedAt: current.joinedAt }),
  });
}

function leave(lobby: Lobby, input: Extract<LobbyInput, { t: 'leave' }>): LobbyResult {
  const current = seatOf(lobby, input.by);
  if (current === null) return refuse(lobby, 'NOT_SEATED', 'You have no seat in this room.');
  const seats = withSeats(lobby, emptied(current));
  const next = earliestPlayer(seats);
  if (next === null) {
    // No player is left; bots do not keep a room open.
    return changedTo(lobby, input.now, { seats, hostUserId: null, status: 'closed', closed: 'empty' });
  }
  return changedTo(lobby, input.now, { seats, hostUserId: lobby.hostUserId === input.by ? next : lobby.hostUserId });
}

function bot(entry: AnyGameEntry, lobby: Lobby, input: Extract<LobbyInput, { t: 'bot' }>): LobbyResult {
  if (lobby.hostUserId !== input.by) return refuse(lobby, 'NOT_HOST', NOT_HOST);
  if (!isSeat(lobby, input.seat)) return refuse(lobby, 'SEAT_INVALID', 'The room has no such seat.');
  const target = lobby.seats[input.seat]!;
  if (input.botId === null) {
    if (target.occupant === null) return asItWas(lobby);
    if (target.occupant.kind !== 'bot') return refuse(lobby, 'SEAT_TAKEN', 'A player has this seat; only a bot seat is cleared.');
    return changedTo(lobby, input.now, { seats: withSeats(lobby, emptied(target)) });
  }
  if (typeof input.botId !== 'string' || !Object.hasOwn(entry.bots, input.botId)) {
    return refuse(lobby, 'BOT_UNKNOWN', 'The game has no such bot.');
  }
  if (target.occupant !== null) return refuse(lobby, 'SEAT_TAKEN', 'The seat is taken.');
  const occupant: LobbyOccupant = { kind: 'bot', botId: input.botId, label: entry.bots[input.botId]!.label };
  return changedTo(lobby, input.now, { seats: withSeats(lobby, { ...target, occupant, joinedAt: input.now }) });
}

function remove(lobby: Lobby, input: Extract<LobbyInput, { t: 'remove' }>): LobbyResult {
  if (lobby.hostUserId !== input.by) return refuse(lobby, 'NOT_HOST', NOT_HOST);
  const target = seatOf(lobby, input.userId);
  if (target === null) return refuse(lobby, 'NOT_SEATED', 'That player has no seat in this room.');
  if (input.userId === input.by) {
    return refuse(lobby, 'ROOM_INVALID', 'The host cannot remove themselves; the host leaves the room instead.', { field: 'userId' });
  }
  return changedTo(lobby, input.now, {
    seats: withSeats(lobby, emptied(target)),
    removedUserIds: [...lobby.removedUserIds, input.userId],
  });
}

function settings(entry: AnyGameEntry, lobby: Lobby, input: Extract<LobbyInput, { t: 'settings' }>): LobbyResult {
  if (lobby.hostUserId !== input.by) return refuse(lobby, 'NOT_HOST', NOT_HOST);
  if (input.options === undefined && input.clockPreset === undefined && input.spectatorsAllowed === undefined) return asItWas(lobby);
  const fields: Partial<Lobby> = {};
  // Every field is checked before any is taken: a refusal changes nothing.
  if (input.options !== undefined) {
    const table = tableFor(entry, input.options, lobby.seatCount);
    if (table === null) return refuse(lobby, 'ROOM_INVALID', 'The game refuses these options.', { field: 'options' });
    fields.options = table.options;
    // Everyone keeps their seat; a seat's team is the one the new table gives it.
    fields.seats = lobby.seats.map((seat) => ({ ...seat, team: table.teams[seat.seat]! }));
  }
  if (input.clockPreset !== undefined) {
    const clock = presetOf(entry, input.clockPreset);
    if (clock === null) return refuse(lobby, 'ROOM_INVALID', 'The game has no such pace.', { field: 'clockPreset' });
    fields.clockPreset = input.clockPreset;
    fields.clock = clock;
  }
  if (input.spectatorsAllowed !== undefined) {
    if (typeof input.spectatorsAllowed !== 'boolean') {
      return refuse(lobby, 'ROOM_INVALID', 'Spectators are allowed or they are not.', { field: 'spectatorsAllowed' });
    }
    fields.spectatorsAllowed = input.spectatorsAllowed;
  }
  return changedTo(lobby, input.now, fields);
}

function start(entry: AnyGameEntry, lobby: Lobby, input: Extract<LobbyInput, { t: 'start' }>): LobbyResult {
  if (lobby.hostUserId !== input.by) return refuse(lobby, 'NOT_HOST', NOT_HOST);
  if (lobby.seats.some((seat) => seat.occupant === null)) return refuse(lobby, 'SEATS_EMPTY', 'Every seat needs a player or a bot.');
  const config: MatchConfig = {
    v: 1,
    gameId: lobby.gameId,
    rulesVersion: lobby.rulesVersion,
    seats: lobby.seats.map(({ seat, team, occupant }) => ({
      seat,
      team,
      occupant: occupant?.kind === 'bot' ? { kind: 'bot', bot: occupant.botId } : { kind: 'human' },
    })),
    options: lobby.options,
    clock: { ...lobby.clock },
    seed: input.seed,
    standInBot: entry.standInBot,
    settings: { ...(input.settings ?? DEFAULT_HOST_SETTINGS) },
  };
  const verdict = checkConfig(entry, config);
  if (!verdict.ok) {
    // The lobby keeps its own part of the config valid, so this is the seed or the host settings the caller gave.
    return refuse(lobby, 'ROOM_INVALID', 'The match cannot start with this configuration.', { config: verdict.code });
  }
  const started: Lobby = { ...lobby, status: 'started', startedAt: input.now, changedAt: input.now, closesAt: input.now + LOBBY_IDLE_MS };
  return { ok: true, lobby: started, changed: true, closed: null, config };
}

/**
 * One step of the lobby. `entry` is the registry entry of the lobby's game and rules version
 * (`findGame(lobby.gameId, lobby.rulesVersion)`); another entry is a fault of the caller and throws.
 *
 * - `seat`: a visitor takes a free seat; a seated player moves to it. `REMOVED`, `SEAT_INVALID`, `SEAT_TAKEN`.
 * - `leave`: a seated player gives the seat up. Hosting passes to the earliest-joined remaining
 *   player; with no player left the room closes as `empty`. `NOT_SEATED`.
 * - `bot`: the host fills a free seat with a bot of the game or clears a bot seat.
 *   `NOT_HOST`, `SEAT_INVALID`, `BOT_UNKNOWN`, `SEAT_TAKEN`.
 * - `remove`: the host removes a seated player, who cannot sit here again. `NOT_HOST`, `NOT_SEATED`.
 * - `settings`: the host changes options, pace or spectators. `NOT_HOST`, `ROOM_INVALID`.
 * - `start`: the host starts with every seat occupied; the answer carries the match config.
 *   `NOT_HOST`, `SEATS_EMPTY`.
 * - `tick`: closes a waiting room as `idle` once `closesAt` has come. Never refused.
 *
 * Once the match has started every command is answered `MATCH_STARTED`; in a room that has closed,
 * `ROOM_INVALID` with the reason. Never changes its arguments.
 */
export function reduceLobby(entry: AnyGameEntry, lobby: Lobby, input: LobbyInput): LobbyResult {
  if (entry.definition.id !== lobby.gameId || entry.definition.rulesVersion !== lobby.rulesVersion) {
    throw new Error('reduceLobby: the entry is not the game and rules version of this lobby.');
  }
  if (input.t === 'tick') {
    if (lobby.status !== 'waiting' || input.now < lobby.closesAt) return asItWas(lobby);
    // The time of the last change stays: nothing was changed, and that is why the room closes.
    return { ok: true, lobby: { ...lobby, status: 'closed', closed: 'idle' }, changed: true, closed: 'idle', config: null };
  }
  if (lobby.status === 'started') return refuse(lobby, 'MATCH_STARTED', 'The match has started.');
  if (lobby.status === 'closed') return refuse(lobby, 'ROOM_INVALID', 'The room has closed.', { closed: lobby.closed });
  switch (input.t) {
    case 'seat': return seat(lobby, input);
    case 'leave': return leave(lobby, input);
    case 'bot': return bot(entry, lobby, input);
    case 'remove': return remove(lobby, input);
    case 'settings': return settings(entry, lobby, input);
    case 'start': return start(entry, lobby, input);
  }
}
