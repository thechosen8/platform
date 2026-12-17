import { describe, expect, it } from 'vitest';
import { isPlaceholderEmail, placeholderEmail, realEmailOrNull } from '../../src/auth/placeholder.ts';

describe('placeholder addresses (research.md D5)', () => {
  it('knows a placeholder by its domain, directly or as a subdomain, whatever the letter case', () => {
    for (const email of [
      'abc123@placeholder.invalid',
      'abc123@anonymous.placeholder.invalid',
      'temp-x@Anonymous.Placeholder.INVALID',
      'deleted-u1@deleted.placeholder.invalid',
    ]) {
      expect(isPlaceholderEmail(email), email).toBe(true);
    }
  });

  it('does not take a real address for a placeholder, also when it only looks like one', () => {
    for (const email of [
      'lumen@chosen8.example',
      'placeholder.invalid@chosen8.example',
      'lumen@placeholder.invalid.chosen8.example',
      'lumen@notplaceholder.invalid',
      'lumen@placeholder.invalid.',
      'no-at-sign.placeholder.invalid',
      '',
    ]) {
      expect(isPlaceholderEmail(email), email).toBe(false);
    }
  });

  it('gives null for a placeholder and the address itself otherwise', () => {
    expect(realEmailOrNull('abc@anonymous.placeholder.invalid')).toBeNull();
    expect(realEmailOrNull('lumen@chosen8.example')).toBe('lumen@chosen8.example');
  });

  it('builds a lower-case placeholder that it recognises, as the database requires of user.email', () => {
    const email = placeholderEmail('deleted', 'AbC123xYz');
    expect(email).toBe('abc123xyz@deleted.placeholder.invalid');
    expect(email).toBe(email.toLowerCase());
    expect(isPlaceholderEmail(email)).toBe(true);
    expect(placeholderEmail('provider', 'discord-900000000000000001')).toBe('discord-900000000000000001@provider.placeholder.invalid');
  });

  it('refuses an identifier that could change the address', () => {
    for (const identifier of ['', 'a@b', 'a b', 'a<b>', 'x'.repeat(65), '.hidden', 'a\nb']) {
      expect(() => placeholderEmail('deleted', identifier), JSON.stringify(identifier)).toThrow(RangeError);
    }
  });
});
