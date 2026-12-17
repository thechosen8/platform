import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from '@chosen8/db/client';
import type { Auth } from '@chosen8/platform/auth';
import type { RateLimiter } from '@chosen8/platform/ratelimit';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { readBackupStatus } from '../src/backup-status.ts';
import { createHealthChecker } from '../src/health.ts';

const VALID_SHA = 'a'.repeat(64);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** The night every fixture is built around. */
const TAKEN_AT = '2026-12-18T02:00:04Z';
const DRILL_AT = '2026-12-18T02:01:30Z';
/** Eight hours after the backup: nothing is stale yet. */
const MORNING = Date.parse('2026-12-18T10:00:00Z');

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'chosen8-backup-status-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const stemOf = (takenAt: string): string => takenAt.replaceAll(':', '');

interface BackupFixture {
  /** Fields that replace the manifest's own. */
  readonly manifest?: Record<string, unknown>;
  /** `false`: the manifest is there and the dump is not. */
  readonly dump?: boolean;
}

/** A whole backup as backup.sh leaves it: `<stem>.dump` and `<stem>.json` with an off-server copy. */
function writeBackup(dir: string, takenAt: string, fixture: BackupFixture = {}): void {
  const stem = stemOf(takenAt);
  if (fixture.dump !== false) writeFileSync(join(dir, `${stem}.dump`), 'made-up dump bytes');
  writeFileSync(
    join(dir, `${stem}.json`),
    JSON.stringify({
      takenAt,
      file: `${stem}.dump`,
      sizeBytes: 18,
      sha256: VALID_SHA,
      schemaVersion: VALID_SHA,
      rowCounts: { players: 3 },
      generation: 'daily',
      offsite: { target: 'made-up-bucket', copiedAt: takenAt },
      ...fixture.manifest,
    }),
  );
}

function writeDrill(dir: string, ranAt: string, ok = true): void {
  writeFileSync(
    join(dir, 'drill-latest.json'),
    JSON.stringify({
      ranAt,
      backup: TAKEN_AT,
      ok,
      checks: { checksum: true, schemaVersion: true, rowCounts: ok },
      error: ok ? null : 'row_count_mismatch',
    }),
  );
}

/** A volume where everything is in order: one whole backup and a passing drill. */
function healthyDir(): string {
  const dir = makeTempDir();
  writeBackup(dir, TAKEN_AT);
  writeDrill(dir, DRILL_AT);
  return dir;
}

const stateAt = (dir: string, nowMs: number = MORNING) => readBackupStatus(dir, () => nowMs).state;

describe('readBackupStatus() (T045, data-model.md BackupStatus)', () => {
  it('is ok with a whole backup under 26 hours old, copied off the server, and a passing drill', () => {
    expect(readBackupStatus(healthyDir(), () => MORNING)).toEqual({
      state: 'ok',
      lastBackupAt: TAKEN_AT,
      lastDrillAt: DRILL_AT,
      lastDrillOk: true,
    });
  });

  describe('stale', () => {
    it('when the volume is empty, or is not there yet', () => {
      const dir = makeTempDir();
      expect(readBackupStatus(dir)).toEqual({ state: 'stale', lastBackupAt: null, lastDrillAt: null, lastDrillOk: null });
      expect(readBackupStatus(join(dir, 'does-not-exist')).state).toBe('stale');
    });

    it('when the newest backup is older than 26 hours, and not a moment before', () => {
      const dir = makeTempDir();
      writeBackup(dir, TAKEN_AT);
      const takenAtMs = Date.parse(TAKEN_AT);
      // The drill is kept fresh, so only the backup's age decides.
      writeDrill(dir, new Date(takenAtMs + 25 * HOUR).toISOString());
      expect(stateAt(dir, takenAtMs + 26 * HOUR)).toBe('ok');
      expect(stateAt(dir, takenAtMs + 26 * HOUR + 1)).toBe('stale');
    });

    it('when no drill has run yet', () => {
      const dir = makeTempDir();
      writeBackup(dir, TAKEN_AT);
      expect(readBackupStatus(dir, () => MORNING)).toEqual({ state: 'stale', lastBackupAt: TAKEN_AT, lastDrillAt: null, lastDrillOk: null });
    });

    it('when the latest drill is older than 8 days, and not a moment before', () => {
      const dir = makeTempDir();
      const drillMs = Date.parse(DRILL_AT);
      writeDrill(dir, DRILL_AT);
      // A backup of the same night as the reading, so only the drill's age decides.
      writeBackup(dir, new Date(drillMs + 8 * DAY - HOUR).toISOString().replace('.000Z', 'Z'));
      expect(stateAt(dir, drillMs + 8 * DAY)).toBe('ok');
      expect(stateAt(dir, drillMs + 8 * DAY + 1)).toBe('stale');
    });
  });

  describe('the newest backup decides', () => {
    it('takes the newest of two manifests, not the older one', () => {
      const dir = makeTempDir();
      const older = '2026-12-17T02:00:09Z';
      writeBackup(dir, older);
      writeBackup(dir, TAKEN_AT);
      writeDrill(dir, DRILL_AT);
      // The older backup alone would be stale by now (32 hours); the newest is 8 hours old.
      expect(readBackupStatus(dir, () => MORNING)).toMatchObject({ state: 'ok', lastBackupAt: TAKEN_AT });
    });

    it('is failing when the newest has no off-server copy, whatever the older one has', () => {
      const dir = makeTempDir();
      writeBackup(dir, '2026-12-17T02:00:09Z');
      writeBackup(dir, TAKEN_AT, { manifest: { offsite: null } });
      writeDrill(dir, DRILL_AT);
      expect(readBackupStatus(dir, () => MORNING)).toMatchObject({ state: 'failing', lastBackupAt: TAKEN_AT });
    });

    it('counts an off-server copy only with the time it was made: any other copiedAt is no copy', () => {
      for (const copiedAt of ['yes', '', 'tomorrow', true, 1766023204, null]) {
        const dir = makeTempDir();
        writeBackup(dir, TAKEN_AT, { manifest: { offsite: { target: 'made-up-bucket', copiedAt } } });
        writeDrill(dir, DRILL_AT);
        expect(readBackupStatus(dir, () => MORNING), `copiedAt ${JSON.stringify(copiedAt)}`).toMatchObject({ state: 'failing', lastBackupAt: TAKEN_AT });
      }
    });

    it('reports a whole backup as lastBackupAt whether or not it was copied off the server', () => {
      // The newest cannot be read, the one before it was never copied, the oldest was: the last
      // backup there is on the volume is the one in the middle, and its age is what is shown.
      const dir = makeTempDir();
      const copied = '2026-12-16T02:00:11Z';
      const notCopied = '2026-12-17T02:00:09Z';
      writeBackup(dir, copied);
      writeBackup(dir, notCopied, { manifest: { offsite: { target: 'made-up-bucket', copiedAt: null, error: 'offsite_copy_failed' } } });
      writeFileSync(join(dir, `${stemOf(TAKEN_AT)}.json`), 'not json');
      writeDrill(dir, DRILL_AT);
      expect(readBackupStatus(dir, () => MORNING)).toMatchObject({ state: 'failing', lastBackupAt: notCopied });

      // And without the unreadable one: the newest backup, without a copy and without `offsite` at all.
      for (const offsite of [null, undefined, { target: 'made-up-bucket', copiedAt: null }]) {
        const other = makeTempDir();
        writeBackup(other, copied);
        writeBackup(other, notCopied, { manifest: { offsite } });
        expect(readBackupStatus(other, () => MORNING), `offsite ${JSON.stringify(offsite)}`).toMatchObject({ state: 'failing', lastBackupAt: notCopied });
      }
    });

    it('ignores a JSON file that is not named like a manifest, even one with a later takenAt', () => {
      const dir = makeTempDir();
      writeFileSync(join(dir, 'foo.json'), JSON.stringify({ takenAt: '2031-01-01T00:00:00Z', file: 'foo.dump', sha256: VALID_SHA, offsite: null }));
      writeFileSync(join(dir, 'foo.dump'), 'made-up');
      expect(readBackupStatus(dir, () => MORNING)).toEqual({ state: 'stale', lastBackupAt: null, lastDrillAt: null, lastDrillOk: null });

      const healthy = healthyDir();
      writeFileSync(join(healthy, 'foo.json'), JSON.stringify({ takenAt: '2031-01-01T00:00:00Z', offsite: null }));
      expect(readBackupStatus(healthy, () => MORNING)).toMatchObject({ state: 'ok', lastBackupAt: TAKEN_AT });
    });
  });

  describe('failing', () => {
    it('when the volume cannot be listed', () => {
      const dir = makeTempDir();
      const notADirectory = join(dir, 'a-file');
      writeFileSync(notADirectory, 'made-up');
      expect(readBackupStatus(notADirectory, () => MORNING)).toEqual({ state: 'failing', lastBackupAt: null, lastDrillAt: null, lastDrillOk: null });
    });

    it('when the newest manifest is not JSON: it does not fall back to the older backup, but still reports its age', () => {
      const dir = healthyDir();
      const broken = '2026-12-18T09:00:00Z';
      writeFileSync(join(dir, `${stemOf(broken)}.json`), '{"takenAt": "2026-12-18T09:00');
      writeFileSync(join(dir, `${stemOf(broken)}.dump`), 'made-up dump bytes');
      expect(readBackupStatus(dir, () => MORNING)).toEqual({ state: 'failing', lastBackupAt: TAKEN_AT, lastDrillAt: DRILL_AT, lastDrillOk: true });
    });

    it('when the newest manifest is JSON but not an object', () => {
      const dir = healthyDir();
      writeFileSync(join(dir, '2026-12-18T090000Z.json'), '[]');
      expect(stateAt(dir)).toBe('failing');
    });

    it('when the dump of the newest manifest is missing', () => {
      const dir = makeTempDir();
      writeBackup(dir, TAKEN_AT, { dump: false });
      writeDrill(dir, DRILL_AT);
      expect(readBackupStatus(dir, () => MORNING)).toMatchObject({ state: 'failing', lastBackupAt: null });
    });

    it('when the dump is a directory, not a file', () => {
      const dir = makeTempDir();
      writeBackup(dir, TAKEN_AT, { dump: false });
      mkdirSync(join(dir, `${stemOf(TAKEN_AT)}.dump`));
      writeDrill(dir, DRILL_AT);
      expect(stateAt(dir)).toBe('failing');
    });

    it('when the manifest is not named after its own takenAt, or names another dump', () => {
      const dir = makeTempDir();
      writeBackup(dir, TAKEN_AT, { manifest: { takenAt: '2026-12-18T09:59:59Z' } });
      writeDrill(dir, DRILL_AT);
      expect(stateAt(dir)).toBe('failing');

      const other = makeTempDir();
      writeBackup(other, TAKEN_AT, { manifest: { file: 'other.dump' } });
      writeFileSync(join(other, 'other.dump'), 'made-up dump bytes');
      writeDrill(other, DRILL_AT);
      expect(stateAt(other)).toBe('failing');
    });

    it.each([
      ['missing', undefined],
      ['too short', 'abc123'],
      ['not hex', 'z'.repeat(64)],
      ['not a string', 12],
    ])('when the checksum is %s', (_label, sha256) => {
      const dir = makeTempDir();
      writeBackup(dir, TAKEN_AT, { manifest: { sha256 } });
      writeDrill(dir, DRILL_AT);
      expect(readBackupStatus(dir, () => MORNING)).toMatchObject({ state: 'failing', lastBackupAt: TAKEN_AT });
    });

    it.each([
      ['null (no copy configured, FR-027)', null],
      ['the record of a failed copy', { target: 'made-up-bucket', copiedAt: null, error: 'offsite_copy_failed' }],
      ['an object without a time', { target: 'made-up-bucket' }],
      ['not an object', 'copied'],
    ])('when the off-server copy is %s', (_label, offsite) => {
      const dir = makeTempDir();
      writeBackup(dir, TAKEN_AT, { manifest: { offsite } });
      writeDrill(dir, DRILL_AT);
      expect(stateAt(dir)).toBe('failing');
    });

    it('when the latest drill failed', () => {
      const dir = makeTempDir();
      writeBackup(dir, TAKEN_AT);
      writeDrill(dir, DRILL_AT, false);
      expect(readBackupStatus(dir, () => MORNING)).toEqual({ state: 'failing', lastBackupAt: TAKEN_AT, lastDrillAt: DRILL_AT, lastDrillOk: false });
    });

    it.each([
      ['not JSON', '{"ranAt": '],
      ['without ok', JSON.stringify({ ranAt: DRILL_AT })],
      ['without a time', JSON.stringify({ ok: true })],
      ['with a time that is no date', JSON.stringify({ ranAt: 'last night', ok: true })],
    ])('when the drill result is %s', (_label, text) => {
      const dir = makeTempDir();
      writeBackup(dir, TAKEN_AT);
      writeFileSync(join(dir, 'drill-latest.json'), text);
      expect(stateAt(dir)).toBe('failing');
    });

    it('when a backup error is recorded and there is no backup at all', () => {
      const dir = makeTempDir();
      writeFileSync(join(dir, 'backup-error.json'), JSON.stringify({ at: '2026-12-18T02:05:00Z', error: 'no_space_left' }));
      expect(stateAt(dir)).toBe('failing');
    });

    it('when the recorded error is as new as the newest backup, and not when it is older', () => {
      const dir = healthyDir();
      const takenAtMs = Date.parse(TAKEN_AT);
      const errorAt = (ms: number) => writeFileSync(join(dir, 'backup-error.json'), JSON.stringify({ at: new Date(ms).toISOString(), error: 'offsite_copy_failed' }));

      errorAt(takenAtMs + 60_000);
      expect(stateAt(dir)).toBe('failing');
      errorAt(takenAtMs);
      expect(stateAt(dir)).toBe('failing');
      // An error from before the newest backup was overtaken by it.
      errorAt(takenAtMs - 1);
      expect(stateAt(dir)).toBe('ok');
    });

    it.each([
      ['not JSON', 'disk full'],
      ['without a time', JSON.stringify({ error: 'pg_dump_failed' })],
      ['with a time that is no date', JSON.stringify({ at: 'yesterday', error: 'pg_dump_failed' })],
      ['empty', ''],
    ])('when the error record is %s', (_label, text) => {
      const dir = healthyDir();
      writeFileSync(join(dir, 'backup-error.json'), text);
      expect(stateAt(dir)).toBe('failing');
    });

    it('wins over stale: an old backup with a failed drill is failing', () => {
      const dir = makeTempDir();
      writeBackup(dir, TAKEN_AT);
      writeDrill(dir, DRILL_AT, false);
      expect(stateAt(dir, MORNING + 30 * DAY)).toBe('failing');
    });
  });

  it('shows no path, file name or error text of the volume: only the state, two times and the drill flag', () => {
    const dir = healthyDir();
    writeFileSync(join(dir, 'backup-error.json'), JSON.stringify({ at: '2026-12-18T03:00:00Z', error: 'made-up-secret-reason' }));
    const status = readBackupStatus(dir, () => MORNING);
    expect(Object.keys(status).sort()).toEqual(['lastBackupAt', 'lastDrillAt', 'lastDrillOk', 'state']);
    const text = JSON.stringify(status);
    for (const hidden of [dir, 'made-up-secret-reason', 'made-up-bucket', '.dump', VALID_SHA]) {
      expect(text).not.toContain(hidden);
    }
  });

  it('keeps /api/health at HTTP 200 and status ok when the backup state is failing (contracts/operations.md)', async () => {
    const dir = makeTempDir();
    writeFileSync(join(dir, 'backup-error.json'), JSON.stringify({ at: '2026-12-18T02:05:00Z', error: 'no_space_left' }));

    const checker = createHealthChecker({
      databaseUrl: 'postgres://unused',
      redisUrl: 'redis://unused',
      backupDir: dir,
      log: () => {},
      probeDatabase: async () => {},
      probeCache: async () => {},
    });
    const auth = { handler: async () => new Response(null, { status: 204 }), api: { getSession: async () => ({ response: null, headers: new Headers() }) } } as unknown as Auth;
    const app = createApp({
      runtime: 'node',
      healthChecker: checker,
      accounts: { auth, db: {} as Database, allowedOrigins: ['https://chosen8.example'], rateLimiter: {} as RateLimiter, signUp: { termsVersion: 'draft-1', privacyVersion: 'draft-1', minAccountAge: 16 } },
    });
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; backup: unknown };
    expect(body.status).toBe('ok');
    expect(body.backup).toEqual({ state: 'failing', lastBackupAt: null, lastDrillAt: null, lastDrillOk: null });
    await checker.close();
  });
});
