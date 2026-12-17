import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { freshAddress, freshHandle, selectedRuntimes, skipAccountsTests, startAccountsServer, type AccountsServer, type SignedIn } from '../helpers/accounts-server.ts';

// T045 (spec FR-022, FR-023; contracts/http-api.md section 2): `GET /api/profiles/:handle` finds
// an account in any letter case and answers with an allow-list of fields only; unknown, guest and
// deleted handles are one and the same 404. And `GET /api/handles/:handle/available` (T048).
// Every value here is made up.

vi.setConfig({ testTimeout: 60_000 });

/** The fields of a public profile, and nothing else (contracts/http-api.md section 2). */
const PUBLIC_FIELDS = ['avatarSeed', 'canonicalHandle', 'createdAt', 'displayName', 'handle', 'sections', 'verified'];

for (const runtime of selectedRuntimes()) {
  describe.skipIf(skipAccountsTests)(`public profiles on ${runtime} (T045, T048)`, () => {
    let app: AccountsServer;
    let account: SignedIn & { email: string; handle: string };
    let mixedCase: string;

    beforeAll(async () => {
      app = await startAccountsServer(runtime);
      account = await app.newAccount();
      // A handle with capitals, as the spec's example `lumen_fox` opened as `Lumen_Fox`.
      mixedCase = `Lumen_${freshHandle().slice(2, 12)}`;
      await app.sql`update profiles set handle = ${mixedCase}, display_name = 'Lumen Fox' where user_id = ${account.userId}`;
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
    }, 30_000);

    const profile = (handle: string, headers: Record<string, string> = {}) => app.request(`/api/profiles/${encodeURIComponent(handle)}`, { headers });

    it('finds the account in any letter case and names the canonical handle', async () => {
      for (const asked of [mixedCase, mixedCase.toLowerCase(), mixedCase.toUpperCase()]) {
        const response = await profile(asked);
        expect(response.status, asked).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        const body = (await response.json()) as Record<string, unknown>;
        expect(body).toEqual({
          handle: mixedCase,
          canonicalHandle: mixedCase,
          displayName: 'Lumen Fox',
          avatarSeed: account.userId,
          createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) as string,
          verified: false,
          sections: {},
        });
      }
    });

    it('answers only the allow-listed fields: no address, session, guest flag, terms, age or last-seen field', async () => {
      // Every private column filled, so a leak would show.
      await app.sql`update profiles set terms_accepted_at = now(), age_confirmed_at = now(), last_seen_at = now() where user_id = ${account.userId}`;
      const [row] = await app.sql<Array<{ token: string }>>`select token from "session" where user_id = ${account.userId}`;
      for (const headers of [{}, { cookie: account.cookie }]) {
        const response = await profile(mixedCase, headers);
        const text = await response.text();
        expect(Object.keys(JSON.parse(text) as object).sort()).toEqual(PUBLIC_FIELDS);
        // The keys are the allow-list; no value is a private one either.
        for (const secret of [account.email, row?.token ?? '-', account.cookie.split('=')[1] ?? '-', 'draft-1']) expect(text).not.toContain(secret);
      }
    });

    it('matches the handle as written: an underscore is a character, not a wildcard', async () => {
      const other = await app.newAccount();
      const stem = freshHandle().slice(2, 12);
      await app.sql`update profiles set handle = ${`Lx${stem}`} where user_id = ${other.userId}`;
      expect((await profile(`Lx${stem}`)).status).toBe(200);
      // "L_…" is a valid handle that nobody has; it must not open "Lx…".
      const asked = await profile(`L_${stem}`);
      expect(asked.status).toBe(404);
      expect(await asked.text()).not.toContain(other.userId);
    });

    it('says verified once the address is confirmed', async () => {
      await app.sql`update "user" set email_verified = true where id = ${account.userId}`;
      expect(((await (await profile(mixedCase)).json()) as { verified: boolean }).verified).toBe(true);
      await app.sql`update "user" set email_verified = false where id = ${account.userId}`;
    });

    describe('one 404 for unknown, guest and deleted handles', () => {
      let guest: SignedIn;
      let guestHandle: string;
      let deleted: SignedIn & { email: string; handle: string };
      let halfDeleted: SignedIn & { email: string; handle: string };

      beforeAll(async () => {
        guest = await app.newGuest();
        guestHandle = (await app.sql<Array<{ handle: string }>>`select handle from profiles where user_id = ${guest.userId}`)[0]?.handle ?? '';
        // A deleted account as the deletion leaves it (T062): a tombstone without a profile, and its handle held.
        deleted = await app.newAccount();
        await app.sql`update "user" set deleted_at = now(), email = ${`deleted-${deleted.userId.toLowerCase()}@placeholder.invalid`} where id = ${deleted.userId}`;
        await app.sql`delete from profiles where user_id = ${deleted.userId}`;
        await app.sql`insert into handle_holds (handle_lower, held_until, reason, released_by) values (${deleted.handle.toLowerCase()}, now() + interval '90 days', 'deleted', null)`;
        // And one whose profile row is somehow still there: the tombstone mark alone hides it.
        halfDeleted = await app.newAccount();
        await app.sql`update "user" set deleted_at = now() where id = ${halfDeleted.userId}`;
      }, 60_000);

      it('answers the same body for each, and nothing of the identity behind it', async () => {
        const asked = [
          ['unknown', freshHandle()],
          ['guest', guestHandle],
          ['guest in capitals', guestHandle.toUpperCase()],
          ['deleted', deleted.handle],
          ['deleted, profile left', halfDeleted.handle],
          ['not a handle', 'a'],
          ['too long', 'x'.repeat(21)],
          ['not ASCII', 'Lumen_Föx'],
        ];
        const bodies = new Set<string>();
        for (const [name, handle] of asked) {
          const response = await profile(handle ?? '');
          expect(response.status, name).toBe(404);
          // Not kept by a cache either: a handle unknown now may be an account's in a minute.
          expect(response.headers.get('cache-control'), name).toBe('no-store');
          const text = await response.text();
          bodies.add(text);
          for (const id of [guest.userId, deleted.userId, halfDeleted.userId]) expect(text, name).not.toContain(id);
        }
        expect([...bodies]).toEqual([JSON.stringify({ code: 'NOT_FOUND', message: 'Not found.' })]);
      });

      it('also for a profile that says guest while the user row does not, and the other way round', async () => {
        const odd = await app.newAccount();
        await app.sql`update profiles set is_guest = true where user_id = ${odd.userId}`;
        expect((await profile(odd.handle)).status).toBe(404);
        await app.sql`update profiles set is_guest = false where user_id = ${odd.userId}`;
        await app.sql`update "user" set is_anonymous = true where id = ${odd.userId}`;
        expect((await profile(odd.handle)).status).toBe(404);
      });
    });

    describe('GET /api/handles/:handle/available (T048)', () => {
      const available = (handle: string, headers: Record<string, string> = {}, address: string | null = freshAddress()) =>
        app.request(`/api/handles/${encodeURIComponent(handle)}/available`, { headers: { ...(address === null ? {} : { 'x-forwarded-for': address }), ...headers } });

      it('answers available, or the first reason it is not: invalid, reserved, taken, held', async () => {
        const free = freshHandle();
        const held = freshHandle();
        await app.sql`insert into handle_holds (handle_lower, held_until, reason, released_by) values (${held}, now() + interval '90 days', 'changed', ${account.userId})`;
        const cases: Array<[string, unknown]> = [
          [free, { available: true }],
          ['ab', { available: false, reason: 'invalid' }],
          ['admin', { available: false, reason: 'reserved' }],
          ['guest-abcdef', { available: false, reason: 'reserved' }],
          [mixedCase.toUpperCase(), { available: false, reason: 'taken' }],
          [held, { available: false, reason: 'held' }],
        ];
        for (const [handle, expected] of cases) {
          const response = await available(handle);
          expect(response.status, handle).toBe(200);
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(await response.json(), handle).toEqual(expected);
        }
        // The identity that gave a handle up may take it back; to it the handle is free, and so is its own.
        expect(await (await available(held, { cookie: account.cookie })).json()).toEqual({ available: true });
        expect(await (await available(mixedCase, { cookie: account.cookie })).json()).toEqual({ available: true });
      });

      it('refuses a request without a client address, and the 31st question from one address within a minute', async () => {
        const missing = await available(freshHandle(), {}, null);
        expect([missing.status, ((await missing.json()) as { code: string }).code]).toEqual([400, 'CLIENT_ADDRESS_MISSING']);
        const address = freshAddress();
        for (let question = 1; question <= 30; question += 1) expect((await available(freshHandle(), {}, address)).status, `question ${question}`).toBe(200);
        const over = await available(freshHandle(), {}, address);
        expect(over.status).toBe(429);
        expect(((await over.json()) as { code: string }).code).toBe('RATE_LIMITED');
        expect(Number(over.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
      });

      it('counts a signed-in caller the same way: the 31st question from its address is refused', async () => {
        const address = freshAddress();
        for (let question = 1; question <= 30; question += 1) {
          expect((await available(freshHandle(), { cookie: account.cookie }, address)).status, `question ${question}`).toBe(200);
        }
        const over = await available(freshHandle(), { cookie: account.cookie }, address);
        expect([over.status, ((await over.json()) as { code: string }).code]).toEqual([429, 'RATE_LIMITED']);
      });
    });
  });
}
