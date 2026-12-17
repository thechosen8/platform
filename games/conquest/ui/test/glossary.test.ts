import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';

/**
 * Extract player-visible string slices from a Svelte or TS source file:
 * - For Svelte: strip <script>...</script>, <style>...</style>, HTML comments and tag attributes
 *   except aria-label / title text.
 * - For TS: strip comments and scan string literals (single, double and template strings).
 */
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
  it('checks player-visible text in games/conquest/ui/src against RULES.md Terms', () => {
    // Confirm RULES.md Terms table exists and lists the core terms we enforce.
    const rulesDoc = readFileSync(resolve('..', 'RULES.md'), 'utf8');
    for (const term of ['Shard', 'Reach', 'Heartring', 'Haven', 'Spark', 'Tide', 'Bell', 'Glow', 'Kindle', 'Drift', 'Brace', 'Footing', 'Dim', 'Lit', 'Toll', 'Scatter', 'Adrift']) {
      assert.ok(rulesDoc.includes(term), `RULES.md must define ${term}`);
    }

    const srcDir = resolve('src');
    const files = readdirSync(srcDir, { withFileTypes: true })
      .filter((e) => e.isFile() && (e.name.endsWith('.ts') || e.name.endsWith('.svelte')))
      .map((e) => e.name);
    assert.ok(files.length >= 15);

    // Wrong spellings of RULES.md Terms and plain-word replacements that must not appear in UI text.
    const forbidden: Array<{ re: RegExp; why: string }> = [
      { re: /\bthe toll\b/, why: 'use capitalised "the Toll" (RULES.md Terms)' },
      { re: /\bdim shard/i, why: 'use capitalised "Dim shard" (RULES.md Terms)' },
      { re: /\bterritor(y|ies)\b/i, why: 'use "shard" or "Reach", not "territory"' },
      { re: /\b(troops|armies|army|soldiers|units)\b/i, why: 'use "sparks", not military unit words' },
      { re: /\b(victory points?|points)\b/i, why: 'use "Glow", not "points"' },
      { re: /\bround\s+\d+|\bturn\s+\d+|\bnext turn\b|\beach turn\b|\beach round\b/i, why: 'use "Tide", not "round" or "turn"' },
      { re: /\beliminated\b/i, why: 'use "Adrift", not "eliminated"' },
      { re: /\byour lanterns\b|\btheir lanterns\b|\bThe lanterns hold\b/, why: 'use "shards" for board spaces, not "lanterns"' },
    ];

    // Special case: `\bdim shard` is case-sensitive lowercase check so `Dim shard` is allowed.
    forbidden[1] = { re: /\bdim shard/, why: 'use capitalised "Dim shard" (RULES.md Terms)' };

    for (const file of files) {
      const text = visibleStrings(file, readFileSync(join(srcDir, file), 'utf8'));
      for (const { re, why } of forbidden) {
        assert.equal(re.test(text), false, `${file} failed glossary check (${why}): matched ${re}`);
      }
    }
  });
});
