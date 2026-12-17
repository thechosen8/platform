import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Starts what the page-flow tests need and stops it afterwards (Playwright's `globalSetup`):
// a scratch database with the migrations, the server on Node, and the built web app. All on
// loopback ports that were free, with made-up values. PostgreSQL and Redis themselves are the
// caller's: `DATABASE_URL` and `REDIS_URL`, as for the integration tests.
//
// Set `PLAYWRIGHT_BASE_URL` to test a stack that is already running instead; nothing is started then.

const here = dirname(fileURLToPath(import.meta.url));
const webDir = resolve(here, '..');
const rootDir = resolve(webDir, '..', '..');
const serverDir = resolve(rootDir, 'apps', 'server');
const dbDir = resolve(rootDir, 'packages', 'db');

/** Where the tests find the web app; read by `tests/accounts/*.spec.ts`. */
export const WEB_URL_VARIABLE = 'C8_WEB_URL';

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
  const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let text = '';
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
  const teardown = async (): Promise<void> => {
    for (const child of started) stop(child);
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

    const server = start(process.execPath, ['src/main.ts'], serverDir, {
      DATABASE_URL: scratchUrl,
      REDIS_URL: redisUrl,
      AUTH_SECRET: 'fixture-auth-secret-0123456789-abcdef',
      ALLOWED_ORIGINS: webOrigin,
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: '1025',
      MAIL_FROM: 'CHOSEN8 <no-reply@chosen8.example>',
      NODE_ENV: 'production',
      SERVER_RUNTIME: 'node',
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

    process.env[WEB_URL_VARIABLE] = webOrigin;
    return teardown;
  } catch (error) {
    await teardown();
    throw error;
  }
}
