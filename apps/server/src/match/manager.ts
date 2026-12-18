// The rooms this process holds (specs/004-live-play/tasks.md T019; research R3; FR-023).
//
// A room is held here while this process holds its lease in the room directory (directory.ts). The
// manager makes a room (`create`), finds one (`find`), takes one up from storage when no process
// holds it (`obtain`), lets one go (`close`) and lists them for a shutdown (`list`).
//
// - A room that has failed (it closed its connections with 1012 after a write it could not recover
//   from, or a write of its lobby failed) is dropped at once and its lease released; the next
//   connection (`connect`, or an upgrade) takes it up again from storage, by the path a room's own
//   rebuild takes (ruling on PR #46): a waiting room from its rows, a started match with
//   `resumeHost` over its newest snapshot, the later steps and every leave.
// - A room that closed without a match is dropped at once. A room whose match ended stays a little
//   longer (`endedGraceMs`), so that a connection that arrives late still gets the picture and the
//   stored `match.end`; `connect` already answers `MATCH_OVER` for it. When it goes, the connections
//   still open are closed with 1000 (review of PR #48, finding 1).
// - Leases are renewed every 5 seconds, one renewal of a lease at a time: while one has no answer
//   (a Redis that hangs) the next round sends none for that lease and only counts the time. A renewal
//   that finds the lease gone or held by another node, or a lease not confirmed for `ttl − renewal
//   interval − margin` since a renewal that succeeded was sent, means the room may be run elsewhere
//   now (or soon): the room is let go without writing anything more (its connections are closed
//   with 1012, so the clients come back through `connect`), and the lease is not taken again here.
//   The next connection takes the match up from storage on whichever node holds it then, this one
//   included (T048; research, wave 7; review of PR #51, findings 1 and 3).
// - A stop (a graceful shutdown, T046) lets every room go: their connections are closed with 1012,
//   the input being carried out finishes its write, a take-up in progress is waited for, and the
//   leases are released, so the next process takes the rooms over at once. After a stop nothing is
//   made or taken up (review of PR #51, finding 4).
//
// Boot recovery (recovery.ts, T047) finds the open matches whose lease is free and takes each up
// through `obtain`.

import { randomBytes } from 'node:crypto';
import type { HostSettings } from '@chosen8/engine';
import type { AnyGameEntry } from '@chosen8/games-registry';
import type { Lobby } from '@chosen8/platform/lobby';
import { LEASE_RENEW_MS, type RoomDirectory } from './directory.ts';
import type { PendingStore } from './pending.ts';
import type { MatchPersistence } from './persistence.ts';
import type { RoomQueries } from './queries.ts';
import { CLOSE_DONE, CLOSE_RESTARTING, MatchRoom, type RoomDeps } from './room.ts';

/** How long a room whose match ended stays for late connections. */
export const ENDED_ROOM_GRACE_MS = 60_000;

/** How long a stop waits for the input a room is carrying out to finish its write. */
const STOP_SETTLE_MS = 2_000;

/** How much sooner than the lease's own end an unconfirmed lease is let go, at most. */
const UNCONFIRMED_MARGIN_MS = 1_000;

/** The longest delay a Node or Bun timer takes; a room's tick that comes early is harmless. */
const MAX_TIMER_MS = 2_147_483_647;

export interface RoomManagerOptions {
  /** The registered entries (the registry's `games`; a test server adds a faster clock). */
  readonly entries: readonly AnyGameEntry[];
  readonly persistence: MatchPersistence;
  /** The pending submissions of the rooms' matches (T038). */
  readonly pending?: PendingStore | undefined;
  readonly queries: RoomQueries;
  readonly directory: RoomDirectory;
  /** Host settings for new matches; the engine's defaults when left out. */
  readonly hostSettings?: HostSettings | undefined;
  readonly log: (line: string) => void;
  readonly now?: (() => number) | undefined;
  readonly endedGraceMs?: number | undefined;
  readonly renewEveryMs?: number | undefined;
}

export type CreateResult = { ok: true; room: MatchRoom } | { ok: false; reason: 'CODE_TAKEN' };

export type ObtainResult =
  | { ok: true; room: MatchRoom }
  /** No such match; or it has ended (or its room closed), so there is nothing to connect to. */
  | { ok: false; reason: 'not-found' | 'over' }
  /** Another node holds the room. */
  | { ok: false; reason: 'elsewhere'; node: string }
  /** The room could not be taken up now (storage, Redis, or a game this server does not have). */
  | { ok: false; reason: 'unavailable' };

export class RoomManager {
  readonly #options: RoomManagerOptions;
  readonly #rooms = new Map<string, MatchRoom>();
  readonly #pending = new Map<string, Promise<ObtainResult>>();
  readonly #graceTimers = new Set<ReturnType<typeof setTimeout>>();
  /** When the lease of each room held here was last confirmed (taken or renewed). */
  readonly #confirmed = new Map<string, number>();
  /** The leases whose renewal has been sent and not answered yet. */
  readonly #renewing = new Set<string>();
  #renewTimer: ReturnType<typeof setInterval> | null = null;
  #stopped = false;

  constructor(options: RoomManagerOptions) {
    this.#options = options;
  }

  get nodeId(): string {
    return this.#options.directory.nodeId;
  }

  /** The entry of exactly this game and rules version among the manager's entries. */
  entryOf(gameId: string, rulesVersion: number): AnyGameEntry | undefined {
    return this.#options.entries.find((entry) => entry.definition.id === gameId && entry.definition.rulesVersion === rulesVersion);
  }

  /** Starts renewing the leases of the rooms held here. */
  start(): void {
    if (this.#renewTimer !== null || this.#stopped) return;
    this.#renewTimer = setInterval(() => this.#renewAll(), this.#options.renewEveryMs ?? LEASE_RENEW_MS);
  }

  /**
   * A new room: its lease taken, then stored (the match row and its seats), then held here. The
   * lease comes first, so a room that cannot be held (Redis down) leaves no row behind: the error
   * is thrown and the caller answers `UNAVAILABLE` (review of PR #48, finding 4). A code that another
   * open room holds is `CODE_TAKEN`, the lease is given back, and the caller draws another.
   */
  async create(lobby: Lobby): Promise<CreateResult> {
    if (this.#stopped) throw new Error('RoomManager: stopped.');
    const entry = this.entryOf(lobby.gameId, lobby.rulesVersion);
    if (entry === undefined) throw new Error('RoomManager: no entry for the lobby.');
    const sentAt = this.#now();
    const leased = await this.#options.directory.acquire(lobby.matchId);
    if (!leased.ok) throw new Error('RoomManager: the lease of a new match is held elsewhere.');
    if (this.#stopped) {
      await this.#release(lobby.matchId);
      throw new Error('RoomManager: stopped.');
    }
    let created: Awaited<ReturnType<MatchPersistence['createRoom']>>;
    try {
      created = await this.#options.persistence.createRoom(lobby);
    } catch (error) {
      await this.#release(lobby.matchId);
      throw error;
    }
    if (!created.ok) {
      await this.#release(lobby.matchId);
      return created;
    }
    if (this.#stopped) {
      // Stored as a waiting room: the next process takes it up from its rows.
      await this.#release(lobby.matchId);
      throw new Error('RoomManager: stopped.');
    }
    this.#confirmed.set(lobby.matchId, sentAt);
    const room = this.#hold(entry, (deps) => new MatchRoom(deps, lobby));
    await this.#mirrorNode(lobby.matchId, this.nodeId);
    return { ok: true, room };
  }

  /** The room of a match if this process holds it and it has not failed. */
  find(matchId: string): MatchRoom | undefined {
    const room = this.#rooms.get(matchId);
    return room === undefined || room.status === 'failed' ? undefined : room;
  }

  /**
   * The room of a match: the one held here, or one taken up from storage when no process holds it.
   * Two callers at once share one attempt.
   */
  obtain(matchId: string): Promise<ObtainResult> {
    const held = this.find(matchId);
    if (held !== undefined) return Promise.resolve({ ok: true, room: held });
    if (this.#stopped) return Promise.resolve({ ok: false, reason: 'unavailable' });
    const pending = this.#pending.get(matchId);
    if (pending !== undefined) return pending;
    const attempt = this.#takeUp(matchId)
      .catch((error: unknown): ObtainResult => {
        this.#log('error', 'room_take_up_failed', matchId, { error: error instanceof Error ? error.name : 'unknown' });
        return { ok: false, reason: 'unavailable' };
      })
      .finally(() => this.#pending.delete(matchId));
    this.#pending.set(matchId, attempt);
    return attempt;
  }

  /** Lets a room go: it stops, and its lease is released. Its connections are the gateway's. */
  async close(matchId: string): Promise<void> {
    const room = this.#rooms.get(matchId);
    if (room === undefined) return;
    await this.#drop(matchId, room);
  }

  /** Every room held here, for a shutdown. */
  list(): MatchRoom[] {
    return [...this.#rooms.values()];
  }

  /**
   * Stops renewing and lets every room go (T046): each stops taking inputs, its connections are
   * closed with 1012 (the server is restarting: reconnect), the input it is carrying out finishes
   * its write (for up to 2 seconds), and its lease is released, so the next process takes it over
   * at once.
   */
  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#renewTimer !== null) clearInterval(this.#renewTimer);
    this.#renewTimer = null;
    for (const timer of this.#graceTimers) clearTimeout(timer);
    this.#graceTimers.clear();
    const rooms: [string, MatchRoom][] = [];
    const letGo = (): void => {
      for (const [matchId, room] of [...this.#rooms.entries()]) {
        this.#rooms.delete(matchId);
        room.dispose(CLOSE_RESTARTING);
        rooms.push([matchId, room]);
      }
    };
    letGo();
    // A take-up in progress is waited for (as long as a room's write), and what it took is let go
    // with the rest. One that is still not done by then lets its room go itself (`#takeUp`).
    const takeUps = [...this.#pending.values()];
    if (takeUps.length > 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, STOP_SETTLE_MS);
        void Promise.allSettled(takeUps).then(() => {
          clearTimeout(timer);
          resolve();
        });
      });
      letGo();
    }
    await Promise.all(
      rooms.map(async ([matchId, room]) => {
        await settledWithin(room, STOP_SETTLE_MS);
        this.#confirmed.delete(matchId);
        await this.#release(matchId);
        await this.#mirrorNode(matchId, null);
      }),
    );
  }

  // ---------------------------------------------------------------------------------------------

  #now(): number {
    return (this.#options.now ?? Date.now)();
  }

  #log(level: 'info' | 'warn' | 'error', msg: string, matchId: string, fields: Record<string, unknown> = {}): void {
    try {
      this.#options.log(JSON.stringify({ level, msg, matchId, ...fields }));
    } catch {
      // A log that cannot be written stops nothing.
    }
  }

  /** Makes a room with the server's dependencies and holds it. */
  #hold(entry: AnyGameEntry, make: (deps: RoomDeps) => MatchRoom): MatchRoom {
    let room: MatchRoom | null = null;
    const now = (): number => this.#now();
    const deps: RoomDeps = {
      entry,
      persistence: this.#options.persistence,
      pending: this.#options.pending,
      now,
      setTimer: (at, fire) => {
        const timer = setTimeout(fire, Math.min(MAX_TIMER_MS, Math.max(0, at - now())));
        return () => clearTimeout(timer);
      },
      defer: (task) => {
        setTimeout(task, 0);
      },
      newSeed: () => randomBytes(32).toString('hex'),
      hostSettings: this.#options.hostSettings,
      log: (line) => this.#options.log(line),
      onDone: (why) => {
        if (room !== null) this.#onDone(room, why);
      },
    };
    room = make(deps);
    this.#rooms.set(room.matchId, room);
    return room;
  }

  async #takeUp(matchId: string): Promise<ObtainResult> {
    const { queries, directory, persistence } = this.#options;
    const basics = await queries.basics(matchId);
    if (basics === null) return { ok: false, reason: 'not-found' };
    if (basics.status === 'finished' || basics.status === 'aborted') return { ok: false, reason: 'over' };
    const entry = this.entryOf(basics.gameId, basics.rulesVersion);
    if (entry === undefined) {
      this.#log('error', 'room_game_missing', matchId);
      return { ok: false, reason: 'unavailable' };
    }
    const sentAt = this.#now();
    const leased = await directory.acquire(matchId);
    if (!leased.ok) return { ok: false, reason: 'elsewhere', node: leased.holder };
    if (this.#stopped) {
      await this.#release(matchId);
      return { ok: false, reason: 'unavailable' };
    }
    this.#confirmed.set(matchId, sentAt);
    try {
      const lobby = await queries.loadLobby(matchId, entry);
      if (lobby === null) {
        await this.#release(matchId);
        return { ok: false, reason: 'over' };
      }
      let room: MatchRoom;
      if (lobby.status === 'waiting') {
        room = this.#hold(entry, (deps) => new MatchRoom(deps, lobby));
      } else {
        const stored = await persistence.load(matchId);
        if (stored === null) {
          await this.#release(matchId);
          return { ok: false, reason: 'not-found' };
        }
        room = this.#hold(entry, (deps) => new MatchRoom(deps, lobby, 'resumed'));
        await room.resume(stored);
        // A failed resume has dropped the room and released its lease already (`#onDone`).
        if (room.status === 'failed') return { ok: false, reason: 'unavailable' };
      }
      if (this.#stopped) return await this.#abandon(matchId, room);
      this.#log('info', 'room_taken_up', matchId, { status: lobby.status });
      await this.#mirrorNode(matchId, this.nodeId);
      if (this.#stopped) return await this.#abandon(matchId, room);
      return { ok: true, room };
    } catch (error) {
      await this.#release(matchId);
      throw error;
    }
  }

  /** A stop came while the room was being taken up: it is let go here, as the stop lets go of the rest. */
  async #abandon(matchId: string, room: MatchRoom): Promise<ObtainResult> {
    if (this.#rooms.get(matchId) === room) {
      this.#rooms.delete(matchId);
      room.dispose(CLOSE_RESTARTING);
      await settledWithin(room, STOP_SETTLE_MS);
    }
    this.#confirmed.delete(matchId);
    await this.#release(matchId);
    await this.#mirrorNode(matchId, null);
    return { ok: false, reason: 'unavailable' };
  }

  #onDone(room: MatchRoom, why: 'closed' | 'ended' | 'failed'): void {
    const matchId = room.matchId;
    if (this.#rooms.get(matchId) !== room) return;
    if (why === 'ended') {
      const timer = setTimeout(() => {
        this.#graceTimers.delete(timer);
        void this.#drop(matchId, room, CLOSE_DONE);
      }, this.#options.endedGraceMs ?? ENDED_ROOM_GRACE_MS);
      this.#graceTimers.add(timer);
      return;
    }
    // A failed or closed room goes at once: the next connection takes a failed one up from storage.
    void this.#drop(matchId, room);
  }

  async #drop(matchId: string, room: MatchRoom, closeWith: number | null = null, leaseLost = false): Promise<void> {
    if (this.#rooms.get(matchId) !== room) return;
    this.#rooms.delete(matchId);
    this.#confirmed.delete(matchId);
    room.dispose(closeWith);
    // A lost lease may be another node's now: it is not released and the mirror is not touched.
    if (leaseLost) return;
    await this.#release(matchId);
    await this.#mirrorNode(matchId, null);
  }

  async #release(matchId: string): Promise<void> {
    try {
      await this.#options.directory.release(matchId);
    } catch (error) {
      // The lease runs out by itself within 15 seconds.
      this.#log('warn', 'lease_release_failed', matchId, { error: error instanceof Error ? error.name : 'unknown' });
    }
  }

  async #mirrorNode(matchId: string, nodeId: string | null): Promise<void> {
    try {
      await this.#options.queries.setNode(matchId, nodeId);
    } catch (error) {
      // Only a mirror for inspection; the lease is what counts.
      this.#log('warn', 'node_mirror_failed', matchId, { error: error instanceof Error ? error.name : 'unknown' });
    }
  }

  /**
   * Renews every lease held here (T048). A room whose lease is gone or another node's, or has not
   * been confirmed for `#unconfirmedLimit()` since a renewal that succeeded was sent, is let go
   * without writing: `lease_lost` is logged once, its connections are closed with 1012, and the
   * lease is not taken again here. A lease whose renewal has no answer yet gets no second one; the
   * round only counts its time (review of PR #51, finding 1).
   */
  #renewAll(): void {
    const { directory } = this.#options;
    for (const [matchId, room] of [...this.#rooms.entries()]) {
      if (this.#renewing.has(matchId)) {
        this.#log('warn', 'lease_renew_slow', matchId);
        void this.#loseIfUnconfirmed(matchId, room);
        continue;
      }
      this.#renewing.add(matchId);
      const sentAt = this.#now();
      let renewal: Promise<boolean>;
      try {
        renewal = directory.renew(matchId);
      } catch (error) {
        renewal = Promise.reject(error);
      }
      void renewal
        .then(
          async (held) => {
            if (this.#rooms.get(matchId) !== room) return;
            if (held) {
              this.#confirmed.set(matchId, Math.max(this.#confirmed.get(matchId) ?? 0, sentAt));
              return;
            }
            await this.#lose(matchId, room);
          },
          async (error: unknown) => {
            this.#log('warn', 'lease_renew_failed', matchId, { error: error instanceof Error ? error.name : 'unknown' });
            await this.#loseIfUnconfirmed(matchId, room);
          },
        )
        .finally(() => this.#renewing.delete(matchId));
    }
  }

  /**
   * How long a lease may go unconfirmed: its time to live, less one renewal interval (the check
   * runs once a round) and a margin, so the room is let go before the lease may have ended in Redis
   * (review of PR #51, finding 3). The margin is a second, or the interval when that is shorter.
   */
  #unconfirmedLimit(): number {
    const every = this.#options.renewEveryMs ?? LEASE_RENEW_MS;
    return Math.max(0, this.#options.directory.leaseTtlMs - every - Math.min(UNCONFIRMED_MARGIN_MS, every));
  }

  async #loseIfUnconfirmed(matchId: string, room: MatchRoom): Promise<void> {
    if (this.#rooms.get(matchId) !== room) return;
    const since = this.#confirmed.get(matchId) ?? 0;
    if (this.#now() - since < this.#unconfirmedLimit()) return;
    await this.#lose(matchId, room);
  }

  async #lose(matchId: string, room: MatchRoom): Promise<void> {
    if (this.#rooms.get(matchId) !== room) return;
    this.#log('error', 'lease_lost', matchId);
    await this.#drop(matchId, room, CLOSE_RESTARTING, true);
  }
}

/** Resolves when the room has carried out what it was doing, or after `ms`, whichever comes first. */
function settledWithin(room: MatchRoom, ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    void room.settled().finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}
