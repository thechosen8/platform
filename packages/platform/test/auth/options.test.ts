import type { Database } from '@chosen8/db/client';
import { describe, expect, it } from 'vitest';
import { buildAuthOptions, type AuthConfig } from '../../src/auth/index.ts';
import { accountSettings } from './helpers.ts';

// The settings of research.md D1 to D7, read from the configuration object itself. What they do
// is shown against the library in auth.int.test.ts and anonymous-link.spike.test.ts.

const base: AuthConfig = {
  db: {} as Database,
  secret: 'fixture-auth-secret-0123456789-abcdef',
  baseUrl: 'https://play.chosen8.example',
  allowedOrigins: ['https://play.chosen8.example', 'https://app.chosen8.example'],
  log: () => {},
  ...accountSettings(),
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

  it('throws what the library does not handle, closes its routes outside the contract and never defers work (review of PR #33)', () => {
    expect(options.onAPIError).toEqual({ throw: true });
    expect([...options.disabledPaths].sort()).toEqual([
      '/account-info',
      '/change-email',
      '/get-access-token',
      '/list-sessions',
      '/refresh-token',
      '/revoke-session',
      '/send-verification-email',
      '/update-user',
      '/verify-email',
      '/verify-password',
    ]);
    expect('backgroundTasks' in options.advanced).toBe(false);
  });

  it('has the password and reset settings of the spec (T035; FR-007, FR-009, FR-010)', () => {
    const settings = options.emailAndPassword;
    expect(settings.minPasswordLength).toBe(8);
    expect(settings.maxPasswordLength).toBe(128);
    // Signing up signs nobody in, so a new and a known address are answered alike.
    expect(settings.autoSignIn).toBe(false);
    expect('requireEmailVerification' in settings).toBe(false);
    expect(settings.resetPasswordTokenExpiresIn).toBe(3600);
    expect(settings.revokeSessionsOnPasswordReset).toBe(true);
    expect(typeof settings.sendResetPassword).toBe('function');
    // Verification links are the platform's own; the library's are not configured at all.
    expect('emailVerification' in options).toBe(false);
    expect((options.user as { changeEmail?: unknown }).changeEmail).toBeUndefined();
    // A reset token is stored as a hash.
    expect(options.verification).toEqual({ storeIdentifier: 'hashed' });
    expect(options.rateLimit).toEqual({ enabled: false });
  });

  it('empties the name, the picture and the provider tokens in its database hooks', async () => {
    const user = options.databaseHooks.user;
    expect(await user.create.before({ name: 'Given', image: 'https://images.chosen8.example/a.png', email: 'a@chosen8.example' })).toEqual({
      data: { name: '', image: null, email: 'a@chosen8.example' },
    });
    expect(await user.update.before({ name: 'Given', emailVerified: true })).toEqual({ data: { name: '', emailVerified: true } });
    expect(await user.update.before({ emailVerified: true })).toEqual({ data: { emailVerified: true } });
    const account = options.databaseHooks.account;
    expect(await account.update.before({ accessToken: 'fixture', scope: 'email' })).toEqual({ data: { accessToken: null, scope: 'email' } });
    expect(await account.create.before({ providerId: 'google', idToken: 'fixture', password: null })).toEqual({
      data: { providerId: 'google', password: null, accessToken: null, refreshToken: null, idToken: null, accessTokenExpiresAt: null, refreshTokenExpiresAt: null },
    });
  });
});
