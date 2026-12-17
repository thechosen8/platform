import { describe, expect, it } from 'vitest';
import { createLibraryLogger } from '../../src/auth/log.ts';

describe('the library\'s log lines', () => {
  it('keeps the level, the message and each error\'s name and code as one JSON line', () => {
    const lines: string[] = [];
    const logger = createLibraryLogger((line) => lines.push(line));
    logger.log('error', 'Failed to create user', Object.assign(new TypeError('boom'), { code: '23505' }));
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '')).toEqual({
      level: 'error',
      msg: 'auth_library',
      text: 'Failed to create user',
      errors: [{ name: 'TypeError', code: '23505' }],
    });
  });

  it('drops everything else the library passes: users, tokens, hashes, error messages and stacks', () => {
    const lines: string[] = [];
    const logger = createLibraryLogger((line) => lines.push(line));
    const secrets = ['fixture-session-token-value', 'fixture-password-hash-value', 'someone@chosen8.example', 'fixture-secret-in-error'];
    logger.log(
      'error',
      'Unable to link account',
      { session: { token: secrets[0] }, account: { password: secrets[1] }, user: { email: secrets[2] } },
      new Error(`Key (email)=(${secrets[2]}) already exists ${secrets[3]}`),
      secrets[0],
    );
    for (const secret of secrets) expect(lines.join('\n')).not.toContain(secret);
    expect(lines).toHaveLength(1);
  });

  it('asks the library for warnings and errors only, and cuts a long message', () => {
    const lines: string[] = [];
    const logger = createLibraryLogger((line) => lines.push(line));
    expect(logger.level).toBe('warn');
    logger.log('warn', 'x'.repeat(1000));
    expect((JSON.parse(lines[0] ?? '') as { text: string }).text).toHaveLength(300);
  });
});
