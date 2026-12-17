import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { freshAddress, freshHandle, OTHER_CLIENT_ORIGIN, selectedRuntimes, skipAccountsTests, startAccountsServer, type AccountsServer, type SignedIn } from '../helpers/accounts-server.ts';
import { relayTo } from '../helpers/redis-relay.ts';

// T046 and T049 (spec FR-020, FR-021, FR-022; contracts/http-api.md section 2,
// `PATCH /api/me/profile`): an account changes its own handle at most once every 30 days and its
// display name at will; a released handle is held 90 days for everyone but the identity that gave
// it up; a visitor, a guest and another session change nothing of it. Every value here is made up.

vi.setConfig({ testTimeout: 60_000 });

const DAY_MS = 24 * 60 * 60 * 1000;

interface Me {
  userId: string;
  handle: string;
  displayName: string | null;
  handleChangeAllowedAt: string | null;
}

type Account = SignedIn & { email: string; handle: string };

for (const runtime of selectedRuntimes()) {
  describe.skipIf(skipAccountsTests)(`profile changes on ${runtime} (T046, T049)`, () => {
    let app: AccountsServer;

    beforeAll(async () => {
      app = await startAccountsServer(runtime);
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
    }, 30_000);

    const patch = (who: Pick<SignedIn, 'cookie'> | null, body: unknown, headers: Record<string, string> = {}) =>
      app.request('/api/me/profile', { method: 'PATCH', headers: { origin: app.webOrigin, ...(who === null ? {} : { cookie: who.cookie }), ...headers }, body });
    const row = async (userId: string) =>
      (await app.sql<Array<{ handle: string; display_name: string | null; handle_changed_at: Date | null }>>`select handle, display_name, handle_changed_at from profiles where user_id = ${userId}`)[0];
    const holdOf = async (handle: string) =>
      (await app.sql<Array<{ held_until: Date; reason: string; released_by: string | null }>>`select held_until, reason, released_by from handle_holds where handle_lower = ${handle.toLowerCase()}`)[0];
    /** As if the last handle change was `days` ago. */
    const changedDaysAgo = (userId: string, days: number) => app.sql`update profiles set handle_changed_at = now() - make_interval(days => ${days}) where user_id = ${userId}`;
    const code = async (response: Response) => ((await response.json()) as { code: string }).code;

    describe('the handle (FR-020, FR-021)', () => {
      it('changes it, starts the 30 days, holds the old one for 90 days for its owner only, and moves the profile', async () => {
        const owner = await app.newAccount();
        const wanted = `New_${freshHandle().slice(2, 12)}`;
        const response = await patch(owner, { handle: wanted });
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        const me = (await response.json()) as Me;
        expect(me).toMatchObject({ userId: owner.userId, handle: wanted });

        const changed = await row(owner.userId);
        expect(changed?.handle).toBe(wanted);
        const changedAt = changed?.handle_changed_at?.getTime() ?? 0;
        expect(Math.abs(changedAt - Date.now())).toBeLessThan(60_000);
        expect(new Date(me.handleChangeAllowedAt ?? '').getTime()).toBe(changedAt + 30 * DAY_MS);

        const hold = await holdOf(owner.handle);
        expect(hold).toMatchObject({ reason: 'changed', released_by: owner.userId });
        expect((hold?.held_until.getTime() ?? 0) - changedAt).toBe(90 * DAY_MS);

        expect((await app.request(`/api/profiles/${owner.handle}`)).status).toBe(404);
        expect((await app.request(`/api/profiles/${wanted.toLowerCase()}`)).status).toBe(200);
      });

      it('refuses a second change within 30 days with the date from which it may, and allows it after', async () => {
        const owner = await app.newAccount();
        expect((await patch(owner, { handle: freshHandle() })).status).toBe(200);
        const first = await row(owner.userId);
        const again = await patch(owner, { handle: freshHandle() });
        expect(again.status).toBe(429);
        const body = (await again.json()) as { code: string; message: string; allowedAt: string };
        expect(body).toEqual({ code: 'HANDLE_CHANGE_TOO_SOON', message: expect.any(String) as string, allowedAt: expect.any(String) as string });
        expect(new Date(body.allowedAt).getTime()).toBe((first?.handle_changed_at?.getTime() ?? 0) + 30 * DAY_MS);
        expect(await row(owner.userId)).toEqual(first);

        await changedDaysAgo(owner.userId, 29);
        expect((await patch(owner, { handle: freshHandle() })).status).toBe(429);
        await changedDaysAgo(owner.userId, 31);
        expect((await patch(owner, { handle: freshHandle() })).status).toBe(200);
      });

      it('lets two changes of one account at the same moment through once', async () => {
        const owner = await app.newAccount();
        const statuses = (await Promise.all([patch(owner, { handle: freshHandle() }), patch(owner, { handle: freshHandle() })])).map((response) => response.status).sort();
        expect(statuses).toEqual([200, 429]);
        expect(await app.sql`select count(*)::int as n from handle_holds where released_by = ${owner.userId}`).toEqual([{ n: 1 }]);
      });

      it('keeps a released handle from everyone else for 90 days, and lets its owner take it back', async () => {
        const owner = await app.newAccount();
        const other = await app.newAccount();
        const released = owner.handle;
        expect((await patch(owner, { handle: freshHandle() })).status).toBe(200);

        // Another identity, in any letter case; the hold names who gave the handle up.
        for (const asked of [released, released.toUpperCase()]) {
          const taken = await patch(other, { handle: asked });
          expect([taken.status, await code(taken)]).toEqual([409, 'HANDLE_TAKEN']);
        }
        expect((await row(other.userId))?.handle).toBe(other.handle);
        const signUp = await app.signUp({ email: `held-${Date.now()}@example.test`, password: 'fixture-password-1', handle: released, termsVersion: 'draft-1', privacyVersion: 'draft-1', ageConfirmed: true });
        expect([signUp.status, await code(signUp)]).toEqual([409, 'HANDLE_TAKEN']);

        // The owner, once its own 30 days have passed.
        await changedDaysAgo(owner.userId, 31);
        const back = await patch(owner, { handle: released });
        expect(back.status).toBe(200);
        expect((await row(owner.userId))?.handle).toBe(released);
        expect(await holdOf(released)).toBeUndefined();
      });

      it('frees a released handle once its 90 days are over', async () => {
        const owner = await app.newAccount();
        const other = await app.newAccount();
        const released = owner.handle;
        expect((await patch(owner, { handle: freshHandle() })).status).toBe(200);
        await app.sql`update handle_holds set held_until = now() - interval '1 second' where handle_lower = ${released.toLowerCase()}`;
        expect((await patch(other, { handle: released })).status).toBe(200);
        expect(await holdOf(released)).toBeUndefined();
      });

      it('refuses reserved, invalid and taken-in-other-case handles, and changes nothing', async () => {
        const owner = await app.newAccount();
        const other = await app.newAccount();
        const cases: Array<[unknown, number, string]> = [
          ['admin', 422, 'HANDLE_INVALID'],
          ['Chosen8_fan', 422, 'HANDLE_INVALID'],
          ['guest-abcdef', 422, 'HANDLE_INVALID'],
          ['ab', 422, 'HANDLE_INVALID'],
          ['9lives', 422, 'HANDLE_INVALID'],
          [' spaced ', 422, 'HANDLE_INVALID'],
          [42, 422, 'HANDLE_INVALID'],
          [other.handle.toUpperCase(), 409, 'HANDLE_TAKEN'],
        ];
        const before = await row(owner.userId);
        for (const [handle, status, expected] of cases) {
          const response = await patch(owner, { handle });
          expect([response.status, await code(response)], String(handle)).toEqual([status, expected]);
        }
        expect(await row(owner.userId)).toEqual(before);
      });

      it('gives one of two accounts claiming one handle at the same moment the handle, and the other HANDLE_TAKEN', async () => {
        const first = await app.newAccount();
        const second = await app.newAccount();
        const wanted = freshHandle();
        const answers = await Promise.all([patch(first, { handle: wanted }), patch(second, { handle: wanted.toUpperCase() })]);
        const outcomes = await Promise.all(answers.map(async (response) => (response.status === 200 ? 'ok' : `${response.status} ${await code(response)}`)));
        expect(outcomes.sort()).toEqual(['409 HANDLE_TAKEN', 'ok']);
        expect(await app.sql`select count(*)::int as n from profiles where lower(handle) = ${wanted}`).toEqual([{ n: 1 }]);
      });

      it('counts a change of letter case as a change, and holds nothing for it', async () => {
        const owner = await app.newAccount();
        const response = await patch(owner, { handle: owner.handle.toUpperCase().replace(/^ZQ/, 'Zq') });
        expect(response.status).toBe(200);
        expect((await row(owner.userId))?.handle_changed_at).not.toBeNull();
        expect(await holdOf(owner.handle)).toBeUndefined();
      });

      it('treats the same handle as no change', async () => {
        const owner = await app.newAccount();
        expect((await patch(owner, { handle: owner.handle })).status).toBe(200);
        expect((await row(owner.userId))?.handle_changed_at).toBeNull();
      });
    });

    describe('the display name (FR-022)', () => {
      it('is trimmed, 1 to 32 characters, refuses control characters, and null clears it; none of it starts the 30 days', async () => {
        const owner = await app.newAccount();
        const set = await patch(owner, { displayName: '  Lumen Fox  ' });
        expect(set.status).toBe(200);
        expect(((await set.json()) as Me).displayName).toBe('Lumen Fox');
        for (const bad of ['', '   ', 'x'.repeat(33), 'a\u0007b', 'bad\nline', 'abc\u202Edef', 42]) {
          const response = await patch(owner, { displayName: bad });
          expect([response.status, await code(response)], JSON.stringify(bad)).toEqual([422, 'DISPLAY_NAME_INVALID']);
        }
        expect((await row(owner.userId))?.display_name).toBe('Lumen Fox');
        expect((await patch(owner, { displayName: 'x'.repeat(32) })).status).toBe(200);
        expect((await patch(owner, { displayName: null })).status).toBe(200);
        expect(await row(owner.userId)).toMatchObject({ display_name: null, handle_changed_at: null });
      });

      it('refuses names that show as blank, and stores the composed form (review of PR #47, finding 3)', async () => {
        const owner = await app.newAccount();
        // A Hangul filler, a braille blank, a lone accent, a letter under 31 strike-throughs.
        for (const bad of ['\u3164\u3164', '\u2800', '\u0301', `Z${'\u0336'.repeat(31)}`]) {
          const response = await patch(owner, { displayName: bad });
          expect([response.status, await code(response)], JSON.stringify(bad)).toEqual([422, 'DISPLAY_NAME_INVALID']);
        }
        const composed = await patch(owner, { displayName: 'Rene\u0301' });
        expect(((await composed.json()) as Me).displayName).toBe('Ren\u00e9');
      });

      it('is shown on the public profile', async () => {
        const owner = await app.newAccount();
        expect((await patch(owner, { displayName: 'Shown Name' })).status).toBe(200);
        expect(((await (await app.request(`/api/profiles/${owner.handle}`)).json()) as { displayName: string }).displayName).toBe('Shown Name');
      });

      it('writes nothing when one field of the change is refused', async () => {
        const owner = await app.newAccount();
        const before = await row(owner.userId);
        const response = await patch(owner, { displayName: 'Fine Name', handle: 'admin' });
        expect(response.status).toBe(422);
        expect(await row(owner.userId)).toEqual(before);
      });
    });

    describe('the limit: 10 changes a minute per account (review of PR #47, finding 4)', () => {
      it('refuses the 11th change of one account within a minute, from whatever address, and holds up no other account', async () => {
        const owner = await app.newAccount();
        for (let change = 1; change <= 10; change += 1) {
          expect((await patch(owner, { displayName: `Name ${change}` }, { 'x-forwarded-for': freshAddress() })).status, `change ${change}`).toBe(200);
        }
        const over = await patch(owner, { displayName: 'Eleventh' }, { 'x-forwarded-for': freshAddress() });
        expect([over.status, await code(over)]).toEqual([429, 'RATE_LIMITED']);
        expect(Number(over.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
        expect((await row(owner.userId))?.display_name).toBe('Name 10');
        const other = await app.newAccount();
        expect((await patch(other, { displayName: 'Not held up' })).status).toBe(200);
      });

      it('counts refused changes too', async () => {
        const owner = await app.newAccount();
        for (let change = 1; change <= 10; change += 1) expect((await patch(owner, { handle: 'admin' })).status, `change ${change}`).toBe(422);
        const over = await patch(owner, { displayName: 'Fine Name' });
        expect([over.status, await code(over)]).toEqual([429, 'RATE_LIMITED']);
      });
    });

    describe('who may change a profile', () => {
      it('answers 401 to a visitor and 403 to a guest, and changes nothing', async () => {
        const guest = await app.newGuest();
        const before = await row(guest.userId);
        const visitor = await patch(null, { displayName: 'Nobody' });
        expect([visitor.status, await code(visitor)]).toEqual([401, 'UNAUTHENTICATED']);
        for (const body of [{ displayName: 'Guest Name' }, { handle: freshHandle() }]) {
          const asGuest = await patch(guest, body);
          expect([asGuest.status, await code(asGuest)]).toEqual([403, 'GUEST_USE_UPGRADE']);
        }
        expect(await row(guest.userId)).toEqual(before);
      });

      it('changes only the caller\'s profile, whatever identity the body or the address names', async () => {
        const caller = await app.newAccount();
        const victim = await app.newAccount();
        const victimBefore = await row(victim.userId);
        const wanted = freshHandle();
        const response = await patch(caller, { userId: victim.userId, user_id: victim.userId, handle: wanted, displayName: 'Taken Over' });
        expect(response.status).toBe(200);
        expect(((await response.json()) as Me).userId).toBe(caller.userId);
        expect(await row(caller.userId)).toMatchObject({ handle: wanted, display_name: 'Taken Over' });
        expect(await row(victim.userId)).toEqual(victimBefore);
        // A path or a query that names the other identity is no route and no way in either.
        for (const path of [`/api/me/profile?userId=${victim.userId}`, `/api/me/profile/${victim.userId}`, `/api/profiles/${victim.handle}`]) {
          await app.request(path, { method: 'PATCH', headers: { origin: app.webOrigin, cookie: caller.cookie }, body: { displayName: 'Again' } });
        }
        expect(await row(victim.userId)).toEqual(victimBefore);
      });

      it('another session, by cookie or by bearer token, cannot change the handle of an account it is not', async () => {
        const owner: Account = await app.newAccount();
        const intruder: Account = await app.newAccount();
        const before = await row(owner.userId);
        const asCookie = await patch(intruder, { handle: freshHandle(), userId: owner.userId });
        const asBearer = await app.request('/api/me/profile', {
          method: 'PATCH',
          headers: { origin: OTHER_CLIENT_ORIGIN, authorization: `Bearer ${intruder.bearer}`, 'x-forwarded-for': freshAddress() },
          body: { displayName: 'Intruder', userId: owner.userId },
        });
        expect([asCookie.status, asBearer.status]).toEqual([200, 200]);
        expect(await row(owner.userId)).toEqual(before);
      });

      it('refuses a request from another origin, a body that is not JSON and an empty change', async () => {
        const owner = await app.newAccount();
        const before = await row(owner.userId);
        const crossSite = await patch(owner, { displayName: 'Cross Site' }, { origin: 'https://elsewhere.example' });
        expect([crossSite.status, await code(crossSite)]).toEqual([403, 'ORIGIN_NOT_ALLOWED']);
        const form = await app.request('/api/me/profile', { method: 'PATCH', headers: { origin: app.webOrigin, cookie: owner.cookie, 'content-type': 'application/x-www-form-urlencoded' } });
        expect([form.status, await code(form)]).toEqual([400, 'BAD_REQUEST']);
        const empty = await patch(owner, { isGuest: true });
        expect([empty.status, await code(empty)]).toEqual([400, 'BAD_REQUEST']);
        expect(await row(owner.userId)).toEqual(before);
      });
    });
  });

  describe.skipIf(skipAccountsTests)(`profile changes while Redis is away on ${runtime} (review of PR #47, finding 4)`, () => {
    let app: AccountsServer;
    let redis: Awaited<ReturnType<typeof relayTo>>;

    beforeAll(async () => {
      redis = await relayTo(process.env['REDIS_URL'] ?? '');
      app = await startAccountsServer(runtime, { REDIS_URL: redis.url });
      // Until its first connection through the relay is up the server cannot count; wait for it.
      const until = Date.now() + 15_000;
      for (;;) {
        const probe = await app.request('/api/handles/warm-up/available', { headers: { 'x-forwarded-for': freshAddress() } });
        if (probe.status === 200) break;
        if (Date.now() > until) throw new Error(`the server could not reach Redis through the relay: ${probe.status}`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
      await redis?.close();
    }, 30_000);

    it('refuses a change it cannot count: 503 UNAVAILABLE, and nothing changes', async () => {
      const owner = await app.newAccount();
      await redis.close();
      const response = await app.request('/api/me/profile', { method: 'PATCH', headers: { origin: app.webOrigin, cookie: owner.cookie }, body: { displayName: 'No Redis' } });
      expect(response.status).toBe(503);
      expect(((await response.json()) as { code: string }).code).toBe('UNAVAILABLE');
      expect(await app.sql`select display_name from profiles where user_id = ${owner.userId}`).toEqual([{ display_name: null }]);
    });
  });
}
