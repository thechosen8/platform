import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { parseEnv } from '../src/env.ts';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildServerEnv, serverDir } from './helpers/spawn-server.ts';

const NUL = String.fromCharCode(0);
const RTL_OVERRIDE = String.fromCharCode(0x202e);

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

  it('refuses a blank AUTH_SECRET and a placeholder left in from an example file', () => {
    for (const bad of [
      ' '.repeat(32),
      ' '.repeat(64),
      '\t'.repeat(40),
      'change-me-to-a-long-random-secret-of-at-least-32-characters',
      'CHANGE-ME-to-a-long-random-secret-of-at-least-32-characters',
      'prefix-0123456789-Change-Me-0123456789-suffix',
    ]) {
      expect(invalidKeysOf({ ...required, AUTH_SECRET: bad }), JSON.stringify(bad)).toEqual(['AUTH_SECRET']);
    }
    const result = parseEnv({ ...required, AUTH_SECRET: 'change-me-to-a-long-random-secret-of-at-least-32-characters' });
    expect(JSON.stringify(result)).toBe('{"ok":false,"invalidKeys":["AUTH_SECRET"]}');
  });

  it('ships an example file whose AUTH_SECRET is empty, so a copied file cannot start the stack', () => {
    const example = readFileSync(resolve(serverDir, '..', '..', 'deploy', '.env.example'), 'utf8');
    const lines = example.split(/\r?\n/).filter((line) => line.startsWith('AUTH_SECRET'));
    expect(lines).toEqual(['AUTH_SECRET=']);
    const compose = readFileSync(resolve(serverDir, '..', '..', 'deploy', 'compose.yaml'), 'utf8');
    expect(compose).toContain('AUTH_SECRET: ${AUTH_SECRET:?');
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
    for (const bad of ['0', '-1', '16.5', 'sixteen', '121', '0x10', '1e1', '+16', ' 16', '16 ', '1_6', '0b11', 'Infinity']) {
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

  it('requires TLS for mail unless SMTP_REQUIRE_TLS is exactly false, and never allows that with a login', () => {
    const unset = parseEnv(required);
    expect(unset.ok && unset.data.SMTP_REQUIRE_TLS).toBe(true);
    const empty = parseEnv({ ...required, SMTP_REQUIRE_TLS: '' });
    expect(empty.ok && empty.data.SMTP_REQUIRE_TLS).toBe(true);
    const on = parseEnv({ ...required, SMTP_REQUIRE_TLS: 'true' });
    expect(on.ok && on.data.SMTP_REQUIRE_TLS).toBe(true);
    const off = parseEnv({ ...required, SMTP_REQUIRE_TLS: 'false' });
    expect(off.ok).toBe(true);
    expect(off.ok && off.data.SMTP_REQUIRE_TLS).toBe(false);
    for (const bad of ['0', 'no', 'False', 'FALSE', 'off', ' false', '1']) {
      expect(invalidKeysOf({ ...required, SMTP_REQUIRE_TLS: bad }), bad).toEqual(['SMTP_REQUIRE_TLS']);
    }
    const withLogin = { ...required, SMTP_USER: 'fixture-user', SMTP_PASSWORD: 'fixture-password' };
    expect(parseEnv({ ...withLogin, SMTP_REQUIRE_TLS: 'true' }).ok).toBe(true);
    expect(invalidKeysOf({ ...withLogin, SMTP_REQUIRE_TLS: 'false' })).toEqual(['SMTP_REQUIRE_TLS']);
    expect(invalidKeysOf({ ...withLogin, SMTP_SECURE: 'true', SMTP_REQUIRE_TLS: 'false' })).toEqual(['SMTP_REQUIRE_TLS']);
  });

  it('reads NODE_ENV as it is written, and an empty one as unset', () => {
    const production = parseEnv({ ...required, NODE_ENV: 'production' });
    expect(production.ok && production.data.NODE_ENV).toBe('production');
    const unset = parseEnv({ ...required, NODE_ENV: '' });
    expect(unset.ok && unset.data.NODE_ENV).toBeUndefined();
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
    for (const bad of ['0', '65536', '0x10', '1e3', '+25', '25.0', ' 25', '2_5', '-25']) {
      expect(invalidKeysOf({ ...required, SMTP_PORT: bad }), bad).toEqual(['SMTP_PORT']);
    }
    const leadingZero = parseEnv({ ...required, SMTP_PORT: '0587' });
    expect(leadingZero.ok && leadingZero.data.SMTP_PORT).toBe(587);
    expect(invalidKeysOf({ ...required, SMTP_SECURE: 'yes' })).toEqual(['SMTP_SECURE']);
    expect(invalidKeysOf({ ...required, SMTP_HOST: 'smtp host' })).toEqual(['SMTP_HOST']);
  });

  it('takes a host name or an address as SMTP_HOST and nothing else', () => {
    for (const good of ['mailpit', 'smtp.chosen8.example', 'mail_relay', '127.0.0.1', '::1', 'localhost', 'a-b.c-d.example']) {
      expect(invalidKeysOf({ ...required, SMTP_HOST: good }), good).toEqual([]);
    }
    for (const bad of [
      '',
      'smtp://x:y@smtp.chosen8.example/',
      'smtp://smtp.chosen8.example',
      'user:pw@smtp.chosen8.example',
      'smtp.chosen8.example:587',
      'smtp.chosen8.example/path',
      '[::1]',
      '-smtp.chosen8.example',
      'smtp..chosen8.example',
      'smtp.chosen8.example.',
      'smtp host',
      `smtp${NUL}.chosen8.example`,
      'a'.repeat(254),
    ]) {
      expect(invalidKeysOf({ ...required, SMTP_HOST: bad }), bad).toEqual(['SMTP_HOST']);
    }
  });

  it('allows http only for this machine: every other origin must be https', () => {
    const local = parseEnv({
      ...required,
      ALLOWED_ORIGINS: 'http://localhost:3001,http://127.0.0.1:3001,http://[::1]:3001,http://localhost,https://play.chosen8.example',
    });
    expect(local.ok).toBe(true);
    for (const bad of [
      'http://play.chosen8.example',
      'http://play.chosen8.example:3001',
      'http://127.0.0.2:3001',
      'http://localhost.chosen8.example',
      'http://127.0.0.1.chosen8.example',
      'http://0.0.0.0:3001',
      'http://192.168.1.10:3001',
      'https://play.chosen8.example,http://play.chosen8.example',
    ]) {
      expect(invalidKeysOf({ ...required, ALLOWED_ORIGINS: bad }), bad).toEqual(['ALLOWED_ORIGINS']);
    }
  });

  it('refuses a MAIL_FROM that is not one sender address or that could add a header', () => {
    expect(invalidKeysOf({ ...required, MAIL_FROM: 'no-reply@chosen8.example' })).toEqual([]);
    for (const bad of [
      'CHOSEN8',
      'no-reply@',
      'CHOSEN8 <no-reply@chosen8.example>\r\nBcc: other@chosen8.example',
      'no-reply@chosen8.example\nBcc: other@chosen8.example',
      'a@chosen8.example, b@chosen8.example',
      'CHOSEN8\r\nBcc: other@chosen8.example <no-reply@chosen8.example>',
      'CHOSEN8\nX <no-reply@chosen8.example>',
      'CHO\tSEN8 <no-reply@chosen8.example>',
      `CHO${NUL}SEN8 <no-reply@chosen8.example>`,
      `CHO${RTL_OVERRIDE}SEN8 <no-reply@chosen8.example>`,
      'no-reply@chosen8.example(c)',
      'CHOSEN8 <no-reply@chosen8.example(c)>',
      'CHOSEN8 (c) <no-reply@chosen8.example>',
      '"CHOSEN8" <no-reply@chosen8.example>',
      'CHOSEN8: <no-reply@chosen8.example>',
      'CHOSEN8 <no-reply@chosen8.example> ',
      ' <no-reply@chosen8.example>',
      'CHOSEN8 <a@b@chosen8.example>',
      'a@b@chosen8.example',
      `no-reply${NUL}@chosen8.example`,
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

describe('the settings of live play (feature 004)', () => {
  it('keeps tool games out of rooms unless ROOM_TOOL_GAMES is exactly 1', () => {
    const unset = parseEnv({ ...required });
    expect(unset.ok && unset.data.ROOM_TOOL_GAMES).toBe(false);
    const on = parseEnv({ ...required, ROOM_TOOL_GAMES: '1' });
    expect(on.ok && on.data.ROOM_TOOL_GAMES).toBe(true);
    for (const other of ['', '0', 'true', 'TRUE', 'yes', 'on', '01', '1 ', ' 1', '11', '1.0', '+1']) {
      const result = parseEnv({ ...required, ROOM_TOOL_GAMES: other });
      expect(result.ok).toBe(true);
      expect(result.ok && result.data.ROOM_TOOL_GAMES).toBe(false);
    }
  });

  it('names this process a unless NODE_ID says otherwise, and takes 1 to 16 lower-case letters and digits', () => {
    const unset = parseEnv({ ...required });
    expect(unset.ok && unset.data.NODE_ID).toBe('a');
    const empty = parseEnv({ ...required, NODE_ID: '' });
    expect(empty.ok && empty.data.NODE_ID).toBe('a');
    for (const good of ['a', 'b2', '0', 'node7', 'abcdefghij012345']) {
      const result = parseEnv({ ...required, NODE_ID: good });
      expect(result.ok && result.data.NODE_ID).toBe(good);
    }
    // The id is one segment of the socket's path (/ws/m/{node}/{matchId}) and a Redis value.
    for (const bad of ['A', 'Node', 'a-b', 'a_b', 'a.b', 'a/b', 'a b', ' a', 'a ', 'abcdefghij0123456', 'é', '..', 'a\nb', '%61']) {
      expect(invalidKeysOf({ ...required, NODE_ID: bad })).toEqual(['NODE_ID']);
    }
  });

  it('turns tool games on in the development overlay only: the stack file does not pass the setting, and the example file sets nothing', () => {
    const deploy = resolve(serverDir, '..', '..', 'deploy');
    const dev = readFileSync(resolve(deploy, 'compose.dev.yaml'), 'utf8');
    expect(dev).toMatch(/^ {6}ROOM_TOOL_GAMES: "1"$/m);
    const stack = readFileSync(resolve(deploy, 'compose.yaml'), 'utf8');
    expect(stack).not.toContain('ROOM_TOOL_GAMES');
    const example = readFileSync(resolve(deploy, '.env.example'), 'utf8').split(/\r?\n/);
    expect(example.some((line) => line.startsWith('#') && line.includes('ROOM_TOOL_GAMES'))).toBe(true);
    expect(example.filter((line) => !line.startsWith('#') && line.includes('ROOM_TOOL_GAMES'))).toEqual([]);
  });
});

describe('the environment the tests start the server with', () => {
  it('allows the origin of the port the server listens on', () => {
    const env = buildServerEnv({}, { runtime: 'node', port: 45678 });
    expect(env.ALLOWED_ORIGINS).toBe('http://127.0.0.1:45678');
    expect(env.PORT).toBe('45678');
    expect(parseEnv(env).ok).toBe(true);
  });

  it('keeps a value passed in from the environment, and lets the caller override both', () => {
    const base = {
      AUTH_SECRET: 'environment-auth-secret-0123456789-xyz',
      ALLOWED_ORIGINS: 'https://from-environment.chosen8.example',
      SMTP_HOST: 'from-environment',
      MAIL_FROM: 'from-environment@chosen8.example',
    };
    const kept = buildServerEnv(base, { runtime: 'node', port: 45678 });
    expect(kept.AUTH_SECRET).toBe(base.AUTH_SECRET);
    expect(kept.ALLOWED_ORIGINS).toBe(base.ALLOWED_ORIGINS);
    expect(kept.SMTP_HOST).toBe('from-environment');
    expect(kept.MAIL_FROM).toBe('from-environment@chosen8.example');

    const overridden = buildServerEnv(base, {
      runtime: 'node',
      port: 45678,
      env: { ALLOWED_ORIGINS: 'https://from-caller.chosen8.example', AUTH_SECRET: undefined },
    });
    expect(overridden.ALLOWED_ORIGINS).toBe('https://from-caller.chosen8.example');
    expect(overridden.AUTH_SECRET).toBeUndefined();
    // The listen address is always the test's own.
    expect(buildServerEnv({ HOST: '0.0.0.0', PORT: '1' }, { runtime: 'bun', port: 45678 })).toMatchObject({
      HOST: '127.0.0.1',
      PORT: '45678',
      SERVER_RUNTIME: 'bun',
    });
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
