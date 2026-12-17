// Violation fixture for T050: a game's rules use the crypto global.
export const id = (): string => crypto.randomUUID();
export const bytes = (): Uint8Array => globalThis.crypto.getRandomValues(new Uint8Array(4));
