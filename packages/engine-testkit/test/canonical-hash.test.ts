// Canonical JSON and the SHA-256 state hash (research R5, tasks T028).
// The file runs unchanged under Vitest on Node and under `bun test`.
import { describe, expect, it } from 'vitest';
import { canonicalJson, plainJsonFault, sha256Hex, stateHash } from '../src/index.ts';

describe('canonicalJson', () => {
  it('sorts object keys at every depth, keeps array order and writes no whitespace', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: null, y: true }], c: 'x' } })).toBe('{"a":{"c":"x","d":[3,{"y":true,"z":null}]},"b":1}');
    expect(canonicalJson([3, 1, 2])).toBe('[3,1,2]');
    expect(canonicalJson('a "quoted"\nline')).toBe('"a \\"quoted\\"\\nline"');
    expect(canonicalJson(null)).toBe('null');
  });

  it('gives equal values the same text whatever order their keys were written in', () => {
    const one = { options: { variant: 'sealed', teams: false }, scores: [1, 2], deck: [] };
    const two = { deck: [], scores: [1, 2], options: { teams: false, variant: 'sealed' } };
    expect(canonicalJson(one)).toBe(canonicalJson(two));
    expect(stateHash(one)).toBe(stateHash(two));
    expect(stateHash({ ...one, scores: [2, 1] })).not.toBe(stateHash(one));
  });

  it('sorts keys by code unit, so the order is the same on every runtime and in every locale', () => {
    expect(canonicalJson({ 'é': 1, z: 2, Z: 3, a10: 4, a9: 5, '': 6 })).toBe('{"":6,"Z":3,"a10":4,"a9":5,"z":2,"é":1}');
  });

  it('writes numbers as JSON does and leaves nothing out', () => {
    expect(canonicalJson([0, -1, 1.5, 1e-7, 2 ** 53 - 1, 0.1 + 0.2])).toBe('[0,-1,1.5,1e-7,9007199254740991,0.30000000000000004]');
    expect(canonicalJson(Object.assign(Object.create(null) as object, { a: 1 }))).toBe('{"a":1}');
  });

  it('refuses what plain JSON cannot hold, and says where it is', () => {
    const cases: [unknown, string][] = [
      [{ a: [1, Number.NaN] }, '$.a[1]'],
      [{ a: Number.POSITIVE_INFINITY }, '$.a'],
      [[-0], '$[0]'],
      [{ big: 2 ** 53 }, '$.big'],
      [[1, undefined], '$[1]'],
      [new Array<number>(2), '$[0]'],
      [{ when: new Date(0) }, '$.when'],
      [{ deep: { map: new Map() } }, '$.deep.map'],
      [new Set([1]), '$'],
      [{ f: () => 1 }, '$.f'],
      [10n, '$'],
      [Symbol('s'), '$'],
      [undefined, '$'],
      [new (class Card { value = 1; })(), '$'],
    ];
    for (const [value, path] of cases) {
      expect(plainJsonFault(value)?.path).toBe(path);
      expect(() => canonicalJson(value)).toThrow(path);
      expect(() => stateHash(value)).toThrow(path);
    }
    expect(plainJsonFault({ a: [1, 'two', null, true, { b: 1.5 }] })).toBeNull();
  });

  it('refuses what JSON.stringify would drop without a word', () => {
    const hidden = Object.defineProperty({ a: 1 }, 'secret', { value: 2, enumerable: false });
    const tagged = Object.assign([1, 2], { note: 'x' });
    const cases: [unknown, string, string][] = [
      [{ a: 1, b: { c: undefined } }, '$.b.c', 'undefined'],
      [{ list: [{ [Symbol('id')]: 1, a: 1 }] }, '$.list[0][Symbol(id)]', 'a symbol key'],
      [[Object.assign([1], { [Symbol.for('tag')]: true })], '$[0][Symbol(tag)]', 'a symbol key'],
      [{ deep: hidden }, '$.deep.secret', 'a property that is not enumerable'],
      [{ list: tagged }, '$.list.note', 'a named property on an array'],
      [Object.assign([1, 2], { 5: 3 }), '$[2]', 'a hole in an array'],
      [Object.assign(['a'], { '01': 'b' }), '$["01"]', 'a named property on an array'],
    ];
    for (const [value, path, found] of cases) {
      expect(plainJsonFault(value)).toEqual({ path, found });
      expect(() => canonicalJson(value)).toThrow(`${path} is ${found}`);
    }
    // What a store gives back for each of them is another value: that is why none may pass.
    expect(JSON.stringify({ a: 1, b: { c: undefined } })).toBe('{"a":1,"b":{}}');
    expect(JSON.stringify({ list: tagged })).toBe('{"list":[1,2]}');
    expect(plainJsonFault({ a: [], b: {}, 0: 'zero' })).toBeNull();
  });

  it('refuses a value that contains itself', () => {
    const loop: { self?: unknown } = {};
    loop.self = loop;
    expect(() => canonicalJson(loop)).toThrow('$.self');
  });
});

describe('sha256Hex and stateHash', () => {
  it('matches the published SHA-256 test vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('hashes text as UTF-8', () => {
    expect(sha256Hex('é')).toBe('4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c');
  });

  it('is the SHA-256 of the canonical JSON', () => {
    expect(stateHash({ b: [1, 2], a: null })).toBe(sha256Hex('{"a":null,"b":[1,2]}'));
  });
});
