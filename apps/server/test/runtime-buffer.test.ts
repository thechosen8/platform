import { exec, execFile } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const serverDir = resolve(here, '..');
const probeRelPath = 'test/helpers/ws-buffer-probe.ts';

interface Probe {
  runtime: string;
  exceeded: boolean;
  drained: boolean;
  idleTimeoutMs: number;
  idleClosedMs: number | null;
  kept: boolean | null;
}

// T037 (ruling on PR #48): the adapter's `bufferedAmount` read on a real socket of each runtime, not
// only on fakes, and an idle timeout on each, so that a client that vanished without a close is not
// kept connected. The probe runs a real server of the runtime and raw clients (ws-buffer-probe.ts).
describe('the runtime adapter on a real socket (T037)', () => {
  it('on Node: unsent data passes 1 MB for a client that does not read and goes back down when it reads; a socket that answers no ping is ended', async () => {
    const { stdout } = await execFileAsync(process.execPath, [probeRelPath], { cwd: serverDir, timeout: 60_000 });
    const probe = JSON.parse(stdout.trim()) as Probe;
    expect(probe).toMatchObject({ runtime: 'node', exceeded: true, drained: true, kept: true });
    expect(probe.idleClosedMs).not.toBeNull();
    // Pinged every half of the timeout, ended at the round after a ping without an answer.
    expect(probe.idleClosedMs!).toBeLessThanOrEqual(probe.idleTimeoutMs + 500);
  }, 70_000);

  it('on Bun: the same, with its own idle timeout', async () => {
    // On Windows, npm-installed Bun exposes a `bun.cmd` shim that execFile cannot spawn directly.
    const { stdout } =
      process.platform === 'win32'
        ? await execAsync(`bun ${probeRelPath}`, { cwd: serverDir, timeout: 60_000 })
        : await execFileAsync('bun', [probeRelPath], { cwd: serverDir, timeout: 60_000 });
    const probe = JSON.parse(stdout.trim()) as Probe;
    expect(probe).toMatchObject({ runtime: 'bun', exceeded: true, drained: true });
    expect(probe.idleClosedMs).not.toBeNull();
    expect(probe.idleClosedMs!).toBeLessThanOrEqual(probe.idleTimeoutMs + 4_000);
  }, 70_000);
});
