// `POST /api/rooms` and `GET /api/rooms/:code` (specs/004-live-play/tasks.md T021;
// contracts/realtime-protocol.md section 1; FR-001 to FR-003, FR-007).
//
// Both take the session as the cookie or as a bearer token (the session middleware) and refuse a
// caller without one with 003's `401 UNAUTHENTICATED`. Every answer carries `Cache-Control: no-store`.
//
// - Making a room: the request is read with the protocol's schema, the game is one a room may be
//   made for (`offeredGames()`, and tool entries with `ROOM_TOOL_GAMES`; section 9), and the lobby
//   checks the options, the seat count and the pace against the game (`createLobby`). A refusal
//   names the failing field. Only a request that would make a room counts towards the limit of 10
//   rooms an hour per identity, and a room that could not be made (Redis or storage down: `503
//   UNAVAILABLE`, no row left) gives its token back (review of PR #48, finding 4). The caller sits in
//   seat 0 as host; the match is unrated and has no spectator delay (FR-007, FR-025).
// - Looking a code up: every lookup counts, per identity and per client address, before the code is
//   even read, so that guessing costs the same whatever the guess. A code that is malformed,
//   unknown or of a room that has closed gets the same `404 ROOM_NOT_FOUND`.

import { randomBytes } from 'node:crypto';
import { newMatchId } from '@chosen8/platform/ids';
import { createLobby, roomEntryOf } from '@chosen8/platform/lobby';
import { RateLimitUnavailableError, type LimitName, type TakeResult } from '@chosen8/platform/ratelimit';
import { makeRoomCode, normaliseRoomCode } from '@chosen8/platform/room-codes';
import { CreateRoomRequest, ROOM_INVALID_FIELDS, type CreateRoomResponse, type RoomInvalidDetail, type RoomLookupResponse } from '@chosen8/protocol';
import { Hono, type Context } from 'hono';
import { errorResponse, errorResponseWithDetail } from '../errors.ts';
import type { LiveOptions } from '../live.ts';
import { requireSession, type AppEnv } from '../middleware/session.ts';

/** A new code is drawn this often when another open room holds the one drawn (research R12). */
const CODE_ATTEMPTS = 8;

type InvalidField = RoomInvalidDetail['field'];

function isInvalidField(value: unknown): value is InvalidField {
  return typeof value === 'string' && (ROOM_INVALID_FIELDS as readonly string[]).includes(value);
}

/**
 * Takes from the limiter, or answers for it: `UNAVAILABLE` when it cannot count, `RATE_LIMITED` with
 * `Retry-After` when a bucket is empty. The log line names the limit and nothing else. What was
 * taken is given back to the caller, which can return a refundable take's tokens.
 */
export async function takeOrRefuse<Take extends TakeResult>(
  c: Context<AppEnv>,
  log: (line: string) => void,
  limit: LimitName,
  take: () => Promise<Take>,
): Promise<{ refused: Response } | { refused: null; taken: Take }> {
  let taken: Take;
  try {
    taken = await take();
  } catch (error) {
    if (!(error instanceof RateLimitUnavailableError)) throw error;
    log(JSON.stringify({ level: 'warn', msg: 'rate_limit_unavailable', limit }));
    return { refused: errorResponse(c, 'UNAVAILABLE') };
  }
  if (taken.allowed) return { refused: null, taken };
  c.header('Retry-After', String(Math.max(1, Math.ceil(taken.retryAfterMs / 1000))));
  return { refused: errorResponse(c, 'RATE_LIMITED') };
}

export function roomRoutes(live: LiveOptions | undefined, log: (line: string) => void) {
  const now = (): number => (live?.now ?? Date.now)();

  return new Hono<AppEnv>()
    .use('*', async (c, next) => {
      await next();
      c.res.headers.set('Cache-Control', 'no-store');
    })
    .post('/', requireSession, async (c) => {
      if (live === undefined) return errorResponse(c, 'UNAVAILABLE');
      const session = c.get('session')!;
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return errorResponse(c, 'BAD_REQUEST');
      }
      const parsed = CreateRoomRequest.safeParse(body);
      if (!parsed.success) {
        const field = parsed.error.issues[0]?.path[0];
        return isInvalidField(field) ? errorResponseWithDetail(c, 'ROOM_INVALID', { field }) : errorResponse(c, 'BAD_REQUEST');
      }
      const request = parsed.data;
      const entry = roomEntryOf(live.entries, request.gameId, live.toolGames);
      if (entry === undefined) return errorResponseWithDetail(c, 'ROOM_INVALID', { field: 'gameId' as const }, 'This game cannot be played in a room here.');
      const handle = await live.queries.handleOf(session.userId);
      if (handle === null) return errorResponse(c, 'FORBIDDEN', 'Choose a handle before you make a room.');

      const at = now();
      const made = createLobby(entry, {
        matchId: newMatchId(at),
        code: makeRoomCode((count) => new Uint8Array(randomBytes(count))),
        host: { userId: session.userId, handle },
        options: request.options,
        seatCount: request.seatCount,
        clockPreset: request.clockPreset,
        ...(request.spectatorsAllowed === undefined ? {} : { spectatorsAllowed: request.spectatorsAllowed }),
        now: at,
      });
      if (!made.ok) {
        const field = made.detail.field;
        return isInvalidField(field) ? errorResponseWithDetail(c, 'ROOM_INVALID', { field }, made.message) : errorResponse(c, 'BAD_REQUEST');
      }

      const limit = await takeOrRefuse(c, log, 'roomCreation', () => live.rateLimiter.takeRefundable([['roomCreation', `user:${session.userId}`]]));
      if (limit.refused !== null) return limit.refused;

      let lobby = made.lobby;
      try {
        for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt += 1) {
          if (attempt > 0) lobby = { ...lobby, code: makeRoomCode((count) => new Uint8Array(randomBytes(count))) };
          const created = await live.manager.create(lobby);
          if (created.ok) {
            log(JSON.stringify({ level: 'info', msg: 'room_created', matchId: lobby.matchId, gameId: lobby.gameId }));
            const answer: CreateRoomResponse = { matchId: lobby.matchId, code: lobby.code, url: `${live.webOrigin}/r/${lobby.code}` };
            return c.json(answer, 201);
          }
        }
        log(JSON.stringify({ level: 'error', msg: 'room_code_exhausted', attempts: CODE_ATTEMPTS }));
      } catch (error) {
        // The lease could not be taken or the room not stored: nothing was made.
        log(JSON.stringify({ level: 'error', msg: 'room_create_failed', error: error instanceof Error ? error.name : 'unknown' }));
      }
      // It never rejects: tokens it cannot give back stay spent until their window has passed.
      await limit.taken.giveBack();
      return errorResponse(c, 'UNAVAILABLE');
    })
    .get('/:code', requireSession, async (c) => {
      if (live === undefined) return errorResponse(c, 'UNAVAILABLE');
      const session = c.get('session')!;
      const address = c.get('clientAddress');
      if (address === null) return errorResponse(c, 'CLIENT_ADDRESS_MISSING');
      // Counted before the code is read: a malformed guess costs as much as any other.
      const limit = await takeOrRefuse(c, log, 'codeLookup', () =>
        live.rateLimiter.takeAll([
          ['codeLookup', `user:${session.userId}`],
          ['codeLookup', `ip:${address}`],
        ]),
      );
      if (limit.refused !== null) return limit.refused;
      const code = normaliseRoomCode(c.req.param('code'));
      const room = code === null ? null : await live.queries.findOpenByCode(code);
      if (room === null) return errorResponse(c, 'ROOM_NOT_FOUND');
      const answer: RoomLookupResponse = room;
      return c.json(answer, 200);
    });
}
