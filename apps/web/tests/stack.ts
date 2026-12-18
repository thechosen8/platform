import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createServer as createHttpServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Starts what the page-flow tests need and stops it afterwards (Playwright's `globalSetup`):
// a scratch database with the migrations, the server on Node, and the built web app. All on
// loopback ports that were free, with made-up values. PostgreSQL and Redis themselves are the
// caller's: `DATABASE_URL` and `REDIS_URL`, as for the integration tests. So is the mail server of the
// account pages' tests: `MAILPIT_SMTP_PORT` and `MAILPIT_API_URL`.
//
// Beside it runs a second copy of the web app whose server is a stand-in kept in this process
// (`standInServer` below). It answers with fixed, made-up values and remembers what it was sent,
// so a test can see exactly which headers the web app's own calls carry, what the app does with a
// renewed cookie, and what it logs when the server cannot be reached.
//
// The server runs on Node, or on Bun when `TEST_RUNTIME=bun` (as the integration tests choose).
//
// Set `PLAYWRIGHT_BASE_URL` to test a stack that is already running instead; nothing is started
// then, and the tests that need the stand-in are skipped.

const here = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(here, '..');
const rootDir = resolve(webDir, '..', '..');
const serverDir = resolve(rootDir, 'apps', 'server');
const dbDir = resolve(rootDir, 'packages', 'db');

/** Where the tests find the web app; read by `tests/accounts/*.spec.ts`. */
export const WEB_URL_VARIABLE = 'C8_WEB_URL';
/** The web app whose server is the stand-in. */
export const STAND_IN_WEB_URL_VARIABLE = 'C8_STAND_IN_WEB_URL';
/** The stand-in itself: `GET /__recorded` and `GET /__weblog` (see `standInServer`). */
export const STAND_IN_URL_VARIABLE = 'C8_STAND_IN_URL';

/** The session cookie line the stand-in hands out when it renews a session. */
export const RENEWED_COOKIE_LINE = 'chosen8.session_token=renewed-fixture.made-up; Max-Age=7776000; Path=/; HttpOnly; SameSite=Lax';
/** The session cookie (`name=value`) the stand-in's password sign-in hands out in the `deletefails` mode. */
export const FRESH_COOKIE = 'chosen8.session_token=fresh-fixture.made-up';

/** The identity the stand-in answers `GET /api/me` with. */
export const STAND_IN_IDENTITY = {
  userId: 'fixture-user-1',
  handle: 'guest-f1xtvr',
  displayName: null,
  avatarSeed: 'fixture-user-1',
  isGuest: true,
  verified: false,
  emailVerified: false,
  createdAt: '2026-12-17T00:00:00.000Z',
  handleChangeAllowedAt: null,
};

export interface RecordedRequest {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
}

/**
 * A stand-in for the server, for the second web app. What it does is chosen by a cookie the test
 * sends, `fixture-mode`:
 * - `drop`: the connection is closed without an answer, as when the server is down;
 * - `renew`: `GET /api/me` answers with an identity and a renewed session cookie;
 * - `deletefails`: the account's address is known, a password sign-in answers 200 with a fresh
 *   session cookie (`FRESH_COOKIE`), and the deletion then fails (any `POST /api/me/delete`
 *   answers 500); `POST /api/auth/sign-out` answers 200 whatever the mode;
 * - anything else: `GET /api/me` answers 401, and guest sign-in answers 200 with a cookie.
 *
 * `GET /__recorded` gives the requests received since the last time it was asked, and
 * `GET /__weblog` what the second web app has printed.
 */
function standInServer(webLog: () => string): Promise<{ server: Server; url: string }> {
  let recorded: RecordedRequest[] = [];
  const server = createHttpServer((request, response) => {
    const path = request.url ?? '';
    const json = (status: number, body: unknown, headers: Record<string, string> = {}): void => {
      response.writeHead(status, { 'content-type': 'application/json', ...headers });
      response.end(JSON.stringify(body));
    };
    if (path === '/__recorded') {
      const taken = recorded;
      recorded = [];
      return json(200, taken);
    }
    if (path === '/__weblog') return json(200, { text: webLog() });
    recorded.push({ method: request.method ?? '', path, headers: request.headers });
    const mode = /(?:^|;\s*)fixture-mode=([a-z]+)/.exec(request.headers.cookie ?? '')?.[1] ?? '';
    request.resume();
    if (mode === 'drop') return void request.socket.destroy();
    if (path === '/api/me' && mode === 'renew') return json(200, STAND_IN_IDENTITY, { 'set-cookie': RENEWED_COOKIE_LINE });
    if (path === '/api/me') return json(401, { code: 'UNAUTHENTICATED', message: 'Sign in first.' });
    if (path === '/api/me/account' && mode === 'deletefails') return json(200, { email: 'stand-in@example.test', emailVerified: true });
    if (path === '/api/auth/sign-in/email' && request.method === 'POST' && mode === 'deletefails') {
      return json(200, { token: 'made-up' }, { 'set-cookie': `${FRESH_COOKIE}; Max-Age=7776000; Path=/; HttpOnly; SameSite=Lax` });
    }
    if (path === '/api/me/delete' && request.method === 'POST') return json(500, { code: 'INTERNAL', message: 'Something went wrong.' });
    if (path === '/api/auth/sign-out' && request.method === 'POST') return json(200, { success: true });
    if (path === '/api/auth/sign-in/anonymous' && request.method === 'POST') {
      return json(200, { token: 'made-up' }, { 'set-cookie': 'chosen8.session_token=stand-in-fixture.made-up; Max-Age=7776000; Path=/; HttpOnly; SameSite=Lax' });
    }
    return json(404, { code: 'NOT_FOUND', message: 'Not found.' });
  });
  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (typeof address !== 'object' || address === null) return fail(new Error('no port for the stand-in'));
      done({ server, url: `http://127.0.0.1:${address.port}` });
    });
  });
}

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => (port > 0 ? done(port) : fail(new Error('no free port'))));
    });
  });
}

/** Runs a short Node program in `packages/db`, which has the database driver, and returns what it printed. */
function inDbPackage(program: string, env: Record<string, string>): string {
  return execFileSync(process.execPath, ['--input-type=module', '-e', program], {
    cwd: dbDir,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
}

function stop(child: ChildProcess): void {
  if (child.exitCode !== null || child.pid === undefined) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
    } catch {
      // Already gone.
    }
    return;
  }
  child.kill('SIGTERM');
}

async function waitFor(url: string, child: ChildProcess, output: () => string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`a process of the test stack exited with code ${child.exitCode}\n${output()}`);
    try {
      const answer = await fetch(url);
      if (answer.status < 500) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((next) => setTimeout(next, 100));
  }
  throw new Error(`the test stack did not answer at ${url} in time\n${output()}`);
}

function start(command: string, args: string[], cwd: string, env: Record<string, string | undefined>): { child: ChildProcess; output: () => string } {
  // On Windows `bun` can be a command shim, which only a shell finds; Node is started by its path.
  const viaShell = process.platform === 'win32' && command !== process.execPath;
  const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], shell: viaShell });
  let text = '';
  // A program that could not be started at all: said in the output, which `waitFor` shows.
  child.once('error', (error) => (text += `could not start ${command}: ${error.name}\n`));
  child.stdout?.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
  child.stderr?.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
  return { child, output: () => text };
}

export default async function globalSetup(): Promise<(() => Promise<void>) | undefined> {
  const given = process.env['PLAYWRIGHT_BASE_URL'];
  if (given !== undefined && given !== '') {
    process.env[WEB_URL_VARIABLE] = given.replace(/\/+$/, '');
    return undefined;
  }

  const baseDatabaseUrl = process.env['DATABASE_URL'];
  const redisUrl = process.env['REDIS_URL'];
  if (!baseDatabaseUrl || !redisUrl) {
    throw new Error('The page-flow tests need DATABASE_URL and REDIS_URL (PostgreSQL and Redis), or PLAYWRIGHT_BASE_URL for a running stack.');
  }

  const scratchUrl = inDbPackage(
    "import { createScratchDatabase } from './src/testing/index.ts'; const scratch = await createScratchDatabase(process.env.BASE_URL); console.log(scratch.url);",
    { BASE_URL: baseDatabaseUrl },
  );
  const started: ChildProcess[] = [];
  let standIn: Server | undefined;
  const teardown = async (): Promise<void> => {
    for (const child of started) stop(child);
    standIn?.closeAllConnections();
    standIn?.close();
    await new Promise((settled) => setTimeout(settled, 500));
    const name = new URL(scratchUrl).pathname.slice(1);
    inDbPackage(
      `import postgres from 'postgres'; const admin = new URL(process.env.BASE_URL); admin.pathname = '/postgres'; const sql = postgres(admin.toString(), { max: 1, onnotice: () => {} }); await sql.unsafe("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${name}' AND pid <> pg_backend_pid()"); await sql.unsafe('DROP DATABASE IF EXISTS "${name}"'); await sql.end({ timeout: 5 });`,
      { BASE_URL: baseDatabaseUrl },
    );
  };

  try {
    execFileSync(process.execPath, ['src/cli.ts'], { cwd: dbDir, env: { ...process.env, DATABASE_URL: scratchUrl }, stdio: ['ignore', 'ignore', 'inherit'] });

    const serverPort = await freePort();
    const webPort = await freePort();
    const webOrigin = `http://127.0.0.1:${webPort}`;
    const serverUrl = `http://127.0.0.1:${serverPort}`;

    const runtime = process.env['TEST_RUNTIME'] === 'bun' ? 'bun' : 'node';
    const mailpitSmtpPort = process.env['MAILPIT_SMTP_PORT'] || undefined;
    const server = start(runtime === 'bun' ? 'bun' : process.execPath, ['src/main.ts'], serverDir, {
      DATABASE_URL: scratchUrl,
      REDIS_URL: redisUrl,
      AUTH_SECRET: 'fixture-auth-secret-0123456789-abcdef',
      ALLOWED_ORIGINS: webOrigin,
      SMTP_HOST: '127.0.0.1',
      // The mail of the account pages goes to a Mailpit when the caller names one
      // (`MAILPIT_SMTP_PORT`, with `MAILPIT_API_URL` for reading it back); it has no TLS and no login.
      SMTP_PORT: mailpitSmtpPort ?? '1025',
      ...(mailpitSmtpPort === undefined ? {} : { SMTP_REQUIRE_TLS: 'false', SMTP_SECURE: '', SMTP_USER: '', SMTP_PASSWORD: '' }),
      MAIL_FROM: 'CHOSEN8 <no-reply@chosen8.example>',
      NODE_ENV: 'production',
      SERVER_RUNTIME: runtime,
      HOST: '127.0.0.1',
      PORT: String(serverPort),
    });
    started.push(server.child);
    await waitFor(`${serverUrl}/api/health`, server.child, server.output);

    // The web app as it is deployed: built, and served by the Node adapter.
    execFileSync(process.execPath, [resolve(webDir, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: webDir, stdio: ['ignore', 'ignore', 'inherit'] });
    const web = start(process.execPath, ['build/index.js'], webDir, {
      HOST: '127.0.0.1',
      PORT: String(webPort),
      ORIGIN: webOrigin,
      API_URL: serverUrl,
      // As behind the proxy: the client address is the one address in this header.
      ADDRESS_HEADER: 'x-forwarded-for',
      XFF_DEPTH: '1',
    });
    started.push(web.child);
    await waitFor(`${webOrigin}/healthz`, web.child, web.output);

    // The second web app, in front of the stand-in.
    let standInWebOutput = (): string => '';
    const fake = await standInServer(() => standInWebOutput());
    standIn = fake.server;
    const standInWebPort = await freePort();
    const standInWebOrigin = `http://127.0.0.1:${standInWebPort}`;
    const standInWeb = start(process.execPath, ['build/index.js'], webDir, {
      HOST: '127.0.0.1',
      PORT: String(standInWebPort),
      ORIGIN: standInWebOrigin,
      API_URL: fake.url,
      ADDRESS_HEADER: 'x-forwarded-for',
      XFF_DEPTH: '1',
    });
    started.push(standInWeb.child);
    standInWebOutput = standInWeb.output;
    await waitFor(`${standInWebOrigin}/healthz`, standInWeb.child, standInWeb.output);

    process.env[WEB_URL_VARIABLE] = webOrigin;
    process.env[STAND_IN_WEB_URL_VARIABLE] = standInWebOrigin;
    process.env[STAND_IN_URL_VARIABLE] = fake.url;
    return teardown;
  } catch (error) {
    await teardown();
    throw error;
  }
}
