// What spectators of a match get, and when (specs/004-live-play/tasks.md T053; research R18;
// contracts/realtime-protocol.md, section 7). The match host addresses step messages to
// `'spectator'` and its `locked` and `seat` messages to `'all'`; the room hands every one of them
// that a spectator would get to this feed, with the number of steps resolved when it was sent.
//
// The rule, one for all three kinds of message: a message held at step `s` is released once `s +
// delay` steps have resolved. What is held at step 0 (the start and the first decision, before
// anything secret has been played) is released at once, and the end releases everything. With a
// delay of 0 everything passes at once. Messages are released in the order they were held, and the
// feed keeps the picture they make: a spectator who joins is answered from it, never from the live
// match, so a delayed spectator never learns from a lock or a seat change what the delayed rounds
// have not shown yet.
//
// Pure: no clock, no I/O. The room sends what `offer`, `advance` and `end` return.

import type { GameTypes, HostMessage, Seat, SeatInfo, SyncInfo } from '@chosen8/engine';

type Message = HostMessage<GameTypes>;

/** The match as spectators have been shown it: the host's `SyncInfo` for `'spectator'`, never ahead. */
export type SpectatorPicture = SyncInfo<GameTypes>;

interface Held {
  at: number;
  msg: Message;
}

export class SpectatorFeed {
  readonly delay: number;
  #resolved = 0;
  #held: Held[] = [];
  #picture: SpectatorPicture;

  /**
   * `initial` is the host's picture for `'spectator'` when the match starts (`hostSync`): what step
   * 0 shows, which is released at once anyway. `delay` is `matches.spectator_delay_steps`.
   */
  constructor(delay: number, initial: SpectatorPicture) {
    if (!Number.isInteger(delay) || delay < 0) throw new RangeError('The spectator delay is a whole number of steps, 0 or more.');
    this.delay = delay;
    this.#picture = copyPicture(initial);
  }

  /** Steps resolved so far, as the feed was last told. */
  get resolved(): number {
    return this.#resolved;
  }

  /** How many messages are held. */
  get heldCount(): number {
    return this.#held.length;
  }

  /**
   * A message for spectators, sent when `resolved` steps had resolved. Returns what is released
   * now, in order; with a delay of 0, or at step 0, that includes the message itself.
   */
  offer(msg: Message, resolved: number): Message[] {
    this.#moveTo(resolved);
    this.#held.push({ at: this.#resolved, msg });
    return this.#release();
  }

  /** `resolved` steps have resolved: returns what that releases, in order. */
  advance(resolved: number): Message[] {
    this.#moveTo(resolved);
    return this.#release();
  }

  /**
   * The match has ended and its end is stored: everything held is released, in order, and the
   * picture shows the end. The room sends what this returns, then `match.end`.
   */
  end(end: NonNullable<SpectatorPicture['end']>): Message[] {
    const released = this.#held.map((held) => held.msg);
    for (const held of this.#held) this.#show(held);
    this.#held = [];
    this.#picture = { ...this.#picture, phase: end.how === 'aborted' ? 'aborted' : 'finished', end: { ...end } };
    return released;
  }

  /** The picture made by what has been released: for a spectator's first picture and `sync`. */
  picture(): SpectatorPicture {
    return copyPicture(this.#picture);
  }

  /**
   * The room rebuilt its match from storage after a failed write (host contract, section 12, item
   * 3): what the decision after step `resolved` had shown (its locks and seat changes) was undone.
   * Held messages of that decision are dropped, except the step message that opened it and the seat
   * messages of leaves that are stored (`storedLeaves`): the rebuilt host has those leaves and sends
   * nothing about them again. Where the picture is not behind the live match (no delay, or nothing
   * resolved yet), it is replaced by the live one, `live`, which the rebuilt host gives.
   */
  rewind(resolved: number, live: SpectatorPicture, storedLeaves: ReadonlySet<Seat> = new Set()): void {
    this.#held = this.#held.filter(
      (held) => held.at < resolved || held.msg.t === 'step' || (held.msg.t === 'seat' && held.msg.seat.left !== null && storedLeaves.has(held.msg.seat.seat)),
    );
    if (this.delay === 0 || resolved === 0) this.#picture = copyPicture(live);
  }

  #moveTo(resolved: number): void {
    if (!Number.isInteger(resolved) || resolved < 0) throw new RangeError('Steps resolved is a whole number, 0 or more.');
    // Steps only go forward; an older number changes nothing.
    if (resolved > this.#resolved) this.#resolved = resolved;
  }

  #due(held: Held): boolean {
    return held.at === 0 || held.at + this.delay <= this.#resolved;
  }

  #release(): Message[] {
    const released: Message[] = [];
    // Held in order of `at`, which never goes down: the first one not due stops the release.
    while (this.#held.length > 0 && this.#due(this.#held[0]!)) {
      const held = this.#held.shift()!;
      this.#show(held);
      released.push(held.msg);
    }
    return released;
  }

  #show(held: Held): void {
    const msg = held.msg;
    const picture = this.#picture;
    if (msg.t === 'step') {
      this.#picture = {
        ...picture,
        phase: msg.startsAt !== undefined ? 'countdown' : 'running',
        step: msg.step,
        view: msg.view,
        decision: msg.decision,
        startsAt: msg.startsAt ?? null,
        // A step message opens a new decision (or ends the match): nobody has answered it yet.
        locked: [],
      };
    } else if (msg.t === 'locked') {
      if (msg.step === picture.step) this.#picture = { ...picture, locked: [...msg.seats] };
    } else {
      this.#picture = { ...picture, seats: picture.seats.map((seat) => (seat.seat === msg.seat.seat ? { ...msg.seat } : seat)) };
    }
  }
}

function copyPicture(picture: SpectatorPicture): SpectatorPicture {
  return {
    phase: picture.phase,
    step: picture.step,
    view: picture.view,
    decision: picture.decision,
    startsAt: picture.startsAt,
    seats: picture.seats.map((seat: SeatInfo) => ({ ...seat })),
    locked: picture.locked.map((seat: Seat) => seat),
    // A spectator has no submission of its own.
    mine: null,
    end: picture.end === null ? null : { ...picture.end },
  };
}
