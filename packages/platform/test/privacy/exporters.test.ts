import { describe, expect, it } from 'vitest';
import { ACCOUNTS_EXPORTERS, createExportRegistry, type Exporter } from '../../src/privacy/exporters.ts';

// T061: the registry of the data export's sections, without a database. What the four sections
// read is apps/server/test/privacy/export.int.test.ts.

const exporter = (section: string): Exporter => ({ section, collect: async () => null });

describe('export registry (T061)', () => {
  it('holds the four sections of this feature, in the order of data-model.md', () => {
    expect(ACCOUNTS_EXPORTERS.map((entry) => entry.section)).toEqual(['account', 'profile', 'signInMethods', 'sessions']);
    expect(createExportRegistry().sections()).toEqual(['account', 'profile', 'signInMethods', 'sessions']);
  });

  it('takes a later feature section after them', () => {
    const registry = createExportRegistry();
    registry.register(exporter('matchHistory'));
    expect(registry.sections()).toEqual(['account', 'profile', 'signInMethods', 'sessions', 'matchHistory']);
  });

  it('refuses a section name that is taken, and one that is not a plain name', () => {
    const registry = createExportRegistry();
    expect(() => registry.register(exporter('account'))).toThrow(RangeError);
    for (const name of ['', 'Account', '__proto__', 'constructor!', 'match-history', '9lives', 'a'.repeat(65)]) {
      expect(() => registry.register(exporter(name)), name).toThrow(RangeError);
    }
    expect(() => registry.register({ section: 'noCollect' } as unknown as Exporter)).toThrow(TypeError);
    expect(registry.sections()).toHaveLength(4);
  });

  it('can start empty', () => {
    expect(createExportRegistry([]).sections()).toEqual([]);
  });
});
