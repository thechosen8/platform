// Violation fixture for T050: a game's rules read a clock.
export const startedAt = (): number => Date.now();
export const today = (): string => new Date().toISOString();
export const elapsed = (): number => performance.now();
export const viaGlobal = (): number => globalThis.Date.now() + globalThis.performance.now();
