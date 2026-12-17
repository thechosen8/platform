// Server-side rendering of the package's Svelte components for tests: compiles every component
// in src/ with the Svelte compiler into a scratch folder under test/.tmp (removed again by
// `cleanup`), and renders one to HTML. No browser and no bundler.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Component } from 'svelte';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';

const here = import.meta.dirname;
/** The package's src folder, found from this file's own location (not the working directory). */
export const SRC_DIR = join(here, '..', 'src');
const outDir = join(here, '.tmp', `ssr-${Math.random().toString(36).slice(2, 10)}`);
let compiled = false;

function compileAll(): void {
  if (compiled) return;
  mkdirSync(outDir, { recursive: true });
  for (const entry of readdirSync(SRC_DIR, { withFileTypes: true })) {
    const name = entry.name;
    if (!entry.isFile() || !name.endsWith('.svelte')) continue;
    const source = readFileSync(join(SRC_DIR, name), 'utf8');
    const { js } = compile(source, { generate: 'server', filename: join(SRC_DIR, name), dev: false });
    // Sibling components are compiled next to this one; everything else stays in src/.
    const code = js.code
      .replace(/(from\s+['"])\.\/([\w.-]+\.svelte)(['"])/g, '$1./$2.js$3')
      .replace(/(from\s+['"])\.\/([\w.-]+\.ts)(['"])/g, (_m, a: string, file: string, c: string) => `${a}${pathToFileURL(join(SRC_DIR, file)).href}${c}`);
    writeFileSync(join(outDir, `${name}.js`), code);
  }
  compiled = true;
}

/** Render `src/<name>.svelte` with the given props and return its HTML. */
export async function renderComponent(name: string, props: Record<string, unknown>): Promise<string> {
  compileAll();
  const mod = (await import(pathToFileURL(join(outDir, `${name}.svelte.js`)).href)) as { default: Component<Record<string, unknown>> };
  return render(mod.default, { props }).body;
}

/** The text a reader sees: tags, comments, style and title elements removed, entities decoded, whitespace collapsed. */
export function visibleText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(style|title)\b[\s\S]*?<\/\1>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** Values of one attribute, in document order. */
export function attrValues(html: string, attr: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`\\s${attr}="([^"]*)"`, 'g');
  for (let m = re.exec(html); m; m = re.exec(html)) out.push((m[1] ?? '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
  return out;
}

/** Remove the scratch folder. Call from an `after` hook. */
export function cleanup(): void {
  rmSync(outDir, { recursive: true, force: true });
  compiled = false;
  try {
    const tmp = join(here, '.tmp');
    if (readdirSync(tmp, { withFileTypes: true }).length === 0) rmSync(tmp, { recursive: true, force: true });
  } catch {
    // Another test process still uses the folder, or it is already gone.
  }
}
