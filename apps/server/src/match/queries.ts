// What the room routes and the room manager read from PostgreSQL (specs/004-live-play/tasks.md
// T019, T021). Writes stay in persistence.ts; this file only reads, and sets `matches.node_id`, the
// mirror of the room's lease.
//
// Nothing here reads a seed, a snapshot, a stored step or a result: what comes back is what a lobby
// shows (contracts/realtime-protocol.md, `LobbyState`) or what a route needs to decide.

import type { Database } from '@chosen8/db/client';
import { matchSeats, matches, profiles, session as sessionTable, user as userTable } from '@chosen8/db/schema';
import type { ClockSpec } from '@chosen8/engine';
import type { AnyGameEntry } from '@chosen8/games-registry';
import { ACCOUNT_SESSION_IDLE_MS } from '@chosen8/platform/auth';
import { LOBBY_IDLE_MS, type Lobby, type LobbySeat } from '@chosen8/platform/lobby';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { MatchStatus } from './persistence.ts';

const OPEN_ROOM: MatchStatus[] = ['waiting', 'countdown', 'running'];

/** `GET /api/rooms/:code`: a room that is waiting, counting down or running. */
export interface OpenRoom {
  matchId: string;
  gameId: string;
  status: 'waiting' | 'countdown' | 'running';
  seatsFree: number;
  spectatorsAllowed: boolean;
}

/** What `connect` decides on. */
export interface MatchAccess {
  gameId: string;
  rulesVersion: number;
  status: MatchStatus;
  spectatorsAllowed: boolean;
  /** Whether the identity asking holds a seat of the match. */
  seated: boolean;
}

export interface RoomQueries {
  findOpenByCode(code: string): Promise<OpenRoom | null>;
  access(matchId: string, userId: string): Promise<MatchAccess | null>;
  /** The handle of an identity's profile, or null when it has none yet. */
  handleOf(userId: string): Promise<string | null>;
  /** The game, rules version and status of a match, or null for an unknown one. */
  basics(matchId: string): Promise<{ gameId: string; rulesVersion: number; status: MatchStatus } | null>;
  /**
   * A room's lobby as stored, for a room rebuilt from storage: from `matches`, `match_seats` and the
   * players' profiles. `entry` is the registry entry of the match's game, for the bots' labels. A
   * started match gives the lobby as it started (status `started`); an ended one gives null.
   */
  loadLobby(matchId: string, entry: AnyGameEntry): Promise<Lobby | null>;
  /** Every match that is waiting, counting down or running, oldest first: what boot recovery looks at (T047). */
  openMatchIds(): Promise<string[]>;
  /** Mirrors the lease in `matches.node_id`, for inspection (data-model.md). */
  setNode(matchId: string, nodeId: string | null): Promise<void>;
  /**
   * When a session stops signing anyone in, in epoch milliseconds: its expiry, or for an account's
   * session 30 days after its last refresh if that is sooner (003 research D6). Null when the
   * session no longer exists (signed out, revoked, its account gone).
   */
  sessionEndsAt(sessionId: string): Promise<number | null>;
  /**
   * `sessionEndsAt` for several sessions in one query: the sessions that still exist, by id. One
   * that is not in the map no longer exists (review of PR #48, round 2, finding 2).
   */
  sessionsEndAt(sessionIds: readonly string[]): Promise<Map<string, number>>;
}

/** When a session row stops signing anyone in: its expiry, and for an account 30 days after its last use. */
function endOf(row: { expiresAt: Date; updatedAt: Date; isAnonymous: boolean | null }): number {
  const expires = row.expiresAt.getTime();
  return row.isAnonymous === true ? expires : Math.min(expires, row.updatedAt.getTime() + ACCOUNT_SESSION_IDLE_MS);
}

export function createRoomQueries(db: Database): RoomQueries {
  return {
    async findOpenByCode(code) {
      const [row] = await db
        .select({ id: matches.id, gameId: matches.gameId, status: matches.status, spectatorsAllowed: matches.spectatorsAllowed })
        .from(matches)
        .where(and(eq(matches.roomCode, code), inArray(matches.status, OPEN_ROOM)));
      if (row === undefined) return null;
      let seatsFree = 0;
      if (row.status === 'waiting') {
        const seats = await db.select({ userId: matchSeats.userId, botId: matchSeats.botId }).from(matchSeats).where(eq(matchSeats.matchId, row.id));
        seatsFree = seats.filter((seat) => seat.userId === null && seat.botId === null).length;
      }
      return {
        matchId: row.id,
        gameId: row.gameId,
        status: row.status as OpenRoom['status'],
        seatsFree,
        spectatorsAllowed: row.spectatorsAllowed,
      };
    },

    async access(matchId, userId) {
      const [row] = await db
        .select({ gameId: matches.gameId, rulesVersion: matches.rulesVersion, status: matches.status, spectatorsAllowed: matches.spectatorsAllowed })
        .from(matches)
        .where(eq(matches.id, matchId));
      if (row === undefined) return null;
      const seats = await db
        .select({ seat: matchSeats.seat })
        .from(matchSeats)
        .where(and(eq(matchSeats.matchId, matchId), eq(matchSeats.userId, userId)));
      return { gameId: row.gameId, rulesVersion: row.rulesVersion, status: row.status as MatchStatus, spectatorsAllowed: row.spectatorsAllowed, seated: seats.length > 0 };
    },

    async handleOf(userId) {
      const [row] = await db.select({ handle: profiles.handle }).from(profiles).where(eq(profiles.userId, userId));
      return row?.handle ?? null;
    },

    async basics(matchId) {
      const [row] = await db
        .select({ gameId: matches.gameId, rulesVersion: matches.rulesVersion, status: matches.status })
        .from(matches)
        .where(eq(matches.id, matchId));
      return row === undefined ? null : { gameId: row.gameId, rulesVersion: row.rulesVersion, status: row.status as MatchStatus };
    },

    async loadLobby(matchId, entry) {
      const [row] = await db
        .select({
          id: matches.id,
          code: matches.roomCode,
          gameId: matches.gameId,
          rulesVersion: matches.rulesVersion,
          status: matches.status,
          hostUserId: matches.hostUserId,
          seatCount: matches.seatCount,
          options: matches.options,
          clock: matches.clock,
          clockPreset: matches.clockPreset,
          spectatorsAllowed: matches.spectatorsAllowed,
          spectatorDelaySteps: matches.spectatorDelaySteps,
          removedUserIds: matches.removedUserIds,
          createdAt: matches.createdAt,
          lobbyChangedAt: matches.lobbyChangedAt,
          startedAt: matches.startedAt,
        })
        .from(matches)
        .where(eq(matches.id, matchId));
      if (row === undefined || row.code === null || !OPEN_ROOM.includes(row.status as MatchStatus)) return null;
      const rows = await db
        .select({
          seat: matchSeats.seat,
          userId: matchSeats.userId,
          botId: matchSeats.botId,
          team: matchSeats.team,
          joinedAt: matchSeats.joinedAt,
          handle: profiles.handle,
        })
        .from(matchSeats)
        .leftJoin(profiles, eq(profiles.userId, matchSeats.userId))
        .where(eq(matchSeats.matchId, matchId))
        .orderBy(asc(matchSeats.seat));
      const seats: LobbySeat[] = [];
      for (let seat = 0; seat < row.seatCount; seat += 1) {
        const stored = rows.find((entry) => entry.seat === seat);
        const joinedAt = stored?.joinedAt?.getTime() ?? null;
        if (stored?.userId != null) {
          // A seated identity always has a profile (research R20); its id stands in for a handle that went missing.
          seats.push({ seat, occupant: { kind: 'human', userId: stored.userId, handle: stored.handle ?? stored.userId }, team: stored.team, joinedAt });
        } else if (stored?.botId != null) {
          const label = Object.hasOwn(entry.bots, stored.botId) ? entry.bots[stored.botId]!.label : stored.botId;
          seats.push({ seat, occupant: { kind: 'bot', botId: stored.botId, label }, team: stored.team, joinedAt });
        } else {
          seats.push({ seat, occupant: null, team: stored?.team ?? null, joinedAt: null });
        }
      }
      const changedAt = row.lobbyChangedAt.getTime();
      return {
        matchId: row.id,
        code: row.code,
        gameId: row.gameId,
        rulesVersion: row.rulesVersion,
        rated: false,
        status: row.status === 'waiting' ? 'waiting' : 'started',
        closed: null,
        hostUserId: row.hostUserId,
        seatCount: row.seatCount,
        seats,
        options: row.options,
        // A room made before migration 0003 has no preset name; the first preset of the game stands in.
        clockPreset: row.clockPreset ?? Object.keys(entry.definition.clockPresets)[0] ?? 'standard',
        clock: row.clock as ClockSpec,
        spectatorsAllowed: row.spectatorsAllowed,
        spectatorDelaySteps: row.spectatorDelaySteps,
        removedUserIds: [...row.removedUserIds],
        createdAt: row.createdAt.getTime(),
        changedAt,
        closesAt: changedAt + LOBBY_IDLE_MS,
        startedAt: row.startedAt?.getTime() ?? null,
      };
    },

    async openMatchIds() {
      const rows = await db.select({ id: matches.id }).from(matches).where(inArray(matches.status, OPEN_ROOM)).orderBy(asc(matches.createdAt));
      return rows.map((row) => row.id);
    },

    async setNode(matchId, nodeId) {
      await db.update(matches).set({ nodeId }).where(eq(matches.id, matchId));
    },

    async sessionEndsAt(sessionId) {
      const [row] = await db
        .select({ expiresAt: sessionTable.expiresAt, updatedAt: sessionTable.updatedAt, isAnonymous: userTable.isAnonymous })
        .from(sessionTable)
        .innerJoin(userTable, eq(userTable.id, sessionTable.userId))
        .where(eq(sessionTable.id, sessionId));
      return row === undefined ? null : endOf(row);
    },

    async sessionsEndAt(sessionIds) {
      const ends = new Map<string, number>();
      if (sessionIds.length === 0) return ends;
      const rows = await db
        .select({ id: sessionTable.id, expiresAt: sessionTable.expiresAt, updatedAt: sessionTable.updatedAt, isAnonymous: userTable.isAnonymous })
        .from(sessionTable)
        .innerJoin(userTable, eq(userTable.id, sessionTable.userId))
        .where(inArray(sessionTable.id, [...sessionIds]));
      for (const row of rows) ends.set(row.id, endOf(row));
      return ends;
    },
  };
}
