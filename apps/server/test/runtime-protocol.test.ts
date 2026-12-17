import { exec, execFile } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const serverDir = resolve(here, '..');
const probeRelPath = 'test/helpers/ws-protocol-probe.ts';

/** What both runtimes must answer: no subprotocol for a route that names none, its own for one that does. */
const EXPECTED = {
  plain: { status: 101, protocol: null },
  match: { status: 101, protocol: 'chosen8.match.v1' },
};

// Review of PR #48, finding 5: Bun echoed the client's first offer (a ticket) when the route named
// no subprotocol.
describe('the upgrade never echoes an offered subprotocol the route did not name', () => {
  it('on Node', async () => {
    const { stdout } = await execFileAsync(process.execPath, [probeRelPath], { cwd: serverDir, timeout: 10_000 });
    expect(JSON.parse(stdout.trim())).toEqual({ runtime: 'node', ...EXPECTED });
  });

  it('on Bun', async () => {
    // On Windows, npm-installed Bun exposes a `bun.cmd` shim that execFile cannot spawn directly.
    const { stdout } =
      process.platform === 'win32'
        ? await execAsync(`bun ${probeRelPath}`, { cwd: serverDir, timeout: 10_000 })
        : await execFileAsync('bun', [probeRelPath], { cwd: serverDir, timeout: 10_000 });
    expect(JSON.parse(stdout.trim())).toEqual({ runtime: 'bun', ...EXPECTED });
  });
});
