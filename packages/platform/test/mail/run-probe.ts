import { execFileSync, spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SmtpMailerOptions } from '../../src/mail/smtp.ts';

const here = dirname(fileURLToPath(import.meta.url));

export type ProbeRuntime = 'bun' | 'node';

/** Both runtimes, or the one named by TEST_RUNTIME, as the other integration tests choose. */
export function selectedRuntimes(): readonly ProbeRuntime[] {
  const requested = process.env['TEST_RUNTIME'];
  return requested === 'bun' || requested === 'node' ? [requested] : ['node', 'bun'];
}

function bunCommand(): { command: string; prefix: string[] } {
  if (process.platform !== 'win32') return { command: 'bun', prefix: [] };
  try {
    const found = execFileSync('where.exe', ['bun'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.toLowerCase().endsWith('.exe'));
    if (found) return { command: found, prefix: [] };
  } catch {
    // Fall back to the shell shim.
  }
  return { command: process.env['ComSpec'] ?? 'cmd.exe', prefix: ['/d', '/s', '/c', 'bun'] };
}

export interface ProbeResult {
  readonly runtime: ProbeRuntime;
  readonly ok: boolean;
  readonly code?: string;
  readonly logs: readonly string[];
  /** Everything the process printed, to check that nothing secret is in it. */
  readonly output: string;
}

/** Sends one message with the SMTP mailer in a process of the given runtime. */
export function runProbe(
  runtime: ProbeRuntime,
  input: { options: Omit<SmtpMailerOptions, 'log'>; to: string; subject: string },
): Promise<ProbeResult> {
  const script = resolve(here, 'smtp-probe.ts');
  const invocation = runtime === 'bun' ? bunCommand() : { command: process.execPath, prefix: [] };
  return new Promise<ProbeResult>((resolveResult, reject) => {
    const child = spawn(invocation.command, [...invocation.prefix, script], {
      env: { ...process.env, SMTP_PROBE: JSON.stringify(input) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    const timer = setTimeout(() => child.kill(), 30_000);
    child.once('error', reject);
    child.once('close', () => {
      clearTimeout(timer);
      const last = stdout.trim().split(/\r?\n/).pop() ?? '';
      try {
        resolveResult({ ...(JSON.parse(last) as Omit<ProbeResult, 'output'>), output: `${stdout}\n${stderr}` });
      } catch {
        reject(new Error(`the probe on ${runtime} printed no result.\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      }
    });
  });
}
