// Minimal ambient declarations for the Node built-ins used by tests and tools.
// The repository allows only `typescript` as a dependency, so @types/node is not installed.
// Rules and bots source code must not use any of these (tests, tools and scripts may).

declare module 'node:test' {
  type Fn = () => void | Promise<void>;
  export function test(name: string, fn: Fn): Promise<void>;
  export function describe(name: string, fn: Fn): Promise<void>;
  export function it(name: string, fn: Fn): Promise<void>;
}

declare module 'node:assert/strict' {
  interface Assert {
    (value: unknown, message?: string): asserts value;
    ok(value: unknown, message?: string): asserts value;
    equal<T>(actual: unknown, expected: T, message?: string): asserts actual is T;
    notEqual(actual: unknown, expected: unknown, message?: string): void;
    deepEqual<T>(actual: unknown, expected: T, message?: string): asserts actual is T;
    notDeepEqual(actual: unknown, expected: unknown, message?: string): void;
    throws(fn: () => unknown, error?: unknown, message?: string): void;
    fail(message?: string): never;
  }
  const assert: Assert;
  export default assert;
}

declare module 'node:fs' {
  interface Dirent {
    name: string;
    isDirectory(): boolean;
    isFile(): boolean;
  }
  export function readFileSync(path: string, encoding: 'utf8'): string;
  export function readdirSync(path: string, options: { withFileTypes: true }): Dirent[];
  export function existsSync(path: string): boolean;
  export function writeFileSync(path: string, data: string): void;
  export function mkdirSync(path: string, options: { recursive: true }): void;
  export function rmSync(path: string, options: { recursive: true; force: true }): void;
}

declare module 'node:crypto' {
  interface Hash {
    update(data: string, encoding: 'utf8'): Hash;
    digest(encoding: 'hex'): string;
  }
  export function createHash(algorithm: 'sha256'): Hash;
}

declare module 'node:path' {
  export function join(...parts: string[]): string;
  export function resolve(...parts: string[]): string;
  export function relative(from: string, to: string): string;
  export function extname(path: string): string;
  export function basename(path: string): string;
  export const sep: string;
}

interface ImportMeta {
  /** Directory of the current module (Node 20.11+). */
  dirname: string;
  /** True when the module is the entry point (Node 24.2+). */
  main: boolean;
}

declare module 'node:child_process' {
  export function spawnSync(
    command: string, args: readonly string[], options: { cwd: string; encoding: 'utf8'; shell?: boolean },
  ): { status: number | null; stdout: string; stderr: string };
}

declare const process: {
  argv: string[];
  exitCode: number | undefined;
  /** The versions of the runtime's parts: `node` always, `bun` under Bun. */
  versions: Record<string, string | undefined>;
};

declare const console: {
  log(...args: unknown[]): void;
  error(...args: unknown[]): void;
};

declare const performance: {
  now(): number;
};

declare function structuredClone<T>(value: T): T;
