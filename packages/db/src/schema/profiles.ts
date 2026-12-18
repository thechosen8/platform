import { sql } from 'drizzle-orm';
import { boolean, check, index, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { user } from './auth.ts';

const at = (name: string) => timestamp(name, { withTimezone: true });

/**
 * The public face of an identity, guest or account: one row per `user` (data-model.md).
 *
 * The reference to `user` does not cascade. A `user` row is never removed (deletion makes a
 * tombstone and removes the profile itself, research.md R7), so a delete that reaches a user who
 * still has a profile is a mistake, and the database refuses it.
 */
export const profiles = pgTable(
  'profiles',
  {
    userId: text('user_id')
      .primaryKey()
      .references(() => user.id),
    /** Stored as typed; unique whatever the letter case, through the index below (FR-020). */
    handle: text('handle').notNull(),
    /** 1-32 characters after trimming; the trimming and the character rules are the platform's. */
    displayName: text('display_name'),
    /** Input to the avatar generator; the user id unless changed. */
    avatarSeed: text('avatar_seed').notNull(),
    /** Cleared on upgrade. No default: whoever writes the row says which it is. */
    isGuest: boolean('is_guest').notNull(),
    /** The next change is allowed 30 days after this (FR-021). Unset until the first change. */
    handleChangedAt: at('handle_changed_at'),
    termsVersion: text('terms_version'),
    privacyVersion: text('privacy_version'),
    termsAcceptedAt: at('terms_accepted_at'),
    ageConfirmedAt: at('age_confirmed_at'),
    /** Drives guest expiry after 90 days unused (FR-005). */
    lastSeenAt: at('last_seen_at').defaultNow().notNull(),
    /** Shown as the join date. */
    createdAt: at('created_at').defaultNow().notNull(),
  },
  (table) => [
    // Two handles that differ only in letter case cannot both exist, also when claimed at the same moment.
    uniqueIndex('profiles_handle_lower_uidx').on(sql`lower(${table.handle})`),
    // The format of FR-020, the same expression as HANDLE_PATTERN in packages/platform. The reserved
    // list and the holds are the platform's to check; this only keeps malformed text out.
    check('profiles_handle_format', sql`${table.handle} ~ '^[A-Za-z][A-Za-z0-9_-]{2,19}$'`),
    check('profiles_display_name_length', sql`char_length(${table.displayName}) BETWEEN 1 AND 32`),
    // The guest expiry looks for the oldest `last_seen_at` first, once an hour (review of PR #50, finding 9).
    index('profiles_last_seen_at_idx').on(table.lastSeenAt),
  ],
);

/**
 * A handle nobody else may take until `held_until`: released by a change or by a deletion (FR-021).
 */
export const handleHolds = pgTable(
  'handle_holds',
  {
    handleLower: text('handle_lower').primaryKey(),
    /** 90 days after the release. */
    heldUntil: at('held_until').notNull(),
    /** `changed` or `deleted`. */
    reason: text('reason').notNull(),
    /**
     * The identity that gave the handle up by changing it, which may take it back; null for a
     * deletion, whose hold is for everyone.
     */
    releasedBy: text('released_by').references(() => user.id),
  },
  (table) => [
    check('handle_holds_handle_lower_case', sql`${table.handleLower} = lower(${table.handleLower})`),
    // The reason is one of the two, and it decides whether an identity is named.
    check(
      'handle_holds_reason_owner',
      sql`(${table.reason} = 'changed' AND ${table.releasedBy} IS NOT NULL) OR (${table.reason} = 'deleted' AND ${table.releasedBy} IS NULL)`,
    ),
  ],
);
