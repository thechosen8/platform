// Writes or checks the committed JSON Schema documents under `schema/` (tasks T006).
//   node scripts/schema.ts --write    writes the files and prints their hashes   (bun run schema:generate)
//   node scripts/schema.ts --check    fails when a file differs from what the definitions generate, or when
//                                     its SHA-256 is not the one recorded in section 11 of the contract
//                                     (bun run schema:check, on Node and on Bun)
// The text is the same on both runtimes and on every system: see `renderSchemaDocument`.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderSchemaDocument, schemaDocuments } from '../src/json-schema.ts';
import { CONTRACT_PATH, checkDocuments, hashLine, sha256 } from './documents.ts';

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const schemaDir = join(packageDir, 'schema');
const contractPath = resolve(packageDir, '..', '..', CONTRACT_PATH);
const runtime = 'bun' in process.versions ? 'bun' : 'node';
const mode = process.argv[2];

if (mode !== '--write' && mode !== '--check') {
  console.error('usage: schema.ts --write | --check');
  process.exit(2);
}

const generated: Record<string, string> = {};
for (const [file, document] of Object.entries(schemaDocuments())) generated[file] = renderSchemaDocument(document);

if (mode === '--write') {
  mkdirSync(schemaDir, { recursive: true });
  for (const [file, text] of Object.entries(generated)) {
    writeFileSync(join(schemaDir, file), text, 'utf8');
    console.log(`wrote schema/${file} (${Buffer.byteLength(text, 'utf8')} bytes, ${runtime})`);
  }
  console.log(`The lines for section 11 of ${CONTRACT_PATH}:`);
  for (const [file, text] of Object.entries(generated)) console.log(hashLine(file, sha256(text)));
} else {
  const committed: Record<string, string | undefined> = {};
  for (const file of Object.keys(generated)) {
    const path = join(schemaDir, file);
    committed[file] = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  }
  const problems = checkDocuments({ generated, committed, contract: readFileSync(contractPath, 'utf8') });
  if (problems.length > 0) {
    for (const problem of problems) console.error(`${problem} (${runtime})`);
    console.error(`Run \`bun run schema:generate\` and commit the result. A changed document also needs its new hash in section 11 of ${CONTRACT_PATH}; a change to that file is asked for on the feature's issue first.`);
    process.exit(1);
  }
  for (const file of Object.keys(generated)) console.log(`schema/${file} is current and recorded (${runtime})`);
}
