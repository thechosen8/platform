// Starting the server process: everything `main.ts` loads once the environment has been checked.
// A test server (test/live/entry.ts) starts the same way with a few of its own pieces (`ServerOverrides`).

import type { HostSettings } from '@chosen8/engine';
import type { AnyGameEntry } from '@chosen8/games-registry';
import type { Hono } from 'hono';
import type { ServerEnv } from './env.ts';
import type { MatchPersistence } from './match/persistence.ts';

const SHUTDOWN_TIMEOUT_MS = 5000;

/** What a test server changes; the real server gives none of these. */
export interface ServerOverrides {
  /** The entries rooms are made from; the registry's `games` otherwise. */
  readonly entries?: readonly AnyGameEntry[];
  /** Host settings for new matches; the engine's defaults otherwise. */
  readonly hostSettings?: HostSettings;
  /** Wraps the persistence of matches, to watch the order of writes. */
  readonly wrapPersistence?: (persistence: MatchPersistence) => MatchPersistence;
}

export async function startServer(env: ServerEnv, overrides: ServerOverrides = {}): Promise<void> {
  const [
    { createDatabase },
    { createAuth },
    { createMailerForEnvironment },
    { createApp },
    { createHealthChecker },
    { loadAdapter, resolveRuntime },
    { Redis },
    { createServerRateLimiter },
    { games },
    { MAX_FRAME_BYTES },
    { createMatchPersistence },
    { createRoomQueries },
    { createRoomDirectory },
    { createTicketStore },
    { RoomManager },
    { createDeletionHooks },
    { scheduleGuestExpiry },
  ] = await Promise.all([
    import('@chosen8/db/client'),
    import('@chosen8/platform/auth'),
    import('@chosen8/platform/mail'),
    import('./app.ts'),
    import('./health.ts'),
    import('./runtime/load.ts'),
    import('ioredis'),
    import('./ratelimit.ts'),
    import('@chosen8/games-registry'),
    import('@chosen8/protocol'),
    import('./match/persistence.ts'),
    import('./match/queries.ts'),
    import('./match/directory.ts'),
    import('./match/tickets.ts'),
    import('./match/manager.ts'),
    import('@chosen8/platform/privacy'),
    import('./jobs/guest-expiry.ts'),
  ]);
  const runtime = resolveRuntime(env.SERVER_RUNTIME);
  // Every socket: frames over 16 KB close it with 1009, and permessage-deflate when the client offers it (004 R2).
  const adapter = await loadAdapter(runtime, { maxPayloadBytes: MAX_FRAME_BYTES, perMessageDeflate: true });
  const healthChecker = createHealthChecker({
    databaseUrl: env.DATABASE_URL,
    redisUrl: env.REDIS_URL,
    ...(env.BACKUP_DIR !== undefined ? { backupDir: env.BACKUP_DIR } : {}),
  });
  const log = (line: string): void => console.log(line);

  const database = createDatabase({ databaseUrl: env.DATABASE_URL });
  // The site's public origin is the first entry of ALLOWED_ORIGINS (research.md, wave 2).
  const [webOrigin] = env.ALLOWED_ORIGINS;
  if (webOrigin === undefined) throw new Error('ALLOWED_ORIGINS is empty');
  // Chosen here so a wrong mail setting stops the start.
  const mail = createMailerForEnvironment({
    from: env.MAIL_FROM,
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_SECURE,
    requireTls: env.SMTP_REQUIRE_TLS,
    user: env.SMTP_USER,
    password: env.SMTP_PASSWORD,
    nodeEnv: env.NODE_ENV,
    log,
  });
  log(JSON.stringify({ level: 'info', msg: 'mailer_selected', kind: mail.kind }));

  // The limiter's own connection. A command sent while Redis is away fails at once instead of
  // waiting in a queue: a take that ran late would spend a token for a request already refused.
  // The client keeps reconnecting by itself; the health check reports the outage.
  const limiterRedis = new Redis(env.REDIS_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 0, connectTimeout: 2000 });
  limiterRedis.on('error', () => {});
  const rateLimiter = createServerRateLimiter(limiterRedis, env.AUTH_SECRET);

  const signUp = { termsVersion: env.TERMS_VERSION, privacyVersion: env.PRIVACY_VERSION, minAccountAge: env.MIN_ACCOUNT_AGE };
  const auth = createAuth({
    db: database.db,
    secret: env.AUTH_SECRET,
    baseUrl: webOrigin,
    allowedOrigins: env.ALLOWED_ORIGINS,
    google:
      env.GOOGLE_CLIENT_ID !== undefined && env.GOOGLE_CLIENT_SECRET !== undefined
        ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET }
        : undefined,
    discord:
      env.DISCORD_CLIENT_ID !== undefined && env.DISCORD_CLIENT_SECRET !== undefined
        ? { clientId: env.DISCORD_CLIENT_ID, clientSecret: env.DISCORD_CLIENT_SECRET }
        : undefined,
    log,
    // Verification, reset and email-change mails (spec FR-031).
    mailer: mail.mailer,
    signUp,
    // One notice an hour to the owner of an address someone tried to sign up with again. When
    // the limiter cannot count, none is sent.
    allowSignUpNotice: async (email) => (await rateLimiter.take('signUpNotice', `email:${email}`)).allowed,
  });

  // Live play (004): connect tickets and room leases share one connection, which, like the
  // limiter's, fails a command at once while Redis is away (`connect` then answers 503).
  const liveRedis = new Redis(env.REDIS_URL, { enableOfflineQueue: false, maxRetriesPerRequest: 0, connectTimeout: 2000 });
  liveRedis.on('error', () => {});
  const basePersistence = createMatchPersistence(database);
  const persistence = overrides.wrapPersistence?.(basePersistence) ?? basePersistence;
  const queries = createRoomQueries(database.db);
  const directory = createRoomDirectory({ redis: liveRedis, nodeId: env.NODE_ID, webOrigin });
  const tickets = createTicketStore({ redis: liveRedis });
  const entries = overrides.entries ?? games;
  const manager = new RoomManager({ entries, persistence, queries, directory, hostSettings: overrides.hostSettings, log });
  manager.start();

  // What other features do before an identity is deleted (003 tasks T066): one registry for the
  // account's own deletion and for the guest expiry job.
  const deletionHooks = createDeletionHooks();
  const app = createApp({
    runtime: adapter.name,
    healthChecker,
    accounts: { auth, db: database.db, allowedOrigins: env.ALLOWED_ORIGINS, rateLimiter, signUp, deletionHooks },
    live: {
      manager,
      queries,
      tickets,
      directory,
      rateLimiter,
      entries,
      toolGames: env.ROOM_TOOL_GAMES,
      webOrigin,
      allowedOrigins: env.ALLOWED_ORIGINS,
      sockets: adapter,
    },
    log,
  });

  // Guests unused for 90 days are deleted, once an hour (003 spec FR-005; tasks T064).
  const guestExpiry = scheduleGuestExpiry({ db: database.db, hooks: deletionHooks, log });

  // The adapters take a plain `Hono`; they only call `fetch`, so the route and variable types
  // this app carries for the typed client make no difference to them.
  const handle = await adapter.serve(app as unknown as Hono, env.PORT, env.HOST);
  console.log(
    JSON.stringify({
      level: 'info',
      msg: 'server_started',
      runtime: adapter.name,
      port: handle.port,
      node: env.NODE_ID,
    }),
  );

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(JSON.stringify({ level: 'info', msg: 'server_stopping', signal }));

    const timer = setTimeout(() => {
      console.error(
        JSON.stringify({
          level: 'error',
          msg: 'server_shutdown_timeout',
          timeoutMs: SHUTDOWN_TIMEOUT_MS,
        }),
      );
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    timer.unref();

    // The rooms let go of their leases first, while Redis is still there. Closing every connection
    // with 1012 and handing the rooms over at once is T046's.
    void manager
      .stop()
      .catch(() => undefined)
      .then(() => {
        limiterRedis.disconnect();
        liveRedis.disconnect();
        return Promise.all([handle.close(), healthChecker.close(), guestExpiry.stop().then(() => database.close())]);
      })
      .then(() => {
        clearTimeout(timer);
        process.exit(0);
      })
      .catch((err: unknown) => {
        clearTimeout(timer);
        const message = err instanceof Error ? err.message : String(err);
        console.error(JSON.stringify({ level: 'error', msg: 'server_shutdown_failed', error: message }));
        process.exit(1);
      });
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}
