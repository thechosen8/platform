// Originality scan (specs/008-lanternreach FR-030, FR-034; checklist in games/conquest/ORIGINALITY.md).
// Searches every player-visible string, metadata file and the registry entry for the terms in
// originality-blocklist.txt and exits non-zero on any hit.
//
// A term matches as a whole word, as written in the blocklist or in all capitals; a term marked
// `[any case]` (an invented name that is no ordinary word) matches in any case. A line holding the
// marker `originality-allow`, followed by the reason, is skipped (a legitimate use).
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
export const SCAN_PATHS: readonly string[] = ['games/conquest', 'games/refbid', 'apps', 'packages/games-registry', 'README.md'];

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

/** One blocklist entry. */
export interface BlockedTerm {
  term: string;
  /** Match in any case (invented names); otherwise as written or in all capitals. */
  anyCase: boolean;
}

/** Marker for a legitimate use: hits starting on a line that holds it are skipped. */
export const ALLOW_MARKER = 'originality-allow';

const ANY_CASE = /\s*\[any case\]$/;

/** Terms from the blocklist text: '#' lines are comments, blank lines are skipped. */
export function parseBlocklist(text: string): BlockedTerm[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'))
    .map((l) => ({ term: l.replace(ANY_CASE, ''), anyCase: ANY_CASE.test(l) }));
}

/** The repository's blocklist. */
export function loadBlocklist(): BlockedTerm[] {
  return parseBlocklist(readFileSync(join(ROOT, BLOCKLIST_FILE), 'utf8'));
}

const patterns = new Map<string, RegExp>();

/** Regex source for a term: spaces match any whitespace, an apostrophe either form, the rest literally. */
function sourceOf(term: string): string {
  return term
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['’]/g, "['’]"))
    .join('\\s+');
}

/** Whole-word pattern for a term: any case, or as written and in all capitals. */
function patternOf({ term, anyCase }: BlockedTerm): RegExp {
  const key = `${anyCase ? 'i' : 's'}:${term}`;
  let re = patterns.get(key);
  if (!re) {
    const body = anyCase ? sourceOf(term) : `(?:${sourceOf(term)}|${sourceOf(term.toUpperCase())})`;
    re = new RegExp(`(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])`, anyCase ? 'giu' : 'gu');
    patterns.set(key, re);
  }
  re.lastIndex = 0;
  return re;
}

/** Every occurrence of any term in a text, in reading order, except on lines holding ALLOW_MARKER. */
export function findHits(text: string, terms: readonly BlockedTerm[]): Hit[] {
  const hits: Array<Hit & { index: number }> = [];
  for (const entry of terms) {
    const re = patternOf(entry);
    for (let m = re.exec(text); m !== null; m = re.exec(text)) {
      const lineStart = text.lastIndexOf('\n', m.index - 1) + 1;
      const lineEnd = text.indexOf('\n', m.index);
      const lineText = text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd);
      if (lineText.includes(ALLOW_MARKER)) continue;
      const line = text.slice(0, m.index).split('\n').length;
      const excerpt = lineText.trim().slice(0, 160);
      hits.push({ term: entry.term, line, column: m.index - lineStart + 1, excerpt, index: m.index });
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
export function scanRepository(terms: readonly BlockedTerm[] = loadBlocklist()): { files: string[]; hits: FileHit[] } {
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
