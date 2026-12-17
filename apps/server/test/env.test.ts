import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { parseEnv } from '../src/env.ts';
import { serverDir } from './helpers/spawn-server.ts';

// Made-up values only: no real secret, address or host.
const required = {
  DATABASE_URL: 'postgres://postgres:fixture@127.0.0.1:5432/chosen8',
  REDIS_URL: 'redis://127.0.0.1:6379',
  AUTH_SECRET: 'fixture-auth-secret-0123456789-abcdef',
  ALLOWED_ORIGINS: 'https://play.chosen8.example',
  SMTP_HOST: 'mailpit',
  MAIL_FROM: 'CHOSEN8 <no-reply@chosen8.example>',
} as const;

function invalidKeysOf(raw: Record<string, string | undefined>): readonly string[] {
  const result = parseEnv(raw);
  return result.ok ? [] : result.invalidKeys;
}

describe('env.ts schema validation', () => {
  it('accepts required variables and applies defaults for optional ones', () => {
    const result = parseEnv({ ...required });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.PORT).toBe(3000);
      expect(result.data.LOG_LEVEL).toBe('info');
      expect(result.data.SERVER_RUNTIME).toBeUndefined();
    }
  });

  it('lists missing required variable names', () => {
    const result = parseEnv({});
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.invalidKeys).toEqual([
        'ALLOWED_ORIGINS',
        'AUTH_SECRET',
        'DATABASE_URL',
        'MAIL_FROM',
        'REDIS_URL',
        'SMTP_HOST',
      ]);
    }
  });

  it('rejects invalid PORT and SERVER_RUNTIME values', () => {
    const result = parseEnv({
      ...required,
      PORT: '70000',
      SERVER_RUNTIME: 'deno',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.invalidKeys).toEqual(['PORT', 'SERVER_RUNTIME']);
    }
  });
});

describe('env.ts accounts variables (feature 003)', () => {
  it('refuses a missing, empty or short AUTH_SECRET', () => {
    const { AUTH_SECRET: _secret, ...withoutSecret } = required;
    expect(invalidKeysOf(withoutSecret)).toEqual(['AUTH_SECRET']);
    expect(invalidKeysOf({ ...required, AUTH_SECRET: '' })).toEqual(['AUTH_SECRET']);
    expect(invalidKeysOf({ ...required, AUTH_SECRET: 'a'.repeat(31) })).toEqual(['AUTH_SECRET']);
    expect(invalidKeysOf({ ...required, AUTH_SECRET: 'a'.repeat(32) })).toEqual([]);
  });

  it('applies the defaults: minimum age 16, draft document versions, SMTP port 587 without TLS from the start', () => {
    const result = parseEnv({ ...required });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.MIN_ACCOUNT_AGE).toBe(16);
      expect(result.data.TERMS_VERSION).toBe('draft-1');
      expect(result.data.PRIVACY_VERSION).toBe('draft-1');
      expect(result.data.SMTP_PORT).toBe(587);
      expect(result.data.SMTP_SECURE).toBe(false);
      expect(result.data.SMTP_USER).toBeUndefined();
      expect(result.data.SMTP_PASSWORD).toBeUndefined();
      expect(result.data.GOOGLE_CLIENT_ID).toBeUndefined();
      expect(result.data.GOOGLE_CLIENT_SECRET).toBeUndefined();
      expect(result.data.DISCORD_CLIENT_ID).toBeUndefined();
      expect(result.data.DISCORD_CLIENT_SECRET).toBeUndefined();
    }
  });

  it('reads MIN_ACCOUNT_AGE as a whole number of years and refuses anything else', () => {
    const result = parseEnv({ ...required, MIN_ACCOUNT_AGE: '13' });
    expect(result.ok && result.data.MIN_ACCOUNT_AGE).toBe(13);
    for (const bad of ['0', '-1', '16.5', 'sixteen', '121']) {
      expect(invalidKeysOf({ ...required, MIN_ACCOUNT_AGE: bad })).toEqual(['MIN_ACCOUNT_AGE']);
    }
  });

  it('parses ALLOWED_ORIGINS as a comma-separated list, trimming spaces and dropping repeats', () => {
    const result = parseEnv({
      ...required,
      ALLOWED_ORIGINS:
        ' https://play.chosen8.example , http://127.0.0.1:3001,https://app.chosen8.example,https://play.chosen8.example,',
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.ALLOWED_ORIGINS).toEqual([
        'https://play.chosen8.example',
        'http://127.0.0.1:3001',
        'https://app.chosen8.example',
      ]);
    }
  });

  it('refuses an ALLOWED_ORIGINS entry that is not exactly an http or https origin', () => {
    const bad = [
      '',
      ' , ',
      '*',
      'play.chosen8.example',
      'https://play.chosen8.example/',
      'https://play.chosen8.example/path',
      'https://play.chosen8.example?x=1',
      'https://user:pw@play.chosen8.example',
      'https://PLAY.chosen8.example',
      'https://*.chosen8.example',
      'ftp://play.chosen8.example',
      'javascript:alert(1)',
      'null',
      'https://play.chosen8.example,not-an-origin',
    ];
    for (const value of bad) {
      expect(invalidKeysOf({ ...required, ALLOWED_ORIGINS: value }), value).toEqual(['ALLOWED_ORIGINS']);
    }
  });

  it('takes a sign-in provider only as a complete pair and names the missing half', () => {
    const both = parseEnv({
      ...required,
      GOOGLE_CLIENT_ID: 'fixture-google-id',
      GOOGLE_CLIENT_SECRET: 'fixture-google-secret',
      DISCORD_CLIENT_ID: 'fixture-discord-id',
      DISCORD_CLIENT_SECRET: 'fixture-discord-secret',
    });
    expect(both.ok).toBe(true);
    if (both.ok) {
      expect(both.data.GOOGLE_CLIENT_ID).toBe('fixture-google-id');
      expect(both.data.DISCORD_CLIENT_SECRET).toBe('fixture-discord-secret');
    }
    expect(invalidKeysOf({ ...required, GOOGLE_CLIENT_ID: 'fixture-google-id' })).toEqual(['GOOGLE_CLIENT_SECRET']);
    expect(invalidKeysOf({ ...required, GOOGLE_CLIENT_SECRET: 'fixture-google-secret' })).toEqual(['GOOGLE_CLIENT_ID']);
    expect(invalidKeysOf({ ...required, DISCORD_CLIENT_ID: 'fixture-discord-id' })).toEqual(['DISCORD_CLIENT_SECRET']);
    expect(invalidKeysOf({ ...required, DISCORD_CLIENT_SECRET: 'fixture-discord-secret' })).toEqual(['DISCORD_CLIENT_ID']);
  });

  it('treats an optional variable set to an empty string as unset (Compose passes unset ones that way)', () => {
    const result = parseEnv({
      ...required,
      GOOGLE_CLIENT_ID: '',
      GOOGLE_CLIENT_SECRET: '',
      DISCORD_CLIENT_ID: '',
      DISCORD_CLIENT_SECRET: '',
      SMTP_USER: '',
      SMTP_PASSWORD: '',
      SMTP_PORT: '',
      SMTP_SECURE: '',
      MIN_ACCOUNT_AGE: '',
      TERMS_VERSION: '',
      PRIVACY_VERSION: '',
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.GOOGLE_CLIENT_ID).toBeUndefined();
      expect(result.data.SMTP_USER).toBeUndefined();
      expect(result.data.SMTP_PORT).toBe(587);
      expect(result.data.SMTP_SECURE).toBe(false);
      expect(result.data.MIN_ACCOUNT_AGE).toBe(16);
      expect(result.data.TERMS_VERSION).toBe('draft-1');
    }
  });

  it('reads the SMTP settings and refuses half a login, a bad port and a bad TLS flag', () => {
    const result = parseEnv({
      ...required,
      SMTP_HOST: 'smtp.chosen8.example',
      SMTP_PORT: '465',
      SMTP_SECURE: 'true',
      SMTP_USER: 'fixture-user',
      SMTP_PASSWORD: 'fixture-password',
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.SMTP_HOST).toBe('smtp.chosen8.example');
      expect(result.data.SMTP_PORT).toBe(465);
      expect(result.data.SMTP_SECURE).toBe(true);
      expect(result.data.SMTP_USER).toBe('fixture-user');
    }
    expect(invalidKeysOf({ ...required, SMTP_USER: 'fixture-user' })).toEqual(['SMTP_PASSWORD']);
    expect(invalidKeysOf({ ...required, SMTP_PASSWORD: 'fixture-password' })).toEqual(['SMTP_USER']);
    expect(invalidKeysOf({ ...required, SMTP_PORT: '0' })).toEqual(['SMTP_PORT']);
    expect(invalidKeysOf({ ...required, SMTP_SECURE: 'yes' })).toEqual(['SMTP_SECURE']);
    expect(invalidKeysOf({ ...required, SMTP_HOST: 'smtp host' })).toEqual(['SMTP_HOST']);
  });

  it('refuses a MAIL_FROM that is not one sender address or that could add a header', () => {
    expect(invalidKeysOf({ ...required, MAIL_FROM: 'no-reply@chosen8.example' })).toEqual([]);
    for (const bad of [
      'CHOSEN8',
      'no-reply@',
      'CHOSEN8 <no-reply@chosen8.example>\r\nBcc: other@chosen8.example',
      'no-reply@chosen8.example\nBcc: other@chosen8.example',
      'a@chosen8.example, b@chosen8.example',
    ]) {
      expect(invalidKeysOf({ ...required, MAIL_FROM: bad }), bad).toEqual(['MAIL_FROM']);
    }
  });

  it('refuses empty or over-long document versions', () => {
    const result = parseEnv({ ...required, TERMS_VERSION: '2027-01', PRIVACY_VERSION: '2027-02' });
    expect(result.ok && result.data.TERMS_VERSION).toBe('2027-01');
    expect(result.ok && result.data.PRIVACY_VERSION).toBe('2027-02');
    expect(invalidKeysOf({ ...required, TERMS_VERSION: 'v'.repeat(65) })).toEqual(['TERMS_VERSION']);
    expect(invalidKeysOf({ ...required, PRIVACY_VERSION: 'two words' })).toEqual(['PRIVACY_VERSION']);
  });

  it('reports names only: no value of any variable appears in the result', () => {
    const values = {
      ...required,
      AUTH_SECRET: 'short-secret-value',
      GOOGLE_CLIENT_SECRET: 'fixture-google-secret-value',
      SMTP_PASSWORD: 'fixture-smtp-password-value',
      ALLOWED_ORIGINS: 'https://bad-origin.chosen8.example/with-path',
    };
    const result = parseEnv(values);
    expect(result.ok).toBe(false);
    const printed = JSON.stringify(result);
    for (const value of Object.values(values)) {
      expect(printed).not.toContain(value);
    }
    expect(invalidKeysOf(values)).toEqual(['ALLOWED_ORIGINS', 'AUTH_SECRET', 'GOOGLE_CLIENT_ID', 'SMTP_USER']);
  });
});

describe('env.ts fail-fast startup (negative secret-leak checks)', () => {
  it('exits non-zero naming a too-short AUTH_SECRET and never prints it or any other secret', () => {
    const authSecret = 'too-short-auth-secret-qwe456';
    const googleSecret = 'fixture-google-secret-rty789';
    const smtpPassword = 'fixture-smtp-password-uio012';
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...required,
      AUTH_SECRET: authSecret,
      GOOGLE_CLIENT_ID: 'fixture-google-id',
      GOOGLE_CLIENT_SECRET: googleSecret,
      SMTP_USER: 'fixture-user',
      SMTP_PASSWORD: smtpPassword,
    };

    const proc = spawnSync(process.execPath, ['src/main.ts'], {
      cwd: serverDir,
      env,
      encoding: 'utf8',
      timeout: 5000,
    });

    expect(proc.status).toBe(1);
    const combined = `${proc.stdout}\n${proc.stderr}`;
    expect(combined).toContain('AUTH_SECRET');
    expect(combined).not.toContain(authSecret);
    expect(combined).not.toContain(googleSecret);
    expect(combined).not.toContain(smtpPassword);
  });

  it('exits non-zero naming missing DATABASE_URL and never prints REDIS_URL secret', () => {
    const redisSecret = 'super-secret-redis-token-xyz987';
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      REDIS_URL: `redis://:${redisSecret}@127.0.0.1:6379`,
    };
    delete env.DATABASE_URL;

    const proc = spawnSync(process.execPath, ['src/main.ts'], {
      cwd: serverDir,
      env,
      encoding: 'utf8',
      timeout: 5000,
    });

    expect(proc.status).toBe(1);
    const combined = `${proc.stdout}\n${proc.stderr}`;
    expect(combined).toContain('DATABASE_URL');
    expect(combined).not.toContain(redisSecret);
  });

  it('exits non-zero naming invalid SERVER_RUNTIME and never prints DATABASE_URL secret', () => {
    const dbSecret = 'super-secret-pg-password-abc123';
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DATABASE_URL: `postgres://postgres:${dbSecret}@127.0.0.1:5432/chosen8`,
      REDIS_URL: 'redis://127.0.0.1:6379',
      SERVER_RUNTIME: 'invalid-runtime-value',
    };

    const proc = spawnSync(process.execPath, ['src/main.ts'], {
      cwd: serverDir,
      env,
      encoding: 'utf8',
      timeout: 5000,
    });

    expect(proc.status).toBe(1);
    const combined = `${proc.stdout}\n${proc.stderr}`;
    expect(combined).toContain('SERVER_RUNTIME');
    expect(combined).not.toContain(dbSecret);
    expect(combined).not.toContain('invalid-runtime-value');
  });
});
