// The test server (specs/004-live-play/tasks.md T010): the real server, started the way main.ts
// starts it, with three things of the tests' own, each read from the environment the test gives it.
//
// - Short host settings (`TEST_HOST_SETTINGS`, JSON over a short countdown and no bot reaction delay).
// - A fast pace for the reference game: the entry gets a clock preset `test-fast` beside its own
//   (`TEST_TURN_MS`, `TEST_BANK_MS`). The game's only preset gives 30 s a turn, which a test cannot wait for.
// - A persistence that waits `TEST_PERSIST_DELAY_MS` before each step and each leave, and logs each
//   one once it is stored (`test_stored`), so a test can tell whether anything about a step or a
//   leave went out before it was stored (FR-013).
//
// Nothing here is in the real server: it runs only from the tests.

import { loadEnv } from '../../src/env.ts';

const env = loadEnv();
const [{ startServer }, { DEFAULT_HOST_SETTINGS }, { games }] = await Promise.all([
  import('../../src/start.ts'),
  import('@chosen8/engine'),
  import('@chosen8/games-registry'),
]);
type MatchPersistence = import('../../src/match/persistence.ts').MatchPersistence;
type AnyGameEntry = import('@chosen8/games-registry').AnyGameEntry;

const number = (name: string, fallback: number): number => {
  const text = process.env[name];
  const value = text === undefined || text === '' ? fallback : Number(text);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a whole number of 0 or more`);
  return value;
};

const hostSettings = {
  ...DEFAULT_HOST_SETTINGS,
  countdownMs: 150,
  botReactMs: 0,
  ...(JSON.parse(process.env['TEST_HOST_SETTINGS'] || '{}') as Record<string, number>),
};
const fast = { turnMs: number('TEST_TURN_MS', 3000), bankMs: number('TEST_BANK_MS', 0), incrementMs: 0 };
const entries: AnyGameEntry[] = games.map((entry) =>
  entry.definition.id === 'refbid'
    ? { ...entry, definition: { ...entry.definition, clockPresets: { ...entry.definition.clockPresets, 'test-fast': fast } } }
    : entry,
);
const delayMs = number('TEST_PERSIST_DELAY_MS', 0);
const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, delayMs));
const stored = (kind: string, matchId: string, at: number): void => {
  console.log(JSON.stringify({ level: 'info', msg: 'test_stored', kind, matchId, at, t: Date.now() }));
};

const wrapPersistence = (inner: MatchPersistence): MatchPersistence => ({
  ...inner,
  async persistStep(matchId, record, nextDeadlineAt) {
    await pause();
    await inner.persistStep(matchId, record, nextDeadlineAt);
    stored('step', matchId, record.step);
  },
  async persistLeave(matchId, record) {
    await pause();
    const written = await inner.persistLeave(matchId, record);
    stored('leave', matchId, record.seat);
    return written;
  },
});

await startServer(env, { entries, hostSettings, wrapPersistence });
