import { rmSync } from 'node:fs';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultMigrationsFolder, readMigrationPlan, runMigrations } from '../src/migrate.ts';
import { createScratchDatabase, type ScratchDatabase } from '../src/testing/scratch-db.ts';
import { CHECK, FOREIGN_KEY, NOT_NULL, UNIQUE, migrationsUpTo, readColumns, refusal } from './helpers/schema-facts.ts';

// The accounts tables of feature 003 (tasks T009, T010) on a real PostgreSQL: the migration from
// an empty database and on top of 0000_init, and what the database itself must refuse.

const baseDatabaseUrl = process.env.DATABASE_URL;
const isCi = process.env.REQUIRE_DB_TESTS === '1';
const ACCOUNTS_TAG = '0001_accounts';

function requireBaseUrl(): string {
  if (!baseDatabaseUrl) {
    throw new Error('DATABASE_URL must be set in CI for PostgreSQL schema tests');
  }
  return baseDatabaseUrl;
}

const TIMESTAMPTZ = 'timestamp with time zone';

const EXPECTED_COLUMNS: Record<string, Record<string, string>> = {
  user: {
    id: 'text not null',
    name: 'text not null',
    email: 'text not null',
    email_verified: 'boolean not null',
    image: 'text',
    created_at: `${TIMESTAMPTZ} not null`,
    updated_at: `${TIMESTAMPTZ} not null`,
    is_anonymous: 'boolean',
    deleted_at: TIMESTAMPTZ,
  },
  session: {
    id: 'text not null',
    expires_at: `${TIMESTAMPTZ} not null`,
    token: 'text not null',
    created_at: `${TIMESTAMPTZ} not null`,
    updated_at: `${TIMESTAMPTZ} not null`,
    ip_address: 'text',
    user_agent: 'text',
    user_id: 'text not null',
  },
  account: {
    id: 'text not null',
    account_id: 'text not null',
    provider_id: 'text not null',
    user_id: 'text not null',
    access_token: 'text',
    refresh_token: 'text',
    id_token: 'text',
    access_token_expires_at: TIMESTAMPTZ,
    refresh_token_expires_at: TIMESTAMPTZ,
    scope: 'text',
    password: 'text',
    created_at: `${TIMESTAMPTZ} not null`,
    updated_at: `${TIMESTAMPTZ} not null`,
  },
  verification: {
    id: 'text not null',
    identifier: 'text not null',
    value: 'text not null',
    expires_at: `${TIMESTAMPTZ} not null`,
    created_at: `${TIMESTAMPTZ} not null`,
    updated_at: `${TIMESTAMPTZ} not null`,
  },
  profiles: {
    user_id: 'text not null',
    handle: 'text not null',
    display_name: 'text',
    avatar_seed: 'text not null',
    is_guest: 'boolean not null',
    handle_changed_at: TIMESTAMPTZ,
    terms_version: 'text',
    privacy_version: 'text',
    terms_accepted_at: TIMESTAMPTZ,
    age_confirmed_at: TIMESTAMPTZ,
    last_seen_at: `${TIMESTAMPTZ} not null`,
    created_at: `${TIMESTAMPTZ} not null`,
  },
  handle_holds: {
    handle_lower: 'text not null',
    held_until: `${TIMESTAMPTZ} not null`,
    reason: 'text not null',
    released_by: 'text',
  },
};

describe('the accounts migration (T009, T010)', () => {
  it('is one migration after 0000_init', () => {
    // Later features add their migrations after it (0002 is in matches.int.test.ts).
    expect(readMigrationPlan(defaultMigrationsFolder).slice(0, 2).map((entry) => entry.tag)).toEqual(['0000_init', ACCOUNTS_TAG]);
  });

  it.skipIf(!baseDatabaseUrl && !isCi)(
    'creates the six tables from an empty database, with the documented columns',
    async () => {
      const scratch = await createScratchDatabase(requireBaseUrl());
      const upToAccounts = migrationsUpTo(2);
      const sql = postgres(scratch.url, { max: 1, onnotice: () => {} });
      try {
        const result = await runMigrations({ databaseUrl: scratch.url, migrationsFolder: upToAccounts });
        expect(result.applied).toEqual(['0000_init', ACCOUNTS_TAG]);
        expect(await readColumns(sql)).toEqual(EXPECTED_COLUMNS);
      } finally {
        await sql.end({ timeout: 5 });
        rmSync(upToAccounts, { recursive: true, force: true });
        await scratch.drop();
      }
    },
    20_000,
  );

  it.skipIf(!baseDatabaseUrl && !isCi)(
    'applies on top of a database that already has 0000_init, and only once',
    async () => {
      const scratch = await createScratchDatabase(requireBaseUrl());
      const onlyInit = migrationsUpTo(1);
      const upToAccounts = migrationsUpTo(2);
      const sql = postgres(scratch.url, { max: 1, onnotice: () => {} });
      try {
        const before = await runMigrations({ databaseUrl: scratch.url, migrationsFolder: onlyInit });
        expect(before.applied).toEqual(['0000_init']);
        expect(await readColumns(sql)).toEqual({});

        const upgrade = await runMigrations({ databaseUrl: scratch.url, migrationsFolder: upToAccounts });
        expect(upgrade.skipped).toEqual(['0000_init']);
        expect(upgrade.applied).toEqual([ACCOUNTS_TAG]);
        expect(await readColumns(sql)).toEqual(EXPECTED_COLUMNS);

        const again = await runMigrations({ databaseUrl: scratch.url, migrationsFolder: upToAccounts });
        expect(again.applied).toEqual([]);
        expect(again.records).toHaveLength(2);
      } finally {
        await sql.end({ timeout: 5 });
        rmSync(onlyInit, { recursive: true, force: true });
        rmSync(upToAccounts, { recursive: true, force: true });
        await scratch.drop();
      }
    },
    20_000,
  );
});

const GUEST_EXPIRY_INDEX_TAG = '0004_guest_expiry_index';

describe('the guest expiry index (migration 0004; review of PR #50, finding 9)', () => {
  it('is the one migration after the preset and fault columns', () => {
    expect(readMigrationPlan(defaultMigrationsFolder).slice(3, 5).map((entry) => entry.tag)).toEqual(['0003_match_preset_fault', GUEST_EXPIRY_INDEX_TAG]);
  });

  it.skipIf(!baseDatabaseUrl && !isCi)(
    'adds only the index, on top of a database with profiles in it, and only once',
    async () => {
      const scratch = await createScratchDatabase(requireBaseUrl());
      const upTo0003 = migrationsUpTo(4);
      const upTo0004 = migrationsUpTo(5);
      const sql = postgres(scratch.url, { max: 1, onnotice: () => {} });
      try {
        await runMigrations({ databaseUrl: scratch.url, migrationsFolder: upTo0003 });
        const columns = await readColumns(sql);
        await sql`INSERT INTO "user" (id, name, email) VALUES ('made-up-user-0004', '', 'made-up-0004@example.test')`;
        await sql`INSERT INTO profiles (user_id, handle, avatar_seed, is_guest) VALUES ('made-up-user-0004', 'madeup_0004', 'made-up-user-0004', true)`;
        const upgrade = await runMigrations({ databaseUrl: scratch.url, migrationsFolder: upTo0004 });
        expect(upgrade.applied).toEqual([GUEST_EXPIRY_INDEX_TAG]);
        expect(await readColumns(sql)).toEqual(columns);
        const indexes = await sql<{ indexname: string }[]>`SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'profiles' ORDER BY indexname`;
        expect(indexes.map((row) => row.indexname)).toEqual(['profiles_handle_lower_uidx', 'profiles_last_seen_at_idx', 'profiles_pkey']);
        expect(await sql`SELECT handle FROM profiles WHERE user_id = 'made-up-user-0004'`).toEqual([{ handle: 'madeup_0004' }]);
        const again = await runMigrations({ databaseUrl: scratch.url, migrationsFolder: upTo0004 });
        expect(again.applied).toEqual([]);
      } finally {
        await sql.end({ timeout: 5 });
        rmSync(upTo0003, { recursive: true, force: true });
        rmSync(upTo0004, { recursive: true, force: true });
        await scratch.drop();
      }
    },
    20_000,
  );
});

describe.skipIf(!baseDatabaseUrl && !isCi)('what the database refuses (T009, T010)', () => {
  let scratch: ScratchDatabase;
  let sql: postgres.Sql;
  let counter = 0;

  /** Inserts a user the way the library would, and returns its id. */
  async function addUser(): Promise<string> {
    counter += 1;
    const id = `user-fixture-${counter}`;
    await sql`INSERT INTO "user" (id, name, email) VALUES (${id}, '', ${`${id}@placeholder.invalid`})`;
    return id;
  }

  async function addProfile(userId: string, handle: string): Promise<void> {
    await sql`INSERT INTO profiles (user_id, handle, avatar_seed, is_guest) VALUES (${userId}, ${handle}, ${userId}, false)`;
  }

  beforeAll(async () => {
    scratch = await createScratchDatabase(requireBaseUrl());
    await runMigrations({ databaseUrl: scratch.url });
    sql = postgres(scratch.url, { max: 1, onnotice: () => {} });
  }, 20_000);

  afterAll(async () => {
    await sql.end({ timeout: 5 });
    await scratch.drop();
  });

  it('refuses a second handle that differs only in letter case, and keeps the first as typed', async () => {
    const first = await addUser();
    const second = await addUser();
    await addProfile(first, 'Lumen_Fox');
    expect(await refusal(() => addProfile(second, 'lumen_fox'))).toEqual({ code: UNIQUE, constraint: 'profiles_handle_lower_uidx' });
    expect(await refusal(() => addProfile(second, 'LUMEN_FOX'))).toEqual({ code: UNIQUE, constraint: 'profiles_handle_lower_uidx' });
    const rows = await sql<{ handle: string }[]>`SELECT handle FROM profiles WHERE lower(handle) = 'lumen_fox'`;
    expect(rows.map((row) => row.handle)).toEqual(['Lumen_Fox']);
  });

  it('refuses changing a handle to another profile\'s handle in a different case', async () => {
    const first = await addUser();
    const second = await addUser();
    await addProfile(first, 'amber-owl');
    await addProfile(second, 'quiet-heron');
    const outcome = await refusal(() => sql`UPDATE profiles SET handle = 'Amber-Owl' WHERE user_id = ${second}`);
    expect(outcome).toEqual({ code: UNIQUE, constraint: 'profiles_handle_lower_uidx' });
  });

  it('refuses a profile without a user, and a second profile for one user', async () => {
    expect((await refusal(() => addProfile('no-such-user', 'orphan_one'))).code).toBe(FOREIGN_KEY);
    const user = await addUser();
    await addProfile(user, 'single_one');
    expect((await refusal(() => addProfile(user, 'single_two'))).code).toBe(UNIQUE);
  });

  it('refuses a handle outside the format, whatever wrote it', async () => {
    for (const handle of ['ab', '9lives', 'has space', 'a'.repeat(21), 'tilde~x', 'é-accent', '']) {
      const user = await addUser();
      expect(await refusal(() => addProfile(user, handle)), handle).toEqual({ code: CHECK, constraint: 'profiles_handle_format' });
    }
    const guest = await addUser();
    await sql`INSERT INTO profiles (user_id, handle, avatar_seed, is_guest) VALUES (${guest}, 'guest-7k2m9x', ${guest}, true)`;
  });

  it('refuses a display name that is empty or longer than 32 characters', async () => {
    const user = await addUser();
    await addProfile(user, 'named_one');
    for (const name of ['', 'x'.repeat(33)]) {
      const outcome = await refusal(() => sql`UPDATE profiles SET display_name = ${name} WHERE user_id = ${user}`);
      expect(outcome, `"${name}"`).toEqual({ code: CHECK, constraint: 'profiles_display_name_length' });
    }
    await sql`UPDATE profiles SET display_name = ${'x'.repeat(32)} WHERE user_id = ${user}`;
  });

  it('refuses a profile without the fields the model requires', async () => {
    const user = await addUser();
    expect((await refusal(() => sql`INSERT INTO profiles (user_id, handle, is_guest) VALUES (${user}, 'no_seed', false)`)).code).toBe(NOT_NULL);
    expect((await refusal(() => sql`INSERT INTO profiles (user_id, handle, avatar_seed) VALUES (${user}, 'no_flag', ${user})`)).code).toBe(NOT_NULL);
  });

  it('refuses removing a user who still has a profile, so a stray delete cannot drop an identity', async () => {
    const user = await addUser();
    await addProfile(user, 'kept_one');
    expect((await refusal(() => sql`DELETE FROM "user" WHERE id = ${user}`)).code).toBe(FOREIGN_KEY);
    expect(await sql`SELECT 1 FROM profiles WHERE user_id = ${user}`).toHaveLength(1);
  });

  it('refuses two users with one email, and a user without email or name', async () => {
    const user = await addUser();
    const duplicate = await refusal(
      () => sql`INSERT INTO "user" (id, name, email) VALUES ('dup-fixture', '', ${`${user}@placeholder.invalid`})`,
    );
    expect(duplicate.code).toBe(UNIQUE);
    expect((await refusal(() => sql`INSERT INTO "user" (id, name) VALUES ('no-email-fixture', '')`)).code).toBe(NOT_NULL);
    expect((await refusal(() => sql`INSERT INTO "user" (id, email) VALUES ('no-name-fixture', 'n@chosen8.example')`)).code).toBe(NOT_NULL);
  });

  it('refuses an email with a capital letter, so one address cannot be stored twice in two cases', async () => {
    const mixed = await refusal(() => sql`INSERT INTO "user" (id, name, email) VALUES ('case-fixture-1', '', 'Mixed.Case@chosen8.example')`);
    expect(mixed).toEqual({ code: CHECK, constraint: 'user_email_lower_case' });
    await sql`INSERT INTO "user" (id, name, email) VALUES ('case-fixture-2', '', 'mixed.case@chosen8.example')`;
    const changed = await refusal(() => sql`UPDATE "user" SET email = 'MIXED.case@chosen8.example' WHERE id = 'case-fixture-2'`);
    expect(changed).toEqual({ code: CHECK, constraint: 'user_email_lower_case' });
    const [row] = await sql<{ email: string }[]>`SELECT email FROM "user" WHERE id = 'case-fixture-2'`;
    expect(row?.email).toBe('mixed.case@chosen8.example');
  });

  it('refuses a session or a sign-in method without a user, and two sessions with one token', async () => {
    const later = new Date(Date.now() + 60_000);
    const orphanSession = await refusal(
      () => sql`INSERT INTO session (id, expires_at, token, updated_at, user_id) VALUES ('s-orphan', ${later}, 'fixture-token-orphan', now(), 'no-such-user')`,
    );
    expect(orphanSession.code).toBe(FOREIGN_KEY);
    const orphanAccount = await refusal(
      () => sql`INSERT INTO account (id, account_id, provider_id, user_id, updated_at) VALUES ('a-orphan', 'x', 'credential', 'no-such-user', now())`,
    );
    expect(orphanAccount.code).toBe(FOREIGN_KEY);

    const user = await addUser();
    await sql`INSERT INTO session (id, expires_at, token, updated_at, user_id) VALUES ('s-one', ${later}, 'fixture-token-same', now(), ${user})`;
    const sameToken = await refusal(
      () => sql`INSERT INTO session (id, expires_at, token, updated_at, user_id) VALUES ('s-two', ${later}, 'fixture-token-same', now(), ${user})`,
    );
    expect(sameToken.code).toBe(UNIQUE);
  });

  it('refuses one provider account linked to two users', async () => {
    const first = await addUser();
    const second = await addUser();
    await sql`INSERT INTO account (id, account_id, provider_id, user_id, updated_at) VALUES ('a-first', 'provider-user-1', 'discord', ${first}, now())`;
    const outcome = await refusal(
      () => sql`INSERT INTO account (id, account_id, provider_id, user_id, updated_at) VALUES ('a-second', 'provider-user-1', 'discord', ${second}, now())`,
    );
    expect(outcome).toEqual({ code: UNIQUE, constraint: 'account_provider_account_uidx' });
    // The same id at another provider is another account.
    await sql`INSERT INTO account (id, account_id, provider_id, user_id, updated_at) VALUES ('a-third', 'provider-user-1', 'google', ${second}, now())`;
  });

  it('holds a handle once, in lower case, for a known reason and a known identity', async () => {
    const user = await addUser();
    const until = new Date(Date.now() + 90 * 86_400_000);
    await sql`INSERT INTO handle_holds (handle_lower, held_until, reason, released_by) VALUES ('old_name', ${until}, 'changed', ${user})`;
    await sql`INSERT INTO handle_holds (handle_lower, held_until, reason) VALUES ('gone_name', ${until}, 'deleted')`;

    const twice = await refusal(() => sql`INSERT INTO handle_holds (handle_lower, held_until, reason) VALUES ('old_name', ${until}, 'deleted')`);
    expect(twice.code).toBe(UNIQUE);
    const mixedCase = await refusal(() => sql`INSERT INTO handle_holds (handle_lower, held_until, reason) VALUES ('Mixed_Case', ${until}, 'deleted')`);
    expect(mixedCase).toEqual({ code: CHECK, constraint: 'handle_holds_handle_lower_case' });
    const otherReason = await refusal(() => sql`INSERT INTO handle_holds (handle_lower, held_until, reason) VALUES ('other_name', ${until}, 'expired')`);
    expect(otherReason).toEqual({ code: CHECK, constraint: 'handle_holds_reason_owner' });
    const unknownOwner = await refusal(
      () => sql`INSERT INTO handle_holds (handle_lower, held_until, reason, released_by) VALUES ('third_name', ${until}, 'changed', 'no-such-user')`,
    );
    expect(unknownOwner.code).toBe(FOREIGN_KEY);
    // A change always names who released the handle; a deletion never does (data-model.md).
    const changeWithoutOwner = await refusal(() => sql`INSERT INTO handle_holds (handle_lower, held_until, reason) VALUES ('fourth_name', ${until}, 'changed')`);
    expect(changeWithoutOwner).toEqual({ code: CHECK, constraint: 'handle_holds_reason_owner' });
    const deletionWithOwner = await refusal(
      () => sql`INSERT INTO handle_holds (handle_lower, held_until, reason, released_by) VALUES ('fifth_name', ${until}, 'deleted', ${user})`,
    );
    expect(deletionWithOwner).toEqual({ code: CHECK, constraint: 'handle_holds_reason_owner' });
  });

  it('has an index on profiles.last_seen_at, which the guest expiry reads by (review of PR #50, finding 9)', async () => {
    const rows = await sql<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'profiles_last_seen_at_idx'`;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.indexdef).toContain('profiles USING btree (last_seen_at)');
  });
});
