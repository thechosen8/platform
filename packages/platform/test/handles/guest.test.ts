import { describe, expect, it } from 'vitest';
import { generateGuestHandle, GUEST_HANDLE_ALPHABET, isGuestHandle } from '../../src/handles/guest.ts';
import { isReservedHandle } from '../../src/handles/reserved.ts';
import { checkHandle, HANDLE_PATTERN } from '../../src/handles/validate.ts';

const fixed = (...bytes: number[]) => (length: number): Uint8Array => {
  expect(length).toBe(6);
  return Uint8Array.from(bytes);
};

describe('guest handles (research R2, data-model.md profiles.handle)', () => {
  it('uses 32 distinct lower-case characters with no look-alikes', () => {
    expect(GUEST_HANDLE_ALPHABET).toHaveLength(32);
    expect(new Set(GUEST_HANDLE_ALPHABET).size).toBe(32);
    expect(GUEST_HANDLE_ALPHABET).toMatch(/^[0-9a-z]+$/);
    for (const confusing of ['i', 'l', 'o', 'u']) {
      expect(GUEST_HANDLE_ALPHABET).not.toContain(confusing);
    }
  });

  it('is guest- and six characters, the same for the same random bytes', () => {
    expect(generateGuestHandle(fixed(0, 1, 2, 3, 4, 5))).toBe('guest-012345');
    expect(generateGuestHandle(fixed(0, 1, 2, 3, 4, 5))).toBe('guest-012345');
    expect(generateGuestHandle(fixed(31, 30, 29, 28, 27, 26))).toBe('guest-zyxwvt');
  });

  it('uses only the low five bits of each byte, so every character is equally likely', () => {
    expect(generateGuestHandle(fixed(32, 64, 96, 128, 160, 224))).toBe('guest-000000');
    expect(generateGuestHandle(fixed(255, 255, 255, 255, 255, 255))).toBe('guest-zzzzzz');
    const seen = new Set<string>();
    for (let byte = 0; byte < 256; byte += 1) {
      seen.add(generateGuestHandle(fixed(byte, 0, 0, 0, 0, 0)).charAt(6));
    }
    expect([...seen].sort().join('')).toBe([...GUEST_HANDLE_ALPHABET].sort().join(''));
  });

  it('fits the handle format and is recognised as a guest handle', () => {
    const handle = generateGuestHandle(fixed(7, 19, 2, 22, 9, 30));
    expect(handle).toMatch(/^guest-[0-9a-z]{6}$/);
    expect(handle).toMatch(HANDLE_PATTERN);
    expect(isGuestHandle(handle)).toBe(true);
  });

  it('can never be taken by an account: the account check refuses it as reserved', () => {
    const handle = generateGuestHandle();
    expect(isReservedHandle(handle)).toBe(true);
    expect(checkHandle(handle)).toEqual({ ok: false, reason: 'reserved' });
  });

  it('draws from the system random source by default', () => {
    const handles = new Set<string>();
    for (let n = 0; n < 200; n += 1) {
      const handle = generateGuestHandle();
      expect(isGuestHandle(handle)).toBe(true);
      handles.add(handle);
    }
    // 200 draws from about a thousand million values: a repeat here means the source is broken.
    expect(handles.size).toBe(200);
  });

  it('refuses a random source that returns too few bytes', () => {
    expect(() => generateGuestHandle(() => Uint8Array.from([1, 2, 3]))).toThrow();
  });

  it.each(['guest-abc12', 'guest-abc1234', 'guest-abcdei', 'guest-ABC123', 'Guest-abc123', 'guest_abc123', 'guestabc123', 'lumen_fox', ''])(
    'does not take %s for a generated guest handle',
    (handle) => {
      expect(isGuestHandle(handle)).toBe(false);
    },
  );
});
