// Violation fixture for T050: the engine reads a clock, draws randomness, starts a timer, uses crypto.
export const now = (): number => Date.now();
export const draw = (): number => Math.random();
export const wake = (run: () => void): unknown => setTimeout(run, 1);
export const seed = (): Uint8Array => crypto.getRandomValues(new Uint8Array(32));
export const tick = (): number => performance.now();
// The Bun global stays forbidden here as everywhere (FR-010).
export const runtime = (): string => Bun.version;
