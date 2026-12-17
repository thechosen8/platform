import { exec, execFile } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { detectRuntime, resolveRuntime } from '../src/runtime/load.ts';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const serverDir = resolve(here, '..');
const probeRelPath = 'test/helpers/ws-close-probe.ts';

describe('RuntimeAdapter.close() with an open WebSocket client', () => {
  it('resolves promptly on Node while a WebSocket client is still connected', async () => {
    const { stdout } = await execFileAsync(process.execPath, [probeRelPath], {
      cwd: serverDir,
      timeout: 5000,
    });
    expect(stdout.trim()).toBe('CLOSED_OK:node');
  });

  it('resolves promptly on Bun while a WebSocket client is still connected', async () => {
    // On Windows, npm-installed Bun exposes a `bun.cmd` shim that execFile cannot spawn directly.
    const { stdout } =
      process.platform === 'win32'
        ? await execAsync(`bun ${probeRelPath}`, { cwd: serverDir, timeout: 5000 })
        : await execFileAsync('bun', [probeRelPath], { cwd: serverDir, timeout: 5000 });
    expect(stdout.trim()).toBe('CLOSED_OK:bun');
  });
});

describe('resolveRuntime()', () => {
  it('rejects a SERVER_RUNTIME that does not match the active runtime', () => {
    const active = detectRuntime();
    const other = active === 'node' ? 'bun' : 'node';
    expect(() => resolveRuntime(other)).toThrowError(
      new RegExp(`SERVER_RUNTIME=${other}.*${active}`),
    );
  });

  it('accepts undefined or the active runtime', () => {
    const active = detectRuntime();
    expect(resolveRuntime(undefined)).toBe(active);
    expect(resolveRuntime(active)).toBe(active);
  });
});
