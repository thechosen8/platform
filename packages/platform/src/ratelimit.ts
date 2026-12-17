// Rate limits of the accounts feature (spec FR-003, FR-008, FR-011; research.md R8, D4, D8).
//
// Each limit is a bucket of `limit` tokens per subject (an address, an account). A take spends one
// token, and a spent token comes back `windowMs` after it was taken. So no subject ever gets more
// than `limit` takes inside any window of that length, which is what the spec's "3 per hour" and
// "5 per minute" say. The buckets live in Redis, so every server process shares them and a
// restart does not reset a count; the authentication library's own limiter is off.
//
// This file imports nothing: the Redis client and the key for the subject hashes are handed in by
// the server.

/** One limit: at most `limit` takes per subject inside any `windowMs`. */
export interface RateLimit {
  readonly name: string;
  readonly limit: number;
  readonly windowMs: number;
}

export type LimitName =
  | 'guestCreation'
  | 'signUp'
  | 'signUpNotice'
  | 'signIn'
  | 'signInAccount'
  | 'signInAccountFromAddress'
  | 'resetRequest'
  | 'resetRequestAccount'
  | 'verificationResend'
  | 'upgrade'
  | 'upgradeRefusedHourly'
  | 'handleAvailability'
  | 'profileChange'
  | 'dataExport'
  | 'roomCreation'
  | 'codeLookup'
  | 'matchConnect';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** The spec's numbers. A deployment may change a number, never switch a limit off. */
export const DEFAULT_LIMITS: Readonly<Record<LimitName, RateLimit>> = {
  /** Guests per network address (FR-003). */
  guestCreation: { name: 'guest-creation', limit: 3, windowMs: HOUR_MS },
  /** Accounts asked for with email and password, per client address (review of PR #38, finding 4). */
  signUp: { name: 'sign-up', limit: 5, windowMs: HOUR_MS },
  /** Notices to the owner of an address someone tried to sign up with again, per address (finding 7). */
  signUpNotice: { name: 'sign-up-notice', limit: 1, windowMs: HOUR_MS },
  // Failed sign-in attempts (FR-011) are counted in three buckets, and an attempt is refused when
  // one of them is full. These three lines are the only place the numbers stand, so the owner's
  // answer on locking an account for everyone (research.md D8) changes values here and no code:
  // today the account's bucket is as small as the other two, so five wrong passwords a minute
  // close the account to every address, as the spec says; with `signInAccount` at 20 the bucket
  // per account and address is the one that binds.
  /** Failed sign-in attempts from one client address, whatever the account. */
  signIn: { name: 'sign-in', limit: 5, windowMs: MINUTE_MS },
  /** Failed attempts on one account from all addresses; wrong current passwords on a password change count here too. */
  signInAccount: { name: 'sign-in-account', limit: 5, windowMs: MINUTE_MS },
  /** Failed attempts on one account from one client address. */
  signInAccountFromAddress: { name: 'sign-in-account-address', limit: 5, windowMs: MINUTE_MS },
  /** Password reset requests from one client address, whatever the account (finding 4). */
  resetRequest: { name: 'reset-request', limit: 5, windowMs: HOUR_MS },
  /** Reset mails per account asked for; past it the answer stays the same and nothing is mailed (finding 4). */
  resetRequestAccount: { name: 'reset-request-account', limit: 3, windowMs: HOUR_MS },
  /** Verification mails per account (FR-008). */
  verificationResend: { name: 'verification-resend', limit: 1, windowMs: MINUTE_MS },
  /**
   * Upgrade attempts, per guest and per client address, like sign-in (research.md D8). Every
   * attempt that reaches the address counts and only one that succeeds is given back, because a
   * refused upgrade says that the address has an account (FR-019).
   */
  upgrade: { name: 'upgrade', limit: 5, windowMs: MINUTE_MS },
  /**
   * Refused upgrade attempts per client address in an hour (review of PR #47, finding 5): taken
   * with `upgrade` and given back with it on success only, so a refusal is never given back. It
   * keeps a client from asking about more than 20 addresses an hour while D8 is open.
   */
  upgradeRefusedHourly: { name: 'upgrade-refused-hourly', limit: 20, windowMs: HOUR_MS },
  /**
   * Questions to `GET /api/handles/:handle/available`, per client address (T048). Handles are
   * public by design; the limit protects the server's load (review of PR #47, finding 4).
   */
  handleAvailability: { name: 'handle-availability', limit: 30, windowMs: MINUTE_MS },
  /** `PATCH /api/me/profile` per account, whatever its answer (review of PR #47, finding 4). */
  profileChange: { name: 'profile-change', limit: 10, windowMs: MINUTE_MS },
  /**
   * `GET /api/me/export` per account, whatever its answer (tasks T063). An export reads every
   * section of every feature in one transaction; a player needs a few an hour at most.
   */
  dataExport: { name: 'data-export', limit: 10, windowMs: HOUR_MS },
  /** Private rooms made, per identity (004, contracts/realtime-protocol.md section 1). */
  roomCreation: { name: 'room-creation', limit: 10, windowMs: HOUR_MS },
  /**
   * Room code lookups (004 FR-003). One limit counted twice: per identity (subject `user:<id>`) and
   * per client address (subject `ip:<address>`); a lookup takes from both buckets or from neither.
   */
  codeLookup: { name: 'code-lookup', limit: 10, windowMs: MINUTE_MS },
  /**
   * Match `connect` calls, each of which issues a ticket (004, review of PR #48, finding 3). Counted
   * per identity (`user:<id>`) and per client address (`ip:<address>`), as `codeLookup` is.
   */
  matchConnect: { name: 'match-connect', limit: 30, windowMs: MINUTE_MS },
};

export interface TakeResult {
  readonly allowed: boolean;
  /** Tokens left after this take; 0 when refused. */
  readonly remaining: number;
  /** When refused: how long until a token is back. 0 when allowed. */
  readonly retryAfterMs: number;
}

/** One bucket of a take: its key and its limit. */
export interface BucketTake {
  readonly key: string;
  readonly limit: number;
  readonly windowMs: number;
}

/**
 * Where the buckets are kept.
 *
 * `take` spends one token in every bucket it is given, or in none: when one of them has no
 * token the take is refused and nothing is spent anywhere. It is atomic: of many takes at the
 * same moment exactly as many are allowed as there are tokens. `id` tells two takes at the same
 * millisecond apart. `now` is `null` in a running server, and the store then uses its own
 * clock (Redis: the clock of Redis, one for every server process); tests pass a time.
 */
export interface BucketStore {
  take(buckets: readonly BucketTake[], now: number | null, id: string): Promise<TakeResult>;
  /**
   * Puts back what the take with this `id` spent in these buckets, as if it had not been made.
   * A take that is unknown there (refused, already given back, or older than the window) changes
   * nothing.
   */
  giveBack(keys: readonly string[], id: string): Promise<void>;
}

/** A take that can be undone: for limits that count failures only. */
export interface RefundableTake extends TakeResult {
  /**
   * Gives the tokens of this take back. The caller spends first and calls this when the attempt
   * succeeded, so attempts made at the same moment are all counted while they are undecided and
   * only the failed ones stay counted. It never rejects: when the store cannot be reached the
   * tokens simply stay spent until their window has passed.
   */
  giveBack(): Promise<void>;
}

/** The store could not answer, or not in time. The limiter does not guess: the caller refuses the request. */
export class RateLimitUnavailableError extends Error {
  constructor() {
    // No cause and no detail: a Redis error can carry the connection address with its password.
    super('rate limit store unavailable');
    this.name = 'RateLimitUnavailableError';
  }
}

/** How long a take waits for the store before it gives up and refuses. */
export const DEFAULT_STORE_TIMEOUT_MS = 1000;

export interface RateLimiterOptions {
  readonly store: BucketStore;
  /**
   * The key under which subjects are hashed into bucket keys (HMAC-SHA-256), at least 32 bytes.
   * A plain hash of an address or an email can be found again by hashing guesses; with a key
   * only the server can. The server derives it from its secret with a label of its own and never
   * passes the secret itself.
   */
  readonly keySecret: Uint8Array;
  /** Other numbers for some limits. */
  readonly limits?: Partial<Record<LimitName, { readonly limit: number; readonly windowMs: number }>> | undefined;
  /** A clock for tests. Without it the store's own clock counts. */
  readonly now?: (() => number) | undefined;
  /** `DEFAULT_STORE_TIMEOUT_MS` unless given. */
  readonly timeoutMs?: number | undefined;
}

export interface RateLimiter {
  readonly limits: Readonly<Record<LimitName, RateLimit>>;
  /**
   * Spends one token of `subject`'s bucket for this limit. Rejects with
   * `RateLimitUnavailableError` when the store fails or does not answer in time.
   *
   * The subject is used as it is given: the caller writes an address or an account name in one
   * form (an email in lower case) before it gets here.
   */
  take(limit: LimitName, subject: string): Promise<TakeResult>;
  /**
   * Spends one token in each bucket (for example per account and per address), or in none: when
   * one bucket refuses, the others keep their tokens. So a caller refused by address cannot use
   * up an account's tokens.
   */
  takeAll(takes: ReadonlyArray<readonly [limit: LimitName, subject: string]>): Promise<TakeResult>;
  /** `takeAll`, with the means to give the tokens back when the attempt they were spent for succeeds. */
  takeRefundable(takes: ReadonlyArray<readonly [limit: LimitName, subject: string]>): Promise<RefundableTake>;
}

const KEY_PREFIX = 'c8:rl';
const MIN_KEY_BYTES = 32;

function checkedLimit(base: RateLimit, override: { readonly limit: number; readonly windowMs: number } | undefined): RateLimit {
  const merged = { name: base.name, limit: override?.limit ?? base.limit, windowMs: override?.windowMs ?? base.windowMs };
  if (!Number.isSafeInteger(merged.limit) || merged.limit < 1) {
    throw new RangeError(`rate limit ${base.name}: limit must be a whole number of at least 1`);
  }
  if (!Number.isSafeInteger(merged.windowMs) || merged.windowMs < 1) {
    throw new RangeError(`rate limit ${base.name}: windowMs must be a whole number of at least 1`);
  }
  return merged;
}

function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const clock = options.now;
  const timeoutMs = options.timeoutMs ?? DEFAULT_STORE_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new RangeError('rate limit: timeoutMs must be a number above 0');
  }
  if (!(options.keySecret instanceof Uint8Array) || options.keySecret.byteLength < MIN_KEY_BYTES) {
    throw new RangeError(`rate limit: keySecret must be at least ${MIN_KEY_BYTES} bytes`);
  }
  const limits = Object.fromEntries(
    (Object.keys(DEFAULT_LIMITS) as LimitName[]).map((name) => [name, checkedLimit(DEFAULT_LIMITS[name], options.limits?.[name])]),
  ) as Record<LimitName, RateLimit>;

  let hmacKey: Promise<CryptoKey> | undefined;
  const subjectHash = async (subject: string): Promise<string> => {
    hmacKey ??= crypto.subtle.importKey('raw', new Uint8Array(options.keySecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return hex(await crypto.subtle.sign('HMAC', await hmacKey, new TextEncoder().encode(subject)));
  };

  const bucketOf = async (name: LimitName, subject: string): Promise<BucketTake> => {
    if (typeof subject !== 'string' || subject.length === 0) {
      throw new RangeError('rate limit: the subject must not be empty');
    }
    const limit = limits[name];
    return { key: `${KEY_PREFIX}:${limit.name}:${await subjectHash(subject)}`, limit: limit.limit, windowMs: limit.windowMs };
  };

  /** One call to the store, bounded in time. A late answer is ignored; a take it made still counts. */
  const bounded = async <T>(work: () => Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLate = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
    });
    try {
      const answer = work();
      // The slower of the two is left behind; its rejection must not go unhandled.
      answer.catch(() => {});
      return await Promise.race([answer, tooLate]);
    } catch {
      throw new RateLimitUnavailableError();
    } finally {
      clearTimeout(timer);
    }
  };

  const spend = (buckets: readonly BucketTake[], id: string = crypto.randomUUID()): Promise<TakeResult> =>
    bounded(() => options.store.take(buckets, clock === undefined ? null : clock(), id));

  const bucketsOf = async (takes: ReadonlyArray<readonly [limit: LimitName, subject: string]>): Promise<BucketTake[]> => {
    if (takes.length === 0) throw new RangeError('rate limit: takeAll needs at least one bucket');
    return Promise.all(takes.map(([name, subject]) => bucketOf(name, subject)));
  };

  return {
    limits,
    take: async (name, subject) => spend([await bucketOf(name, subject)]),
    takeAll: async (takes) => spend(await bucketsOf(takes)),
    takeRefundable: async (takes) => {
      const buckets = await bucketsOf(takes);
      const id = crypto.randomUUID();
      const result = await spend(buckets, id);
      let given = !result.allowed;
      return {
        ...result,
        giveBack: async () => {
          if (given) return;
          given = true;
          try {
            await bounded(() => options.store.giveBack(buckets.map((bucket) => bucket.key), id));
          } catch {
            // The tokens stay spent until their window has passed; the attempt itself succeeded.
          }
        },
      };
    },
  };
}

/** The one Redis command the store needs; an `ioredis` client has it. */
export interface RedisEvalClient {
  eval(script: string, numberOfKeys: number, ...args: Array<string | number>): Promise<unknown>;
}

// KEYS: the buckets. ARGV[1]: the time in ms, or '' for the clock of Redis. ARGV[2]: the id of
// this take. Then for each bucket its window (ms) and its limit.
// A bucket is a sorted set of the takes still inside the window, scored by their time. The
// script first looks at every bucket and spends only when all of them have a token.
const TAKE_SCRIPT = `
local now = tonumber(ARGV[1])
if not now then
  local time = redis.call('TIME')
  now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
end
local retry = 0
local remaining = -1
for i = 1, #KEYS do
  local window = tonumber(ARGV[2 * i + 1])
  local limit = tonumber(ARGV[2 * i + 2])
  redis.call('ZREMRANGEBYSCORE', KEYS[i], '-inf', now - window)
  local used = redis.call('ZCARD', KEYS[i])
  if used >= limit then
    local oldest = redis.call('ZRANGE', KEYS[i], 0, 0, 'WITHSCORES')
    local wait = tonumber(oldest[2]) + window - now
    if wait > retry then retry = wait end
  else
    local left = limit - used - 1
    if remaining < 0 or left < remaining then remaining = left end
  end
end
if retry > 0 then return {0, 0, retry} end
for i = 1, #KEYS do
  redis.call('ZADD', KEYS[i], now, ARGV[2])
  redis.call('PEXPIRE', KEYS[i], tonumber(ARGV[2 * i + 1]))
end
return {1, remaining, 0}
`;

// KEYS: the buckets. ARGV[1]: the id of the take to undo.
const GIVE_BACK_SCRIPT = `
for i = 1, #KEYS do
  redis.call('ZREM', KEYS[i], ARGV[1])
end
return 1
`;

/**
 * Buckets in Redis. One script call per take, so a take is atomic across server processes, also
 * a take from several buckets. With no time given the script reads the clock of Redis, so server
 * processes whose clocks differ still share one window.
 */
export function createRedisBucketStore(client: RedisEvalClient): BucketStore {
  return {
    take: async (buckets, now, id) => {
      if (buckets.length === 0) throw new RangeError('rate limit: a take needs at least one bucket');
      const answer = await client.eval(
        TAKE_SCRIPT,
        buckets.length,
        ...buckets.map((bucket) => bucket.key),
        now === null ? '' : String(now),
        id,
        ...buckets.flatMap((bucket) => [String(bucket.windowMs), String(bucket.limit)]),
      );
      if (!Array.isArray(answer) || answer.length !== 3 || !answer.every((part) => typeof part === 'number')) {
        throw new Error('rate limit: unexpected answer from the store');
      }
      const [allowed, remaining, retryAfterMs] = answer as [number, number, number];
      return { allowed: allowed === 1, remaining, retryAfterMs };
    },
    giveBack: async (keys, id) => {
      if (keys.length === 0) return;
      await client.eval(GIVE_BACK_SCRIPT, keys.length, ...keys, id);
    },
  };
}
