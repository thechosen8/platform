// The protocol as JSON Schema documents (contracts/realtime-protocol.md, section 10; spec FR-014b), for
// a client in another language. They are generated from the Zod definitions with Zod's own export and
// committed under `schema/`; `bun run schema:check` fails when the committed files differ.
//
// A document is a set of named definitions under `$defs` and carries `protocol: 1`. It describes what a
// sender writes: unknown keys are allowed everywhere (a reader drops them), so no object is closed.
import { z } from 'zod';
import * as http from './http.ts';
import * as match from './match.ts';
import { schemaNames } from './names.ts';

export const JSON_SCHEMA_DIALECT = 'https://json-schema.org/draft/2020-12/schema';

export interface SchemaDocument {
  $schema: typeof JSON_SCHEMA_DIALECT;
  title: string;
  description: string;
  protocol: typeof match.PROTOCOL_VERSION;
  $defs: Record<string, unknown>;
}

/**
 * Every named schema that can be reached from `roots`, as one document. A root must be a named schema:
 * its definition would otherwise have no place in `$defs`.
 */
function documentOf(title: string, description: string, roots: readonly z.ZodType[]): SchemaDocument {
  const shape: Record<string, z.ZodType> = {};
  roots.forEach((root, index) => {
    if (!schemaNames.has(root)) throw new Error(`${title}: root ${index} has no name`);
    shape[`root${index}`] = root;
  });
  const generated = z.toJSONSchema(z.object(shape), {
    metadata: schemaNames,
    target: 'draft-2020-12',
    io: 'input',
    unrepresentable: 'throw',
    cycles: 'throw',
    reused: 'inline',
  });
  return {
    $schema: JSON_SCHEMA_DIALECT,
    title,
    description,
    protocol: match.PROTOCOL_VERSION,
    $defs: (generated.$defs ?? {}) as Record<string, unknown>,
  };
}

/** Every message of sections 4 and 5: `ClientMessage` and `ServerMessage`, told apart by `t`. Served at `/api/schema/match.json`. */
export function matchSchemaDocument(): SchemaDocument {
  return documentOf(
    'CHOSEN8 match realtime protocol',
    'Protocol version 1. A client sends ClientMessage and receives ServerMessage, one JSON text frame each; both are told apart by `t`. '
    + 'Unknown keys are to be ignored. Values without a schema are the game\'s own.',
    [match.ClientMessage, match.ServerMessage, match.ClientEnvelope, match.ServerEnvelope],
  );
}

/** Every HTTP payload of section 1. Served at `/api/schema/http.json`. */
export function httpSchemaDocument(): SchemaDocument {
  return documentOf(
    'CHOSEN8 room and match HTTP payloads',
    'Protocol version 1. POST /api/rooms: CreateRoomRequest, CreateRoomResponse. GET /api/rooms/:code: RoomLookupResponse. '
    + 'POST /api/matches/:id/connect: ConnectResponse. GET /api/matches/:id/replay: ReplayResponse. Every refusal: ErrorBody; the detail of a ROOM_INVALID: RoomInvalidDetail. '
    + 'Unknown keys are to be ignored. Values without a schema are the game\'s own.',
    [http.CreateRoomRequest, http.CreateRoomResponse, http.RoomLookupResponse, http.ConnectResponse, http.ReplayResponse, http.ErrorBody, http.RoomInvalidDetail],
  );
}

/** The documents by file name under `schema/`. */
export function schemaDocuments(): Record<'match.json' | 'http.json', SchemaDocument> {
  return { 'match.json': matchSchemaDocument(), 'http.json': httpSchemaDocument() };
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== 'object') return value;
  const source = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  // Plain comparison of UTF-16 code units: the same order on every runtime and in every locale.
  for (const key of Object.keys(source).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) result[key] = sorted(source[key]);
  return result;
}

/**
 * A document as the text of its file: keys in code-unit order at every level, two spaces of indentation,
 * `\n` line ends and one final newline. The same bytes on Bun and on Node, on Windows and on Linux.
 */
export function renderSchemaDocument(document: SchemaDocument): string {
  return `${JSON.stringify(sorted(document), null, 2)}\n`;
}
