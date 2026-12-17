// The few Node APIs the render helper needs beyond the repository's shared shim (types/node-shim.d.ts).
declare module 'node:test' {
  export function after(fn: () => void | Promise<void>): void;
}

declare module 'node:fs' {
  export function rmSync(path: string, options: { recursive: true; force: true }): void;
}

declare module 'node:url' {
  export function pathToFileURL(path: string): { href: string };
}
