import { registerHooks } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ts6Dir = resolve(here, 'node_modules', 'typescript');
const ts6Entry = pathToFileURL(resolve(ts6Dir, 'lib', 'typescript.js')).href;
const ts6Pkg = pathToFileURL(resolve(ts6Dir, 'package.json')).href;

// Redirect `typescript` imports to packages/config's pinned TypeScript 6.0.3
// because dependency-cruiser 18.9.1 does not support TypeScript 7.0.x (root).
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'typescript') {
      return { url: ts6Entry, shortCircuit: true };
    }
    if (specifier === 'typescript/package.json') {
      return { url: ts6Pkg, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
