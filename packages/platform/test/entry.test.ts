import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(resolve(packageDir, 'package.json'), 'utf8')) as {
  exports: Record<string, string>;
};

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"]([^'"]+)['"]/g;

/** Every package (bare specifier) reachable from a source file through static or dynamic imports and re-exports. */
function packagesReachedFrom(entry: string): Set<string> {
  const packages = new Set<string>();
  const seen = new Set<string>();
  const queue = [resolve(packageDir, entry)];
  while (queue.length > 0) {
    const file = queue.pop();
    if (file === undefined || seen.has(file)) continue;
    seen.add(file);
    expect(existsSync(file), `missing source file ${file}`).toBe(true);
    for (const match of readFileSync(file, 'utf8').matchAll(SPECIFIER)) {
      const specifier = match[1] ?? '';
      if (specifier.startsWith('.')) queue.push(resolve(dirname(file), specifier));
      else packages.add(specifier);
    }
  }
  return packages;
}

describe('package entries', () => {
  it('has the entries: root, auth, handles, ids, lobby, mail, privacy, profiles, ratelimit, room-codes, testing', () => {
    expect(Object.keys(manifest.exports).sort()).toEqual(['.', './auth', './handles', './ids', './lobby', './mail', './privacy', './profiles', './ratelimit', './room-codes', './testing']);
  });

  it('keeps the privacy entry to the database: no auth or mail library', () => {
    const reached = [...packagesReachedFrom(manifest.exports['./privacy'] ?? 'missing')].filter((name) => !name.startsWith('node:')).sort();
    expect(reached).toEqual(['@chosen8/db/client', '@chosen8/db/schema', 'drizzle-orm']);
  });

  it('keeps the profiles entry to the database: no auth or mail library', () => {
    const reached = [...packagesReachedFrom(manifest.exports['./profiles'] ?? 'missing')].filter((name) => !name.startsWith('node:')).sort();
    expect(reached).toEqual(['@chosen8/db/client', '@chosen8/db/schema', 'drizzle-orm']);
  });

  it('keeps the pure parts of live play free of every library: ids and room codes import nothing, the lobby only the engine and the registry', () => {
    for (const entry of ['./ids', './room-codes']) {
      expect([...packagesReachedFrom(manifest.exports[entry] ?? 'missing')], entry).toEqual([]);
    }
    expect([...packagesReachedFrom(manifest.exports['./lobby'] ?? 'missing')].sort()).toEqual(['@chosen8/engine', '@chosen8/games-registry']);
  });

  it('keeps the mail and auth libraries out of the root entry and out of handles, so a page can import them', () => {
    for (const entry of ['.', './handles']) {
      const reached = packagesReachedFrom(manifest.exports[entry] ?? 'missing');
      expect([...reached], entry).not.toContain('nodemailer');
      expect([...reached].filter((name) => name.startsWith('better-auth') || name.startsWith('drizzle-orm') || name.startsWith('@chosen8/')), entry).toEqual([]);
      expect([...reached].filter((name) => !name.startsWith('node:')), entry).toEqual([]);
    }
  });

  it('finds the mail library from the mail entry, which proves the walk above can find it', () => {
    expect([...packagesReachedFrom(manifest.exports['./mail'] ?? 'missing')]).toContain('nodemailer');
  });

  it('finds the auth library from the auth entry and not from mail or ratelimit', () => {
    expect([...packagesReachedFrom(manifest.exports['./auth'] ?? 'missing')]).toContain('better-auth');
    for (const entry of ['./mail', './ratelimit']) {
      const reached = [...packagesReachedFrom(manifest.exports[entry] ?? 'missing')];
      expect(reached.filter((name) => name.startsWith('better-auth')), entry).toEqual([]);
    }
    expect([...packagesReachedFrom(manifest.exports['./ratelimit'] ?? 'missing')].filter((name) => !name.startsWith('node:'))).toEqual([]);
  });

  it('keeps test helpers off the production entries', async () => {
    const root = await import('../src/index.ts');
    const mail = await import('../src/mail/index.ts');
    const testing = await import('../src/testing/index.ts');
    expect(Object.keys(root)).not.toContain('createRecordingMailer');
    expect(Object.keys(mail)).not.toContain('createRecordingMailer');
    expect(Object.keys(testing)).toContain('createRecordingMailer');
    expect(Object.keys(root)).not.toContain('createDevMailer');
    expect(Object.keys(root)).toContain('checkHandle');
    expect(Object.keys(root)).toContain('isPlaceholderEmail');
    expect(Object.keys(root)).not.toContain('createAuth');
  });
});
