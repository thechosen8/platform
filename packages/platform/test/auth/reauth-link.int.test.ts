import * as schema from '@chosen8/db/schema';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REAUTH_REQUIRED } from '../../src/auth/index.ts';
import { Browser, createAuthFixture, FIXTURE_PASSWORD, skipDatabaseTests, type AuthFixture } from './helpers.ts';

// A provider link to an account needs a sign-in made within the last 5 minutes, as a deletion does
// (research.md D3; review of PR #50, finding 1). A guest's session is exempt: the guest's upgrade
// by a provider (T054) runs through `/link-social`. Nothing here reaches a provider: the route
// only answers the provider's address to send the browser to. Every value is made up.

const GOOGLE = { clientId: 'fixture-google-id.apps.chosen8.example', clientSecret: 'fixture-google-secret' };

describe.skipIf(skipDatabaseTests)('linking a provider asks for a recent sign-in (D3)', () => {
  let fixture: AuthFixture;
  const db = () => fixture.database.db;

  beforeAll(async () => {
    fixture = await createAuthFixture({ google: GOOGLE });
  }, 60_000);

  afterAll(async () => {
    await fixture?.close();
  }, 30_000);

  const ageSessions = (userId: string, minutes: number) =>
    db().update(schema.session).set({ createdAt: sql`now() - make_interval(mins => ${minutes})` }).where(eq(schema.session.userId, userId));
  const link = (browser: Browser, headers: Record<string, string> = {}) =>
    fixture.post(browser, '/link-social', { provider: 'google', callbackURL: '/settings/account' }, headers);
  const providersOf = async (userId: string) =>
    (await db().select({ providerId: schema.account.providerId }).from(schema.account).where(eq(schema.account.userId, userId))).map((row) => row.providerId);

  it('refuses an account whose session was made more than 5 minutes ago, by cookie and by token', async () => {
    const account = await fixture.newAccount();
    await ageSessions(account.id, 6);
    // In daily use too: a refresh does not make a session new.
    await db().update(schema.session).set({ updatedAt: sql`now()` }).where(eq(schema.session.userId, account.id));

    const byCookie = await link(account.browser);
    expect(byCookie.status).toBe(403);
    const body = (await byCookie.json()) as { code: string; url?: string };
    expect(body.code).toBe(REAUTH_REQUIRED);
    expect(body.url).toBeUndefined();

    const byToken = await fixture.auth.handler(
      new Request(`${fixture.baseUrl}/api/auth/link-social`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: fixture.baseUrl, authorization: `Bearer ${account.bearer}` },
        body: JSON.stringify({ provider: 'google', callbackURL: '/settings/account' }),
      }),
    );
    expect(byToken.status).toBe(403);
    expect(((await byToken.json()) as { code: string }).code).toBe(REAUTH_REQUIRED);
    expect(await providersOf(account.id)).toEqual(['credential']);
  });

  it('lets an account through within 5 minutes of signing in, and after signing in again', async () => {
    const account = await fixture.newAccount();
    await ageSessions(account.id, 4);
    const recent = await link(account.browser);
    expect(recent.status).toBe(200);
    expect(((await recent.json()) as { url: string }).url).toMatch(/^https:\/\/accounts\.google\.com\//);

    await ageSessions(account.id, 60);
    expect((await link(account.browser)).status).toBe(403);
    // Entering the password again makes a new session, which may link.
    const signIn = await fixture.post(account.browser, '/sign-in/email', { email: account.email, password: FIXTURE_PASSWORD });
    expect(signIn.status).toBe(200);
    expect((await link(account.browser)).status).toBe(200);
  });

  it('lets a guest through however old its session is: the upgrade by a provider (T054)', async () => {
    const guest = await fixture.newGuest();
    await ageSessions(guest.id, 24 * 60);
    const response = await link(guest.browser);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { url: string }).url).toMatch(/^https:\/\/accounts\.google\.com\//);
  });

  it('a visitor is still refused by the library', async () => {
    expect((await link(new Browser())).status).toBe(401);
  });
});
