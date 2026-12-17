// The originality scan (FR-030, FR-034): finds blocked terms in player-visible texts and metadata.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BLOCKLIST_FILE, findHits, loadBlocklist, parseBlocklist, scanRepository, scannedFiles } from '../originality-scan.ts';

// Made-up terms, so this file never holds a real blocked term.
const TERMS = ['Moonbadger', 'Grey Harbour', "Odin's Kettle", 'Quill & Lamp', 'Rook.io'];

test('the blocklist file is one comment line, then one term per line', () => {
  assert.deepEqual(parseBlocklist('# what this is\n\nMoonbadger\n  Grey Harbour  \n'), ['Moonbadger', 'Grey Harbour']);
  const terms = loadBlocklist();
  assert.ok(terms.length > 20, 'the real blocklist has terms');
  assert.equal(new Set(terms.map((t) => t.toLowerCase())).size, terms.length, 'no term is listed twice');
});

test('a term matches as a whole word in any case, with its line and column', () => {
  const hits = findHits('Play the game.\nIt plays a bit like MOONBADGER does.', TERMS);
  assert.deepEqual(hits, [{ term: 'Moonbadger', line: 2, column: 21, excerpt: 'It plays a bit like MOONBADGER does.' }]);
  assert.deepEqual(findHits('moonbadgers and supermoonbadger', TERMS), [], 'only whole words');
  assert.equal(findHits('"moonbadger"', TERMS).length, 1, 'quotes are word boundaries');
});

test('phrases match across spaces and line breaks; punctuation in a term is literal', () => {
  assert.equal(findHits('the grey\n  harbour map', TERMS).length, 1);
  assert.equal(findHits('Odin’s Kettle', TERMS).length, 1, 'a curly apostrophe matches a straight one');
  assert.equal(findHits('quill & lamp', TERMS).length, 1);
  assert.equal(findHits('rook.io', TERMS).length, 1);
  assert.equal(findHits('rookxio', TERMS).length, 0, 'a dot in a term is not a wildcard');
});

test('the scan covers player-visible texts, metadata and the game folder, never the blocklist itself', () => {
  const files = scannedFiles();
  for (const f of [
    'apps/demo/index.html',
    'apps/demo/package.json',
    'apps/demo/src/game/guilds.ts',
    'apps/demo/src/shell/HelpDialog.svelte',
    'games/conquest/RULES.md',
    'games/conquest/ORIGINALITY.md',
    'games/conquest/rules/src/validate.ts',
    'games/conquest/rules/package.json',
    'games/conquest/bots/src/index.ts',
    'README.md',
  ]) {
    assert.ok(files.includes(f), `${f} is scanned`);
  }
  assert.equal(files.includes(BLOCKLIST_FILE), false);
  assert.equal(files.some((f) => f.includes('node_modules')), false);
});

test('the repository passes the scan', () => {
  const { hits } = scanRepository();
  assert.deepEqual(hits, []);
});
