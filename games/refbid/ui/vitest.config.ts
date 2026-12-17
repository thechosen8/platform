// The shared Vitest settings, and Svelte components compiled for server-side rendering: a component
// test renders a component to HTML with `svelte/server` and reads the markup. There is no browser and
// no DOM in these tests; what needs one is covered by the web app's page-flow tests.
import { compile } from 'svelte/compiler';
import { defineConfig, mergeConfig } from 'vitest/config';
import shared from '../../../packages/config/vitest.config.ts';

export default mergeConfig(shared, defineConfig({
  plugins: [{
    name: 'svelte-for-tests',
    transform(code: string, id: string) {
      // A component by its plain path; `?raw` and other queries are left to Vite.
      if (!id.endsWith('.svelte')) return null;
      const { js } = compile(code, { generate: 'server', filename: id, dev: false });
      return { code: js.code, map: js.map };
    },
  }],
}));
