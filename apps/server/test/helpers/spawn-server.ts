import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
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
}

export interface SpawnedServer {
  readonly runtime: RuntimeName;
  readonly port: number;
  readonly url: string;
  readonly child: ChildProcess;
  getStdout(): string;
  getStderr(): string;
  stop(): Promise<void>;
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

function killProcessTree(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }

  return new Promise<void>((resolveStop) => {
    const done = (): void => {
      clearTimeout(forceTimer);
      resolveStop();
    };

    child.once('exit', done);

    const forceTimer = setTimeout(() => {
      if (child.exitCode !== null || child.signalCode !== null) {
        done();
        return;
      }
      if (process.platform === 'win32' && child.pid !== undefined) {
        try {
          execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], {
            stdio: 'ignore',
          });
        } catch {
          // Process may have already exited.
        }
      } else {
        child.kill('SIGKILL');
      }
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
 * Starts `apps/server/src/main.ts` as a subprocess on the requested runtime
 * and waits until `/api/health` responds.
 */
export async function spawnServer(options: SpawnServerOptions): Promise<SpawnedServer> {
  const port = options.port ?? (await getFreePort());
  const readyTimeoutMs = options.readyTimeoutMs ?? 10000;

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: process.env.DATABASE_URL ?? 'postgres://postgres:test-fixture@127.0.0.1:5432/chosen8_test',
    REDIS_URL: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
    PORT: String(port),
    SERVER_RUNTIME: options.runtime,
    ...options.env,
  };

  const invocation =
    options.runtime === 'bun'
      ? resolveBunSpawn(['src/main.ts'])
      : { command: process.execPath, args: ['src/main.ts'] };

  const child = spawn(invocation.command, invocation.args, {
    cwd: serverDir,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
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

  return {
    runtime: options.runtime,
    port,
    url,
    child,
    getStdout: () => stdout,
    getStderr: () => stderr,
    stop: () => killProcessTree(child),
  };
}
