// A small reader of the generated JSON Schema documents, standing in for a client in another language
// (tasks T006): it knows only the constructs listed in KEYWORDS, and `lintDocument` reports everything
// in a document that such a reader could not follow.

type Node = Record<string, unknown>;

/** The only keywords a schema in the documents may use. */
const KEYWORDS = new Set([
  '$ref', 'type', 'properties', 'required', 'additionalProperties', 'items', 'minItems', 'maxItems',
  'minLength', 'maxLength', 'pattern', 'minimum', 'maximum', 'const', 'enum', 'oneOf', 'anyOf',
]);
const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
const REF_PREFIX = '#/$defs/';

const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null && !Array.isArray(value);
const isNull = (node: Node): boolean => node['type'] === 'null' && Object.keys(node).length === 1;

export interface Document { $defs: Record<string, unknown>; $schema?: unknown; protocol?: unknown }

function defOf(document: Document, ref: unknown): Node | undefined {
  if (typeof ref !== 'string' || !ref.startsWith(REF_PREFIX)) return undefined;
  const name = ref.slice(REF_PREFIX.length);
  const found = Object.hasOwn(document.$defs, name) ? document.$defs[name] : undefined;
  return isNode(found) ? found : undefined;
}

/** `node` with every `$ref` followed, and a union of unions flattened: the object shapes a value can have. */
function branchesOf(document: Document, node: Node, depth = 0): Node[] {
  if (depth > 16) return [node];
  if ('$ref' in node) {
    const target = defOf(document, node['$ref']);
    return target ? branchesOf(document, target, depth + 1) : [node];
  }
  const union = node['oneOf'] ?? node['anyOf'];
  if (Array.isArray(union)) return union.filter(isNode).flatMap((branch) => branchesOf(document, branch, depth + 1));
  return [node];
}

/** The values of `key` that tell `branch` apart, when `key` is required there and is a `const` or an `enum`. */
function tagsOf(branch: Node, key: string): unknown[] | undefined {
  const properties = branch['properties'];
  const required = branch['required'];
  if (branch['type'] !== 'object' || !isNode(properties) || !Array.isArray(required) || !required.includes(key)) return undefined;
  const property = properties[key];
  if (!isNode(property)) return undefined;
  if ('const' in property) return [property['const']];
  return Array.isArray(property['enum']) ? property['enum'] : undefined;
}

/** The key that tells every branch from every other, or `undefined` when there is none. */
export function discriminatorOf(document: Document, union: Node[]): string | undefined {
  const branches = union.flatMap((branch) => branchesOf(document, branch));
  const first = branches[0];
  if (!first || !isNode(first['properties'])) return undefined;
  for (const key of Object.keys(first['properties'])) {
    const seen = new Set<unknown>();
    let tells = true;
    for (const branch of branches) {
      const tags = tagsOf(branch, key);
      if (!tags || tags.length === 0 || tags.some((tag) => seen.has(tag))) { tells = false; break; }
      tags.forEach((tag) => seen.add(tag));
    }
    if (tells) return key;
  }
  return undefined;
}

/** Everything in `document` that a reader in another language could not follow. Empty when there is nothing. */
export function lintDocument(document: Document): string[] {
  const problems: string[] = [];
  if (document.protocol !== 1) problems.push('the document does not carry protocol: 1');
  if (document.$schema !== 'https://json-schema.org/draft/2020-12/schema') problems.push('the document names no dialect, or another one');
  if (!isNode(document.$defs) || Object.keys(document.$defs).length === 0) problems.push('the document has no $defs');

  const visit = (value: unknown, at: string): void => {
    if (!isNode(value)) { problems.push(`${at}: a schema that is not an object`); return; }
    for (const key of Object.keys(value)) {
      if (!KEYWORDS.has(key)) problems.push(`${at}: keyword ${key}`);
    }
    if ('$ref' in value) {
      if (!defOf(document, value['$ref'])) problems.push(`${at}: $ref to a missing definition: ${String(value['$ref'])}`);
      if (Object.keys(value).length !== 1) problems.push(`${at}: $ref beside other keywords`);
    }
    if ('type' in value && (typeof value['type'] !== 'string' || !TYPES.has(value['type']))) problems.push(`${at}: type ${JSON.stringify(value['type'])}`);
    if ('additionalProperties' in value) {
      // Unknown keys are dropped by a reader, never refused: an object is never closed.
      const more = value['additionalProperties'];
      if (!isNode(more) || Object.keys(more).length !== 0) problems.push(`${at}: additionalProperties other than {}`);
    }
    const properties = value['properties'];
    if (properties !== undefined) {
      if (!isNode(properties)) problems.push(`${at}: properties that are not an object`);
      else for (const [name, property] of Object.entries(properties)) visit(property, `${at}.${name}`);
    }
    if ('required' in value) {
      const required = value['required'];
      if (!Array.isArray(required) || !isNode(properties) || required.some((name) => typeof name !== 'string' || !Object.hasOwn(properties, name))) {
        problems.push(`${at}: required names a property that is not described`);
      }
    }
    if ('items' in value) visit(value['items'], `${at}[]`);
    for (const keyword of ['oneOf', 'anyOf'] as const) {
      const union = value[keyword];
      if (union === undefined) continue;
      if (!Array.isArray(union) || union.length < 2 || !union.every(isNode)) { problems.push(`${at}: ${keyword} that is not a list of two or more schemas`); continue; }
      union.forEach((branch, index) => visit(branch, `${at}|${index}`));
      // `X | null` needs no discriminator; every other union does.
      const real = union.filter((branch) => !isNull(branch));
      if (real.length === 1 && union.length === 2) continue;
      if (real.length !== union.length) { problems.push(`${at}: null inside a union of several shapes`); continue; }
      if (!discriminatorOf(document, real)) problems.push(`${at}: a union without a discriminator`);
    }
  };
  if (isNode(document.$defs)) {
    for (const [name, definition] of Object.entries(document.$defs)) visit(definition, name);
  }
  return problems;
}

/** Whether `value` is valid against `schema`, read with the constructs of KEYWORDS and nothing else. */
export function isValid(document: Document, schema: unknown, value: unknown): boolean {
  if (!isNode(schema)) throw new Error('not a schema');
  if ('$ref' in schema) {
    const target = defOf(document, schema['$ref']);
    if (!target) throw new Error(`missing definition ${String(schema['$ref'])}`);
    return isValid(document, target, value);
  }
  for (const [keyword, rule] of Object.entries(schema)) {
    switch (keyword) {
      case 'type': {
        const ok = rule === 'null' ? value === null
          : rule === 'object' ? isNode(value)
          : rule === 'array' ? Array.isArray(value)
          : rule === 'integer' ? typeof value === 'number' && Number.isInteger(value)
          : typeof value === rule;
        if (!ok) return false;
        break;
      }
      case 'const': if (value !== rule) return false; break;
      case 'enum': if (!(rule as unknown[]).includes(value)) return false; break;
      case 'minimum': if (typeof value === 'number' && value < (rule as number)) return false; break;
      case 'maximum': if (typeof value === 'number' && value > (rule as number)) return false; break;
      case 'minLength': if (typeof value === 'string' && value.length < (rule as number)) return false; break;
      case 'maxLength': if (typeof value === 'string' && value.length > (rule as number)) return false; break;
      case 'pattern': if (typeof value === 'string' && !new RegExp(rule as string).test(value)) return false; break;
      case 'minItems': if (Array.isArray(value) && value.length < (rule as number)) return false; break;
      case 'maxItems': if (Array.isArray(value) && value.length > (rule as number)) return false; break;
      case 'items': if (Array.isArray(value) && !value.every((item) => isValid(document, rule, item))) return false; break;
      case 'required': if (isNode(value) && !(rule as string[]).every((name) => Object.hasOwn(value, name))) return false; break;
      case 'properties':
        if (isNode(value)) {
          for (const [name, property] of Object.entries(rule as Node)) {
            if (Object.hasOwn(value, name) && !isValid(document, property, value[name])) return false;
          }
        }
        break;
      case 'additionalProperties': break;   // always {}: anything
      case 'anyOf': if (!(rule as unknown[]).some((branch) => isValid(document, branch, value))) return false; break;
      case 'oneOf': if ((rule as unknown[]).filter((branch) => isValid(document, branch, value)).length !== 1) return false; break;
      default: throw new Error(`a keyword this reader does not know: ${keyword}`);
    }
  }
  return true;
}
