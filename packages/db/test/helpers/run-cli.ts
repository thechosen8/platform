import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const dbPkgDir = resolve(here, '..', '..');

export type CliRuntime = 'bun' | 'node';

export function selectedCliRuntimes(): readonly CliRuntime[] {
  const requested = process.env.TEST_RUNTIME;
  if (requested === 'bun' || requested === 'node') {
    return [requested];
  }
  return ['node', 'bun'];
}

function resolveBunCommand(args: readonly string[]): { command: string; args: string[] } {
  if (process.platform !== 'win32') {
    return { command: 'bun', args: [...args] };
  }
  try {
    const out = execFileSync('where.exe', ['bun'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const exe = out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((c) => c.toLowerCase().endsWith('.exe'));
    if (exe) {
      return { command: exe, args: [...args] };
    }
  } catch {
    // Fall back to cmd.exe shim.
  }
  return {
    command: process.env.ComSpec ?? 'cmd.exe',
    args: ['/d', '/s', '/c', 'bun', ...args],
  };
}

export function runMigrateCli(
  runtime: CliRuntime,
  envOverrides: Record<string, string | undefined>,
) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }

  const invocation =
    runtime === 'bun'
      ? resolveBunCommand(['src/cli.ts'])
      : { command: process.execPath, args: ['src/cli.ts'] };

  return spawnSync(invocation.command, invocation.args, {
    cwd: dbPkgDir,
    env,
    encoding: 'utf8',
    timeout: 15_000,
  });
}
