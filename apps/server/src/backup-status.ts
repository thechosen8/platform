import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export type BackupState = 'ok' | 'stale' | 'failing';

export interface BackupStatus {
  readonly state: BackupState;
  /** `takenAt` of the newest backup that is whole: a readable manifest with its dump. */
  readonly lastBackupAt: string | null;
  readonly lastDrillAt: string | null;
  readonly lastDrillOk: boolean | null;
}

/** A backup older than this is stale (FR-031). */
const BACKUP_STALE_MS = 26 * 60 * 60 * 1000;
/** The drill runs weekly; a result older than this means it has stopped running. */
const DRILL_STALE_MS = 8 * 24 * 60 * 60 * 1000;
const SHA256_RE = /^[0-9a-f]{64}$/;
/** A manifest's file name: `takenAt` without its colons. No other JSON file is a manifest. */
const MANIFEST_NAME_RE = /^(\d{4}-\d{2}-\d{2}T\d{6}Z)\.json$/;

const DRILL_FILE = 'drill-latest.json';
const ERROR_FILE = 'backup-error.json';

/** What a file holds: nothing there, something that cannot be used, or the parsed JSON object. */
type Read = { readonly kind: 'absent' } | { readonly kind: 'unreadable' } | { readonly kind: 'object'; readonly value: Record<string, unknown> };

function isMissing(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'ENOENT';
}

function readJsonObject(filePath: string): Read {
  let text: string;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (err) {
    return isMissing(err) ? { kind: 'absent' } : { kind: 'unreadable' };
  }
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) return { kind: 'unreadable' };
    return { kind: 'object', value: value as Record<string, unknown> };
  } catch {
    return { kind: 'unreadable' };
  }
}

function timestampMs(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function isFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

interface Manifest {
  readonly takenAt: string;
  readonly takenAtMs: number;
  readonly checksumValid: boolean;
  readonly offsiteCopied: boolean;
}

/**
 * A whole backup: a manifest that parses, is named after its own `takenAt`, and whose dump file
 * is there. Anything less is `null`.
 */
function readManifest(backupDir: string, stem: string): Manifest | null {
  const read = readJsonObject(join(backupDir, `${stem}.json`));
  if (read.kind !== 'object') return null;
  const { takenAt, file, sha256, offsite } = read.value;
  const takenAtMs = timestampMs(takenAt);
  if (typeof takenAt !== 'string' || takenAtMs === null) return null;
  if (takenAt.replaceAll(':', '') !== stem) return null;
  if (file !== `${stem}.dump` || !isFile(join(backupDir, file))) return null;
  const copiedAt = typeof offsite === 'object' && offsite !== null ? (offsite as { copiedAt?: unknown }).copiedAt : undefined;
  return {
    takenAt,
    takenAtMs,
    checksumValid: typeof sha256 === 'string' && SHA256_RE.test(sha256),
    offsiteCopied: timestampMs(copiedAt) !== null,
  };
}

/**
 * The backup state for the health endpoint, from the read-only backup volume
 * (specs/001-foundation/data-model.md, BackupStatus).
 *
 * `failing`, when any of these holds:
 * - the volume cannot be listed;
 * - the newest manifest is not a whole backup (unreadable, or its dump is missing);
 * - its checksum is not a SHA-256, or it has no off-server copy (FR-027);
 * - `backup-error.json` cannot be read, or is as new as the newest backup, or there is no backup;
 * - the latest drill result cannot be read, or says the drill failed.
 *
 * Otherwise `stale`, when there is no backup, the newest is older than 26 hours, no drill has
 * run yet, or the latest drill is older than 8 days. Otherwise `ok`.
 */
export function readBackupStatus(backupDir: string, now: () => number = () => Date.now()): BackupStatus {
  let failing = false;
  let stale = false;

  // The latest drill.
  let lastDrillAt: string | null = null;
  let lastDrillOk: boolean | null = null;
  const drill = readJsonObject(join(backupDir, DRILL_FILE));
  if (drill.kind === 'unreadable') {
    failing = true;
  } else if (drill.kind === 'absent') {
    stale = true;
  } else {
    const ranAtMs = timestampMs(drill.value.ranAt);
    if (typeof drill.value.ranAt !== 'string' || ranAtMs === null || typeof drill.value.ok !== 'boolean') {
      failing = true;
    } else {
      lastDrillAt = drill.value.ranAt;
      lastDrillOk = drill.value.ok;
      if (!drill.value.ok) failing = true;
      if (now() - ranAtMs > DRILL_STALE_MS) stale = true;
    }
  }

  // The manifests, newest first. A missing directory is a volume nothing has been written to.
  let stems: string[] = [];
  try {
    stems = readdirSync(backupDir)
      .map((name) => MANIFEST_NAME_RE.exec(name)?.[1])
      .filter((stem): stem is string => stem !== undefined)
      .sort()
      .reverse();
  } catch (err) {
    if (!isMissing(err)) failing = true;
  }

  const newestStem = stems[0];
  const newest = newestStem === undefined ? null : readManifest(backupDir, newestStem);
  let lastGood = newest;
  if (newestStem === undefined) {
    stale = true;
  } else if (newest === null) {
    failing = true;
    // The age of the last good backup is still reported (FR-016).
    for (const stem of stems.slice(1)) {
      lastGood = readManifest(backupDir, stem);
      if (lastGood !== null) break;
    }
  } else {
    if (!newest.checksumValid) failing = true;
    if (!newest.offsiteCopied) failing = true;
    if (now() - newest.takenAtMs > BACKUP_STALE_MS) stale = true;
  }

  // The record of the latest failed backup run; a later good backup removes it.
  const error = readJsonObject(join(backupDir, ERROR_FILE));
  if (error.kind === 'unreadable') {
    failing = true;
  } else if (error.kind === 'object') {
    const atMs = timestampMs(error.value.at);
    if (atMs === null || newest === null || atMs >= newest.takenAtMs) failing = true;
  }

  return {
    state: failing ? 'failing' : stale ? 'stale' : 'ok',
    lastBackupAt: lastGood?.takenAt ?? null,
    lastDrillAt,
    lastDrillOk,
  };
}
