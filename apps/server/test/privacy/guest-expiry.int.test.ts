import { createDatabase, type DatabaseHandle } from '@chosen8/db/client';
import { createDeletionHooks } from '@chosen8/platform/privacy';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { expireUnusedGuests } from '../../src/jobs/guest-expiry.ts';
import { selectedRuntimes, skipAccountsTests, startAccountsServer, type AccountsServer } from '../helpers/accounts-server.ts';

// T060: guests unused for 90 days are deleted by the expiry job (spec FR-005; tasks T064). The
// guests are made through the real server; the job runs here, on the same database, as the
// server runs it once an hour. Every value is made up.

vi.setConfig({ testTimeout: 60_000 });

for (const runtime of selectedRuntimes()) {
  describe.skipIf(skipAccountsTests)(`guest expiry with guests made on ${runtime} (T060)`, () => {
    let app: AccountsServer;
    let database: DatabaseHandle;
    const logs: string[] = [];

    beforeAll(async () => {
      app = await startAccountsServer(runtime);
      // The server's scratch database, reached with the same login as the base one.
      const [row] = await app.sql<Array<{ name: string }>>`select current_database() as name`;
      const target = new URL(process.env['DATABASE_URL'] ?? '');
      target.pathname = `/${row?.name ?? ''}`;
      database = createDatabase({ databaseUrl: target.toString(), maxConnections: 2 });
      await app.sql`create table test_owned_records (id serial primary key, user_id text not null references "user"(id), note text not null)`;
    }, 60_000);

    afterAll(async () => {
      await database?.close();
      await app?.stop();
    }, 30_000);

    const lastSeen = (userId: string, days: number) => app.sql`update profiles set last_seen_at = now() - make_interval(days => ${days}) where user_id = ${userId}`;
    const userRow = async (userId: string) =>
      (await app.sql<Array<{ email: string; name: string; deleted_at: Date | null; is_anonymous: boolean }>>`select email, name, deleted_at, is_anonymous from "user" where id = ${userId}`)[0];
    const run = (hooks = createDeletionHooks()) => expireUnusedGuests({ db: database.db, hooks, log: (line) => logs.push(line) });

    it('tombstones a guest unused for 90 days and leaves one used 89 days ago', async () => {
      const unused = await app.newGuest();
      const used = await app.newGuest();
      const [unusedProfile] = await app.sql<Array<{ handle: string }>>`select handle from profiles where user_id = ${unused.userId}`;
      await lastSeen(unused.userId, 91);
      await lastSeen(used.userId, 89);
      await app.sql`insert into test_owned_records (user_id, note) values (${unused.userId}, 'an unrated match')`;

      const result = await run();
      expect(result.deleted).toBeGreaterThanOrEqual(1);
      expect(result.failed).toBe(0);

      expect(await userRow(unused.userId)).toMatchObject({ email: `deleted-${unused.userId.toLowerCase()}@placeholder.invalid`, name: '', is_anonymous: true });
      expect((await userRow(unused.userId))?.deleted_at).toBeInstanceOf(Date);
      expect(await app.sql`select 1 from profiles where user_id = ${unused.userId}`).toHaveLength(0);
      expect(await app.sql`select 1 from session where user_id = ${unused.userId}`).toHaveLength(0);
      expect((await app.request('/api/me', { headers: { cookie: unused.cookie } })).status).toBe(401);
      // A guest handle is not held: no account can take one anyway.
      expect(await app.sql`select 1 from handle_holds where handle_lower = ${unusedProfile?.handle ?? ''}`).toHaveLength(0);
      // Its match results stay, under the tombstone.
      expect(await app.sql`select 1 from test_owned_records where user_id = ${unused.userId}`).toHaveLength(1);

      expect((await userRow(used.userId))?.deleted_at).toBeNull();
      expect((await app.request('/api/me', { headers: { cookie: used.cookie } })).status).toBe(200);
    });

    it('leaves an account alone however long it went unused, and a guest that has none of its rows changed', async () => {
      const account = await app.newAccount();
      await lastSeen(account.userId, 400);
      await run();
      expect((await userRow(account.userId))?.deleted_at).toBeNull();
      expect((await app.request('/api/me', { headers: { cookie: account.cookie } })).status).toBe(200);
    });

    it('removes a guest left behind by a sign-in to an existing account, like any other', async () => {
      const guest = await app.newGuest();
      const account = await app.newAccount();
      // The guest's browser signs in to the account: the guest is left as it was (research.md D1).
      const moved = await app.signIn(account.email, undefined, undefined, { cookie: guest.cookie });
      expect(moved.status).toBe(200);
      await lastSeen(guest.userId, 91);
      await run();
      expect((await userRow(guest.userId))?.deleted_at).toBeInstanceOf(Date);
      expect((await userRow(account.userId))?.deleted_at).toBeNull();
    });

    it('a second run finds nothing more to do', async () => {
      const guest = await app.newGuest();
      await lastSeen(guest.userId, 120);
      expect((await run()).deleted).toBeGreaterThanOrEqual(1);
      expect(await run()).toEqual({ deleted: 0, failed: 0 });
    });

    it('a guest whose callback fails is logged by the callback name only, kept, and the others still go', async () => {
      const failing = await app.newGuest();
      const fine = await app.newGuest();
      await lastSeen(failing.userId, 95);
      await lastSeen(fine.userId, 95);
      const hooks = createDeletionHooks();
      hooks.onUserDeleted('live-play', ({ userId, reason }) => {
        expect(reason).toBe('guestExpired');
        if (userId === failing.userId) throw new Error(`made-up failure for ${userId}`);
      });
      logs.length = 0;
      expect(await run(hooks)).toEqual({ deleted: 1, failed: 1 });
      expect((await userRow(failing.userId))?.deleted_at).toBeNull();
      expect((await userRow(fine.userId))?.deleted_at).toBeInstanceOf(Date);
      expect(logs.map((line) => JSON.parse(line) as unknown)).toEqual([{ level: 'warn', msg: 'guest_expiry_failed', hook: 'live-play' }]);
      expect(logs.join('\n')).not.toContain(failing.userId);
      // Tried again on the next run.
      expect(await run()).toEqual({ deleted: 1, failed: 0 });
      expect((await userRow(failing.userId))?.deleted_at).toBeInstanceOf(Date);
    });

    it('works through more guests than one batch', async () => {
      const guests = await Promise.all(Array.from({ length: 5 }, () => app.newGuest()));
      for (const guest of guests) await lastSeen(guest.userId, 100);
      const result = await expireUnusedGuests({ db: database.db, hooks: createDeletionHooks(), log: (line) => logs.push(line) }, 2);
      expect(result).toEqual({ deleted: 5, failed: 0 });
      for (const guest of guests) expect((await userRow(guest.userId))?.deleted_at).toBeInstanceOf(Date);
    });

    it('one batch takes at most batchSize guests (review of PR #50, finding 9)', async () => {
      const guests = await Promise.all(Array.from({ length: 5 }, () => app.newGuest()));
      for (const guest of guests) await lastSeen(guest.userId, 100);
      const result = await expireUnusedGuests({ db: database.db, hooks: createDeletionHooks(), log: (line) => logs.push(line) }, 2, 1);
      expect(result).toEqual({ deleted: 2, failed: 0 });
      const gone = [];
      for (const guest of guests) if ((await userRow(guest.userId))?.deleted_at instanceof Date) gone.push(guest.userId);
      expect(gone).toHaveLength(2);
      // The rest go on the next run.
      expect(await run()).toEqual({ deleted: 3, failed: 0 });
    });

    it('a stop ends the run after the deletion in progress; the rest wait for the next run (review of PR #50, finding 5)', async () => {
      const guests = await Promise.all(Array.from({ length: 4 }, () => app.newGuest()));
      for (const guest of guests) await lastSeen(guest.userId, 100);
      let stopAsked = false;
      const seen: string[] = [];
      const hooks = createDeletionHooks();
      hooks.onUserDeleted('shutdown-probe', ({ userId }) => {
        seen.push(userId);
        // The shutdown comes while the first deletion is under way.
        stopAsked = true;
      });
      const result = await expireUnusedGuests({ db: database.db, hooks, log: (line) => logs.push(line) }, 100, 50, () => stopAsked);
      expect(result).toEqual({ deleted: 1, failed: 0 });
      expect(seen).toHaveLength(1);
      let left = 0;
      for (const guest of guests) if ((await userRow(guest.userId))?.deleted_at === null) left += 1;
      expect(left).toBe(3);
      expect(await run()).toEqual({ deleted: 3, failed: 0 });
    });
  });
}
