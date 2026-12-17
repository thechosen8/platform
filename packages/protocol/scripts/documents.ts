// What `schema:check` compares (contracts/realtime-protocol.md, section 10): each committed document
// with what the definitions generate, and its SHA-256 with the hash recorded in section 11 of the
// contract. A change to a document therefore cannot merge without an edit to the contract file.
import { createHash } from 'node:crypto';

export const CONTRACT_PATH = 'specs/004-live-play/contracts/realtime-protocol.md';

/** The SHA-256 of a document's text, as 64 lower-case hex characters. */
export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** The line of the contract's section 11 that records a document's hash. */
export function hashLine(file: string, hash: string): string {
  return `- **Document \`${file}\`**: SHA-256 \`${hash}\``;
}

/** The hashes recorded in the contract, by file name. A file recorded twice counts as not recorded. */
export function recordedHashes(contract: string): Record<string, string> {
  const found: Record<string, string> = {};
  const twice = new Set<string>();
  for (const match of contract.matchAll(/^- \*\*Document `([a-z]+\.json)`\*\*: SHA-256 `([0-9a-f]{64})`[ \t\r]*$/gm)) {
    const [, file, hash] = match;
    if (file === undefined || hash === undefined) continue;
    if (Object.hasOwn(found, file)) twice.add(file);
    found[file] = hash;
  }
  for (const file of twice) delete found[file];
  return found;
}

export interface DocumentCheck {
  /** The text the definitions generate, by file name. */
  generated: Record<string, string>;
  /** The text of each committed file, by file name; `undefined` when the file is missing. */
  committed: Record<string, string | undefined>;
  /** The text of the contract file. */
  contract: string;
}

/** Everything that is wrong, one line each. Empty when the documents are current and recorded. */
export function checkDocuments({ generated, committed, contract }: DocumentCheck): string[] {
  const problems: string[] = [];
  const recorded = recordedHashes(contract);
  for (const [file, text] of Object.entries(generated)) {
    const onDisk = committed[file];
    if (onDisk === undefined) { problems.push(`schema/${file} is missing`); continue; }
    if (onDisk !== text) problems.push(`schema/${file} differs from what the definitions generate`);
    const hash = sha256(onDisk);
    const noted = Object.hasOwn(recorded, file) ? recorded[file] : undefined;
    if (noted === undefined) problems.push(`schema/${file}: section 11 of the contract has no line (or more than one) for it; expected: ${hashLine(file, hash)}`);
    else if (noted !== hash) problems.push(`schema/${file}: its SHA-256 is ${hash}, section 11 of the contract records ${noted}`);
  }
  return problems;
}
