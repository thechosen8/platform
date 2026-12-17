import { sql } from 'drizzle-orm';
import { boolean, check, index, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

// The four tables of the authentication library (Better Auth 1.7.30) for our configuration: its
// core tables plus the anonymous plugin's `user.is_anonymous`. They follow what the library's own
// Drizzle generator writes for PostgreSQL (`@better-auth/drizzle-adapter`
// `dist/generate-drizzle-schema-*.mjs`): the property names are the library's field names, which
// is how its adapter addresses a column, and the database names are their snake_case forms.
//
// Four things differ from the generator, all on purpose:
//   - every timestamp is `timestamptz` (data-model.md), where the generator writes `timestamp`;
//   - `user.deleted_at` is the platform's own column: the tombstone mark (research.md R7, D3);
//   - `account` has a unique index on provider and provider account id (data-model.md);
//   - `user.email` is checked to be in lower case. The library lower-cases every address it
//     writes and looks a user up by that form; the check holds the platform's own writes (the
//     upgrade, the deletion placeholder) to the same rule, so one address cannot exist twice.
//
// `packages/platform/test/auth/schema-parity.test.ts` compares these tables with what the
// installed library reports, so a library upgrade that changes a field fails a test.
//
// Never read `session.token`, `account.password` or the provider tokens into a log line, an error
// body or an export.

const at = (name: string) => timestamp(name, { withTimezone: true });

export const user = pgTable(
  'user',
  {
  /** The stable identity every other table refers to. It never changes, also not on a guest's upgrade (SC-001). */
  id: text('id').primaryKey(),
  /** Not shown publicly. An empty string for a guest and after deletion (research.md D5). */
  name: text('name').notNull(),
  /** A real address, or a unique placeholder at `placeholder.invalid` that counts as "no email" (research.md D5). Always in lower case. */
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').default(false).notNull(),
  /** The library's field; the platform stores nothing in it (avatars are generated, FR-024). */
  image: text('image'),
  createdAt: at('created_at').defaultNow().notNull(),
  updatedAt: at('updated_at')
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
  /** Set by the anonymous plugin for a guest; cleared by the platform on upgrade. */
  isAnonymous: boolean('is_anonymous').default(false),
  /** The platform's column. Set on deletion; the row stays as a tombstone so records that refer to it stay intact. */
  deletedAt: at('deleted_at'),
  },
  (table) => [check('user_email_lower_case', sql`${table.email} = lower(${table.email})`)],
);

export const session = pgTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: at('expires_at').notNull(),
    /** Stored as it is (research.md A5). A cookie or bearer token carries it with a signature; never exported, never logged. */
    token: text('token').notNull().unique(),
    createdAt: at('created_at').defaultNow().notNull(),
    updatedAt: at('updated_at')
      .$onUpdate(() => new Date())
      .notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (table) => [index('session_userId_idx').on(table.userId)],
);

/** One row per sign-in method of an identity: `credential`, `google`, `discord`. */
export const account = pgTable(
  'account',
  {
    id: text('id').primaryKey(),
    /** The provider's id for the person; for `credential` the user id. */
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: at('access_token_expires_at'),
    refreshTokenExpiresAt: at('refresh_token_expires_at'),
    scope: text('scope'),
    /** A slow salted hash, on `credential` rows only (FR-007). */
    password: text('password'),
    createdAt: at('created_at').defaultNow().notNull(),
    updatedAt: at('updated_at')
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index('account_userId_idx').on(table.userId),
    // The platform's addition: one provider account belongs to one identity (FR-019).
    uniqueIndex('account_provider_account_uidx').on(table.providerId, table.accountId),
  ],
);

/** Single-use tokens for email verification, email change and password reset. */
export const verification = pgTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: at('expires_at').notNull(),
    createdAt: at('created_at').defaultNow().notNull(),
    updatedAt: at('updated_at')
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [index('verification_identifier_idx').on(table.identifier)],
);
