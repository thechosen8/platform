// `POST /api/matches/:id/connect` (specs/004-live-play/tasks.md T021; contracts/realtime-protocol.md
// sections 1 and 2; research R14). The replay (T054) and the schema documents (T065) are added here
// by later waves.
//
// `connect` is where the session is taken, as the cookie or as a bearer token (FR-014a): it answers
// with the socket address of the match, from the room directory, and a single-use ticket bound to
// the caller's identity and this match. The socket itself reads no session.
//
// - A match that has ended (or a room that closed without one) has nothing to connect to:
//   `409 MATCH_OVER`, and the page reads the replay.
// - Once a match has started, a caller without a seat is a spectator; with spectators off it gets
//   `403 SPECTATORS_OFF` and no ticket (FR-024, scenario 4 of story 6). In a waiting room anyone may
//   come in as a visitor.
// - When no process holds the room (it failed and was dropped), this process takes it up from
//   storage here, so the socket finds it (T019).
// - Every call counts, before the match is even looked up, towards 30 a minute per identity and per
//   client address (`matchConnect`): `429 RATE_LIMITED` with `Retry-After` past it, `503
//   UNAVAILABLE` when the limiter cannot count (review of PR #48, finding 3). An identity that
//   already has 5 sockets open to a match this process holds gets `429` too, with `Retry-After: 1`;
//   the upgrade checks the same count again.
// - The ticket carries the session it was issued to and when that session ends, so the socket
//   lives no longer than the session (finding 2).

import { Hono } from 'hono';
import type { ConnectResponse } from '@chosen8/protocol';
import { takeOrRefuse } from './rooms.ts';
import { errorResponse } from '../errors.ts';
import type { LiveOptions } from '../live.ts';
import { MAX_SOCKETS_PER_MATCH, type OpenSockets } from '../ws/match-gateway.ts';
import { requireSession, type AppEnv } from '../middleware/session.ts';

/** A match id is a ULID (26 characters); anything much longer is no match id. */
const MATCH_ID_MAX = 64;

export function matchRoutes(live: LiveOptions | undefined, log: (line: string) => void, open?: OpenSockets | undefined) {
  return new Hono<AppEnv>()
    .use('*', async (c, next) => {
      await next();
      c.res.headers.set('Cache-Control', 'no-store');
    })
    .post('/:id/connect', requireSession, async (c) => {
      if (live === undefined) return errorResponse(c, 'UNAVAILABLE');
      const session = c.get('session')!;
      const address = c.get('clientAddress');
      if (address === null) return errorResponse(c, 'CLIENT_ADDRESS_MISSING');
      // Counted before the id is read, as a code lookup is: every call issues a ticket.
      const limit = await takeOrRefuse(c, log, 'matchConnect', () =>
        live.rateLimiter.takeAll([
          ['matchConnect', `user:${session.userId}`],
          ['matchConnect', `ip:${address}`],
        ]),
      );
      if (limit.refused !== null) return limit.refused;
      const matchId = c.req.param('id');
      if (matchId.length === 0 || matchId.length > MATCH_ID_MAX) return errorResponse(c, 'MATCH_NOT_FOUND');

      const access = await live.queries.access(matchId, session.userId);
      if (access === null) return errorResponse(c, 'MATCH_NOT_FOUND');
      if (access.status === 'finished' || access.status === 'aborted') return errorResponse(c, 'MATCH_OVER');
      if (access.status !== 'waiting' && !access.seated && !access.spectatorsAllowed) return errorResponse(c, 'SPECTATORS_OFF');
      const handle = await live.queries.handleOf(session.userId);
      if (handle === null) return errorResponse(c, 'FORBIDDEN', 'Choose a handle before you join a match.');

      const obtained = await live.manager.obtain(matchId);
      let node: string;
      if (obtained.ok) {
        node = live.manager.nodeId;
      } else if (obtained.reason === 'elsewhere') {
        node = obtained.node;
      } else if (obtained.reason === 'not-found') {
        return errorResponse(c, 'MATCH_NOT_FOUND');
      } else if (obtained.reason === 'over') {
        return errorResponse(c, 'MATCH_OVER');
      } else {
        return errorResponse(c, 'UNAVAILABLE');
      }
      if (open !== undefined && node === live.manager.nodeId && open.count(session.userId, matchId) >= MAX_SOCKETS_PER_MATCH) {
        c.header('Retry-After', '1');
        return errorResponse(c, 'RATE_LIMITED', 'Too many connections to this match. Close one first.');
      }

      // When the session stops signing anyone in, as storage has it now; the socket closes then.
      const sessionEndsAt = await live.queries.sessionEndsAt(session.sessionId);
      if (sessionEndsAt === null) return errorResponse(c, 'UNAUTHENTICATED');

      let issued: { ticket: string; expiresAt: number };
      try {
        issued = await live.tickets.issue({ userId: session.userId, handle, matchId, sessionId: session.sessionId, sessionEndsAt });
      } catch (error) {
        log(JSON.stringify({ level: 'warn', msg: 'ticket_issue_failed', matchId, error: error instanceof Error ? error.name : 'unknown' }));
        return errorResponse(c, 'UNAVAILABLE');
      }
      const answer: ConnectResponse = { url: live.directory.socketUrl(matchId, node), ticket: issued.ticket, expiresAt: issued.expiresAt };
      return c.json(answer, 200);
    });
}
