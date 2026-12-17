import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshAddress, freshIpv4, freshNetwork, OTHER_CLIENT_ORIGIN, selectedRuntimes, skipAccountsTests, startAccountsServer, type AccountsServer } from '../helpers/accounts-server.ts';

// T020, T024: guest creation is limited to 3 per client address per hour (spec FR-003), counted
// in a real Redis before anything is created. Every address here is made up and fresh, because
// the buckets of an earlier run are still in a local Redis for an hour.

for (const runtime of selectedRuntimes()) {
  describe.skipIf(skipAccountsTests)(`the guest limit on ${runtime} (T020, T024)`, () => {
    let app: AccountsServer;

    beforeAll(async () => {
      app = await startAccountsServer(runtime);
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
    }, 30_000);

    const created = async () => ({ users: await app.count('user'), profiles: await app.count('profiles'), sessions: await app.count('session') });

    async function expectRefused(response: Response): Promise<void> {
      expect(response.status).toBe(429);
      const body = (await response.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(['code', 'message']);
      expect(body['code']).toBe('RATE_LIMITED');
      // Scenario 3: a message to try later or sign up.
      expect(String(body['message'])).toMatch(/later/i);
      expect(String(body['message'])).toMatch(/account/i);
      const retryAfter = Number(response.headers.get('retry-after'));
      expect(retryAfter).toBeGreaterThan(0);
      expect(retryAfter).toBeLessThanOrEqual(3600);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(response.headers.get('set-auth-token')).toBeNull();
    }

    it('refuses the 4th guest from one address within the hour, and creates nothing for it', async () => {
      const address = freshIpv4();
      for (let i = 0; i < 3; i += 1) expect((await app.guestSignIn(address)).status, `guest ${i + 1}`).toBe(200);
      const before = await created();
      await expectRefused(await app.guestSignIn(address));
      await expectRefused(await app.guestSignIn(address));
      expect(await created()).toEqual(before);
    });

    it('counts an IPv6 /64 as one address', async () => {
      const network = freshNetwork();
      expect((await app.guestSignIn(`${network}::1`)).status).toBe(200);
      expect((await app.guestSignIn(`${network}:aaaa:bbbb:cccc:dddd`)).status).toBe(200);
      expect((await app.guestSignIn(`${network.toUpperCase()}:0:0:0:2`)).status).toBe(200);
      const before = await created();
      await expectRefused(await app.guestSignIn(`${network}:ffff:ffff:ffff:ffff`));
      expect(await created()).toEqual(before);
    });

    it('counts two addresses apart', async () => {
      const first = freshIpv4();
      let second = freshIpv4();
      while (second === first) second = freshIpv4();
      for (let i = 0; i < 3; i += 1) expect((await app.guestSignIn(first)).status).toBe(200);
      await expectRefused(await app.guestSignIn(first));
      // The other address still has all three.
      for (let i = 0; i < 3; i += 1) expect((await app.guestSignIn(second)).status).toBe(200);
      await expectRefused(await app.guestSignIn(second));

      // And so does the /64 next to a full one.
      const network = freshNetwork();
      const [a, b, c, d = '0'] = network.split(':');
      const neighbour = `${a}:${b}:${c}:${((Number.parseInt(d, 16) + 1) % 0x10000).toString(16)}`;
      for (let i = 0; i < 3; i += 1) expect((await app.guestSignIn(`${network}::${i + 1}`)).status).toBe(200);
      await expectRefused(await app.guestSignIn(`${network}::9`));
      expect((await app.guestSignIn(`${neighbour}::1`)).status).toBe(200);
    });

    it('counts an IPv4 address written inside IPv6 with that IPv4 address', async () => {
      const address = freshIpv4();
      expect((await app.guestSignIn(address)).status).toBe(200);
      expect((await app.guestSignIn(`::ffff:${address}`)).status).toBe(200);
      expect((await app.guestSignIn(address)).status).toBe(200);
      await expectRefused(await app.guestSignIn(`::ffff:${address}`));
    });

    it('spends no token for a request refused with ALREADY_SIGNED_IN', async () => {
      const address = freshIpv4();
      const guest = await app.newGuest(address);
      const before = await created();
      for (let i = 0; i < 5; i += 1) {
        const again = await app.guestSignIn(address, { cookie: guest.cookie });
        expect(again.status).toBe(409);
        const body = (await again.json()) as Record<string, unknown>;
        expect(Object.keys(body).sort()).toEqual(['code', 'message']);
        expect(body['code']).toBe('ALREADY_SIGNED_IN');
        expect(again.headers.getSetCookie()).toEqual([]);
      }
      const byToken = await app.guestSignIn(address, { origin: OTHER_CLIENT_ORIGIN, authorization: `Bearer ${guest.bearer}` });
      expect(byToken.status).toBe(409);
      expect(await created()).toEqual(before);
      // One token was spent, by the guest itself: two are left, and the fourth guest is refused.
      expect((await app.guestSignIn(address)).status).toBe(200);
      expect((await app.guestSignIn(address)).status).toBe(200);
      await expectRefused(await app.guestSignIn(address));
    });

    it('spends no token for a request the origin check refuses', async () => {
      const address = freshIpv4();
      for (let i = 0; i < 5; i += 1) {
        expect((await app.guestSignIn(address, { origin: 'https://elsewhere.example' })).status).toBe(403);
      }
      for (let i = 0; i < 3; i += 1) expect((await app.guestSignIn(address)).status).toBe(200);
    });

    it.each([
      ['no address header', null],
      ['two addresses', '203.0.113.7, 198.51.100.1'],
      ['a name', 'localhost'],
      ['an address with a port', '203.0.113.7:4000'],
      ['an empty value', ''],
    ] as Array<[string, string | null]>)('refuses a request with %s, every time, and creates nothing', async (_name, value) => {
      const before = await created();
      // More often than the limit: such requests are not let through uncounted either.
      for (let i = 0; i < 5; i += 1) {
        const response = await app.guestSignIn(value);
        expect(response.status).toBe(400);
        const body = (await response.json()) as Record<string, unknown>;
        expect(Object.keys(body).sort()).toEqual(['code', 'message']);
        expect(body['code']).toBe('CLIENT_ADDRESS_MISSING');
        expect(response.headers.getSetCookie()).toEqual([]);
      }
      expect(await created()).toEqual(before);
    });

    it('does not count requests without an address in one bucket shared by all of them', async () => {
      // After the refusals above a request with an address of its own is still let in.
      expect((await app.guestSignIn(freshAddress())).status).toBe(200);
    });

    it('wrote no client address to its output', () => {
      const output = app.output();
      for (const part of ['198.18.', '198.19.', '2001:db8', '203.0.113.7']) expect(output).not.toContain(part);
    });
  });

  describe.skipIf(skipAccountsTests)(`the guest limit with Redis down on ${runtime} (T024)`, () => {
    let app: AccountsServer;

    beforeAll(async () => {
      // Nothing listens there.
      app = await startAccountsServer(runtime, { REDIS_URL: 'redis://127.0.0.1:1' });
    }, 60_000);

    afterAll(async () => {
      await app?.stop();
    }, 30_000);

    it('refuses guest creation with the shared error body, quickly, and creates nothing', async () => {
      const started = Date.now();
      const response = await app.guestSignIn(freshAddress());
      expect(Date.now() - started).toBeLessThan(4000);
      expect(response.status).toBe(503);
      expect(response.headers.get('content-type')).toContain('application/json');
      const body = (await response.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(['code', 'message']);
      expect(body['code']).toBe('UNAVAILABLE');
      expect(typeof body['message']).toBe('string');
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(await app.count('user')).toBe(0);
      expect(await app.count('profiles')).toBe(0);
      expect(await app.count('session')).toBe(0);

      const output = app.output();
      expect(output).toContain('"rate_limit_unavailable"');
      for (const part of ['2001:db8', 'redis://', 'ECONNREFUSED']) expect(output).not.toContain(part);
    }, 30_000);

    it('still serves what needs no limit', async () => {
      expect((await app.request('/api/me')).status).toBe(401);
    });
  });
}
