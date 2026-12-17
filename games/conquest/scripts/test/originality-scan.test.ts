// The originality scan (FR-030, FR-034): finds blocked terms in player-visible texts and metadata.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALLOW_MARKER, BLOCKLIST_FILE, findHits, loadBlocklist, parseBlocklist, scanRepository, scannedFiles } from '../originality-scan.ts';

// Made-up terms, so this file never holds a real blocked term. "Harbour" stands for a name that is
// also an ordinary word (matched as written); "Moonbadger" for an invented name (any case).
const TERMS = parseBlocklist(
  [
    '# made-up terms',
    'Moonbadger [any case]',
    'Harbour',
    'Grey Harbour',
    "Odin's Kettle",
    'Quill & Lamp',
    'Rook.io [any case]',
  ].join('\n'),
);

test('the blocklist file is one comment line, then one term per line with an optional [any case] mark', () => {
  assert.deepEqual(parseBlocklist('# what this is\n\nMoonbadger [any case]\n  Grey Harbour  \n'), [
    { term: 'Moonbadger', anyCase: true },
    { term: 'Grey Harbour', anyCase: false },
  ]);
  const raw = loadBlocklist();
  assert.ok(raw.length > 20, 'the real blocklist has terms');
  assert.equal(new Set(raw.map((t) => t.term.toLowerCase())).size, raw.length, 'no term is listed twice');
});

test('a term marked [any case] matches as a whole word in any case, with its line and column', () => {
  const hits = findHits('Play the game.\nIt plays a bit like MOONBADGER does.', TERMS);
  assert.deepEqual(hits, [{ term: 'Moonbadger', line: 2, column: 21, excerpt: 'It plays a bit like MOONBADGER does.' }]);
  assert.equal(findHits('moonbadger', TERMS).length, 1);
  assert.deepEqual(findHits('moonbadgers and supermoonbadger', TERMS), [], 'only whole words');
  assert.equal(findHits('"moonbadger"', TERMS).length, 1, 'quotes are word boundaries');
});

test('a name that is also an ordinary word matches only as written or in capitals', () => {
  assert.deepEqual(findHits('// the harbour is low; we harbour no doubt', TERMS), [], 'the ordinary word in a comment is no hit');
  assert.equal(findHits("<p>Plan your moves as in Harbour.</p>", TERMS).length, 1, 'the capitalised name in a UI string is a hit');
  assert.equal(findHits('title: "HARBOUR NIGHTS"', TERMS).length, 1, 'all capitals is a hit');
  assert.equal(findHits('HarBour', TERMS).length, 0, 'other mixed case is no hit');
});

test('a line holding the allow marker is skipped; the next line is not', () => {
  const text = `const a = 'Harbour'; // ${ALLOW_MARKER}: quoting a review\nconst b = 'Harbour';`;
  assert.deepEqual(
    findHits(text, TERMS).map((h) => h.line),
    [2],
  );
  const split = findHits(`// ${ALLOW_MARKER}: a phrase over two lines, Grey\nHarbour`, TERMS);
  assert.deepEqual(
    split.map((h) => [h.term, h.line]),
    [['Harbour', 2]],
    'a match that starts on an allowed line is skipped',
  );
});

test('phrases match across spaces and line breaks; punctuation in a term is literal', () => {
  assert.equal(findHits('the Grey\n  Harbour map', TERMS).filter((h) => h.term === 'Grey Harbour').length, 1);
  assert.equal(findHits('Odin’s Kettle', TERMS).length, 1, 'a curly apostrophe matches a straight one');
  assert.equal(findHits('Quill & Lamp', TERMS).length, 1);
  assert.equal(findHits('rook.io', TERMS).length, 1);
  assert.equal(findHits('rookxio', TERMS).length, 0, 'a dot in a term is not a wildcard');
});

test('the scan covers player-visible texts, metadata and the game folder, never the blocklist itself', () => {
  const files = scannedFiles();
  for (const f of [
    'apps/demo/index.html',
    'apps/demo/package.json',
    'apps/demo/src/shell/Opening.svelte',
    'games/conquest/ui/src/guilds.ts',
    'games/conquest/ui/src/HelpDialog.svelte',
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

test('the scan covers the reference game: a blocked term in one of its files is found', () => {
  const files = scannedFiles();
  for (const f of ['games/refbid/RULES.md', 'games/refbid/rules/src/index.ts', 'games/refbid/bots/src/heuristic.ts', 'games/refbid/rules/package.json']) {
    assert.ok(files.includes(f), `${f} is scanned`);
  }
  // A made-up blocklist whose one term is a phrase the reference game's rules do use. It is put
  // together here so that this file, which the scan also reads, does not hold it.
  const { hits } = scanRepository(parseBlocklist(['# made-up list', ['Prize', 'deck [any case]'].join(' ')].join('\n')));
  assert.ok(hits.some((h) => h.file === 'games/refbid/RULES.md'), 'a term in games/refbid/RULES.md is a hit');
  assert.ok(hits.every((h) => h.file.startsWith('games/refbid/')), 'and it is found nowhere else');
});

test('the repository passes the scan', () => {
  const { hits } = scanRepository();
  assert.deepEqual(hits, []);
});
