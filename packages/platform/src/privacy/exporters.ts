import type { Database } from '@chosen8/db/client';
import { account, profiles, session, user } from '@chosen8/db/schema';
import { asc, eq, sql } from 'drizzle-orm';
import { realEmailOrNull } from '../auth/placeholder.ts';

// The data export (spec FR-026, SC-007; tasks T061; data-model.md "Exports registry").
//
// Every feature that stores personal data registers an exporter: the name of its section and a
// function that reads that section for one user id. The export asks each, by the user id of the
// session that asked and by nothing else, and puts the answers under `sections`. This feature
// registers four: `account`, `profile`, `signInMethods` and `sessions`. Later features add theirs
// to the registry the server builds, without changing this file.
//
// What never goes in: a password hash, a provider's tokens, a session's token or id. Each 003
// exporter names the columns it reads, so a column added later is not exported by accident; and
// a placeholder address is "no email" (research.md D5), exported as null.

/** One feature's part of the export. */
export interface Exporter {
  /** Its key under `sections`: unique in the registry, a letter followed by letters and digits. */
  readonly section: string;
  /** The section's data for `userId`, read by that id and nothing else. It must be JSON. */
  readonly collect: (db: Database, userId: string) => Promise<unknown>;
}

/** What an exporter gives back (data-model.md). */
export interface ExportSection {
  readonly section: string;
  readonly data: unknown;
}

/** The file a player downloads (contracts/http-api.md section 2, `GET /api/me/export`). */
export interface DataExport {
  readonly exportedAt: string;
  readonly userId: string;
  readonly sections: Readonly<Record<string, unknown>>;
}

export interface ExportRegistry {
  /** Adds an exporter; a section name that is taken, or not a plain name, is refused. */
  register(exporter: Exporter): void;
  /** The section names, in the order they are exported. */
  sections(): readonly string[];
  /** Every section for `userId`, read in one transaction so the parts agree with each other. */
  collect(db: Database, userId: string): Promise<ExportSection[]>;
}

const SECTION = /^[a-z][A-Za-z0-9]{0,63}$/;

const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString());

/** `account`: the address (null when it is a placeholder), whether it is confirmed, and when the identity was made. */
export const accountExporter: Exporter = {
  section: 'account',
  async collect(db, userId) {
    const [row] = await db.select({ email: user.email, emailVerified: user.emailVerified, createdAt: user.createdAt }).from(user).where(eq(user.id, userId));
    if (row === undefined) return null;
    const email = realEmailOrNull(row.email);
    return { email, emailVerified: email !== null && row.emailVerified, createdAt: iso(row.createdAt) };
  },
};

/** `profile`: every column of the identity's `profiles` row, or null when it has none. */
export const profileExporter: Exporter = {
  section: 'profile',
  async collect(db, userId) {
    const [row] = await db
      .select({
        userId: profiles.userId,
        handle: profiles.handle,
        displayName: profiles.displayName,
        avatarSeed: profiles.avatarSeed,
        isGuest: profiles.isGuest,
        handleChangedAt: profiles.handleChangedAt,
        termsVersion: profiles.termsVersion,
        privacyVersion: profiles.privacyVersion,
        termsAcceptedAt: profiles.termsAcceptedAt,
        ageConfirmedAt: profiles.ageConfirmedAt,
        lastSeenAt: profiles.lastSeenAt,
        createdAt: profiles.createdAt,
      })
      .from(profiles)
      .where(eq(profiles.userId, userId));
    if (row === undefined) return null;
    return {
      ...row,
      handleChangedAt: iso(row.handleChangedAt),
      termsAcceptedAt: iso(row.termsAcceptedAt),
      ageConfirmedAt: iso(row.ageConfirmedAt),
      lastSeenAt: iso(row.lastSeenAt),
      createdAt: iso(row.createdAt),
    };
  },
};

/** `signInMethods`: the provider (`credential`, `google`, `discord`) and the provider's id for the person. No password, no token. */
export const signInMethodsExporter: Exporter = {
  section: 'signInMethods',
  async collect(db, userId) {
    const rows = await db
      .select({ provider: account.providerId, providerAccountId: account.accountId })
      .from(account)
      .where(eq(account.userId, userId))
      .orderBy(asc(account.createdAt), asc(account.id));
    return rows;
  },
};

/** `sessions`: every stored session, run out or not: when it was made, when it ends, its address and browser. No token, no id. */
export const sessionsExporter: Exporter = {
  section: 'sessions',
  async collect(db, userId) {
    const rows = await db
      .select({ createdAt: session.createdAt, expiresAt: session.expiresAt, ipAddress: session.ipAddress, userAgent: session.userAgent })
      .from(session)
      .where(eq(session.userId, userId))
      .orderBy(asc(session.createdAt), asc(session.id));
    return rows.map((row) => ({
      createdAt: iso(row.createdAt),
      expiresAt: iso(row.expiresAt),
      ipAddress: row.ipAddress === '' ? null : row.ipAddress,
      userAgent: row.userAgent === '' ? null : row.userAgent,
    }));
  },
};

/** The four sections of this feature (data-model.md "Exports registry"). */
export const ACCOUNTS_EXPORTERS: readonly Exporter[] = [accountExporter, profileExporter, signInMethodsExporter, sessionsExporter];

/** A registry holding `exporters` (this feature's four unless given); later features `register` theirs. */
export function createExportRegistry(exporters: readonly Exporter[] = ACCOUNTS_EXPORTERS): ExportRegistry {
  const registered: Exporter[] = [];
  const registry: ExportRegistry = {
    register(exporter) {
      if (typeof exporter.section !== 'string' || !SECTION.test(exporter.section)) throw new RangeError('export registry: a section name is a letter followed by up to 63 letters and digits');
      if (registered.some((entry) => entry.section === exporter.section)) throw new RangeError(`export registry: the section "${exporter.section}" is registered already`);
      if (typeof exporter.collect !== 'function') throw new TypeError('export registry: an exporter needs a collect function');
      registered.push(exporter);
    },
    sections: () => registered.map((entry) => entry.section),
    async collect(db, userId) {
      const order = [...registered];
      return db.transaction(async () => {
        // One snapshot for every section, read only: a session made or a handle changed while the
        // export runs shows in all parts or in none.
        await db.execute(sql`set transaction isolation level repeatable read, read only`);
        const parts: ExportSection[] = [];
        // One after the other: they share the transaction's one connection.
        for (const exporter of order) parts.push({ section: exporter.section, data: await exporter.collect(db, userId) });
        return parts;
      });
    },
  };
  for (const exporter of exporters) registry.register(exporter);
  return registry;
}

/** The export of `userId`: every registered section, with the time it was made. */
export async function buildExport(db: Database, registry: ExportRegistry, userId: string, exportedAt: Date): Promise<DataExport> {
  const parts = await registry.collect(db, userId);
  return { exportedAt: exportedAt.toISOString(), userId, sections: Object.fromEntries(parts.map((part) => [part.section, part.data])) };
}
