// Writes or checks the committed JSON Schema documents under `schema/` (tasks T006).
//   node scripts/schema.ts --write    writes the files          (bun run schema:generate)
//   node scripts/schema.ts --check    fails when a file differs  (bun run schema:check, on Node and on Bun)
// The text is the same on both runtimes and on every system: see `renderSchemaDocument`.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderSchemaDocument, schemaDocuments } from '../src/json-schema.ts';

const schemaDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'schema');
const runtime = 'bun' in process.versions ? 'bun' : 'node';
const mode = process.argv[2];

if (mode !== '--write' && mode !== '--check') {
  console.error('usage: schema.ts --write | --check');
  process.exit(2);
}

let differing = 0;
for (const [file, document] of Object.entries(schemaDocuments())) {
  const path = join(schemaDir, file);
  const text = renderSchemaDocument(document);
  if (mode === '--write') {
    mkdirSync(schemaDir, { recursive: true });
    writeFileSync(path, text, 'utf8');
    console.log(`wrote schema/${file} (${Buffer.byteLength(text, 'utf8')} bytes, ${runtime})`);
  } else if (!existsSync(path)) {
    differing += 1;
    console.error(`schema/${file} is missing`);
  } else if (readFileSync(path, 'utf8') !== text) {
    differing += 1;
    console.error(`schema/${file} differs from what the definitions generate (${runtime})`);
  } else {
    console.log(`schema/${file} is current (${runtime})`);
  }
}

if (differing > 0) {
  console.error('Run `bun run schema:generate` and commit the result. A change to a published document also needs a line in the change list of specs/004-live-play/contracts/realtime-protocol.md (section 11).');
  process.exit(1);
}
