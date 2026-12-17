/**
 * One line when a call to the server failed before any answer came (it is down, or the network
 * between the two is). Only the error's name: its message can hold the address that was called.
 */
export function logServerUnreachable(error: unknown): void {
  console.warn(JSON.stringify({ level: 'warn', msg: 'server_unreachable', error: error instanceof Error ? error.name : 'unknown' }));
}
