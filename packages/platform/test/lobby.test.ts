import { checkConfig, DEFAULT_HOST_SETTINGS, initialState } from '@chosen8/engine';
import type { BotDefinition, GameDefinition, GameTypes, HostSettings, StandardSchemaV1 } from '@chosen8/engine';
import { refbidV1 } from '@chosen8/games-registry';
import type { AnyGameEntry } from '@chosen8/games-registry';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  botLevels, createLobby, LOBBY_IDLE_MS, reduceLobby, roomEntry, roomEntryOf, tableTeams,
} from '../src/lobby.ts';
import type { Lobby, LobbyCode, LobbyInput, LobbyResult } from '../src/lobby.ts';

// Made-up identities, ids and codes only.
const T0 = 1_800_000_000_000;
const MINUTE = 60_000;
const SEED = 'ab'.repeat(32);
const HOST = 'user-host';
const SEATED = 'user-seated';
const VISITOR = 'user-visitor';
const REMOVED = 'user-removed';
const ROLES = [HOST, SEATED, VISITOR, REMOVED] as const;
/** The reference game as the room knows it: an entry whose game types it does not know. */
const refbid: AnyGameEntry = refbidV1;

/** Freezes a value and everything in it, so that a reducer that writes to its input throws. */
function frozen<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) frozen(inner);
  }
  return value;
}

// ---------------------------------------------------------------------------------------------
// A made-up game, so that the lobby is tested against limits the reference game does not have.
// ---------------------------------------------------------------------------------------------

type FixtureOptions = { size: 'small' | 'large'; sides: boolean };

const fixtureOptions: StandardSchemaV1<unknown, FixtureOptions> = {
  '~standard': {
    version: 1,
    vendor: 'fixture',
    validate(value) {
      if (typeof value !== 'object' || value === null) return { issues: [{ message: 'Expected an object.' }] };
      const { size, sides } = value as { size?: unknown; sides?: unknown };
      if (size !== 'small' && size !== 'large') return { issues: [{ message: 'Expected a size.' }] };
      if (sides !== undefined && typeof sides !== 'boolean') return { issues: [{ message: 'Expected sides to be true or false.' }] };
      return { value: { size, sides: sides ?? false } };
    },
  },
};

const anything: StandardSchemaV1<unknown, unknown> = {
  '~standard': { version: 1, vendor: 'fixture', validate: (value) => ({ value }) },
};

function fixtureBot(label: string, strength: number): BotDefinition<GameTypes> {
  return { label, strength, decide: () => null };
}

interface FixtureShape {
  id?: string;
  rulesVersion?: number;
  seats?: { min: number; max: number };
  teams?: 'ffa' | 'teams' | 'both';
  audience?: 'players' | 'tools';
  /** What setup refuses: by default a table whose teams disagree with the option `sides`, for a game with both. */
  refuses?: (teams: readonly (number | null)[], options: FixtureOptions) => boolean;
}

function fixtureEntry(shape: FixtureShape = {}): AnyGameEntry {
  const teams = shape.teams ?? 'ffa';
  const refuses = shape.refuses
    ?? ((seatTeams, options) => teams === 'both' && seatTeams.some((team) => (team !== null) !== options.sides));
  const definition: GameDefinition<GameTypes> = {
    id: shape.id ?? 'fixture',
    rulesVersion: shape.rulesVersion ?? 1,
    seats: shape.seats ?? { min: 3, max: 5 },
    teams,
    optionsSchema: fixtureOptions,
    actionSchema: anything,
    clockPresets: {
      quick: { turnMs: 10_000, bankMs: 0, incrementMs: 0 },
      slow: { turnMs: 60_000, bankMs: 120_000, incrementMs: 5_000, firstTurnMs: 90_000, matchCapMs: 3_600_000 },
    },
    maxSteps: () => 1,
    setup(input) {
      if (refuses(input.seats.map((seat) => seat.team), input.options as FixtureOptions)) throw new Error('fixture: this table is refused.');
      return {};
    },
    decision: () => null,
    view: () => ({}),
    validate: () => ({ ok: true }),
    defaultAction: () => null,
    resolve: (state) => ({ state, events: [] }),
    outcome: () => ({ placements: [], reason: 'fixture' }),
  };
  return {
    definition,
    // Not in order of strength, and with two of the same strength.
    bots: { tough: fixtureBot('Tough', 3), easy: fixtureBot('Easy', 1), even: fixtureBot('Even', 2), calm: fixtureBot('Calm', 2) },
    standInBot: 'even',
    ...(shape.audience === undefined ? {} : { audience: shape.audience }),
  };
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

interface RoomShape {
  entry?: AnyGameEntry;
  options?: unknown;
  seatCount?: number;
  clockPreset?: string;
  spectatorsAllowed?: boolean;
}

function open(shape: RoomShape = {}): Lobby {
  const entry = shape.entry ?? refbidV1;
  const made = createLobby(entry, {
    matchId: '01JFIXTVRE0000000000000000',
    code: 'ABC234',
    host: { userId: HOST, handle: 'host-handle' },
    options: shape.options ?? (entry === refbidV1 ? { variant: 'sealed', teams: false } : { size: 'small' }),
    seatCount: shape.seatCount ?? (entry === refbidV1 ? 6 : 4),
    clockPreset: shape.clockPreset ?? Object.keys(entry.definition.clockPresets)[0]!,
    ...(shape.spectatorsAllowed === undefined ? {} : { spectatorsAllowed: shape.spectatorsAllowed }),
    now: T0,
  });
  if (!made.ok) throw new Error(`The room was refused: ${made.message}`);
  return frozen(made.lobby);
}

/** One input on a frozen lobby; the result's lobby is frozen for the next. */
function send(entry: AnyGameEntry, lobby: Lobby, input: LobbyInput): LobbyResult {
  const before = JSON.stringify(lobby);
  const result = reduceLobby(entry, frozen(lobby), frozen(input));
  expect(JSON.stringify(lobby)).toBe(before);
  frozen(result.lobby);
  return result;
}

/** The lobby after inputs that must all be accepted. */
function after(entry: AnyGameEntry, lobby: Lobby, ...inputs: LobbyInput[]): Lobby {
  let current = lobby;
  for (const input of inputs) {
    const result = send(entry, current, input);
    if (!result.ok) throw new Error(`${input.t} was refused with ${result.code}: ${result.message}`);
    current = result.lobby;
  }
  return current;
}

function codeOf(result: LobbyResult): LobbyCode | 'ok' {
  return result.ok ? 'ok' : result.code;
}

function seatOf(lobby: Lobby, userId: string): number | null {
  const found = lobby.seats.find((seat) => seat.occupant?.kind === 'human' && seat.occupant.userId === userId);
  return found === undefined ? null : found.seat;
}

const sit = (by: string, seat: number, now = T0 + 1000): LobbyInput => ({ t: 'seat', now, by, handle: `${by}-handle`, seat });

/**
 * Six seats of the reference game with every role in the room: the host on seat 0, a seated player
 * on 1, a bot on 3, an identity that was removed from seat 2, and a visitor who never sat.
 */
function roomWithEveryRole(): Lobby {
  return after(
    refbidV1, open(),
    sit(SEATED, 1, T0 + 1000),
    sit(REMOVED, 2, T0 + 2000),
    { t: 'remove', now: T0 + 3000, by: HOST, userId: REMOVED },
    { t: 'bot', now: T0 + 4000, by: HOST, seat: 3, botId: 'random' },
  );
}

/** A full room: the host, one more player and bots. */
function fullRoom(shape: RoomShape = {}): Lobby {
  let lobby = after(shape.entry ?? refbidV1, open(shape), sit(SEATED, 1));
  const entry = shape.entry ?? refbidV1;
  const bot = Object.keys(entry.bots)[0]!;
  for (let seat = 2; seat < lobby.seatCount; seat++) {
    lobby = after(entry, lobby, { t: 'bot', now: T0 + 2000 + seat, by: HOST, seat, botId: bot });
  }
  return lobby;
}

// ---------------------------------------------------------------------------------------------
// Which games a room can be made for
// ---------------------------------------------------------------------------------------------

describe('roomEntry', () => {
  it('refuses a game registered for tools unless tool games are on', () => {
    expect(refbidV1.audience).toBe('tools');
    expect(roomEntry('refbid', false)).toBeUndefined();
    expect(roomEntry('refbid', true)).toBe(refbidV1);
  });

  it('takes only true as on', () => {
    for (const value of [undefined, null, 0, 1, '1', 'true', {}]) {
      expect(roomEntry('refbid', value as unknown as boolean)).toBeUndefined();
    }
  });

  it('knows no game that is not registered, with tool games on or off', () => {
    for (const id of ['', 'nothing-here', 'REFBID', 'refbid ', 'constructor', '__proto__']) {
      expect(roomEntry(id, false)).toBeUndefined();
      expect(roomEntry(id, true)).toBeUndefined();
    }
  });

  it('gives the newest rules version among the entries a room may be made for', () => {
    const playersV1 = fixtureEntry({ id: 'lanes', rulesVersion: 1, audience: 'players' });
    const playersV2 = fixtureEntry({ id: 'lanes', rulesVersion: 2 });   // no audience: for players
    const toolsV3 = fixtureEntry({ id: 'lanes', rulesVersion: 3, audience: 'tools' });
    const other = fixtureEntry({ id: 'docks', rulesVersion: 9, audience: 'tools' });
    const entries = [playersV2, toolsV3, playersV1, other];
    expect(roomEntryOf(entries, 'lanes', false)).toBe(playersV2);
    expect(roomEntryOf(entries, 'lanes', true)).toBe(toolsV3);
    expect(roomEntryOf(entries, 'docks', false)).toBeUndefined();
    expect(roomEntryOf(entries, 'docks', true)).toBe(other);
    expect(roomEntryOf([], 'lanes', true)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------
// Bots and tables
// ---------------------------------------------------------------------------------------------

describe('botLevels', () => {
  it("lists the entry's bots from the weakest to the strongest, equal ones by their key", () => {
    expect(botLevels(fixtureEntry())).toEqual([
      { botId: 'easy', label: 'Easy', strength: 1 },
      { botId: 'calm', label: 'Calm', strength: 2 },
      { botId: 'even', label: 'Even', strength: 2 },
      { botId: 'tough', label: 'Tough', strength: 3 },
    ]);
    expect(botLevels(refbidV1).map((level) => level.botId)).toEqual(['random', 'heuristic']);
  });
});

describe('tableTeams', () => {
  it('gives no teams to a game without teams and two alternating teams to a game with teams only', () => {
    expect(tableTeams(fixtureEntry({ teams: 'ffa' }), { size: 'small', sides: false }, 4)).toEqual([null, null, null, null]);
    expect(tableTeams(fixtureEntry({ teams: 'teams' }), { size: 'small', sides: false }, 5)).toEqual([0, 1, 0, 1, 0]);
  });

  it('gives a game with both the layout its setup accepts for the options', () => {
    expect(tableTeams(refbidV1, { variant: 'sealed', teams: false }, 3)).toEqual([null, null, null]);
    expect(tableTeams(refbidV1, { variant: 'sealed', teams: true }, 3)).toEqual([0, 1, 0]);
    expect(tableTeams(refbidV1, { variant: 'sequential', teams: true }, 8)).toEqual([0, 1, 0, 1, 0, 1, 0, 1]);
  });

  it('gives null when the game refuses every layout the lobby has', () => {
    const picky = fixtureEntry({ teams: 'both', refuses: () => true });
    expect(tableTeams(picky, { size: 'small', sides: false }, 4)).toBeNull();
    const noPairs = fixtureEntry({ teams: 'teams', refuses: (teams) => teams.length % 2 === 1 });
    expect(tableTeams(noPairs, { size: 'small', sides: false }, 4)).toEqual([0, 1, 0, 1]);
    expect(tableTeams(noPairs, { size: 'small', sides: false }, 5)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// Making a room
// ---------------------------------------------------------------------------------------------

describe('createLobby', () => {
  it('seats the caller on seat 0 as host and holds everything the room shows and stores', () => {
    const lobby = open({ options: { variant: 'sequential', teams: false }, seatCount: 3 });
    expect(lobby).toEqual({
      matchId: '01JFIXTVRE0000000000000000',
      code: 'ABC234',
      gameId: 'refbid',
      rulesVersion: 1,
      rated: false,
      status: 'waiting',
      closed: null,
      hostUserId: HOST,
      seatCount: 3,
      seats: [
        { seat: 0, occupant: { kind: 'human', userId: HOST, handle: 'host-handle' }, team: null, joinedAt: T0 },
        { seat: 1, occupant: null, team: null, joinedAt: null },
        { seat: 2, occupant: null, team: null, joinedAt: null },
      ],
      options: { variant: 'sequential', teams: false },
      clockPreset: 'standard',
      clock: { turnMs: 30_000, bankMs: 60_000, incrementMs: 0 },
      spectatorsAllowed: true,
      spectatorDelaySteps: 0,
      removedUserIds: [],
      createdAt: T0,
      changedAt: T0,
      closesAt: T0 + 30 * MINUTE,
      startedAt: null,
    });
  });

  it('lets spectators in unless the host says no', () => {
    expect(open().spectatorsAllowed).toBe(true);
    expect(open({ spectatorsAllowed: false }).spectatorsAllowed).toBe(false);
  });

  it("stores the options as the game's schema gives them back, and the preset's clock as a copy in full", () => {
    const entry = fixtureEntry();
    const lobby = open({ entry, options: { size: 'large', extra: 'dropped' }, clockPreset: 'slow' });
    expect(lobby.options).toEqual({ size: 'large', sides: false });
    expect(lobby.clock).toEqual({ turnMs: 60_000, bankMs: 120_000, incrementMs: 5_000, firstTurnMs: 90_000, matchCapMs: 3_600_000 });
    expect(lobby.clock).not.toBe(entry.definition.clockPresets['slow']);
  });

  it('lays the seats out in teams when the options ask for teams', () => {
    const lobby = open({ options: { variant: 'sealed', teams: true }, seatCount: 5 });
    expect(lobby.seats.map((seat) => seat.team)).toEqual([0, 1, 0, 1, 0]);
  });

  function refusal(shape: RoomShape & { entry: AnyGameEntry }): unknown {
    const made = createLobby(shape.entry, {
      matchId: '01JFIXTVRE0000000000000000',
      code: 'ABC234',
      host: { userId: HOST, handle: 'host-handle' },
      options: 'options' in shape ? shape.options : { size: 'small' },
      seatCount: shape.seatCount ?? 4,
      clockPreset: shape.clockPreset ?? 'quick',
      spectatorsAllowed: 'spectatorsAllowed' in shape ? shape.spectatorsAllowed! : true,
      now: T0,
    });
    return made.ok ? 'ok' : { code: made.code, detail: made.detail };
  }

  it("holds the seat count to the game's limits", () => {
    const entry = fixtureEntry({ seats: { min: 3, max: 5 } });
    for (const seatCount of [3, 4, 5]) expect(refusal({ entry, seatCount })).toBe('ok');
    for (const seatCount of [2, 6, 0, -3, 3.5, Number.NaN, Number.POSITIVE_INFINITY, '4' as unknown as number]) {
      expect(refusal({ entry, seatCount })).toEqual({ code: 'ROOM_INVALID', detail: { field: 'seatCount' } });
    }
    // Never more than the 8 seats a match has, whatever a definition says.
    const wide = fixtureEntry({ seats: { min: 1, max: 12 } });
    expect(refusal({ entry: wide, seatCount: 8 })).toBe('ok');
    expect(refusal({ entry: wide, seatCount: 9 })).toEqual({ code: 'ROOM_INVALID', detail: { field: 'seatCount' } });
    expect(refusal({ entry: wide, seatCount: 1 })).toEqual({ code: 'ROOM_INVALID', detail: { field: 'seatCount' } });
  });

  it("holds the options to the game's schema, and to a table the game sets up", () => {
    const entry = fixtureEntry();
    for (const options of [null, undefined, 'small', {}, { size: 'huge' }, { size: 'small', sides: 'yes' }]) {
      expect(refusal({ entry, options })).toEqual({ code: 'ROOM_INVALID', detail: { field: 'options' } });
    }
    const picky = fixtureEntry({ refuses: (_teams, options) => options.size === 'large' });
    expect(refusal({ entry: picky, options: { size: 'small' } })).toBe('ok');
    expect(refusal({ entry: picky, options: { size: 'large' } })).toEqual({ code: 'ROOM_INVALID', detail: { field: 'options' } });
  });

  it("takes only a preset of the game's as the pace", () => {
    const entry = fixtureEntry();
    for (const clockPreset of ['', 'fast', 'QUICK', 'constructor', 'toString', '__proto__', 7 as unknown as string]) {
      expect(refusal({ entry, clockPreset })).toEqual({ code: 'ROOM_INVALID', detail: { field: 'clockPreset' } });
    }
  });

  it('takes only true or false for spectators', () => {
    const entry = fixtureEntry();
    for (const value of ['yes', 1, null]) {
      expect(refusal({ entry, spectatorsAllowed: value as unknown as boolean })).toEqual({ code: 'ROOM_INVALID', detail: { field: 'spectatorsAllowed' } });
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Every input in every role
// ---------------------------------------------------------------------------------------------

describe('every input in every role', () => {
  const room = roomWithEveryRole();
  const NOW = T0 + 10_000;

  it('starts from a room that has every role', () => {
    expect(room.hostUserId).toBe(HOST);
    expect(seatOf(room, HOST)).toBe(0);
    expect(seatOf(room, SEATED)).toBe(1);
    expect(seatOf(room, VISITOR)).toBeNull();
    expect(seatOf(room, REMOVED)).toBeNull();
    expect(room.removedUserIds).toEqual([REMOVED]);
    expect(room.seats[3]!.occupant).toEqual({ kind: 'bot', botId: 'random', label: 'Random' });
  });

  const cases: { name: string; input: (by: string) => LobbyInput; expected: Record<(typeof ROLES)[number], LobbyCode | 'ok'> }[] = [
    {
      name: 'seat on a free seat',
      input: (by) => ({ t: 'seat', now: NOW, by, handle: 'a-handle', seat: 4 }),
      expected: { [HOST]: 'ok', [SEATED]: 'ok', [VISITOR]: 'ok', [REMOVED]: 'REMOVED' },
    },
    {
      name: "seat on another player's seat",
      input: (by) => ({ t: 'seat', now: NOW, by, handle: 'a-handle', seat: by === HOST ? 1 : 0 }),
      expected: { [HOST]: 'SEAT_TAKEN', [SEATED]: 'SEAT_TAKEN', [VISITOR]: 'SEAT_TAKEN', [REMOVED]: 'REMOVED' },
    },
    {
      name: "seat on a bot's seat",
      input: (by) => ({ t: 'seat', now: NOW, by, handle: 'a-handle', seat: 3 }),
      expected: { [HOST]: 'SEAT_TAKEN', [SEATED]: 'SEAT_TAKEN', [VISITOR]: 'SEAT_TAKEN', [REMOVED]: 'REMOVED' },
    },
    {
      name: 'seat on a seat the room does not have',
      input: (by) => ({ t: 'seat', now: NOW, by, handle: 'a-handle', seat: 6 }),
      expected: { [HOST]: 'SEAT_INVALID', [SEATED]: 'SEAT_INVALID', [VISITOR]: 'SEAT_INVALID', [REMOVED]: 'REMOVED' },
    },
    {
      name: 'leave',
      input: (by) => ({ t: 'leave', now: NOW, by }),
      expected: { [HOST]: 'ok', [SEATED]: 'ok', [VISITOR]: 'NOT_SEATED', [REMOVED]: 'NOT_SEATED' },
    },
    {
      name: 'bot on a free seat',
      input: (by) => ({ t: 'bot', now: NOW, by, seat: 4, botId: 'heuristic' }),
      expected: { [HOST]: 'ok', [SEATED]: 'NOT_HOST', [VISITOR]: 'NOT_HOST', [REMOVED]: 'NOT_HOST' },
    },
    {
      name: 'bot cleared from its seat',
      input: (by) => ({ t: 'bot', now: NOW, by, seat: 3, botId: null }),
      expected: { [HOST]: 'ok', [SEATED]: 'NOT_HOST', [VISITOR]: 'NOT_HOST', [REMOVED]: 'NOT_HOST' },
    },
    {
      name: 'remove a seated player',
      input: (by) => ({ t: 'remove', now: NOW, by, userId: by === SEATED ? HOST : SEATED }),
      expected: { [HOST]: 'ok', [SEATED]: 'NOT_HOST', [VISITOR]: 'NOT_HOST', [REMOVED]: 'NOT_HOST' },
    },
    {
      name: 'settings',
      input: (by) => ({ t: 'settings', now: NOW, by, options: { variant: 'sequential', teams: true }, spectatorsAllowed: false }),
      expected: { [HOST]: 'ok', [SEATED]: 'NOT_HOST', [VISITOR]: 'NOT_HOST', [REMOVED]: 'NOT_HOST' },
    },
    {
      name: 'start with seats still empty',
      input: (by) => ({ t: 'start', now: NOW, by, seed: SEED }),
      expected: { [HOST]: 'SEATS_EMPTY', [SEATED]: 'NOT_HOST', [VISITOR]: 'NOT_HOST', [REMOVED]: 'NOT_HOST' },
    },
  ];

  for (const { name, input, expected } of cases) {
    for (const role of ROLES) {
      it(`${name}, sent by ${role}: ${expected[role]}`, () => {
        const result = send(refbidV1, room, input(role));
        expect(codeOf(result)).toBe(expected[role]);
        if (result.ok) {
          expect(result.changed).toBe(true);
          expect(result.lobby.changedAt).toBe(NOW);
        } else {
          // A refusal changes nothing, not even the time of the last change.
          expect(result.lobby).toBe(room);
          expect(typeof result.message).toBe('string');
          expect(result.message.length).toBeGreaterThan(0);
        }
      });
    }
  }

  it('start in a full room is the host’s alone', () => {
    const full = fullRoom();
    for (const role of [SEATED, VISITOR, REMOVED]) {
      expect(codeOf(send(refbidV1, full, { t: 'start', now: NOW, by: role, seed: SEED }))).toBe('NOT_HOST');
    }
    expect(codeOf(send(refbidV1, full, { t: 'start', now: NOW, by: HOST, seed: SEED }))).toBe('ok');
  });
});

// ---------------------------------------------------------------------------------------------
// Seats
// ---------------------------------------------------------------------------------------------

describe('seat', () => {
  it('seats a visitor with the handle and the time they came', () => {
    const lobby = after(refbidV1, open(), sit(VISITOR, 4, T0 + 5000));
    expect(lobby.seats[4]).toEqual({ seat: 4, occupant: { kind: 'human', userId: VISITOR, handle: `${VISITOR}-handle` }, team: null, joinedAt: T0 + 5000 });
    expect(lobby.changedAt).toBe(T0 + 5000);
    expect(lobby.closesAt).toBe(T0 + 5000 + 30 * MINUTE);
  });

  it('refuses a seat that is not a whole number from 0 to the last seat', () => {
    const lobby = open();
    for (const seat of [-1, 6, 7, 0.5, Number.NaN, Number.POSITIVE_INFINITY, '2', null, undefined]) {
      const result = send(refbidV1, lobby, sit(VISITOR, seat as unknown as number));
      expect(codeOf(result)).toBe('SEAT_INVALID');
    }
  });

  it('never gives one seat to two identities: the second is refused and the first stays', () => {
    const lobby = after(refbidV1, open(), sit('user-first', 2));
    const result = send(refbidV1, lobby, sit('user-second', 2, T0 + 2000));
    expect(codeOf(result)).toBe('SEAT_TAKEN');
    expect(seatOf(result.lobby, 'user-first')).toBe(2);
    expect(seatOf(result.lobby, 'user-second')).toBeNull();
  });

  it('never gives one identity two seats: a seated player who takes another free seat moves, and keeps their place in the order of joining', () => {
    const lobby = after(refbidV1, open(), sit(SEATED, 1, T0 + 1000));
    const moved = after(refbidV1, lobby, sit(SEATED, 4, T0 + 9000));
    expect(moved.seats[1]!.occupant).toBeNull();
    expect(moved.seats[1]!.joinedAt).toBeNull();
    expect(moved.seats[4]).toEqual({ seat: 4, occupant: { kind: 'human', userId: SEATED, handle: `${SEATED}-handle` }, team: null, joinedAt: T0 + 1000 });
    expect(moved.seats.filter((seat) => seat.occupant?.kind === 'human' && seat.occupant.userId === SEATED)).toHaveLength(1);
    // The host moves the same way and stays host.
    const hostMoved = after(refbidV1, moved, sit(HOST, 5, T0 + 9500));
    expect(seatOf(hostMoved, HOST)).toBe(5);
    expect(hostMoved.hostUserId).toBe(HOST);
    expect(hostMoved.seats[0]!.occupant).toBeNull();
  });

  it('answers a player who asks for the seat they already have without changing anything', () => {
    const lobby = after(refbidV1, open(), sit(SEATED, 1, T0 + 1000));
    const result = send(refbidV1, lobby, sit(SEATED, 1, T0 + 9000));
    expect(result.ok && result.changed).toBe(false);
    expect(result.lobby).toBe(lobby);
  });

  it('gives a player who moves the team of the new seat', () => {
    const lobby = after(refbidV1, open({ options: { variant: 'sealed', teams: true } }), sit(SEATED, 1));
    expect(lobby.seats[1]!.team).toBe(1);
    const moved = after(refbidV1, lobby, sit(SEATED, 2, T0 + 2000));
    expect(moved.seats[2]!.team).toBe(0);
    expect(moved.seats.map((seat) => seat.team)).toEqual([0, 1, 0, 1, 0, 1]);
  });
});

describe('remove', () => {
  it('frees the seat and keeps that identity from every seat of the room, for good', () => {
    const room = roomWithEveryRole();
    expect(room.seats[2]).toEqual({ seat: 2, occupant: null, team: null, joinedAt: null });
    for (const seat of [0, 1, 2, 3, 4, 5, 6, -1]) {
      expect(codeOf(send(refbidV1, room, sit(REMOVED, seat)))).toBe('REMOVED');
    }
    // Also after the host who removed them has gone and another player hosts.
    const newHost = after(refbidV1, room, { t: 'leave', now: T0 + 20_000, by: HOST });
    expect(newHost.hostUserId).toBe(SEATED);
    expect(newHost.removedUserIds).toEqual([REMOVED]);
    expect(codeOf(send(refbidV1, newHost, sit(REMOVED, 0, T0 + 21_000)))).toBe('REMOVED');
    // Also after the settings changed.
    const changed = after(refbidV1, newHost, { t: 'settings', now: T0 + 22_000, by: SEATED, options: { variant: 'sequential', teams: true } });
    expect(codeOf(send(refbidV1, changed, sit(REMOVED, 0, T0 + 23_000)))).toBe('REMOVED');
  });

  it('removes only a seated player: a visitor, an unknown identity, a bot’s name and an already removed one are not seated', () => {
    const room = roomWithEveryRole();
    for (const userId of [VISITOR, 'user-unknown', 'random', REMOVED, '']) {
      const result = send(refbidV1, room, { t: 'remove', now: T0 + 9000, by: HOST, userId });
      expect(codeOf(result)).toBe('NOT_SEATED');
    }
    expect(room.removedUserIds).toEqual([REMOVED]);
  });

  it('does not let the host remove themselves: the host leaves instead', () => {
    const room = roomWithEveryRole();
    const result = send(refbidV1, room, { t: 'remove', now: T0 + 9000, by: HOST, userId: HOST });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.code).toBe('ROOM_INVALID');
    expect(!result.ok && result.detail).toEqual({ field: 'userId' });
    expect(seatOf(result.lobby, HOST)).toBe(0);
  });

  it('lists each removed identity once, in the order they were removed', () => {
    const room = after(
      refbidV1, roomWithEveryRole(),
      { t: 'remove', now: T0 + 9000, by: HOST, userId: SEATED },
    );
    expect(room.removedUserIds).toEqual([REMOVED, SEATED]);
    expect(seatOf(room, SEATED)).toBeNull();
  });
});

describe('bot', () => {
  it('puts a bot of the chosen level on a free seat, with its label', () => {
    const lobby = after(refbidV1, open(), { t: 'bot', now: T0 + 1000, by: HOST, seat: 2, botId: 'heuristic' });
    expect(lobby.seats[2]).toEqual({ seat: 2, occupant: { kind: 'bot', botId: 'heuristic', label: 'Steady' }, team: null, joinedAt: T0 + 1000 });
  });

  it('cannot put a bot on an occupied seat, a player’s or another bot’s', () => {
    const room = roomWithEveryRole();
    for (const seat of [0, 1, 3]) {
      const result = send(refbidV1, room, { t: 'bot', now: T0 + 9000, by: HOST, seat, botId: 'heuristic' });
      expect(codeOf(result)).toBe('SEAT_TAKEN');
      expect(result.lobby.seats[seat]).toEqual(room.seats[seat]);
    }
  });

  it('knows only the bots of the game', () => {
    const lobby = open();
    for (const botId of ['', 'nobody', 'RANDOM', 'constructor', 'toString', '__proto__', 5, undefined, {}]) {
      const result = send(refbidV1, lobby, { t: 'bot', now: T0 + 1000, by: HOST, seat: 2, botId: botId as unknown as string });
      expect(codeOf(result)).toBe('BOT_UNKNOWN');
    }
  });

  it('refuses a seat the room does not have', () => {
    const lobby = open();
    for (const seat of [-1, 6, 1.5]) {
      expect(codeOf(send(refbidV1, lobby, { t: 'bot', now: T0 + 1000, by: HOST, seat, botId: 'random' }))).toBe('SEAT_INVALID');
      expect(codeOf(send(refbidV1, lobby, { t: 'bot', now: T0 + 1000, by: HOST, seat, botId: null }))).toBe('SEAT_INVALID');
    }
  });

  it('clears a bot seat, leaves an empty seat as it is, and does not clear a player', () => {
    const room = roomWithEveryRole();
    const cleared = after(refbidV1, room, { t: 'bot', now: T0 + 9000, by: HOST, seat: 3, botId: null });
    expect(cleared.seats[3]).toEqual({ seat: 3, occupant: null, team: null, joinedAt: null });
    const empty = send(refbidV1, room, { t: 'bot', now: T0 + 9000, by: HOST, seat: 4, botId: null });
    expect(empty.ok && empty.changed).toBe(false);
    expect(empty.lobby).toBe(room);
    const player = send(refbidV1, room, { t: 'bot', now: T0 + 9000, by: HOST, seat: 1, botId: null });
    expect(codeOf(player)).toBe('SEAT_TAKEN');
    expect(seatOf(player.lobby, SEATED)).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------
// Leaving, hosting and closing
// ---------------------------------------------------------------------------------------------

describe('leave', () => {
  it('passes hosting to the remaining player who joined earliest, whatever seat they have', () => {
    const lobby = after(
      refbidV1, open(),
      sit('user-late', 1, T0 + 3000),
      sit('user-early', 5, T0 + 1000),
      sit('user-middle', 2, T0 + 2000),
    );
    const left = send(refbidV1, lobby, { t: 'leave', now: T0 + 9000, by: HOST });
    expect(left.ok && left.closed).toBeNull();
    expect(left.lobby.hostUserId).toBe('user-early');
    expect(left.lobby.seats[0]).toEqual({ seat: 0, occupant: null, team: null, joinedAt: null });
    const again = after(refbidV1, left.lobby, { t: 'leave', now: T0 + 9500, by: 'user-early' });
    expect(again.hostUserId).toBe('user-middle');
  });

  it('counts a player who moved by when they first sat, and breaks a tie by the lower seat', () => {
    const moved = after(
      refbidV1, open(),
      sit('user-early', 1, T0 + 1000),
      sit('user-late', 2, T0 + 2000),
      sit('user-early', 5, T0 + 3000),
    );
    expect(after(refbidV1, moved, { t: 'leave', now: T0 + 9000, by: HOST }).hostUserId).toBe('user-early');
    const tie = after(refbidV1, open(), sit('user-high', 4, T0 + 1000), sit('user-low', 2, T0 + 1000));
    expect(after(refbidV1, tie, { t: 'leave', now: T0 + 9000, by: HOST }).hostUserId).toBe('user-low');
  });

  it('leaves the host as they are when another player leaves', () => {
    const lobby = after(refbidV1, open(), sit(SEATED, 1), { t: 'leave', now: T0 + 9000, by: SEATED });
    expect(lobby.hostUserId).toBe(HOST);
    expect(lobby.status).toBe('waiting');
    expect(seatOf(lobby, SEATED)).toBeNull();
  });

  it('lets a player who left sit again, as the latest to join', () => {
    const lobby = after(
      refbidV1, open(),
      sit('user-a', 1, T0 + 1000),
      sit('user-b', 2, T0 + 2000),
      { t: 'leave', now: T0 + 3000, by: 'user-a' },
      sit('user-a', 1, T0 + 4000),
      { t: 'leave', now: T0 + 5000, by: HOST },
    );
    expect(lobby.hostUserId).toBe('user-b');
  });

  it('closes the room when no player is left, bots or not', () => {
    const lobby = after(refbidV1, open(), { t: 'bot', now: T0 + 1000, by: HOST, seat: 1, botId: 'random' });
    const result = send(refbidV1, lobby, { t: 'leave', now: T0 + 2000, by: HOST });
    expect(result.ok && result.closed).toBe('empty');
    expect(result.lobby.status).toBe('closed');
    expect(result.lobby.closed).toBe('empty');
    expect(result.lobby.hostUserId).toBeNull();
    const alone = send(refbidV1, open(), { t: 'leave', now: T0 + 2000, by: HOST });
    expect(alone.ok && alone.closed).toBe('empty');
  });

  it('never makes a bot the host', () => {
    const lobby = after(
      refbidV1, open(),
      { t: 'bot', now: T0 + 500, by: HOST, seat: 1, botId: 'random' },
      sit(SEATED, 4, T0 + 1000),
      { t: 'leave', now: T0 + 2000, by: HOST },
    );
    expect(lobby.hostUserId).toBe(SEATED);
  });
});

describe('tick and the idle limit', () => {
  it('counts 30 minutes from the last change of the lobby', () => {
    expect(LOBBY_IDLE_MS).toBe(30 * MINUTE);
    const lobby = open();
    const early = send(refbidV1, lobby, { t: 'tick', now: T0 + 30 * MINUTE - 1 });
    expect(early).toEqual({ ok: true, lobby, changed: false, closed: null, config: null });
    expect(early.lobby).toBe(lobby);
    const due = send(refbidV1, lobby, { t: 'tick', now: T0 + 30 * MINUTE });
    expect(due.ok && due.closed).toBe('idle');
    expect(due.ok && due.changed).toBe(true);
    expect(due.lobby.status).toBe('closed');
    expect(due.lobby.closed).toBe('idle');
  });

  it('does not close a room that is in use: every accepted change starts the 30 minutes again', () => {
    let lobby = open();
    let now = T0;
    const changes: ((at: number) => LobbyInput)[] = [
      (at) => sit(SEATED, 1, at),
      (at) => ({ t: 'bot', now: at, by: HOST, seat: 2, botId: 'random' }),
      (at) => ({ t: 'settings', now: at, by: HOST, spectatorsAllowed: false }),
      (at) => ({ t: 'bot', now: at, by: HOST, seat: 2, botId: null }),
      (at) => sit(REMOVED, 3, at),
      (at) => ({ t: 'remove', now: at, by: HOST, userId: REMOVED }),
      (at) => ({ t: 'leave', now: at, by: HOST }),
    ];
    for (const change of changes) {
      now += 29 * MINUTE;
      lobby = after(refbidV1, lobby, change(now));
      expect(lobby.changedAt).toBe(now);
      expect(lobby.closesAt).toBe(now + 30 * MINUTE);
      // 29 minutes after this change and hours after the room was made: still open.
      const tick = send(refbidV1, lobby, { t: 'tick', now: now + 29 * MINUTE });
      expect(tick.ok && tick.closed).toBeNull();
      expect(tick.lobby.status).toBe('waiting');
    }
    expect(send(refbidV1, lobby, { t: 'tick', now: now + 30 * MINUTE }).lobby.closed).toBe('idle');
  });

  it('does not count a refused command or a command that changed nothing as use', () => {
    const lobby = after(refbidV1, open(), sit(SEATED, 1, T0));
    const refused = send(refbidV1, lobby, { t: 'bot', now: T0 + 20 * MINUTE, by: VISITOR, seat: 2, botId: 'random' });
    expect(refused.lobby.closesAt).toBe(T0 + 30 * MINUTE);
    const same = send(refbidV1, lobby, sit(SEATED, 1, T0 + 20 * MINUTE));
    expect(same.lobby.closesAt).toBe(T0 + 30 * MINUTE);
    const nothing = send(refbidV1, lobby, { t: 'settings', now: T0 + 20 * MINUTE, by: HOST });
    expect(nothing.ok && nothing.changed).toBe(false);
    expect(nothing.lobby.closesAt).toBe(T0 + 30 * MINUTE);
  });

  it('keeps who was there when it closes a room as idle, and answers every later input from the closed room', () => {
    const lobby = after(refbidV1, open(), sit(SEATED, 1, T0));
    const closed = send(refbidV1, lobby, { t: 'tick', now: T0 + 31 * MINUTE }).lobby;
    expect(closed.hostUserId).toBe(HOST);
    expect(seatOf(closed, SEATED)).toBe(1);
    const inputs: LobbyInput[] = [
      sit(VISITOR, 2, T0 + 32 * MINUTE),
      { t: 'leave', now: T0 + 32 * MINUTE, by: SEATED },
      { t: 'bot', now: T0 + 32 * MINUTE, by: HOST, seat: 2, botId: 'random' },
      { t: 'remove', now: T0 + 32 * MINUTE, by: HOST, userId: SEATED },
      { t: 'settings', now: T0 + 32 * MINUTE, by: HOST, spectatorsAllowed: false },
      { t: 'start', now: T0 + 32 * MINUTE, by: HOST, seed: SEED },
    ];
    for (const input of inputs) {
      const result = send(refbidV1, closed, input);
      expect(result.ok).toBe(false);
      expect(!result.ok && result.code).toBe('ROOM_INVALID');
      expect(!result.ok && result.detail).toEqual({ closed: 'idle' });
      expect(result.lobby).toBe(closed);
    }
    const tick = send(refbidV1, closed, { t: 'tick', now: T0 + 90 * MINUTE });
    expect(tick).toEqual({ ok: true, lobby: closed, changed: false, closed: null, config: null });
  });
});

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

describe('settings', () => {
  it('changes the options, the pace and whether spectators may watch', () => {
    const entry = fixtureEntry();
    const lobby = after(entry, open({ entry }), { t: 'settings', now: T0 + 1000, by: HOST, options: { size: 'large', more: 1 }, clockPreset: 'slow', spectatorsAllowed: false });
    expect(lobby.options).toEqual({ size: 'large', sides: false });
    expect(lobby.clockPreset).toBe('slow');
    expect(lobby.clock).toEqual(entry.definition.clockPresets['slow']);
    expect(lobby.clock).not.toBe(entry.definition.clockPresets['slow']);
    expect(lobby.spectatorsAllowed).toBe(false);
    expect(lobby.seatCount).toBe(4);
  });

  it('changes only what it names', () => {
    const entry = fixtureEntry();
    const start = open({ entry, options: { size: 'large' }, clockPreset: 'slow', spectatorsAllowed: false });
    const lobby = after(entry, start, { t: 'settings', now: T0 + 1000, by: HOST, clockPreset: 'quick' });
    expect(lobby.options).toEqual({ size: 'large', sides: false });
    expect(lobby.clockPreset).toBe('quick');
    expect(lobby.clock).toEqual({ turnMs: 10_000, bankMs: 0, incrementMs: 0 });
    expect(lobby.spectatorsAllowed).toBe(false);
  });

  it("holds the options, the pace and the spectator flag to the game's limits, and changes nothing when one of them fails", () => {
    const entry = fixtureEntry();
    const lobby = open({ entry });
    const bad: [Partial<Extract<LobbyInput, { t: 'settings' }>>, string][] = [
      [{ options: { size: 'huge' } }, 'options'],
      [{ options: null }, 'options'],
      [{ clockPreset: 'fast' }, 'clockPreset'],
      [{ clockPreset: 'constructor' }, 'clockPreset'],
      [{ spectatorsAllowed: 'no' as unknown as boolean }, 'spectatorsAllowed'],
      [{ options: { size: 'large' }, clockPreset: 'slow', spectatorsAllowed: 0 as unknown as boolean }, 'spectatorsAllowed'],
      [{ options: { size: 'large' }, clockPreset: 'fast', spectatorsAllowed: false }, 'clockPreset'],
    ];
    for (const [fields, field] of bad) {
      const result = send(entry, lobby, { t: 'settings', now: T0 + 1000, by: HOST, ...fields });
      expect(result.ok).toBe(false);
      expect(!result.ok && result.code).toBe('ROOM_INVALID');
      expect(!result.ok && result.detail).toEqual({ field });
      expect(result.lobby).toBe(lobby);
    }
  });

  it('refuses options the game sets up no table for', () => {
    const picky = fixtureEntry({ refuses: (_teams, options) => options.size === 'large' });
    const lobby = open({ entry: picky });
    const result = send(picky, lobby, { t: 'settings', now: T0 + 1000, by: HOST, options: { size: 'large' } });
    expect(!result.ok && result.code).toBe('ROOM_INVALID');
    expect(!result.ok && result.detail).toEqual({ field: 'options' });
  });

  it('keeps everyone on their seat when the options turn teams on or off, and gives every seat its new team', () => {
    const lobby = after(
      refbidV1, open(),
      sit(SEATED, 3, T0 + 1000),
      { t: 'bot', now: T0 + 2000, by: HOST, seat: 4, botId: 'random' },
    );
    expect(lobby.seats.map((seat) => seat.team)).toEqual([null, null, null, null, null, null]);
    const teams = after(refbidV1, lobby, { t: 'settings', now: T0 + 3000, by: HOST, options: { variant: 'sealed', teams: true } });
    expect(teams.seats.map((seat) => seat.team)).toEqual([0, 1, 0, 1, 0, 1]);
    expect(teams.seats.map((seat) => seat.occupant)).toEqual(lobby.seats.map((seat) => seat.occupant));
    expect(teams.seats.map((seat) => seat.joinedAt)).toEqual(lobby.seats.map((seat) => seat.joinedAt));
    const back = after(refbidV1, teams, { t: 'settings', now: T0 + 4000, by: HOST, options: { variant: 'sequential', teams: false } });
    expect(back.seats.map((seat) => seat.team)).toEqual([null, null, null, null, null, null]);
    expect(back.seats.map((seat) => seat.occupant)).toEqual(lobby.seats.map((seat) => seat.occupant));
  });

  it('cannot change the seat count: the input has no such field, and one passed anyway is ignored', () => {
    const lobby = open();
    const result = send(refbidV1, lobby, { t: 'settings', now: T0 + 1000, by: HOST, spectatorsAllowed: false, seatCount: 2 } as unknown as LobbyInput);
    expect(result.lobby.seatCount).toBe(6);
    expect(result.lobby.seats).toHaveLength(6);
  });
});

// ---------------------------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------------------------

describe('start', () => {
  it('needs every seat occupied', () => {
    let lobby = after(refbidV1, open(), sit(SEATED, 1));
    for (let seat = 2; seat < 6; seat++) {
      const result = send(refbidV1, lobby, { t: 'start', now: T0 + 5000, by: HOST, seed: SEED });
      expect(codeOf(result)).toBe('SEATS_EMPTY');
      expect(result.lobby.status).toBe('waiting');
      lobby = after(refbidV1, lobby, { t: 'bot', now: T0 + 2000, by: HOST, seat, botId: 'random' });
    }
    expect(codeOf(send(refbidV1, lobby, { t: 'start', now: T0 + 5000, by: HOST, seed: SEED }))).toBe('ok');
  });

  it('gives a match config the engine accepts: humans and bots by seat, the options, the full clock, the stand-in, the default host settings and the seed handed in', () => {
    const lobby = after(
      refbidV1, open({ options: { variant: 'sequential', teams: false }, seatCount: 4 }),
      sit(SEATED, 2),
      { t: 'bot', now: T0 + 2000, by: HOST, seat: 1, botId: 'heuristic' },
      { t: 'bot', now: T0 + 3000, by: HOST, seat: 3, botId: 'random' },
    );
    const result = send(refbidV1, lobby, { t: 'start', now: T0 + 5000, by: HOST, seed: SEED });
    if (!result.ok || result.config === null) throw new Error('The start was refused.');
    expect(result.config).toEqual({
      v: 1,
      gameId: 'refbid',
      rulesVersion: 1,
      seats: [
        { seat: 0, team: null, occupant: { kind: 'human' } },
        { seat: 1, team: null, occupant: { kind: 'bot', bot: 'heuristic' } },
        { seat: 2, team: null, occupant: { kind: 'human' } },
        { seat: 3, team: null, occupant: { kind: 'bot', bot: 'random' } },
      ],
      options: { variant: 'sequential', teams: false },
      clock: { turnMs: 30_000, bankMs: 60_000, incrementMs: 0 },
      seed: SEED,
      standInBot: 'heuristic',
      settings: { ...DEFAULT_HOST_SETTINGS },
    });
    expect(checkConfig(refbidV1, result.config)).toEqual({ ok: true });
    expect(() => initialState(refbid.definition, result.config!)).not.toThrow();
    // The config shares nothing with the lobby or with the engine's frozen defaults.
    expect(result.config.settings).not.toBe(DEFAULT_HOST_SETTINGS);
    expect(result.config.clock).not.toBe(result.lobby.clock);
    expect(result.closed).toBeNull();
    expect(result.changed).toBe(true);
    expect(result.lobby.status).toBe('started');
    expect(result.lobby.startedAt).toBe(T0 + 5000);
    // Who sat where stays in the lobby for `players` and `match_seats`.
    expect(result.lobby.seats.map((seat) => seat.occupant)).toEqual(lobby.seats.map((seat) => seat.occupant));
    // The seed is not kept in the lobby.
    expect(JSON.stringify(result.lobby)).not.toContain(SEED);
  });

  it('gives every seat its team when the table has teams, as the game sets it up', () => {
    const lobby = fullRoom({ options: { variant: 'sealed', teams: true }, seatCount: 5 });
    const result = send(refbidV1, lobby, { t: 'start', now: T0 + 5000, by: HOST, seed: SEED });
    if (!result.ok || result.config === null) throw new Error('The start was refused.');
    expect(result.config.seats.map((seat) => seat.team)).toEqual([0, 1, 0, 1, 0]);
    expect(result.config.options).toEqual({ variant: 'sealed', teams: true });
    expect(checkConfig(refbidV1, result.config)).toEqual({ ok: true });
    expect(() => initialState(refbid.definition, result.config!)).not.toThrow();
  });

  it("uses the game's stand-in and, for a game with teams only, a team for every seat", () => {
    const entry = fixtureEntry({ teams: 'teams' });
    const result = send(entry, fullRoom({ entry, clockPreset: 'slow' }), { t: 'start', now: T0 + 5000, by: HOST, seed: SEED });
    if (!result.ok || result.config === null) throw new Error('The start was refused.');
    expect(result.config.standInBot).toBe('even');
    expect(result.config.seats.map((seat) => seat.team)).toEqual([0, 1, 0, 1]);
    expect(result.config.clock).toEqual({ turnMs: 60_000, bankMs: 120_000, incrementMs: 5_000, firstTurnMs: 90_000, matchCapMs: 3_600_000 });
    expect(checkConfig(entry, result.config)).toEqual({ ok: true });
  });

  it('takes other host settings when they are given, and refuses ones the engine refuses', () => {
    const settings: HostSettings = { ...DEFAULT_HOST_SETTINGS, countdownMs: 0, botReactMs: 0 };
    const lobby = fullRoom();
    const result = send(refbidV1, lobby, { t: 'start', now: T0 + 5000, by: HOST, seed: SEED, settings });
    if (!result.ok || result.config === null) throw new Error('The start was refused.');
    expect(result.config.settings).toEqual(settings);
    expect(result.config.settings).not.toBe(settings);
    const bad = send(refbidV1, lobby, { t: 'start', now: T0 + 5000, by: HOST, seed: SEED, settings: { ...settings, snapshotEvery: 0 } });
    expect(!bad.ok && bad.code).toBe('ROOM_INVALID');
    expect(!bad.ok && bad.detail).toEqual({ config: 'CONFIG_SETTINGS' });
    expect(bad.lobby).toBe(lobby);
  });

  it('refuses a seed that is not 64 lower-case hex characters, and stays in the lobby', () => {
    const lobby = fullRoom();
    for (const seed of ['', 'abc', SEED.toUpperCase(), `${SEED}0`, 'g'.repeat(64), undefined]) {
      const result = send(refbidV1, lobby, { t: 'start', now: T0 + 5000, by: HOST, seed: seed as unknown as string });
      expect(!result.ok && result.code).toBe('ROOM_INVALID');
      expect(!result.ok && result.detail).toEqual({ config: 'CONFIG_SEED' });
      expect(result.lobby).toBe(lobby);
    }
  });

  it('answers every lobby command with MATCH_STARTED once the match has started, and no tick closes it', () => {
    const started = after(refbidV1, fullRoom(), { t: 'start', now: T0 + 5000, by: HOST, seed: SEED });
    const inputs: LobbyInput[] = [
      sit(VISITOR, 2, T0 + 6000),
      sit(REMOVED, 9, T0 + 6000),
      { t: 'leave', now: T0 + 6000, by: SEATED },
      { t: 'leave', now: T0 + 6000, by: VISITOR },
      { t: 'bot', now: T0 + 6000, by: HOST, seat: 2, botId: null },
      { t: 'bot', now: T0 + 6000, by: VISITOR, seat: 2, botId: 'nobody' },
      { t: 'remove', now: T0 + 6000, by: HOST, userId: SEATED },
      { t: 'settings', now: T0 + 6000, by: HOST, spectatorsAllowed: false },
      { t: 'start', now: T0 + 6000, by: HOST, seed: SEED },
      { t: 'start', now: T0 + 6000, by: VISITOR, seed: SEED },
    ];
    for (const input of inputs) {
      const result = send(refbidV1, started, input);
      expect(codeOf(result)).toBe('MATCH_STARTED');
      expect(result.lobby).toBe(started);
    }
    const tick = send(refbidV1, started, { t: 'tick', now: T0 + 600 * MINUTE });
    expect(tick).toEqual({ ok: true, lobby: started, changed: false, closed: null, config: null });
  });
});

// ---------------------------------------------------------------------------------------------
// The reducer itself
// ---------------------------------------------------------------------------------------------

describe('reduceLobby', () => {
  it('is a function of its inputs: the same lobby and input give the same result', () => {
    const room = roomWithEveryRole();
    const inputs: LobbyInput[] = [
      sit(VISITOR, 4),
      { t: 'leave', now: T0 + 9000, by: HOST },
      { t: 'settings', now: T0 + 9000, by: HOST, options: { variant: 'sealed', teams: true } },
      { t: 'tick', now: T0 + 90 * MINUTE },
    ];
    for (const input of inputs) {
      expect(reduceLobby(refbidV1, room, input)).toEqual(reduceLobby(refbidV1, room, input));
    }
  });

  it('holds only plain JSON, so a later wave can store it and send it', () => {
    const room = roomWithEveryRole();
    expect(JSON.parse(JSON.stringify(room))).toEqual(room);
  });

  it('throws when it is given another game than the lobby was made for: that is a fault of the caller, not an answer to a player', () => {
    const room = open();
    expect(() => reduceLobby(fixtureEntry(), room, { t: 'tick', now: T0 })).toThrow();
    expect(() => reduceLobby(fixtureEntry({ id: 'refbid', rulesVersion: 2 }), room, { t: 'tick', now: T0 })).toThrow();
  });
});

// ---------------------------------------------------------------------------------------------
// Property: no sequence of inputs breaks the room
// ---------------------------------------------------------------------------------------------

const USERS = [HOST, 'user-b', 'user-c', 'user-d', 'user-e'] as const;

interface Draft {
  kind: 'seat' | 'leave' | 'bot' | 'remove' | 'settings' | 'start' | 'tick';
  wait: number;
  by: string;
  other: string;
  seat: number;
  botId: string | null;
  teams: boolean | 'bad';
  spectators: boolean;
}

const draft: fc.Arbitrary<Draft> = fc.record({
  // Seats are asked for more often than anything else, so that rooms fill up and start.
  kind: fc.constantFrom<Draft['kind']>('seat', 'seat', 'seat', 'seat', 'bot', 'bot', 'leave', 'remove', 'remove', 'settings', 'start', 'tick'),
  wait: fc.constantFrom(0, 1, 1000, 5 * MINUTE, 16 * MINUTE),
  // The host sends half of the commands: most of them are the host's alone.
  by: fc.constantFrom(HOST, HOST, HOST, HOST, ...USERS.slice(1)),
  other: fc.constantFrom(...USERS),
  seat: fc.integer({ min: -1, max: 8 }),
  botId: fc.constantFrom('random', 'heuristic', 'nobody', null),
  teams: fc.constantFrom<Draft['teams']>(true, false, 'bad'),
  spectators: fc.boolean(),
});

function inputOf(step: Draft, now: number): LobbyInput {
  switch (step.kind) {
    case 'seat': return { t: 'seat', now, by: step.by, handle: `${step.by}-handle`, seat: step.seat };
    case 'leave': return { t: 'leave', now, by: step.by };
    case 'bot': return { t: 'bot', now, by: step.by, seat: step.seat, botId: step.botId };
    case 'remove': return { t: 'remove', now, by: step.by, userId: step.other };
    case 'settings': return {
      t: 'settings', now, by: step.by, spectatorsAllowed: step.spectators,
      options: step.teams === 'bad' ? { variant: 'none' } : { variant: 'sealed', teams: step.teams },
    };
    case 'start': return { t: 'start', now, by: step.by, seed: SEED };
    case 'tick': return { t: 'tick', now };
  }
}

function humansOf(lobby: Lobby): string[] {
  return lobby.seats.flatMap((seat) => (seat.occupant?.kind === 'human' ? [seat.occupant.userId] : []));
}

function occupantKey(seat: Lobby['seats'][number]): string | null {
  if (seat.occupant === null) return null;
  return seat.occupant.kind === 'human' ? `human:${seat.occupant.userId}` : `bot:${seat.occupant.botId}:${seat.joinedAt}`;
}

/** What must hold after any input, whatever came before. */
function expectSound(before: Lobby, input: LobbyInput, result: LobbyResult): void {
  const lobby = result.lobby;

  // The seats are the room's seats, each once.
  expect(lobby.seats.map((seat) => seat.seat)).toEqual(Array.from({ length: before.seatCount }, (_, index) => index));
  expect(lobby.seatCount).toBe(before.seatCount);

  // No identity has two seats, and no removed identity has one.
  const humans = humansOf(lobby);
  expect(new Set(humans).size).toBe(humans.length);
  for (const userId of humans) expect(lobby.removedUserIds).not.toContain(userId);
  expect(new Set(lobby.removedUserIds).size).toBe(lobby.removedUserIds.length);
  expect(lobby.removedUserIds.slice(0, before.removedUserIds.length)).toEqual(before.removedUserIds);

  // No seat has two occupants: nobody is put on a seat that someone else still has.
  for (const seat of lobby.seats) {
    const was = occupantKey(before.seats[seat.seat]!);
    const is = occupantKey(seat);
    if (was !== null && is !== null) expect(is).toBe(was);
    expect(seat.joinedAt === null).toBe(seat.occupant === null);
    if (seat.occupant?.kind === 'bot') expect(Object.keys(refbidV1.bots)).toContain(seat.occupant.botId);
  }

  // The teams are the ones the game sets up for the options.
  expect(lobby.seats.map((seat) => seat.team)).toEqual(tableTeams(refbidV1, lobby.options, lobby.seatCount));

  // A waiting room has a host who sits in it; a room closed as empty has no player.
  if (lobby.status === 'waiting') {
    expect(lobby.hostUserId).not.toBeNull();
    expect(humans).toContain(lobby.hostUserId);
    expect(lobby.closed).toBeNull();
    expect(lobby.startedAt).toBeNull();
  }
  if (lobby.closed === 'empty') expect(humans).toEqual([]);
  expect(lobby.status === 'closed').toBe(lobby.closed !== null);
  expect(lobby.closesAt).toBe(lobby.changedAt + LOBBY_IDLE_MS);

  // A refusal, and anything sent to a room that has started or closed, changes nothing.
  if (!result.ok || !result.changed || before.status !== 'waiting') expect(lobby).toBe(before);
  if (result.ok) {
    expect(result.closed).toBe(result.changed ? lobby.closed : null);
    expect(result.config !== null).toBe(input.t === 'start');
    if (result.changed && input.t !== 'tick') expect(lobby.changedAt).toBe(input.now);
  }

  // An idle close happens at its time and not before.
  if (lobby.closed === 'idle' && before.closed === null) {
    expect(input.t).toBe('tick');
    expect(input.now).toBeGreaterThanOrEqual(before.closesAt);
  }

  // A start has every seat occupied and a config the engine and the game accept.
  if (result.ok && result.config !== null) {
    expect(lobby.status).toBe('started');
    expect(lobby.seats.every((seat) => seat.occupant !== null)).toBe(true);
    expect(checkConfig(refbidV1, result.config)).toEqual({ ok: true });
    expect(() => initialState(refbid.definition, result.config!)).not.toThrow();
    expect(result.config.seats.map((seat) => seat.occupant.kind)).toEqual(lobby.seats.map((seat) => seat.occupant!.kind));
    expect(result.config.seats.map((seat) => seat.team)).toEqual(lobby.seats.map((seat) => seat.team));
  }
}

describe('property: any sequence of inputs', () => {
  it('never gives two occupants one seat or one identity two seats, and keeps the room sound', () => {
    const outcomes = new Set<string>();
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 8 }),
        fc.boolean(),
        fc.array(draft, { minLength: 1, maxLength: 60 }),
        (seatCount, teams, steps) => {
          let lobby = open({ seatCount, options: { variant: 'sealed', teams } });
          let now = T0;
          for (const step of steps) {
            now += step.wait;
            const input = inputOf(step, now);
            const result = send(refbidV1, lobby, input);
            expectSound(lobby, input, result);
            outcomes.add(`${input.t}:${codeOf(result)}`);
            if (result.ok && result.closed !== null) outcomes.add(`closed:${result.closed}`);
            lobby = result.lobby;
          }
        },
      ),
      { numRuns: 400, seed: 20261217 },
    );
    // The sequences reached every kind of answer, so the property is not about refusals alone.
    for (const reached of [
      'seat:ok', 'seat:SEAT_TAKEN', 'seat:SEAT_INVALID', 'seat:REMOVED', 'seat:MATCH_STARTED',
      'leave:ok', 'leave:NOT_SEATED', 'bot:ok', 'bot:NOT_HOST', 'bot:BOT_UNKNOWN', 'bot:SEAT_TAKEN',
      'remove:ok', 'remove:NOT_HOST', 'remove:NOT_SEATED', 'settings:ok', 'settings:ROOM_INVALID',
      'start:ok', 'start:SEATS_EMPTY', 'start:NOT_HOST', 'tick:ok', 'closed:empty', 'closed:idle',
    ]) {
      expect(outcomes).toContain(reached);
    }
  });
});
