// Comparing what two runs of a game produced. Unlike the canonical hash, this takes any value: a
// broken game may put a Map or a NaN into its state, and the property that looks for that is the
// round trip, not every property that compares two states. Key order is ignored here too.

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * A text that is the same for two values exactly when they hold the same things: like canonical
 * JSON, with a form for everything JSON has none for (undefined, NaN, -0, Map, Set, Date, class
 * instances, a value inside itself).
 */
export function fingerprint(value: unknown, open: object[] = []): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string': return JSON.stringify(value);
    case 'number': return Object.is(value, -0) ? '-0' : String(value);
    case 'boolean': case 'undefined': return String(value);
    case 'bigint': return `${value}n`;
    case 'symbol': return value.toString();
    case 'function': return `function ${value.name}`;
    default: break;
  }
  const object = value as object;
  if (open.includes(object)) return '<itself>';
  open.push(object);
  let text: string;
  if (Array.isArray(object)) {
    const parts: string[] = [];
    for (let index = 0; index < object.length; index++) parts.push(index in object ? fingerprint(object[index], open) : '<hole>');
    text = `[${parts.join(',')}]`;
  } else if (object instanceof Map) {
    text = `Map{${[...object].map(([key, inner]) => `${fingerprint(key, open)}=>${fingerprint(inner, open)}`).sort().join(',')}}`;
  } else if (object instanceof Set) {
    text = `Set{${[...object].map((inner) => fingerprint(inner, open)).sort().join(',')}}`;
  } else if (object instanceof Date) {
    text = `Date(${object.getTime()})`;
  } else {
    const record = object as Record<string, unknown>;
    const parts = Object.keys(record).sort().filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${fingerprint(record[key], open)}`);
    const proto = Object.getPrototypeOf(object) as { constructor?: { name?: unknown } } | null;
    const name = isPlainObject(object) ? '' : String(proto?.constructor?.name ?? 'Object');
    text = `${name}{${parts.join(',')}}`;
  }
  open.pop();
  return text;
}

function short(value: unknown): string {
  const text = fingerprint(value);
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

const SIMPLE = new Set(['string', 'number', 'boolean']);

/** Whether two values hold the same things: exactly when `difference` finds no place where they differ. */
function same(one: unknown, other: unknown): boolean {
  if (Object.is(one, other)) return true;
  if (Array.isArray(one) && Array.isArray(other)) {
    if (one.length !== other.length) return false;
    for (let index = 0; index < one.length; index++) if (!same(one[index], other[index])) return false;
    return true;
  }
  if (isPlainObject(one) && isPlainObject(other)) {
    for (const key of Object.keys(one)) if (!same(one[key], other[key])) return false;
    for (const key of Object.keys(other)) if (!Object.hasOwn(one, key) && !same(one[key], other[key])) return false;
    return true;
  }
  // Two strings, numbers or booleans that are not the same value differ; anything else is compared by its fingerprint.
  if (SIMPLE.has(typeof one) && SIMPLE.has(typeof other)) return false;
  return fingerprint(one) === fingerprint(other);
}

/**
 * The first place where two values differ, as `path: one against other`, or null when they hold the
 * same things. A key whose value is `undefined` counts as missing.
 */
export function difference(one: unknown, other: unknown, path = '$'): string | null {
  // Nearly every comparison the kit makes finds no difference, so that is answered first, without
  // building a path; the walk below then only looks for where.
  if (same(one, other)) return null;
  if (Array.isArray(one) && Array.isArray(other)) {
    if (one.length !== other.length) return `${path}: ${one.length} entries against ${other.length}`;
    for (let index = 0; index < one.length; index++) {
      const inner = difference(one[index], other[index], `${path}[${index}]`);
      if (inner !== null) return inner;
    }
    return null;
  }
  if (isPlainObject(one) && isPlainObject(other)) {
    for (const key of [...new Set([...Object.keys(one), ...Object.keys(other)])].sort()) {
      const inner = difference(one[key], other[key], `${path}.${key}`);
      if (inner !== null) return inner;
    }
    return null;
  }
  return fingerprint(one) === fingerprint(other) ? null : `${path}: ${short(one)} against ${short(other)}`;
}

/** A plain-JSON copy with the keys of every object in the opposite order (engine contract, section 3, rule 4). */
export function reorderKeys<T>(value: T): T {
  if (Array.isArray(value)) return value.map((inner: unknown) => reorderKeys(inner)) as T;
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).reverse()) out[key] = reorderKeys((value as Record<string, unknown>)[key]);
    return out as T;
  }
  return value;
}

/** Everything `deepFreeze` has frozen through and through; nothing in it can change again. */
const frozenThrough = new WeakSet<object>();

/**
 * Freezes a value and everything in it, so that a write to any part throws. It looks into parts
 * that something else froze, since a game may have frozen only the outside, and skips only what it
 * froze itself before.
 */
export function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !frozenThrough.has(value)) {
    frozenThrough.add(value);
    try {
      Object.freeze(value);
    } catch {
      // Not everything can be frozen (a typed array cannot); such a value is not plain JSON anyway.
    }
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}
