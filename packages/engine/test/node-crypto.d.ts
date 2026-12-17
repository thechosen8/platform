// The one Node built-in the engine's tests use: a second ChaCha20 to check the engine's against.
// The engine's source imports no platform module, so the package carries no Node types.
declare module 'node:crypto' {
  export function getCiphers(): string[];
  export function createCipheriv(algorithm: string, key: Uint8Array, iv: Uint8Array): {
    update(data: Uint8Array): Uint8Array;
  };
}
