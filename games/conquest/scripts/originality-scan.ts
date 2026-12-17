// Originality scan (specs/008-lanternreach FR-030, FR-034; checklist in games/conquest/ORIGINALITY.md).
// Searches every player-visible string, metadata file and the registry entry for the terms in
// originality-blocklist.txt and exits non-zero on any hit.
//
//   npm run originality          (from the repository root)
//   node games/conquest/scripts/originality-scan.ts
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';

/** Repository root. */
const ROOT = resolve(import.meta.dirname, '..', '..', '..');

/** The blocklist, relative to the repository root. */
export const BLOCKLIST_FILE = 'games/conquest/scripts/originality-blocklist.txt';

/**
 * Where player-visible strings, metadata and the registry entry live, relative to the root.
 * Folders are walked; a path that does not exist yet (the registry before 004) is skipped and reported.
 */
export const SCAN_PATHS: readonly string[] = ['games/conquest', 'apps', 'packages/games-registry', 'README.md'];

/** Folders never scanned: installed packages, build output, screenshots. */
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.svelte-kit', '.vite', '.shots', 'test-results']);

/** Files read as text. */
const TEXT_EXTENSIONS = new Set(['.ts', '.js', '.mjs', '.cjs', '.svelte', '.html', '.css', '.md', '.json', '.txt', '.svg', '.webmanifest', '.yml', '.yaml']);

/** One blocked term found in a text. Line and column are 1-based. */
export interface Hit {
  term: string;
  line: number;
  column: number;
  /** The line the match starts on, trimmed. */
  excerpt: string;
}

/** A hit in a repository file. */
export interface FileHit extends Hit {
  file: string;
}

/** Terms from the blocklist text: '#' lines are comments, blank lines are skipped. */
export function parseBlocklist(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'));
}

/** The repository's blocklist. */
export function loadBlocklist(): string[] {
  return parseBlocklist(readFileSync(join(ROOT, BLOCKLIST_FILE), 'utf8'));
}

const patterns = new Map<string, RegExp>();

/** Whole-word, any-case pattern for a term; spaces match any whitespace, an apostrophe either form. */
function patternOf(term: string): RegExp {
  let re = patterns.get(term);
  if (!re) {
    const body = term
      .trim()
      .split(/\s+/)
      .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['’]/g, "['’]"))
      .join('\\s+');
    re = new RegExp(`(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])`, 'giu');
    patterns.set(term, re);
  }
  re.lastIndex = 0;
  return re;
}

/** Every occurrence of any term in a text, in reading order. */
export function findHits(text: string, terms: readonly string[]): Hit[] {
  const hits: Array<Hit & { index: number }> = [];
  for (const term of terms) {
    const re = patternOf(term);
    for (let m = re.exec(text); m !== null; m = re.exec(text)) {
      const lineStart = text.lastIndexOf('\n', m.index - 1) + 1;
      const lineEnd = text.indexOf('\n', m.index);
      const line = text.slice(0, m.index).split('\n').length;
      const excerpt = text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd).trim().slice(0, 160);
      hits.push({ term, line, column: m.index - lineStart + 1, excerpt, index: m.index });
    }
  }
  hits.sort((a, b) => a.index - b.index || a.term.localeCompare(b.term));
  return hits.map(({ index: _index, ...h }) => h);
}

function walk(rel: string, out: string[]): void {
  const abs = join(ROOT, rel);
  if (!existsSync(abs)) return;
  if (TEXT_EXTENSIONS.has(extname(rel))) {
    out.push(rel);
    return;
  }
  let entries;
  try {
    entries = readdirSync(abs, { withFileTypes: true });
  } catch {
    return; // a file with another extension
  }
  for (const e of entries) {
    const child = `${rel}/${e.name}`;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(child, out);
    } else if (e.isFile() && TEXT_EXTENSIONS.has(extname(e.name))) {
      out.push(child);
    }
  }
}

/** Every file the scan reads, relative to the root with '/' separators, sorted. */
export function scannedFiles(): string[] {
  const out: string[] = [];
  for (const p of SCAN_PATHS) walk(p, out);
  return [...new Set(out)].filter((f) => f !== BLOCKLIST_FILE).sort();
}

/** Scan the repository with the given terms (default: the blocklist). */
export function scanRepository(terms: readonly string[] = loadBlocklist()): { files: string[]; hits: FileHit[] } {
  const files = scannedFiles();
  const hits: FileHit[] = [];
  for (const file of files) {
    for (const h of findHits(readFileSync(join(ROOT, file), 'utf8'), terms)) hits.push({ file, ...h });
  }
  return { files, hits };
}

if (import.meta.main) {
  const terms = loadBlocklist();
  const { files, hits } = scanRepository(terms);
  for (const h of hits) console.log(`${h.file}:${h.line}:${h.column}: blocked term "${h.term}": ${h.excerpt}`);
  const absent = SCAN_PATHS.filter((p) => !existsSync(join(ROOT, p)));
  console.log(
    `Originality scan: ${files.length} files against ${terms.length} terms, ${hits.length} hit${hits.length === 1 ? '' : 's'}.` +
      (absent.length > 0 ? ` Not present yet: ${absent.join(', ')}.` : ''),
  );
  if (hits.length > 0) process.exitCode = 1;
}
