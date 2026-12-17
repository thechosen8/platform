// @chosen8/ui-kit/testing: reading the markup a component renders on the server. The component tests
// of the kit and of a game's interface have no browser and no DOM; they render with `svelte/server`
// and read names, words, roles and controls from the markup. Nothing but tests imports this.
import type { Component } from 'svelte';
import { render } from 'svelte/server';

/** Renders a component to HTML with these props. */
// `any`, so that a props interface (which has no index signature) fits.
export function html<Props extends Record<string, any>>(component: Component<Props>, props: Props): string {
  return render(component, { props }).body;
}

function decode(text: string): string {
  return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

/**
 * The text a reader gets: tags, comments and styles removed, entities decoded, white space collapsed.
 * Every tag counts as a gap between words, except before a punctuation mark.
 */
export function text(markup: string): string {
  const plain = decode(markup.replace(/<!--[\s\S]*?-->/g, '').replace(/<(style|title)\b[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' '));
  return plain.replace(/\s+/g, ' ').replace(/ ([,.;:!?])/g, '$1').trim();
}

/** The values of one attribute, in document order. */
export function attrs(markup: string, name: string): string[] {
  return [...markup.matchAll(new RegExp(`\\s${name}="([^"]*)"`, 'g'))].map((found) => decode(found[1] ?? ''));
}

/** Elements that have no content and no closing tag. */
const VOID = new Set(['input', 'img', 'br', 'hr', 'meta', 'link']);

/**
 * Every element with this tag name whose opening tag matches `having`, as its whole markup, nested
 * elements of the same name included.
 */
export function elements(markup: string, tag: string, having: RegExp = /.*/): string[] {
  const found: string[] = [];
  const open = new RegExp(`<${tag}\\b[^>]*>`, 'g');
  for (let start = open.exec(markup); start !== null; start = open.exec(markup)) {
    if (!having.test(start[0])) continue;
    if (VOID.has(tag)) {
      found.push(start[0]);
      continue;
    }
    const walk = new RegExp(`<${tag}\\b[^>]*>|</${tag}>`, 'g');
    walk.lastIndex = start.index;
    let depth = 0;
    for (let at = walk.exec(markup); at !== null; at = walk.exec(markup)) {
      depth += at[0].startsWith('</') ? -1 : 1;
      if (depth === 0) {
        found.push(markup.slice(start.index, at.index + at[0].length));
        break;
      }
    }
  }
  return found;
}

/** The opening tag of an element's markup. */
export function openingTag(element: string): string {
  return /^<[^>]*>/.exec(element)?.[0] ?? '';
}

/**
 * What stops a control from being used by keyboard: it is not a native control, it is taken out of
 * the tab order, or it is disabled. Empty when the control can be reached and pressed.
 */
export function keyboardFaults(element: string): string[] {
  const tag = openingTag(element);
  const faults: string[] = [];
  if (!/^<(button|input|select|textarea|a|summary)\b/.test(tag)) faults.push(`not a native control: ${tag}`);
  if (/^<a\b/.test(tag) && !/\shref=/.test(tag)) faults.push('a link without href');
  if (/\stabindex="-\d+"/.test(tag)) faults.push('taken out of the tab order');
  if (/\sdisabled(=|\s|>)/.test(tag)) faults.push('disabled');
  if (/\saria-hidden="true"/.test(tag)) faults.push('hidden from assistive technology');
  return faults;
}
