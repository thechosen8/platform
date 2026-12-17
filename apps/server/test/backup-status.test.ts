import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { readBackupStatus } from '../src/backup-status.ts';
import { createHealthChecker } from '../src/health.ts';

const VALID_SHA = 'a'.repeat(64);

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'chosen8-backup-status-'));
}

describe('readBackupStatus() (T045, data-model.md BackupStatus)', () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      const d = dirs.pop();
      if (d) rmSync(d, { recursive: true, force: true });
    }
  });

  it('reports stale when backup directory is empty or missing', () => {
    const dir = makeTempDir();
    dirs.push(dir);
    expect(readBackupStatus(dir)).toEqual({
      state: 'stale',
      lastBackupAt: null,
      lastDrillAt: null,
      lastDrillOk: null,
    });
    expect(readBackupStatus(join(dir, 'does-not-exist')).state).toBe('stale');
  });

  it('reports ok when latest manifest is under 26 h, has valid checksum, offsite copy, and passing drill', () => {
    const dir = makeTempDir();
    dirs.push(dir);
    const takenAt = '2026-12-18T02:00:00Z';
    const ranAt = '2026-12-18T03:00:00Z';

    writeFileSync(
      join(dir, '2026-12-18T020000Z.json'),
      JSON.stringify({
        takenAt,
        file: '2026-12-18T020000Z.dump',
        sizeBytes: 1234,
        sha256: VALID_SHA,
        schemaVersion: VALID_SHA,
        rowCounts: {},
        generation: 'daily',
        offsite: { target: 'remote:chosen8', copiedAt: '2026-12-18T02:00:05Z' },
      }),
    );
    writeFileSync(
      join(dir, 'drill-latest.json'),
      JSON.stringify({
        ranAt,
        backup: takenAt,
        ok: true,
        checks: { checksum: true, schemaVersion: true, rowCounts: true },
        error: null,
      }),
    );

    const nowMs = Date.parse('2026-12-18T10:00:00Z');
    expect(readBackupStatus(dir, () => nowMs)).toEqual({
      state: 'ok',
      lastBackupAt: takenAt,
      lastDrillAt: ranAt,
      lastDrillOk: true,
    });
  });

  it('reports stale when latest manifest is older than 26 hours', () => {
    const dir = makeTempDir();
    dirs.push(dir);
    const takenAt = '2026-12-17T02:00:00Z';
    writeFileSync(
      join(dir, '2026-12-17T020000Z.json'),
      JSON.stringify({
        takenAt,
        file: '2026-12-17T020000Z.dump',
        sizeBytes: 1234,
        sha256: VALID_SHA,
        schemaVersion: VALID_SHA,
        rowCounts: {},
        generation: 'daily',
        offsite: { target: 'remote:chosen8', copiedAt: '2026-12-17T02:00:05Z' },
      }),
    );
    writeFileSync(
      join(dir, 'drill-latest.json'),
      JSON.stringify({
        ranAt: '2026-12-17T03:00:00Z',
        backup: takenAt,
        ok: true,
        checks: { checksum: true, schemaVersion: true, rowCounts: true },
        error: null,
      }),
    );

    // 26 hours + 1 second later
    const nowMs = Date.parse(takenAt) + 26 * 60 * 60 * 1000 + 1000;
    expect(readBackupStatus(dir, () => nowMs).state).toBe('stale');
  });

  it('reports failing when latest drill failed', () => {
    const dir = makeTempDir();
    dirs.push(dir);
    const takenAt = '2026-12-18T02:00:00Z';
    writeFileSync(
      join(dir, '2026-12-18T020000Z.json'),
      JSON.stringify({
        takenAt,
        file: '2026-12-18T020000Z.dump',
        sizeBytes: 1234,
        sha256: VALID_SHA,
        schemaVersion: VALID_SHA,
        rowCounts: {},
        generation: 'daily',
        offsite: { target: 'remote:chosen8', copiedAt: '2026-12-18T02:00:05Z' },
      }),
    );
    writeFileSync(
      join(dir, 'drill-latest.json'),
      JSON.stringify({
        ranAt: '2026-12-18T03:00:00Z',
        backup: takenAt,
        ok: false,
        checks: { checksum: true, schemaVersion: true, rowCounts: false },
        error: 'row count mismatch',
      }),
    );

    const status = readBackupStatus(dir, () => Date.parse('2026-12-18T04:00:00Z'));
    expect(status.state).toBe('failing');
    expect(status.lastDrillOk).toBe(false);
  });

  it('reports failing when a backup exists with offsite: null (FR-027) or when backup-error.json is newer', () => {
    const dir = makeTempDir();
    dirs.push(dir);
    const takenAt = '2026-12-18T02:00:00Z';
    writeFileSync(
      join(dir, '2026-12-18T020000Z.json'),
      JSON.stringify({
        takenAt,
        file: '2026-12-18T020000Z.dump',
        sizeBytes: 1234,
        sha256: VALID_SHA,
        schemaVersion: VALID_SHA,
        rowCounts: {},
        generation: 'daily',
        offsite: null,
      }),
    );
    expect(readBackupStatus(dir, () => Date.parse('2026-12-18T03:00:00Z')).state).toBe('failing');

    const dir2 = makeTempDir();
    dirs.push(dir2);
    writeFileSync(join(dir2, 'backup-error.json'), JSON.stringify({ at: '2026-12-18T02:05:00Z', error: 'disk full' }));
    expect(readBackupStatus(dir2, () => Date.parse('2026-12-18T03:00:00Z')).state).toBe('failing');
  });

  it('keeps /api/health HTTP 200 when backup state is stale or failing (contracts/operations.md)', async () => {
    const dir = makeTempDir();
    dirs.push(dir);
    writeFileSync(join(dir, 'backup-error.json'), JSON.stringify({ at: '2026-12-18T02:05:00Z', error: 'test' }));

    const checker = createHealthChecker({
      databaseUrl: 'postgres://unused',
      redisUrl: 'redis://unused',
      backupDir: dir,
      log: () => {},
      probeDatabase: async () => {},
      probeCache: async () => {},
    });
    const app = createApp({ runtime: 'node', healthChecker: checker });
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; backup: { state: string } };
    expect(body.status).toBe('ok');
    expect(body.backup.state).toBe('failing');
    await checker.close();
  });
});
