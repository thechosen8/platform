// The room directory (specs/004-live-play/tasks.md T019; FR-023; data-model.md, Redis keys): which
// server process runs a room, and the socket address of a match.
//
// A room is run by exactly one process at a time. That process holds the lease `room:{matchId}`, a
// Redis key whose value is its `NODE_ID`, which lives 15 seconds and is renewed every 5 while the
// room is held. Taking, renewing and releasing are each one script, so a process never renews or
// releases a lease another process holds now. The socket address names the node in its path
// (`/ws/m/{node}/{matchId}`), which is how the proxy in front of the servers routes a match's socket
// to its process (research R1).

/** A lease lives this long without renewal. */
export const LEASE_TTL_MS = 15_000;
/** A held lease is renewed this often. */
export const LEASE_RENEW_MS = 5_000;

/** The Redis commands the directory needs; an `ioredis` client has them. */
export interface DirectoryRedis {
  eval(script: string, numberOfKeys: number, ...args: Array<string | number>): Promise<unknown>;
  get(key: string): Promise<string | null>;
}

export type AcquireResult = { ok: true } | { ok: false; holder: string };

export interface RoomDirectory {
  readonly nodeId: string;
  /** How long a lease lives without renewal. */
  readonly leaseTtlMs: number;
  /** Takes the lease of a match for this node, or renews it when this node holds it already. */
  acquire(matchId: string): Promise<AcquireResult>;
  /** Renews a lease this node holds: false when the lease is gone or another node holds it. */
  renew(matchId: string): Promise<boolean>;
  /** Gives up a lease this node holds; one another node holds now is left alone. */
  release(matchId: string): Promise<void>;
  /** The node holding a match's lease, or null when nobody does. */
  holder(matchId: string): Promise<string | null>;
  /** The socket address of a match on `node`, exactly as `connect` gives it (section 2). */
  socketUrl(matchId: string, node: string): string;
}

export interface RoomDirectoryOptions {
  readonly redis: DirectoryRedis;
  /** `NODE_ID`. */
  readonly nodeId: string;
  /** The site's public origin (the first of `ALLOWED_ORIGINS`), from which the socket address is made. */
  readonly webOrigin: string;
  /** How long a lease lives without renewal; `LEASE_TTL_MS` unless a test server gives a shorter one. */
  readonly leaseTtlMs?: number | undefined;
}

export function leaseKey(matchId: string): string {
  return `room:${matchId}`;
}

// KEYS[1]: the lease. ARGV[1]: this node. ARGV[2]: the lease's life in ms. 1 when this node holds it
// now, else the holder's node.
const ACQUIRE = `
local holder = redis.call('GET', KEYS[1])
if holder == false then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
  return 1
end
if holder == ARGV[1] then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  return 1
end
return holder
`;

// KEYS[1]: the lease. ARGV[1]: this node. ARGV[2]: the lease's life in ms. 1 when renewed, else 0.
const RENEW = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  return 1
end
return 0
`;

// KEYS[1]: the lease. ARGV[1]: this node.
const RELEASE = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('DEL', KEYS[1])
  return 1
end
return 0
`;

/** `ws:` for `http:` and `wss:` for `https:`, the rest of the origin unchanged. */
export function socketOrigin(webOrigin: string): string {
  const url = new URL(webOrigin);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new RangeError('The web origin is http or https.');
  return `${url.protocol === 'https:' ? 'wss:' : 'ws:'}//${url.host}`;
}

export function createRoomDirectory(options: RoomDirectoryOptions): RoomDirectory {
  const { redis, nodeId } = options;
  const origin = socketOrigin(options.webOrigin);
  const ttl = options.leaseTtlMs ?? LEASE_TTL_MS;

  return {
    nodeId,
    leaseTtlMs: ttl,

    async acquire(matchId) {
      const answer = await redis.eval(ACQUIRE, 1, leaseKey(matchId), nodeId, ttl);
      if (answer === 1) return { ok: true };
      return { ok: false, holder: typeof answer === 'string' ? answer : String(answer) };
    },

    async renew(matchId) {
      return (await redis.eval(RENEW, 1, leaseKey(matchId), nodeId, ttl)) === 1;
    },

    async release(matchId) {
      await redis.eval(RELEASE, 1, leaseKey(matchId), nodeId);
    },

    holder(matchId) {
      return redis.get(leaseKey(matchId));
    },

    socketUrl(matchId, node) {
      return `${origin}/ws/m/${encodeURIComponent(node)}/${encodeURIComponent(matchId)}`;
    },
  };
}
