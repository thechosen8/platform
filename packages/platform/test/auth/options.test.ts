import type { Database } from '@chosen8/db/client';
import { describe, expect, it } from 'vitest';
import { buildAuthOptions, type AuthConfig } from '../../src/auth/index.ts';

// The settings of research.md D1 to D7, read from the configuration object itself. What they do
// is shown against the library in auth.int.test.ts and anonymous-link.spike.test.ts.

const base: AuthConfig = {
  db: {} as Database,
  secret: 'fixture-auth-secret-0123456789-abcdef',
  baseUrl: 'https://play.chosen8.example',
  allowedOrigins: ['https://play.chosen8.example', 'https://app.chosen8.example'],
  log: () => {},
};

describe('the library configuration (T008)', () => {
  const options = buildAuthOptions(base);

  it('leaves telemetry unset, so nothing is sent (D7)', () => {
    expect('telemetry' in options).toBe(false);
    expect((options as { telemetry?: { enabled?: boolean } }).telemetry?.enabled).not.toBe(true);
  });

  it('takes the secret and the address it is given, and is mounted at /api/auth', () => {
    expect(options.secret).toBe(base.secret);
    expect(options.baseURL).toBe('https://play.chosen8.example');
    expect(options.basePath).toBe('/api/auth');
    expect(options.trustedOrigins).toEqual(base.allowedOrigins);
  });

  it('has the anonymous plugin that never deletes a guest, and bearer tokens only in signed form (D1, D2)', () => {
    const byId = Object.fromEntries(options.plugins.map((plugin) => [plugin.id, plugin.options as Record<string, unknown> | undefined]));
    expect(Object.keys(byId).sort()).toEqual(['anonymous', 'bearer']);
    expect(byId['anonymous']).toEqual({ disableDeleteAnonymousUser: true });
    expect(byId['bearer']).toEqual({ requireSignature: true });
  });

  it('leaves the library\'s delete route and its rate limiter off (D3, D4)', () => {
    expect('deleteUser' in options.user).toBe(false);
    expect(options.rateLimit).toEqual({ enabled: false });
  });

  it('has one session lifetime of 90 days with a one-day refresh (D6)', () => {
    expect(options.session).toEqual({ expiresIn: 90 * 86_400, updateAge: 86_400 });
  });

  it('never links by matching address, and lets a link carry another address (D7, D1)', () => {
    expect(options.account.accountLinking).toEqual({ disableImplicitLinking: true, allowDifferentEmails: true });
  });

  it('sets the cookie HttpOnly, SameSite=Lax and Secure over https, and reads one address header', () => {
    expect(options.advanced.defaultCookieAttributes).toEqual({ httpOnly: true, sameSite: 'lax', secure: true });
    expect(options.advanced.useSecureCookies).toBe(true);
    expect(options.advanced.ipAddress).toEqual({ ipAddressHeaders: ['x-forwarded-for'] });
    expect('trustedProxies' in options.advanced.ipAddress).toBe(false);
  });

  it('does not mark cookies Secure for the plain-http loopback address of development and tests', () => {
    const local = buildAuthOptions({ ...base, baseUrl: 'http://127.0.0.1:3000', allowedOrigins: ['http://127.0.0.1:3000'] });
    expect(local.advanced.useSecureCookies).toBe(false);
    expect(local.advanced.defaultCookieAttributes.secure).toBe(false);
  });

  it('offers a provider only when its credentials are given, and never creates an account by a plain sign-in (D1)', () => {
    expect(options.socialProviders).toEqual({});
    const both = buildAuthOptions({
      ...base,
      google: { clientId: 'fixture-google-id', clientSecret: 'fixture-google-secret' },
      discord: { clientId: 'fixture-discord-id', clientSecret: 'fixture-discord-secret' },
    });
    expect(both.socialProviders).toEqual({
      google: { clientId: 'fixture-google-id', clientSecret: 'fixture-google-secret', disableImplicitSignUp: true, disableIdTokenSignIn: true },
      discord: { clientId: 'fixture-discord-id', clientSecret: 'fixture-discord-secret', disableImplicitSignUp: true, disableIdTokenSignIn: true },
    });
    const one = buildAuthOptions({ ...base, discord: { clientId: 'fixture-discord-id', clientSecret: 'fixture-discord-secret' } });
    expect(Object.keys(one.socialProviders)).toEqual(['discord']);
  });

  it('has the hook and the gate that keep a guest session from creating a second user (D1)', () => {
    expect(typeof options.hooks.before).toBe('function');
    expect(typeof options.user.validateUserInfo).toBe('function');
  });
});
