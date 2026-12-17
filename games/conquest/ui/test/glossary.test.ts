import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';

describe('glossary consistency against RULES.md Terms (T056)', () => {
  it('uses Lanternreach glossary terms and avoids off-glossary words in games/conquest/ui/src', () => {
    const srcDir = resolve('src');
    const files = readdirSync(srcDir, { withFileTypes: true })
      .filter((e) => e.isFile() && (e.name.endsWith('.ts') || e.name.endsWith('.svelte')))
      .map((e) => e.name);
    assert.ok(files.length >= 15);

    const forbidden = [
      /\bterritor(y|ies)\b/i,
      /\btroops\b/i,
      /\barm(y|ies)\b/i,
      /\bvictory points?\b/i,
      /\beliminated\b/i,
    ];
    for (const file of files) {
      const text = readFileSync(join(srcDir, file), 'utf8');
      for (const re of forbidden) {
        assert.equal(re.test(text), false, `${file} contains off-glossary term matching ${re}`);
      }
    }
  });
});
