import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type BackupState = 'ok' | 'stale' | 'failing';

export interface BackupStatus {
  readonly state: BackupState;
  readonly lastBackupAt: string | null;
  readonly lastDrillAt: string | null;
  readonly lastDrillOk: boolean | null;
}

interface BackupManifest {
  readonly takenAt?: unknown;
  readonly sha256?: unknown;
  readonly offsite?: unknown;
}

interface DrillResult {
  readonly ranAt?: unknown;
  readonly ok?: unknown;
}

interface BackupErrorRecord {
  readonly at?: unknown;
}

const STALE_THRESHOLD_MS = 26 * 60 * 60 * 1000;
const SHA256_RE = /^[0-9a-f]{64}$/;

function readJsonFile<T>(filePath: string): T | null {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function isManifestFile(name: string): boolean {
  return (
    name.endsWith('.json') &&
    !name.startsWith('drill-') &&
    name !== 'backup-error.json'
  );
}

function parseTimestampMs(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Computes derived BackupStatus from the read-only backup volume according to
 * specs/001-foundation/data-model.md and contracts/operations.md.
 */
export function readBackupStatus(
  backupDir: string,
  now: () => number = () => Date.now(),
): BackupStatus {
  const drill = readJsonFile<DrillResult>(join(backupDir, 'drill-latest.json'));
  const lastDrillAt = typeof drill?.ranAt === 'string' ? drill.ranAt : null;
  const lastDrillOk = typeof drill?.ok === 'boolean' ? drill.ok : null;

  const errorRec = readJsonFile<BackupErrorRecord>(join(backupDir, 'backup-error.json'));
  const errorAtMs = parseTimestampMs(errorRec?.at);

  let latestManifest: BackupManifest | null = null;
  let latestTakenAtMs = -1;

  if (existsSync(backupDir)) {
    try {
      const files = readdirSync(backupDir).filter(isManifestFile).sort();
      for (const file of files) {
        const manifest = readJsonFile<BackupManifest>(join(backupDir, file));
        const ts = parseTimestampMs(manifest?.takenAt);
        if (manifest && ts !== null && ts >= latestTakenAtMs) {
          latestTakenAtMs = ts;
          latestManifest = manifest;
        }
      }
    } catch {
      return {
        state: 'failing',
        lastBackupAt: null,
        lastDrillAt,
        lastDrillOk,
      };
    }
  }

  const lastBackupAt =
    latestManifest && typeof latestManifest.takenAt === 'string'
      ? latestManifest.takenAt
      : null;

  // Failing takes precedence: failed drill, recorded backup error newer than
  // latest backup (or with no backup), invalid checksum, or missing offsite copy (FR-027).
  if (lastDrillOk === false) {
    return { state: 'failing', lastBackupAt, lastDrillAt, lastDrillOk };
  }

  if (errorRec !== null && (latestTakenAtMs < 0 || (errorAtMs !== null && errorAtMs >= latestTakenAtMs))) {
    return { state: 'failing', lastBackupAt, lastDrillAt, lastDrillOk };
  }

  if (latestManifest === null || latestTakenAtMs < 0) {
    return { state: 'stale', lastBackupAt: null, lastDrillAt, lastDrillOk };
  }

  const hasValidChecksum =
    typeof latestManifest.sha256 === 'string' && SHA256_RE.test(latestManifest.sha256);
  if (!hasValidChecksum) {
    return { state: 'failing', lastBackupAt, lastDrillAt, lastDrillOk };
  }

  const hasOffsite =
    latestManifest.offsite !== null &&
    latestManifest.offsite !== undefined &&
    typeof latestManifest.offsite === 'object';
  if (!hasOffsite) {
    return { state: 'failing', lastBackupAt, lastDrillAt, lastDrillOk };
  }

  const ageMs = now() - latestTakenAtMs;
  if (ageMs > STALE_THRESHOLD_MS) {
    return { state: 'stale', lastBackupAt, lastDrillAt, lastDrillOk };
  }

  if (lastDrillOk !== true) {
    return { state: 'stale', lastBackupAt, lastDrillAt, lastDrillOk };
  }

  return { state: 'ok', lastBackupAt, lastDrillAt, lastDrillOk };
}
