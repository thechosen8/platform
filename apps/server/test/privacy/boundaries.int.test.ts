import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { OTHER_CLIENT_ORIGIN, PASSWORD, selectedRuntimes, skipAccountsTests, startAccountsServer, type AccountsServer } from '../helpers/accounts-server.ts';

// T059: who may not export or delete (spec FR-027; contracts/http-api.md section 2). A deletion
// needs a session made within the last 5 minutes; a visitor gets 401; a guest is refused; and no
// request can reach another identity. Every value is made up.

vi.setConfig({ testTimeout: 30_000 });

for (const runtime of selectedRuntimes()) {
  describe.skipIf(skipAccountsTests)(`export and deletion boundaries on ${runtime} (T059)`, () => {
    let app: AccountsServer;

    beforeAll(async () => {
      app = await startAccountsServer(runtime);
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
    }, 30_000);

    const deleteWith = (headers: Record<string, string>, body: unknown = { confirm: 'DELETE' }) =>
      app.request('/api/me/delete', { method: 'POST', headers: { origin: app.webOrigin, ...headers }, body });
    const isDeleted = async (userId: string) => (await app.sql<Array<{ deleted_at: Date | null }>>`select deleted_at from "user" where id = ${userId}`)[0]?.deleted_at !== null;
    /** Makes every session of the identity look as if it was signed in `minutes` ago. */
    const ageSessions = (userId: string, minutes: number) => app.sql`update session set created_at = now() - make_interval(mins => ${minutes}) where user_id = ${userId}`;

    it('a visitor gets 401 on export and on delete', async () => {
      const exported = await app.request('/api/me/export');
      expect(exported.status).toBe(401);
      expect(await exported.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
      const deleted = await deleteWith({});
      expect(deleted.status).toBe(401);
      expect(await deleted.json()).toMatchObject({ code: 'UNAUTHENTICATED' });
      // A made-up cookie is no better.
      expect((await deleteWith({ cookie: 'chosen8.session_token=made-up.value' })).status).toBe(401);
    });

    it('a guest is refused on export and on delete, and nothing of it changes', async () => {
      const guest = await app.newGuest();
      for (const headers of [{ cookie: guest.cookie }, { authorization: `Bearer ${guest.bearer}`, origin: OTHER_CLIENT_ORIGIN }]) {
        const exported = await app.request('/api/me/export', { headers });
        expect(exported.status).toBe(403);
        expect(await exported.json()).toMatchObject({ code: 'GUEST_USE_UPGRADE' });
        const deleted = await deleteWith(headers);
        expect(deleted.status).toBe(403);
        expect(await deleted.json()).toMatchObject({ code: 'GUEST_USE_UPGRADE' });
      }
      expect(await isDeleted(guest.userId)).toBe(false);
      expect((await app.request('/api/me', { headers: { cookie: guest.cookie } })).status).toBe(200);
    });

    it('a deletion from a session made more than 5 minutes ago is refused with REAUTH_REQUIRED; signing in again lets it through', async () => {
      const account = await app.newAccount();
      await ageSessions(account.userId, 6);
      const refused = await deleteWith({ cookie: account.cookie });
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ code: 'REAUTH_REQUIRED' });
      expect(await isDeleted(account.userId)).toBe(false);
      // Also by bearer token, and also for a session in daily use: a refresh does not make it new.
      await app.sql`update session set updated_at = now() where user_id = ${account.userId}`;
      expect((await deleteWith({ authorization: `Bearer ${account.bearer}` })).status).toBe(403);
      expect(await isDeleted(account.userId)).toBe(false);
      expect((await app.request('/api/me', { headers: { cookie: account.cookie } })).status).toBe(200);

      // Entering the password again makes a new session, which may delete.
      const again = await app.signIn(account.email, PASSWORD);
      expect(again.status).toBe(200);
      const fresh = app.sessionOf(again);
      expect((await deleteWith({ cookie: fresh.cookie })).status).toBe(204);
      expect(await isDeleted(account.userId)).toBe(true);
    });

    it('a session made 4 minutes ago may delete', async () => {
      const account = await app.newAccount();
      await ageSessions(account.userId, 4);
      expect((await deleteWith({ cookie: account.cookie })).status).toBe(204);
      expect(await isDeleted(account.userId)).toBe(true);
    });

    it('a deletion needs { confirm: "DELETE" } in a JSON body; anything else deletes nothing', async () => {
      const account = await app.newAccount();
      for (const body of [{}, { confirm: 'delete' }, { confirm: true }, { confirm: 'DELETE ' }, ['DELETE'], 'DELETE']) {
        const response = await deleteWith({ cookie: account.cookie }, body);
        expect(response.status, JSON.stringify(body)).toBe(400);
        expect(await response.json()).toMatchObject({ code: 'BAD_REQUEST' });
      }
      const form = await app.request('/api/me/delete', {
        method: 'POST',
        headers: { origin: app.webOrigin, cookie: account.cookie, 'content-type': 'application/x-www-form-urlencoded' },
      });
      expect(form.status).toBe(400);
      expect(await isDeleted(account.userId)).toBe(false);
    });

    it('a deletion from another origin, or without one, is refused before anything happens', async () => {
      const account = await app.newAccount();
      for (const origin of [undefined, 'null', 'https://elsewhere.example']) {
        const response = await app.request('/api/me/delete', {
          method: 'POST',
          headers: { cookie: account.cookie, ...(origin === undefined ? {} : { origin }) },
          body: { confirm: 'DELETE' },
        });
        expect(response.status, String(origin)).toBe(403);
        expect(await response.json()).toMatchObject({ code: 'ORIGIN_NOT_ALLOWED' });
      }
      // A bearer token from an origin outside the list, too.
      expect((await deleteWith({ authorization: `Bearer ${account.bearer}`, origin: 'https://elsewhere.example' })).status).toBe(403);
      expect(await isDeleted(account.userId)).toBe(false);
    });

    it('a request cannot delete another identity: whatever the body names, only the caller is deleted', async () => {
      const mine = await app.newAccount();
      const theirs = await app.newAccount();
      const response = await deleteWith({ cookie: mine.cookie }, { confirm: 'DELETE', userId: theirs.userId, handle: theirs.handle, email: theirs.email });
      expect(response.status).toBe(204);
      expect(await isDeleted(mine.userId)).toBe(true);
      expect(await isDeleted(theirs.userId)).toBe(false);
      expect((await app.request('/api/me', { headers: { cookie: theirs.cookie } })).status).toBe(200);
      expect((await app.request(`/api/profiles/${theirs.handle}`)).status).toBe(200);
    });

    it('a deleted identity cannot export or delete again: its cookie and its token are gone', async () => {
      const account = await app.newAccount();
      expect((await deleteWith({ cookie: account.cookie })).status).toBe(204);
      expect((await app.request('/api/me/export', { headers: { cookie: account.cookie } })).status).toBe(401);
      expect((await app.request('/api/me/export', { headers: { authorization: `Bearer ${account.bearer}` } })).status).toBe(401);
      expect((await deleteWith({ cookie: account.cookie })).status).toBe(401);
    });
  });
}
