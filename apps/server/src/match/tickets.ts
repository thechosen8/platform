// Connect tickets (specs/004-live-play/tasks.md T020; research R14; contracts/realtime-protocol.md,
// section 2; data-model.md, Redis keys).
//
// `POST /api/matches/:id/connect` takes the session (cookie or bearer token) and issues a ticket; the
// socket's upgrade takes the ticket and nothing else. A ticket is 32 random bytes in base64url,
// bound to one identity and one match, valid for 30 seconds and for one upgrade.
//
// - The ticket itself is never stored: Redis holds `ticket:{SHA-256 of the ticket}`, so whoever reads
//   Redis cannot connect as anyone.
// - Redeeming is one atomic get-and-delete (`GETDEL`): of two upgrades with the same ticket, one at
//   most gets the identity, and a ticket offered for another match is spent all the same.
// - The 30 seconds are held twice: by the key's expiry and by the time stored with it, so a key whose
//   expiry was lost (a restored Redis) still expires.

import { createHash, randomBytes as cryptoRandomBytes } from 'node:crypto';

/** A ticket is valid this long after it was issued (section 2). */
export const TICKET_TTL_MS = 30_000;

/** 32 bytes in base64url without padding: 43 characters (the protocol's `Ticket`). */
const TICKET_FORMAT = /^[A-Za-z0-9_-]{43}$/;

/**
 * Who a ticket lets in, and where. The handle is the profile's when the ticket was issued. The
 * socket is bound to the session the ticket was issued to: it is closed when that session ends
 * (signed out, revoked) and when `sessionEndsAt` has passed (review of PR #48, finding 2).
 */
export interface TicketHolder {
  readonly userId: string;
  readonly handle: string;
  readonly matchId: string;
  readonly sessionId: string;
  /** When the session stops signing anyone in, in epoch milliseconds, as it stood at `connect`. */
  readonly sessionEndsAt: number;
}

export interface IssuedTicket {
  readonly ticket: string;
  /** Epoch milliseconds on the server's clock. */
  readonly expiresAt: number;
}

/** The two Redis commands the store needs; an `ioredis` client has them. */
export interface TicketRedis {
  set(key: string, value: string, mode: 'PX', ms: number): Promise<unknown>;
  getdel(key: string): Promise<string | null>;
}

export interface TicketStore {
  issue(holder: TicketHolder): Promise<IssuedTicket>;
  /**
   * The holder of `ticket` if it is known, unused, not expired and issued for `matchId`; else null.
   * The ticket is spent either way: a second redeem of the same ticket gives null.
   */
  redeem(ticket: string, matchId: string): Promise<TicketHolder | null>;
}

export interface TicketStoreOptions {
  readonly redis: TicketRedis;
  /** The server's time in epoch milliseconds. */
  readonly now?: () => number;
  /** A cryptographic source of bytes. */
  readonly randomBytes?: (count: number) => Uint8Array;
}

/** The Redis key of a ticket: its SHA-256, never the ticket. */
export function ticketKey(ticket: string): string {
  return `ticket:${createHash('sha256').update(ticket, 'utf8').digest('hex')}`;
}

interface Stored {
  userId: string;
  handle: string;
  matchId: string;
  sessionId: string;
  sessionEndsAt: number;
  expiresAt: number;
}

function readStored(text: string): Stored | null {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) return null;
    const { userId, handle, matchId, sessionId, sessionEndsAt, expiresAt } = value as Record<string, unknown>;
    if (typeof userId !== 'string' || typeof handle !== 'string' || typeof matchId !== 'string' || typeof sessionId !== 'string') return null;
    if (typeof sessionEndsAt !== 'number' || typeof expiresAt !== 'number') return null;
    return { userId, handle, matchId, sessionId, sessionEndsAt, expiresAt };
  } catch {
    return null;
  }
}

export function createTicketStore(options: TicketStoreOptions): TicketStore {
  const now = options.now ?? Date.now;
  const randomBytes = options.randomBytes ?? ((count: number) => new Uint8Array(cryptoRandomBytes(count)));

  return {
    async issue(holder) {
      const ticket = Buffer.from(randomBytes(32)).toString('base64url');
      if (!TICKET_FORMAT.test(ticket)) throw new Error('A ticket is made of 32 random bytes.');
      const expiresAt = now() + TICKET_TTL_MS;
      const stored: Stored = { ...holder, expiresAt };
      await options.redis.set(ticketKey(ticket), JSON.stringify(stored), 'PX', TICKET_TTL_MS);
      return { ticket, expiresAt };
    },

    async redeem(ticket, matchId) {
      // Anything that is not a ticket's form is no ticket, and costs Redis nothing.
      if (typeof ticket !== 'string' || !TICKET_FORMAT.test(ticket)) return null;
      const text = await options.redis.getdel(ticketKey(ticket));
      if (text === null) return null;
      const stored = readStored(text);
      if (stored === null || stored.matchId !== matchId || now() >= stored.expiresAt) return null;
      return { userId: stored.userId, handle: stored.handle, matchId: stored.matchId, sessionId: stored.sessionId, sessionEndsAt: stored.sessionEndsAt };
    },
  };
}
