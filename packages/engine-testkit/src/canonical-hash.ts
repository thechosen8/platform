// Canonical JSON and the SHA-256 state hash (research R5). Two values that hold the same plain JSON
// give the same text, whatever order their keys were written in, so the same match gives the same
// hash on Bun and on Node. Hashing lives here and in tools, never in rules code.

import { createHash } from 'node:crypto';

/** Where a value stops being plain JSON (engine contract, section 3, rule 3), and what is there. */
export interface PlainJsonFault { path: string; found: string }

function isPlainObject(value: object): boolean {
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function nameOf(value: object): string {
  const proto = Object.getPrototypeOf(value) as { constructor?: { name?: unknown } } | null;
  const name = proto?.constructor?.name;
  return typeof name === 'string' && name !== '' ? `a ${name}` : 'an object that is not plain';
}

function keyPath(path: string, key: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
}

/** True when `name` is the index of an element of an array of that length. */
function isIndexOf(name: string, length: number): boolean {
  const index = Number(name);
  return Number.isInteger(index) && index >= 0 && index < length && String(index) === name;
}

/**
 * Writes `value` as canonical JSON into `out`, or returns the first place where it is not plain
 * JSON. Object keys are sorted by UTF-16 code unit (the same on every runtime and in every locale)
 * and there is no whitespace. Numbers and strings are written by `JSON.stringify`, which the
 * language fixes exactly.
 *
 * Nothing is left out silently. What `JSON.stringify` would drop is refused with its path: a key
 * that holds `undefined`, a symbol key, an own property that is not enumerable, and a named
 * property on an array. A value with any of these is not the value a store gives back.
 */
function write(value: unknown, path: (string | number)[], out: string[] | null, open: Set<object>): PlainJsonFault | null {
  // `path` is the way to `value` as keys and indexes; it is only written out when something is
  // found there. `out` is null when the caller only asks whether the value is plain JSON.
  const at = (...more: (string | number)[]): string => [...path, ...more].reduce<string>((text, part) => (typeof part === 'number' ? `${text}[${part}]` : keyPath(text, part)), '$');
  if (value === null) { out?.push('null'); return null; }
  switch (typeof value) {
    case 'boolean': out?.push(value ? 'true' : 'false'); return null;
    case 'string': out?.push(JSON.stringify(value)); return null;
    case 'number':
      if (!Number.isFinite(value)) return { path: at(), found: String(value) };
      if (Object.is(value, -0)) return { path: at(), found: '-0' };
      if (Number.isInteger(value) && !Number.isSafeInteger(value)) return { path: at(), found: `the integer ${value}, outside ±2^53` };
      out?.push(JSON.stringify(value));
      return null;
    case 'undefined': return { path: at(), found: 'undefined' };
    case 'bigint': return { path: at(), found: 'a bigint' };
    case 'symbol': return { path: at(), found: 'a symbol' };
    case 'function': return { path: at(), found: 'a function' };
    default: break;
  }
  const object = value as object;
  if (open.has(object)) return { path: at(), found: 'a value that contains itself' };
  open.add(object);
  const symbols = Object.getOwnPropertySymbols(object);
  if (symbols.length > 0) return { path: `${at()}[${String(symbols[0])}]`, found: 'a symbol key' };
  if (Array.isArray(object)) {
    // An array with nothing but its elements has one own name for each of them and `length`. Only
    // when the count is another one, or a hole turns up, are the names looked at one by one.
    const named = (): PlainJsonFault | null => {
      for (const name of Object.getOwnPropertyNames(object)) {
        if (name === 'length' || isIndexOf(name, object.length)) continue;
        return { path: at(name), found: 'a named property on an array' };
      }
      return null;
    };
    if (Object.getOwnPropertyNames(object).length !== object.length + 1) {
      const fault = named();
      if (fault !== null) return fault;
    }
    out?.push('[');
    for (let index = 0; index < object.length; index++) {
      if (index > 0) out?.push(',');
      if (!(index in object)) return named() ?? { path: at(index), found: 'a hole in an array' };
      path.push(index);
      const fault = write(object[index], path, out, open);
      if (fault !== null) return fault;
      path.pop();
    }
    out?.push(']');
  } else {
    if (!isPlainObject(object)) return { path: at(), found: nameOf(object) };
    const keys = Object.keys(object);
    // Every key is an own name; where there are more names than keys, one of them is not enumerable.
    const names = Object.getOwnPropertyNames(object);
    if (names.length !== keys.length) {
      for (const name of names) {
        if (!Object.prototype.propertyIsEnumerable.call(object, name)) return { path: at(name), found: 'a property that is not enumerable' };
      }
    }
    out?.push('{');
    let first = true;
    for (const key of keys.sort()) {
      const inner = (object as Record<string, unknown>)[key];
      if (inner === undefined) return { path: at(key), found: 'undefined' };
      if (!first) out?.push(',');
      first = false;
      out?.push(JSON.stringify(key), ':');
      path.push(key);
      const fault = write(inner, path, out, open);
      if (fault !== null) return fault;
      path.pop();
    }
    out?.push('}');
  }
  open.delete(object);
  return null;
}

/** The first place where `value` is not plain JSON, or null when all of it is. */
export function plainJsonFault(value: unknown): PlainJsonFault | null {
  return write(value, [], null, new Set());
}

/** The canonical JSON text of a plain-JSON value. Throws a `TypeError` naming the place of anything else. */
export function canonicalJson(value: unknown): string {
  const out: string[] = [];
  const fault = write(value, [], out, new Set());
  if (fault !== null) throw new TypeError(`Not plain JSON: ${fault.path} is ${fault.found}.`);
  return out.join('');
}

/** SHA-256 of a text as UTF-8, in lower-case hex. */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** The hash of a state, or of any plain-JSON value: SHA-256 of its canonical JSON. */
export function stateHash(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}
