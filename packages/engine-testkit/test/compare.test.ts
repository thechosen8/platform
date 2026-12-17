// The kit's own tools for comparing, freezing and pinning (compare.ts, ambient.ts).
// The file runs unchanged under Vitest on Node and under `bun test`.
import { describe, expect, it } from 'vitest';
import { deepFreeze, difference, fingerprint, reorderKeys, withAmbient } from '../src/index.ts';

describe('difference', () => {
  it('finds nothing between values that hold the same things, whatever the order of their keys', () => {
    expect(difference({ a: 1, b: [1, { c: null, d: 'x' }] }, { b: [1, { d: 'x', c: null }], a: 1 })).toBeNull();
    expect(difference([], [])).toBeNull();
    expect(difference({ a: undefined, b: 1 }, { b: 1 })).toBeNull();
    expect(difference(Number.NaN, Number.NaN)).toBeNull();
  });

  it('names the first place where two values differ', () => {
    expect(difference({ a: { b: [1, 2, 3] } }, { a: { b: [1, 5, 3] } })).toBe('$.a.b[1]: 2 against 5');
    expect(difference({ a: 1 }, { a: 1, b: 2 })).toBe('$.b: undefined against 2');
    expect(difference([1, 2], [1, 2, 3])).toBe('$: 2 entries against 3');
    expect(difference({ a: null }, { a: {} })).toBe('$.a: null against {}');
    expect(difference([1], { 0: 1 })).toBe('$: [1] against {"0":1}');
    expect(difference('1', 1)).toBe('$: "1" against 1');
    expect(difference(0, -0)).toBe('$: 0 against -0');
  });

  it('compares what plain JSON cannot hold too', () => {
    expect(difference({ m: new Map([[1, 'a']]) }, { m: new Map([[1, 'a']]) })).toBeNull();
    expect(difference({ m: new Map([[1, 'a']]) }, { m: new Map([[1, 'b']]) })).toBe('$.m: Map{1=>"a"} against Map{1=>"b"}');
    expect(difference(new Set([2, 1]), new Set([1, 2]))).toBeNull();
    expect(difference(new Date(5), new Date(6))).toBe('$: Date(5) against Date(6)');
    expect(difference({ m: new Map() }, { m: {} })).toBe('$.m: Map{} against {}');
  });
});

describe('fingerprint', () => {
  it('is the same for the same things and tells apart what JSON would merge', () => {
    expect(fingerprint({ b: 1, a: [true, null] })).toBe(fingerprint({ a: [true, null], b: 1 }));
    const forms = [null, undefined, 0, -0, Number.NaN, '0', false, [], {}, [undefined], new Array<number>(1), new Map(), new Set(), new Date(0), 0n];
    expect(new Set(forms.map((value) => fingerprint(value))).size).toBe(forms.length);
    const loop: { self?: unknown } = {};
    loop.self = loop;
    expect(fingerprint(loop)).toBe('{"self":<itself>}');
  });
});

describe('reorderKeys', () => {
  it('gives the same value with the keys of every object in the opposite order', () => {
    const value = { a: 1, b: { c: [{ x: 1, y: 2 }], d: null } };
    const turned = reorderKeys(value);
    expect(turned).toEqual(value);
    expect(Object.keys(turned)).toEqual(['b', 'a']);
    expect(Object.keys(turned.b)).toEqual(['d', 'c']);
    expect(Object.keys(turned.b.c[0]!)).toEqual(['y', 'x']);
    expect(turned.b.c).not.toBe(value.b.c);
  });
});

describe('deepFreeze', () => {
  it('freezes a value through and through, also inside what was frozen outside only', () => {
    const value = { list: [{ n: 1 }], inner: Object.freeze({ deep: { n: 2 } }) };
    expect(deepFreeze(value)).toBe(value);
    expect(() => { value.list.push({ n: 3 }); }).toThrow(TypeError);
    expect(() => { value.list[0]!.n = 9; }).toThrow(TypeError);
    expect(() => { value.inner.deep.n = 9; }).toThrow(TypeError);
    expect(() => { (value as { more?: number }).more = 1; }).toThrow(TypeError);
    expect(deepFreeze(null)).toBeNull();
    expect(deepFreeze(5)).toBe(5);
    const loop: { self?: unknown } = {};
    loop.self = loop;
    expect(Object.isFrozen(deepFreeze(loop))).toBe(true);
  });
});

describe('withAmbient', () => {
  it('pins the clock and Math.random while it runs and puts both back, also after a throw', () => {
    const date = Date;
    const random = Math.random;
    const seen = withAmbient({ now: 1234, random: () => 0.25 }, () => ({
      now: Date.now(), made: new Date().getTime(), text: typeof Date(), random: Math.random(),
      given: new Date(86_400_000).toISOString(), utc: Date.UTC(1970, 0, 2), isDate: new Date() instanceof date,
    }));
    expect(seen).toEqual({ now: 1234, made: 1234, text: 'string', random: 0.25, given: '1970-01-02T00:00:00.000Z', utc: 86_400_000, isDate: true });
    expect(Date).toBe(date);
    expect(Math.random).toBe(random);
    expect(() => withAmbient({ now: 1, random: () => 0 }, () => { throw new Error('inside'); })).toThrow('inside');
    expect(Date).toBe(date);
    expect(Math.random).toBe(random);
  });

  it('nests: the inner values hold inside, the outer ones come back after', () => {
    const seen = withAmbient({ now: 1, random: () => 0.1 }, () => {
      const inner = withAmbient({ now: 2, random: () => 0.2 }, () => [Date.now(), Math.random()]);
      return [inner, [Date.now(), Math.random()]];
    });
    expect(seen).toEqual([[2, 0.2], [1, 0.1]]);
  });
});
