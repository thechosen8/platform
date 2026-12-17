// What `schema:check` compares (tasks T006; contracts/realtime-protocol.md sections 10 and 11): the
// committed documents with the generated text, and their hashes with those recorded in the contract.
// The file runs unchanged under Vitest on Node and under `bun test`.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CONTRACT_PATH, checkDocuments, hashLine, recordedHashes, sha256 } from '../scripts/documents.ts';
import { renderSchemaDocument, schemaDocuments } from '../src/json-schema.ts';

const contract = readFileSync(new URL(`../../../${CONTRACT_PATH}`, import.meta.url), 'utf8');
const FILES = ['match.json', 'http.json'];
const generated: Record<string, string> = {};
for (const [file, document] of Object.entries(schemaDocuments())) generated[file] = renderSchemaDocument(document);
const committed: Record<string, string | undefined> = {};
for (const file of FILES) committed[file] = readFileSync(new URL(`../schema/${file}`, import.meta.url), 'utf8');

const OTHER = 'ab'.repeat(32);   // a hash of nothing in particular

describe('the hash of a document', () => {
  it('is the SHA-256 of its text', () => {
    expect(sha256('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('the contract records the documents', () => {
  it('with one line for each, in section 11', () => {
    expect(Object.keys(recordedHashes(contract)).sort()).toEqual([...FILES].sort());
    const changes = contract.slice(contract.indexOf('## 11. Changes'));
    for (const file of FILES) expect(changes).toContain(hashLine(file, sha256(committed[file]!)));
  });

  it('and the check passes on the repository as it is', () => {
    expect(Object.keys(generated)).toEqual(FILES);
    expect(checkDocuments({ generated, committed, contract })).toEqual([]);
  });
});

describe('the check fails', () => {
  const lineOf = (file: string): string => hashLine(file, sha256(committed[file]!));

  it('when a recorded hash is not the document\'s', () => {
    const wrong = contract.replace(lineOf('match.json'), hashLine('match.json', OTHER));
    expect(wrong).not.toBe(contract);
    const problems = checkDocuments({ generated, committed, contract: wrong });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('schema/match.json');
    expect(problems[0]).toContain(OTHER);
  });

  it('when a line is missing, or the same document is recorded twice', () => {
    const without = contract.replace(`${lineOf('http.json')}\n`, '');
    expect(without).not.toBe(contract);
    expect(checkDocuments({ generated, committed, contract: without })).toEqual([
      `schema/http.json: section 11 of the contract has no line (or more than one) for it; expected: ${lineOf('http.json')}`,
    ]);
    expect(checkDocuments({ generated, committed, contract: 'no lines at all' })).toHaveLength(2);
    const twice = `${contract}\n${hashLine('http.json', OTHER)}\n`;
    expect(checkDocuments({ generated, committed, contract: twice })).toHaveLength(1);
  });

  it('when a committed document was changed, even with its new hash recorded', () => {
    const edited = committed['http.json']!.replace('"maxLength": 2048', '"maxLength": 4096');
    expect(edited).not.toBe(committed['http.json']);
    // not recorded: both comparisons fail
    expect(checkDocuments({ generated, committed: { ...committed, 'http.json': edited }, contract })).toHaveLength(2);
    // recorded: the document still is not what the definitions generate
    const recorded = contract.replace(lineOf('http.json'), hashLine('http.json', sha256(edited)));
    expect(checkDocuments({ generated, committed: { ...committed, 'http.json': edited }, contract: recorded })).toEqual([
      'schema/http.json differs from what the definitions generate',
    ]);
  });

  it('when a document is missing', () => {
    expect(checkDocuments({ generated, committed: { ...committed, 'match.json': undefined }, contract })).toEqual(['schema/match.json is missing']);
  });

  it('and reads only whole lines of the recorded form', () => {
    expect(recordedHashes(`text ${hashLine('match.json', OTHER)}`)).toEqual({});
    expect(recordedHashes(hashLine('match.json', OTHER.toUpperCase()))).toEqual({});
    expect(recordedHashes(`${hashLine('match.json', OTHER)}\r\n${hashLine('http.json', OTHER)}`)).toEqual({ 'match.json': OTHER, 'http.json': OTHER });
  });
});
