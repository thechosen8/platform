// Pending submissions (specs/004-live-play/tasks.md T038; data-model.md, Redis keys; research R4;
// FR-022): what seats have submitted to the open decision and the host has accepted, kept outside
// the process so that a restart does not lose them.
//
// - One Redis hash per match, `m:{matchId}:pending`, seat → JSON `{ action, cmdId, step, at }`.
// - Written when the host accepts a `submit` (room.ts, before the `ack` goes out); a revision of a
//   revisable decision replaces the seat's entry. Cleared when the step resolves: entries of earlier
//   decisions are removed, a later decision's entries stay. Dropped when the match ends.
// - The key lives until the open decision's deadline plus 10 minutes, set again by each write.
// - After a restart the room feeds the entries again as `submit` inputs (room.ts, `#refeed`), so the
//   host remembers their command ids and a client that resends one gets its first answer.
//
// The entries are hidden information: a seat's unresolved action. Only the room reads them, through
// `list`, which wraps them in `ServerOnly` (persistence.ts); no route imports this file (a test holds
// that, test/live/pending.int.test.ts).

import type { Seat } from '@chosen8/engine';
import { ServerOnly } from './persistence.ts';

/** How long after the open decision's deadline the entries of a match are kept. */
export const PENDING_GRACE_MS = 10 * 60_000;

/** One accepted, unresolved submission. */
export interface PendingSubmission {
  readonly seat: Seat;
  /** The decision it answers (the host's `step`: steps resolved when it opened). */
  readonly step: number;
  readonly cmdId: string;
  readonly action: unknown;
  /** When the host accepted it, in epoch milliseconds. */
  readonly at: number;
}

/** The Redis commands the store needs; an `ioredis` client has them. */
export interface PendingRedis {
  eval(script: string, numberOfKeys: number, ...args: Array<string | number>): Promise<unknown>;
  hgetall(key: string): Promise<Record<string, string>>;
  del(key: string): Promise<number>;
}

export interface PendingStore {
  /** Keeps a seat's submission, replacing the seat's earlier one; the key lives until `expiresAt`. */
  put(matchId: string, submission: PendingSubmission, expiresAt: number): Promise<void>;
  /** Step `resolved` has been stored: the entries of decisions before it are removed. */
  resolved(matchId: string, resolved: number): Promise<void>;
  /** Every entry of a match, in the order they were accepted. Entries that cannot be read are left out. */
  list(matchId: string): Promise<ServerOnly<PendingSubmission[]>>;
  /** The match has ended: its entries go. */
  drop(matchId: string): Promise<void>;
}

export function pendingKey(matchId: string): string {
  return `m:${matchId}:pending`;
}

// KEYS[1]: the hash. ARGV[1]: the seat. ARGV[2]: the entry. ARGV[3]: when the key expires (epoch ms).
const PUT = `
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
redis.call('PEXPIREAT', KEYS[1], ARGV[3])
return 1
`;

// KEYS[1]: the hash. ARGV[1]: steps resolved. Removes every entry whose decision is before it, and an
// entry that cannot be read.
const RESOLVED = `
local entries = redis.call('HGETALL', KEYS[1])
local removed = 0
for i = 1, #entries, 2 do
  local ok, entry = pcall(cjson.decode, entries[i + 1])
  if not ok or type(entry) ~= 'table' or type(entry.step) ~= 'number' or entry.step < tonumber(ARGV[1]) then
    redis.call('HDEL', KEYS[1], entries[i])
    removed = removed + 1
  end
end
return removed
`;

const isWhole = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;

/** An entry as stored, or null when it is not one. */
export function readPending(field: string, text: string): PendingSubmission | null {
  const seat = Number(field);
  if (!/^[0-7]$/.test(field) || !isWhole(seat, 0, 7)) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const entry = value as Record<string, unknown>;
  if (!isWhole(entry['step'], 0, Number.MAX_SAFE_INTEGER) || !isWhole(entry['at'], 0, Number.MAX_SAFE_INTEGER)) return null;
  const cmdId = entry['cmdId'];
  if (typeof cmdId !== 'string' || cmdId.length < 1 || cmdId.length > 64) return null;
  if (!Object.hasOwn(entry, 'action')) return null;
  return { seat, step: entry['step'], cmdId, action: entry['action'], at: entry['at'] };
}

export function createPendingStore(options: { readonly redis: PendingRedis }): PendingStore {
  const { redis } = options;
  return {
    async put(matchId, submission, expiresAt) {
      const entry = JSON.stringify({ action: submission.action, cmdId: submission.cmdId, step: submission.step, at: submission.at });
      await redis.eval(PUT, 1, pendingKey(matchId), String(submission.seat), entry, Math.ceil(expiresAt));
    },

    async resolved(matchId, resolved) {
      await redis.eval(RESOLVED, 1, pendingKey(matchId), resolved);
    },

    async list(matchId) {
      const stored = await redis.hgetall(pendingKey(matchId));
      const entries: PendingSubmission[] = [];
      for (const [field, text] of Object.entries(stored)) {
        const entry = readPending(field, text);
        if (entry !== null) entries.push(entry);
      }
      entries.sort((a, b) => a.at - b.at || a.seat - b.seat);
      return new ServerOnly(entries);
    },

    async drop(matchId) {
      await redis.del(pendingKey(matchId));
    },
  };
}
