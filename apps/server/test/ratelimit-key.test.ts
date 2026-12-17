import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createServerRateLimiter, deriveRateLimitKey } from '../src/ratelimit.ts';

const SECRET = 'fixture-auth-secret-0123456789-abcdef';

describe('deriveRateLimitKey (review of PR #33, finding 11)', () => {
  it('gives 32 bytes, the same for the same secret and others for another', () => {
    const key = deriveRateLimitKey(SECRET);
    expect(key).toBeInstanceOf(Uint8Array);
    expect(key.byteLength).toBe(32);
    expect(Buffer.from(deriveRateLimitKey(SECRET)).toString('hex')).toBe(Buffer.from(key).toString('hex'));
    expect(Buffer.from(deriveRateLimitKey(`${SECRET}x`)).toString('hex')).not.toBe(Buffer.from(key).toString('hex'));
  });

  it('is not the secret, nor a plain hash of it', () => {
    const hexKey = Buffer.from(deriveRateLimitKey(SECRET)).toString('hex');
    expect(Buffer.from(deriveRateLimitKey(SECRET)).toString('utf8')).not.toContain(SECRET);
    expect(hexKey).not.toBe(Buffer.from(SECRET).toString('hex').slice(0, 64));
    expect(hexKey).not.toBe(createHash('sha256').update(SECRET).digest('hex'));
  });

  it('refuses an empty secret', () => {
    expect(() => deriveRateLimitKey('')).toThrow(RangeError);
  });
});

describe('createServerRateLimiter', () => {
  it('hashes subjects under the derived key, never under the secret itself', async () => {
    const keys: string[] = [];
    const client = {
      eval: async (_script: string, numberOfKeys: number, ...args: Array<string | number>) => {
        keys.push(...args.slice(0, numberOfKeys).map(String));
        return [1, 0, 0];
      },
    };
    await createServerRateLimiter(client, SECRET).take('guestCreation', '203.0.113.7');
    await createServerRateLimiter(client, `${SECRET}x`).take('guestCreation', '203.0.113.7');
    expect(keys).toHaveLength(2);
    expect(keys[0]).toMatch(/^c8:rl:guest-creation:[0-9a-f]{64}$/);
    expect(keys[0]).not.toBe(keys[1]);
    expect(keys[0]).not.toContain(createHash('sha256').update('203.0.113.7').digest('hex'));
  });
});
