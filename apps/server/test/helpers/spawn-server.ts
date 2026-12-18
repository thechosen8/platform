import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createConnection, createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RuntimeName } from '../../src/runtime/adapter.ts';

const here = dirname(fileURLToPath(import.meta.url));
export const serverDir = resolve(here, '..', '..');

export interface SpawnServerOptions {
  readonly runtime: RuntimeName;
  readonly port?: number;
  readonly env?: Record<string, string | undefined>;
  readonly readyTimeoutMs?: number;
  /** The file the process runs, from apps/server; `src/main.ts` unless given (a test server's entry). */
  readonly entry?: string;
  /** A pipe to the process's standard input, for `askToStop` on Windows (the test entry reads it). */
  readonly stdin?: 'pipe';
}

export interface SpawnedServer {
  readonly runtime: RuntimeName;
  readonly port: number;
  readonly url: string;
  readonly child: ChildProcess;
  getStdout(): string;
  getStderr(): string;
  /** Stops the process and waits until its port is closed (on Windows by force; elsewhere SIGTERM, then SIGKILL after 3 s). */
  stop(): Promise<void>;
  /**
   * Kills the process without asking (SIGKILL; on Windows `taskkill /F`): nothing of its own runs
   * after it, as in a crash. Resolves once it has exited and its port is closed.
   */
  kill(): Promise<void>;
  /**
   * Asks the process to stop, as a supervisor does (SIGTERM). Windows has no signal to send, so
   * there the process must have been spawned with `stdin: 'pipe'` and run the test entry, which
   * takes the line `SIGTERM` on its input for the signal. Resolves with the exit code.
   */
  askToStop(): Promise<number | null>;
}

/**
 * Reserves and immediately releases an ephemeral localhost port.
 */
export function getFreePort(): Promise<number> {
  return new Promise<number>((resolvePort, reject) => {
    const srv = createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Could not determine free port')));
        return;
      }
      const { port } = addr;
      srv.close((err) => {
        if (err) reject(err);
        else resolvePort(port);
      });
    });
  });
}

/**
 * Resolves how to invoke Bun across Linux/macOS and Windows (native `bun.exe`
 * or npm-installed `bun.cmd` shim).
 */
export function resolveBunSpawn(args: readonly string[]): {
  command: string;
  args: string[];
} {
  if (process.platform !== 'win32') {
    return { command: 'bun', args: [...args] };
  }

  try {
    const out = execFileSync('where.exe', ['bun'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const candidates = out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const exe = candidates.find((c) => c.toLowerCase().endsWith('.exe'));
    if (exe) {
      return { command: exe, args: [...args] };
    }
  } catch {
    // Fall back to cmd.exe shim invocation below.
  }

  const comspec = process.env.ComSpec ?? 'cmd.exe';
  return { command: comspec, args: ['/d', '/s', '/c', 'bun', ...args] };
}

function waitForPortClosed(port: number, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  return new Promise<void>((resolveClosed, rejectClosed) => {
    const attempt = (): void => {
      const socket = createConnection({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.destroy();
        if (Date.now() >= deadline) {
          rejectClosed(new Error(`Port 127.0.0.1:${port} is still listening after stop()`));
        } else {
          setTimeout(attempt, 50);
        }
      });
      socket.once('error', () => {
        socket.destroy();
        resolveClosed();
      });
    };
    attempt();
  });
}

function killProcessTree(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }

  return new Promise<void>((resolveStop) => {
    let forceTimer: ReturnType<typeof setTimeout> | undefined;
    const done = (): void => {
      if (forceTimer !== undefined) clearTimeout(forceTimer);
      resolveStop();
    };

    child.once('exit', done);

    // On Windows, killing only the wrapper PID leaves grandchild `bun.exe` alive
    // when invoked through npm's `bun.cmd` shim; terminate the whole tree at once.
    if (process.platform === 'win32' && child.pid !== undefined) {
      forceTimer = setTimeout(done, 3000);
      forceTimer.unref();
      try {
        execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], {
          stdio: 'ignore',
        });
      } catch {
        // Process may have already exited.
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        done();
      }
      return;
    }

    forceTimer = setTimeout(() => {
      if (child.exitCode !== null || child.signalCode !== null) {
        done();
        return;
      }
      child.kill('SIGKILL');
      done();
    }, 3000);
    forceTimer.unref();

    try {
      child.kill('SIGTERM');
    } catch {
      done();
    }
  });
}

async function waitForHealth(
  url: string,
  child: ChildProcess,
  timeoutMs: number,
  getStderr: () => string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `Server exited early with code ${child.exitCode} before becoming ready.\nstderr:\n${getStderr()}`,
      );
    }
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.status > 0) {
        return;
      }
    } catch {
      // Port not bound yet.
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${url}/api/health.\nstderr:\n${getStderr()}`);
}

/**
 * The environment a test server is started with: `base` (the test run's own environment), made-up
 * values for whatever the server refuses to start without and `base` does not set, the listen
 * address of this test, and last the caller's own values, which override everything.
 */
export function buildServerEnv(
  base: Record<string, string | undefined>,
  options: { readonly runtime: RuntimeName; readonly port: number; readonly env?: Record<string, string | undefined> | undefined },
): Record<string, string | undefined> {
  return {
    ...base,
    DATABASE_URL: base.DATABASE_URL ?? 'postgres://postgres:test-fixture@127.0.0.1:5432/chosen8_test',
    REDIS_URL: base.REDIS_URL ?? 'redis://127.0.0.1:6379',
    AUTH_SECRET: base.AUTH_SECRET ?? 'fixture-auth-secret-0123456789-abcdef',
    // The server under test is its own origin until a test starts a web app beside it.
    ALLOWED_ORIGINS: base.ALLOWED_ORIGINS ?? `http://127.0.0.1:${options.port}`,
    SMTP_HOST: base.SMTP_HOST ?? '127.0.0.1',
    SMTP_PORT: base.SMTP_PORT ?? '1025',
    MAIL_FROM: base.MAIL_FROM ?? 'CHOSEN8 <no-reply@chosen8.example>',
    HOST: '127.0.0.1',
    PORT: String(options.port),
    SERVER_RUNTIME: options.runtime,
    ...options.env,
  };
}

/**
 * Starts `apps/server/src/main.ts` as a subprocess on the requested runtime
 * and waits until `/api/health` responds.
 */
export async function spawnServer(options: SpawnServerOptions): Promise<SpawnedServer> {
  const port = options.port ?? (await getFreePort());
  const readyTimeoutMs = options.readyTimeoutMs ?? 10000;

  const env: NodeJS.ProcessEnv = buildServerEnv(process.env, { runtime: options.runtime, port, env: options.env });

  const entry = options.entry ?? 'src/main.ts';
  const invocation =
    options.runtime === 'bun'
      ? resolveBunSpawn([entry])
      : { command: process.execPath, args: [entry] };

  const child = spawn(invocation.command, invocation.args, {
    cwd: serverDir,
    env,
    stdio: [options.stdin ?? 'ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise<number | null>((resolveExit) => {
    if (child.exitCode !== null) resolveExit(child.exitCode);
    else child.once('exit', (code) => resolveExit(code));
  });

  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    stdout += chunk.toString('utf8');
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });

  const url = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(url, child, readyTimeoutMs, () => stderr);
  } catch (err) {
    await killProcessTree(child);
    throw err;
  }

  const stop = async (): Promise<void> => {
    await killProcessTree(child);
    await waitForPortClosed(port);
  };

  const kill = async (): Promise<void> => {
    if (child.exitCode === null && child.signalCode === null) {
      if (process.platform === 'win32' && child.pid !== undefined) {
        try {
          execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
        } catch {
          // It may have exited already.
        }
      } else {
        child.kill('SIGKILL');
      }
      await exited;
    }
    await waitForPortClosed(port);
  };

  const askToStop = async (): Promise<number | null> => {
    if (child.exitCode !== null || child.signalCode !== null) return child.exitCode;
    if (process.platform === 'win32') {
      if (child.stdin === null) throw new Error('askToStop on Windows needs a server spawned with stdin: pipe');
      child.stdin.write('SIGTERM\n');
    } else {
      child.kill('SIGTERM');
    }
    return exited;
  };

  return {
    runtime: options.runtime,
    port,
    url,
    child,
    getStdout: () => stdout,
    getStderr: () => stderr,
    stop,
    kill,
    askToStop,
  };
}
