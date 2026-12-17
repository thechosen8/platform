// Violation fixture for T050: a game's rules start timers.
export function later(run: () => void): void {
  const once = setTimeout(run, 10);
  const often = setInterval(run, 10);
  const soon = setImmediate(run);
  clearTimeout(once);
  clearInterval(often);
  clearImmediate(soon);
  queueMicrotask(run);
  globalThis.setTimeout(run, 10);
}
