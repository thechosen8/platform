import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  freshEmail,
  freshHandle,
  PASSWORD,
  selectedRuntimes,
  SESSION_COOKIE,
  signUpBody,
  skipAccountsTests,
  startAccountsServer,
  type AccountsServer,
} from '../helpers/accounts-server.ts';

// T058 (SC-008): what is left after an account deletes itself, through the real server (spec
// FR-028; data-model.md "State transitions"; research R7, D3, D5). Every value is made up.

vi.setConfig({ testTimeout: 60_000 });

/** The tables of feature 003 (data-model.md). */
const TABLES = ['user', 'session', 'account', 'verification', 'profiles', 'handle_holds'] as const;

const DAY_MS = 24 * 60 * 60 * 1000;

for (const runtime of selectedRuntimes()) {
  describe.skipIf(skipAccountsTests)(`deleting an account on ${runtime} (T058, SC-008)`, () => {
    let app: AccountsServer;

    beforeAll(async () => {
      app = await startAccountsServer(runtime);
      // Stands in for the records of later features (finished matches, ratings), as in T041.
      await app.sql`create table test_owned_records (id serial primary key, user_id text not null references "user"(id), note text not null)`;
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
    }, 30_000);

    /** An account with everything 003 can hold of it: two sessions, a display name, an earlier handle, links pending, a provider. */
    async function fullAccount() {
      const firstAddress = '198.51.100.21';
      const account = await app.newAccount(firstAddress);
      const second = await app.signIn(account.email, PASSWORD, '198.51.100.22', { 'user-agent': 'made-up deletion browser' });
      expect(second.status).toBe(200);
      const secondSession = app.sessionOf(second);
      const displayName = `Gone ${freshHandle().slice(2, 9)}`;
      const handle = freshHandle();
      const patched = await app.request('/api/me/profile', { method: 'PATCH', headers: { origin: app.webOrigin, cookie: account.cookie }, body: { displayName, handle } });
      expect(patched.status).toBe(200);
      // A pending verification link (the platform's) and a pending reset link (the library's).
      expect((await app.post('/api/auth/send-verification-email', {}, account.cookie)).status).toBe(200);
      expect((await app.askReset(account.email)).status).toBe(200);
      const providerAccountId = `made-up-google-${freshHandle()}`;
      await app.sql`insert into account (id, account_id, provider_id, user_id, created_at, updated_at)
        values (${`acc-${providerAccountId}`}, ${providerAccountId}, 'google', ${account.userId}, now(), now())`;
      await app.sql`insert into test_owned_records (user_id, note) values (${account.userId}, 'a finished match'), (${account.userId}, 'a rating')`;
      const sessions = await app.sql<Array<{ id: string; token: string; ip_address: string; user_agent: string }>>`select id, token, ip_address, user_agent from session where user_id = ${account.userId}`;
      const [credential] = await app.sql<Array<{ password: string }>>`select password from account where user_id = ${account.userId} and provider_id = 'credential'`;
      // The verification rows written for it, to know they existed before the deletion.
      const links = await app.sql<Array<{ n: number }>>`select count(*)::int as n from verification where identifier = ${`c8-email-link-of:${account.userId}`} or value = ${account.userId}`;
      expect(links[0]?.n).toBe(2);
      return {
        ...account,
        oldHandle: account.handle,
        handle,
        displayName,
        secondSession,
        providerAccountId,
        sessions,
        passwordHash: credential?.password ?? '',
        addresses: [firstAddress, '198.51.100.22'],
      };
    }

    /** Signs in again, so the deletion's 5 minutes hold, and deletes. */
    async function deleteOwn(email: string) {
      const again = await app.signIn(email, PASSWORD);
      expect(again.status).toBe(200);
      const fresh = app.sessionOf(again);
      const response = await app.request('/api/me/delete', { method: 'POST', headers: { origin: app.webOrigin, cookie: fresh.cookie }, body: { confirm: 'DELETE' } });
      return { response, fresh };
    }

    it('signs out everywhere, removes every personal field, keeps a tombstone and holds the handle for 90 days', async () => {
      const account = await fullAccount();
      const { response, fresh } = await deleteOwn(account.email);
      expect(response.status).toBe(204);
      expect(response.headers.get('cache-control')).toBe('no-store');
      // This browser is told to drop the session cookie.
      const cleared = response.headers.getSetCookie().find((line) => line.startsWith(`${SESSION_COOKIE}=`)) ?? '';
      expect(cleared).toMatch(/^chosen8\.session_token=; Max-Age=0; Path=\/; HttpOnly; SameSite=Lax$/);
      // And is not handed a refreshed one after it.
      expect(response.headers.getSetCookie().filter((line) => line.startsWith(`${SESSION_COOKIE}=`))).toHaveLength(1);
      expect(response.headers.get('set-auth-token')).toBeNull();

      // Every session ended: every cookie and token of the account gets 401.
      expect(await app.sql`select 1 from session where user_id = ${account.userId}`).toHaveLength(0);
      for (const headers of [{ cookie: account.cookie }, { cookie: account.secondSession.cookie }, { cookie: fresh.cookie }, { authorization: `Bearer ${account.bearer}` }]) {
        expect((await app.request('/api/me', { headers })).status).toBe(401);
      }
      // Signing in fails, with the same answer as a wrong password.
      const signIn = await app.signIn(account.email, PASSWORD);
      expect(signIn.status).toBe(401);
      expect(signIn.headers.getSetCookie()).toEqual([]);

      // The profile is gone, under the handle of either letter case.
      for (const handle of [account.handle, account.handle.toUpperCase()]) {
        const profile = await app.request(`/api/profiles/${handle}`);
        expect(profile.status).toBe(404);
        expect(await profile.json()).toMatchObject({ code: 'NOT_FOUND' });
      }

      // The tombstone.
      const [tombstone] = await app.sql<Array<{ email: string; name: string; image: string | null; email_verified: boolean; deleted_at: Date | null }>>`
        select email, name, image, email_verified, deleted_at from "user" where id = ${account.userId}`;
      expect(tombstone).toMatchObject({ email: `deleted-${account.userId.toLowerCase()}@placeholder.invalid`, name: '', image: null, email_verified: false });
      expect(tombstone?.deleted_at).toBeInstanceOf(Date);
      // Records of other features still point at it.
      const owned = await app.sql<Array<{ note: string }>>`select note from test_owned_records where user_id = ${account.userId} order by id`;
      expect(owned.map((row) => row.note)).toEqual(['a finished match', 'a rating']);

      // The handle is held for everyone for 90 days, and so is the earlier one it gave up, which no longer names it.
      const holds = await app.sql<Array<{ handle_lower: string; held_until: Date; reason: string; released_by: string | null }>>`
        select handle_lower, held_until, reason, released_by from handle_holds where handle_lower in (${account.handle.toLowerCase()}, ${account.oldHandle.toLowerCase()})`;
      const byHandle = new Map(holds.map((row) => [row.handle_lower, row]));
      const current = byHandle.get(account.handle.toLowerCase());
      expect(current).toMatchObject({ reason: 'deleted', released_by: null });
      expect(Math.abs((current?.held_until.getTime() ?? 0) - (Date.now() + 90 * DAY_MS))).toBeLessThan(60_000);
      expect(byHandle.get(account.oldHandle.toLowerCase())).toMatchObject({ reason: 'deleted', released_by: null });
      const other = await app.newAccount();
      for (const handle of [account.handle, account.oldHandle]) {
        const claim = await app.request('/api/me/profile', { method: 'PATCH', headers: { origin: app.webOrigin, cookie: other.cookie }, body: { handle } });
        expect(claim.status, handle).toBe(409);
        expect(await claim.json()).toMatchObject({ code: 'HANDLE_TAKEN' });
        const available = await app.request(`/api/handles/${handle}/available`, { headers: { 'x-forwarded-for': '198.51.100.99' } });
        expect(await available.json()).toEqual({ available: false, reason: 'held' });
      }

      // A scan of every column of every 003 table: no personal value of the deleted player is
      // left anywhere. Its id stays only as the tombstone's key, and its handles only as the bare
      // text of their holds, which name nobody.
      const personal: Array<[string, string]> = [
        ['email', account.email.toLowerCase()],
        ['display name', account.displayName],
        ['password hash', account.passwordHash],
        ['provider account id', account.providerAccountId],
        ['user agent', 'made-up deletion browser'],
        ...account.addresses.map((address): [string, string] => ['address', address]),
        ...account.sessions.flatMap((row): Array<[string, string]> => [
          ['session id', row.id],
          ['session token', row.token],
        ]),
        ['user id', account.userId],
        ['user id in lower case', account.userId.toLowerCase()],
        ['handle', account.handle.toLowerCase()],
        ['earlier handle', account.oldHandle.toLowerCase()],
      ];
      const found: string[] = [];
      for (const table of TABLES) {
        const columns = await app.sql<Array<{ column_name: string }>>`select column_name from information_schema.columns where table_name = ${table} and table_schema = 'public'`;
        expect(columns.length, table).toBeGreaterThan(0);
        for (const { column_name: column } of columns) {
          for (const [what, value] of personal) {
            if (value === '') continue;
            const rows = await app.sql<Array<{ cell: string; key: string }>>`
              select ${app.sql(column)}::text as cell, ${table === 'user' ? app.sql`id` : app.sql`null`}::text as key
              from ${app.sql(table)} where position(lower(${value}) in lower(${app.sql(column)}::text)) > 0`;
            for (const row of rows) {
              const allowed =
                // The tombstone keeps its id, and its placeholder address is made from it.
                (table === 'user' && row.key === account.userId && (column === 'id' || (column === 'email' && what.startsWith('user id')))) ||
                // A hold keeps the bare handle, naming nobody (checked above: released_by is null).
                (table === 'handle_holds' && column === 'handle_lower' && (what === 'handle' || what === 'earlier handle'));
              if (!allowed) found.push(`${table}.${column}: ${what}`);
            }
          }
        }
      }
      expect(found).toEqual([]);

      // The address is free: a new sign-up with it makes a new identity, which can sign in.
      expect((await app.signUp(signUpBody(account.email))).status).toBe(200);
      const newcomer = await app.signIn(account.email, PASSWORD);
      expect(newcomer.status).toBe(200);
      const body = (await newcomer.json()) as { user: { id: string } };
      expect(body.user.id).not.toBe(account.userId);
    });

    it('ends a session of the tombstone that a sign-in racing the deletion could still have written', async () => {
      const account = await app.newAccount();
      const [row] = await app.sql<Array<Record<string, unknown>>>`select * from session where user_id = ${account.userId}`;
      expect((await deleteOwn(account.email)).response.status).toBe(204);
      if (row === undefined) throw new Error('no session');
      // On the library's own routes: the session is not handed back there.
      await app.sql`insert into session ${app.sql(row)}`;
      const library = await app.request('/api/auth/get-session', { headers: { cookie: account.cookie } });
      expect(await library.text()).not.toContain(account.userId);
      expect(await app.sql`select 1 from session where user_id = ${account.userId}`).toHaveLength(0);
      // On the platform's routes.
      await app.sql`insert into session ${app.sql(row)}`;
      const response = await app.request('/api/me', { headers: { cookie: account.cookie } });
      expect(response.status).toBe(401);
      expect(await app.sql`select 1 from session where user_id = ${account.userId}`).toHaveLength(0);
    });

    it('a deleted identity is never shown again: its handle and id are not answered anywhere public', async () => {
      const account = await app.newAccount();
      const [before] = await app.sql<Array<{ avatar_seed: string }>>`select avatar_seed from profiles where user_id = ${account.userId}`;
      expect(before?.avatar_seed).toBe(account.userId);
      expect((await deleteOwn(account.email)).response.status).toBe(204);
      const profile = await app.request(`/api/profiles/${account.handle}`);
      const text = await profile.text();
      expect(profile.status).toBe(404);
      expect(text).not.toContain(account.userId);
      expect(text.toLowerCase()).not.toContain(account.handle.toLowerCase());
    });

    it('two deletions of one account at the same moment: one 204, the other 401, one tombstone', async () => {
      const email = freshEmail('twice');
      expect((await app.signUp(signUpBody(email))).status).toBe(200);
      const first = app.sessionOf(await app.signIn(email, PASSWORD));
      const second = app.sessionOf(await app.signIn(email, PASSWORD));
      const answers = await Promise.all(
        [first, second].map((session) => app.request('/api/me/delete', { method: 'POST', headers: { origin: app.webOrigin, cookie: session.cookie }, body: { confirm: 'DELETE' } })),
      );
      expect(answers.map((answer) => answer.status).sort()).toEqual([204, 401]);
    });

    it('logs no address, handle or id of the deleted player', async () => {
      const account = await fullAccount();
      expect((await deleteOwn(account.email)).response.status).toBe(204);
      const output = app.output();
      for (const value of [account.email.toLowerCase(), account.handle, account.oldHandle, account.displayName, account.userId, ...app.secrets]) {
        expect(output.toLowerCase().includes(value.toLowerCase())).toBe(false);
      }
    });
  });
}
