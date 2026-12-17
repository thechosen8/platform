import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';

/**
 * Parse the `## Terms` markdown table from `games/conquest/RULES.md` so the glossary test
 * is driven directly by the source of truth rather than a hand-written list.
 */
function parseRulesTerms(rulesMd: string): Array<{ term: string; meaning: string }> {
  const section = rulesMd.split(/^## Terms\b/m)[1]?.split(/^## /m)[0] ?? '';
  const rows: Array<{ term: string; meaning: string }> = [];
  for (const line of section.split(/\r?\n/)) {
    const m = /^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|$/.exec(line.trim());
    if (!m) continue;
    const rawTerm = m[1]!.trim();
    const meaning = m[2]!.trim();
    if (rawTerm === 'Term' || /^-+$/.test(rawTerm)) continue;
    for (const part of rawTerm.split(',')) {
      const t = part.trim();
      if (t) rows.push({ term: t, meaning });
    }
  }
  return rows;
}

/** Extract player-visible string slices from a Svelte or TS source file. */
function visibleStrings(file: string, src: string): string {
  if (file.endsWith('.svelte')) {
    const body = src
      .replace(/<script[\s\S]*?<\/script>/g, ' ')
      .replace(/<style[\s\S]*?<\/style>/g, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ');
    const attrs = [...body.matchAll(/\b(?:aria-label|title)="([^"]*)"/g)].map((m) => m[1] ?? '');
    const text = body.replace(/<[^>]+>/g, ' ');
    return `${text} ${attrs.join(' ')}`;
  }
  const noComments = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
  const literals = [...noComments.matchAll(/'([^'\\]|\\.)*'|"([^"\\]|\\.)*"|`([^`\\]|\\.)*`/g)].map((m) => m[0]);
  return literals.join(' ');
}

describe('glossary consistency against RULES.md Terms (T056)', () => {
  it('parses the RULES.md Terms table and enforces proper terms and forbids plain-word replacements', () => {
    const rulesDoc = readFileSync(resolve('..', 'RULES.md'), 'utf8');
    const terms = parseRulesTerms(rulesDoc);
    assert.ok(terms.length >= 15, `expected >= 15 terms parsed from RULES.md, got ${terms.length}`);

    // Build wrong-casing and plain-word replacement checks from the parsed Terms table.
    const rules: Array<{ re: RegExp; why: string }> = [];
    const termSet = new Set(terms.map((t) => t.term));
    if (termSet.has('Toll')) rules.push({ re: /\bthe toll\b/, why: 'use capitalised "the Toll" (RULES.md Terms)' });
    if (termSet.has('Dim')) rules.push({ re: /\bdim shard/, why: 'use capitalised "Dim shard" (RULES.md Terms)' });
    if (termSet.has('Shard')) {
      rules.push({ re: /\bterritor(y|ies)\b/i, why: 'use "shard" or "Reach" (RULES.md Terms)' });
      rules.push({ re: /\byour lanterns\b|\btheir lanterns\b|\bThe lanterns hold\b/, why: 'use "shards" for board spaces, not "lanterns"' });
    }
    if (termSet.has('Spark')) rules.push({ re: /\b(troops|armies|army|soldiers|units)\b/i, why: 'use "sparks" (RULES.md Terms)' });
    if (termSet.has('Glow')) rules.push({ re: /\b(victory points?|points)\b/i, why: 'use "Glow" (RULES.md Terms)' });
    if (termSet.has('Tide')) rules.push({ re: /\bround\s+\d+|\bturn\s+\d+|\bnext turn\b|\beach turn\b|\beach round\b/i, why: 'use "Tide" (RULES.md Terms)' });
    if (termSet.has('Adrift')) {
      rules.push({ re: /\beliminated\b/i, why: 'use "Adrift" (RULES.md Terms)' });
      rules.push({ re: /all your shards are out/i, why: 'Adrift means holding no shard, not Dim/out' });
    }

    const srcDir = resolve('src');
    const files = readdirSync(srcDir, { withFileTypes: true })
      .filter((e) => e.isFile() && (e.name.endsWith('.ts') || e.name.endsWith('.svelte')))
      .map((e) => e.name);
    assert.ok(files.length >= 15);

    for (const file of files) {
      const text = visibleStrings(file, readFileSync(join(srcDir, file), 'utf8'));
      for (const { re, why } of rules) {
        assert.equal(re.test(text), false, `${file} failed glossary check (${why}): matched ${re}`);
      }
    }

    // Exact Adrift explanation wording in OrderTray (round-3 #6).
    const orderTrayText = visibleStrings('OrderTray.svelte', readFileSync(join(srcDir, 'OrderTray.svelte'), 'utf8'));
    assert.ok(
      /You are Adrift:\s+you hold no shard\. Tap a highlighted shard to Rekindle your/.test(orderTrayText),
      'OrderTray.svelte must use the exact Adrift wording ("You are Adrift: you hold no shard. Tap a highlighted shard to Rekindle your ...")',
    );
  });
});
