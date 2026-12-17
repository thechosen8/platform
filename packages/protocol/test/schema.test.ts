// The generated JSON Schema documents (tasks T006; contracts/realtime-protocol.md section 10; FR-014b).
// The file runs unchanged under Vitest on Node and under `bun test`.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CLIENT_MESSAGE_TYPES, ClientMessage, ConnectResponse, CreateRoomRequest, CreateRoomResponse, ErrorBody, ReplayResponse,
  RoomInvalidDetail, RoomLookupResponse, SERVER_MESSAGE_TYPES, ServerMessage,
} from '../src/index.ts';
import { httpSchemaDocument, matchSchemaDocument, renderSchemaDocument, schemaDocuments } from '../src/json-schema.ts';
import type { SchemaDocument } from '../src/json-schema.ts';
import { CLIENT_EXAMPLES, HTTP_EXAMPLES, SERVER_EXAMPLES, SERVER_VARIANTS } from './examples.ts';
import { discriminatorOf, isValid, lintDocument } from './schema-reader.ts';
import type { Document } from './schema-reader.ts';

type Node = Record<string, unknown>;
type Parser = { safeParse(value: unknown): { success: boolean } };
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const ref = (name: string): Node => ({ $ref: `#/$defs/${name}` });
const committed = (file: string): string => readFileSync(new URL(`../schema/${file}`, import.meta.url), 'utf8');

const matchDocument = matchSchemaDocument();
const httpDocument = httpSchemaDocument();
const HTTP_SCHEMAS: Record<string, Parser> = { CreateRoomRequest, CreateRoomResponse, RoomLookupResponse, ConnectResponse, ReplayResponse, RoomInvalidDetail, ErrorBody };

describe('the generated documents', () => {
  for (const [file, document] of Object.entries(schemaDocuments())) {
    it(`${file}: carries protocol 1 and names its dialect`, () => {
      expect(document.protocol).toBe(1);
      expect(document.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
    });

    it(`${file}: uses nothing a reader in another language cannot follow`, () => {
      // no $ref to a missing definition, every union with its discriminator, no closed object,
      // and no keyword outside the short list in schema-reader.ts
      expect(lintDocument(document)).toEqual([]);
    });

    it(`${file}: the committed file is what the definitions generate, byte for byte`, () => {
      const text = committed(file);
      expect(text).toBe(renderSchemaDocument(document));
      expect(text.includes('\r')).toBe(false);
      expect(text.endsWith('}\n')).toBe(true);
      expect((JSON.parse(text) as { protocol: unknown }).protocol).toBe(1);
    });
  }

  it('match.json: one definition for every message of sections 4 and 5, told apart by t', () => {
    const tagsOf = (union: string): unknown[] => {
      const branches = (matchDocument.$defs[union] as { oneOf: Node[] }).oneOf;
      expect(discriminatorOf(matchDocument, branches)).toBe('t');
      return branches.map((branch) => {
        const definition = matchDocument.$defs[(branch['$ref'] as string).slice('#/$defs/'.length)] as { properties: { t: { const: unknown } } };
        return definition.properties.t.const;
      });
    };
    expect(tagsOf('ClientMessage')).toEqual([...CLIENT_MESSAGE_TYPES]);
    expect(tagsOf('ServerMessage')).toEqual([...SERVER_MESSAGE_TYPES]);
    // the two inner unions have their own discriminators
    expect(discriminatorOf(matchDocument, (matchDocument.$defs['MatchEnd'] as { oneOf: Node[] }).oneOf)).toBe('end');
    expect(discriminatorOf(matchDocument, (matchDocument.$defs['Occupant'] as { oneOf: Node[] }).oneOf)).toBe('kind');
  });

  it('http.json: one definition for every payload of section 1', () => {
    for (const name of Object.keys(HTTP_SCHEMAS)) {
      expect(Object.keys(httpDocument.$defs), name).toContain(name);
    }
  });
});

describe('the text of a document', () => {
  it('does not depend on the order in which keys were made', () => {
    const reversed = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(reversed);
      if (value === null || typeof value !== 'object') return value;
      return Object.fromEntries(Object.entries(value).reverse().map(([key, inner]) => [key, reversed(inner)]));
    };
    const text = renderSchemaDocument(matchDocument);
    expect(renderSchemaDocument(reversed(matchDocument) as SchemaDocument)).toBe(text);
    expect(renderSchemaDocument(matchSchemaDocument())).toBe(text);
  });

  it('has its keys in code-unit order, two spaces of indentation and one final newline', () => {
    const text = renderSchemaDocument(httpDocument);
    expect(text.startsWith('{\n  "$defs": {\n    "ClockSpec": {')).toBe(true);
    expect(text.endsWith('\n}\n')).toBe(true);
    expect(Object.keys(JSON.parse(text) as object)).toEqual(['$defs', '$schema', 'description', 'protocol', 'title']);
  });
});

describe('a reader of the documents agrees with the parsers', () => {
  /** Every value made from `value` by removing one key or replacing one value, at any depth. */
  function* variations(value: unknown): Generator<unknown> {
    if (Array.isArray(value)) {
      yield [...value, 'extra'];
      for (let index = 0; index < value.length; index += 1) {
        for (const inner of variations(value[index])) yield value.map((item, at) => (at === index ? inner : item));
      }
      return;
    }
    if (value !== null && typeof value === 'object') {
      const node = value as Node;
      for (const key of Object.keys(node)) {
        const without = { ...node };
        delete without[key];
        yield without;
        for (const wrong of [null, 'x'.repeat(70), -1, 8.5, true, [], {}]) yield { ...node, [key]: wrong };
        for (const inner of variations(node[key])) yield { ...node, [key]: inner };
      }
    }
  }

  const cases: [string, Document, Node, Parser, unknown][] = [
    ...Object.entries({ ...CLIENT_EXAMPLES }).map(([name, example]): [string, Document, Node, Parser, unknown] => [`client ${name}`, matchDocument, ref('ClientMessage'), ClientMessage, example]),
    ...Object.entries({ ...SERVER_EXAMPLES, ...SERVER_VARIANTS }).map(([name, example]): [string, Document, Node, Parser, unknown] => [`server ${name}`, matchDocument, ref('ServerMessage'), ServerMessage, example]),
    ...Object.entries(HTTP_EXAMPLES).map(([name, example]): [string, Document, Node, Parser, unknown] => [name, httpDocument, ref(name), HTTP_SCHEMAS[name]!, example]),
  ];

  for (const [name, document, schema, parser, example] of cases) {
    it(`${name}: the example is valid, and every variation of it gets the same verdict from both`, () => {
      expect(isValid(document, schema, copy(example))).toBe(true);
      let refused = 0;
      let count = 0;
      for (const variation of variations(copy(example))) {
        const byParser = parser.safeParse(variation).success;
        const byReader = isValid(document, schema, variation);
        if (byReader !== byParser) throw new Error(`parser ${String(byParser)}, reader ${String(byReader)}: ${JSON.stringify(variation)}`);
        count += 1;
        if (!byParser) refused += 1;
      }
      expect(count).toBeGreaterThan(5);
      expect(refused).toBeGreaterThan(0);
    });
  }
});

describe('the lint itself', () => {
  const base = (defs: Record<string, unknown>): Document => ({ $schema: 'https://json-schema.org/draft/2020-12/schema', protocol: 1, $defs: defs });
  const object = (properties: Node, required: string[] = Object.keys(properties)): Node => ({ type: 'object', properties, required });

  it('passes a small sound document', () => {
    expect(lintDocument(base({
      A: object({ kind: { type: 'string', const: 'a' }, other: { anyOf: [ref('B'), { type: 'null' }] } }),
      B: object({ kind: { type: 'string', enum: ['b', 'c'] } }),
      U: { oneOf: [ref('A'), ref('B')] },
    }))).toEqual([]);
  });

  it('reports a $ref to a missing definition', () => {
    expect(lintDocument(base({ A: object({ b: ref('Missing') }) }))).toEqual(['A.b: $ref to a missing definition: #/$defs/Missing']);
    expect(lintDocument(base({ A: object({ b: { $ref: 'https://elsewhere.example/schema.json' } }) }))).toHaveLength(1);
  });

  it('reports a union without a discriminator', () => {
    const plain = { anyOf: [{ type: 'string' }, { type: 'number' }] };
    expect(lintDocument(base({ U: plain }))).toEqual(['U: a union without a discriminator']);
    // the tag is missing in one branch
    expect(lintDocument(base({ U: { oneOf: [object({ kind: { type: 'string', const: 'a' } }), object({ name: { type: 'string' } })] } }))).toEqual(['U: a union without a discriminator']);
    // the tag is optional in one branch
    expect(lintDocument(base({ U: { oneOf: [object({ kind: { type: 'string', const: 'a' } }), object({ kind: { type: 'string', const: 'b' } }, [])] } }))).toEqual(['U: a union without a discriminator']);
    // two branches share a tag
    expect(lintDocument(base({ U: { oneOf: [object({ kind: { type: 'string', enum: ['a', 'b'] } }), object({ kind: { type: 'string', const: 'b' } })] } }))).toEqual(['U: a union without a discriminator']);
    // the tag is not a fixed value
    expect(lintDocument(base({ U: { oneOf: [object({ kind: { type: 'string' } }), object({ kind: { type: 'string', const: 'b' } })] } }))).toEqual(['U: a union without a discriminator']);
    // null beside several shapes
    expect(lintDocument(base({ U: { anyOf: [object({ kind: { type: 'string', const: 'a' } }), object({ kind: { type: 'string', const: 'b' } }), { type: 'null' }] } }))).toEqual(['U: null inside a union of several shapes']);
  });

  it('reports a closed object, a keyword outside the list and a list of types', () => {
    expect(lintDocument(base({ A: { ...object({}), additionalProperties: false } }))).toEqual(['A: additionalProperties other than {}']);
    expect(lintDocument(base({ A: { type: 'object', patternProperties: {} } }))).toEqual(['A: keyword patternProperties']);
    expect(lintDocument(base({ A: { not: { type: 'string' } } }))).toEqual(['A: keyword not']);
    expect(lintDocument(base({ A: { type: ['string', 'null'] } }))).toEqual(['A: type ["string","null"]']);
    expect(lintDocument(base({ A: { type: 'object', properties: {}, required: ['x'] } }))).toEqual(['A: required names a property that is not described']);
  });

  it('reports a document without its version', () => {
    expect(lintDocument({ $schema: 'https://json-schema.org/draft/2020-12/schema', $defs: { A: { type: 'string' } } })).toEqual(['the document does not carry protocol: 1']);
    expect(lintDocument({ ...base({ A: { type: 'string' } }), protocol: 2 })).toHaveLength(1);
  });
});
