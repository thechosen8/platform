import { handleKey, isHandleFormat } from './format.ts';

/** A released handle is not available to others for this long (spec FR-021). */
export const HANDLE_HOLD_DAYS = 90;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Why a handle was released (data-model.md `handle_holds.reason`). */
export type HandleHoldReason = 'changed' | 'deleted';

/** One row of `handle_holds`. */
export interface HandleHold {
  readonly handleLower: string;
  readonly heldUntil: Date;
  readonly reason: HandleHoldReason;
  /** The identity that gave the handle up by changing it; null when the account was deleted. */
  readonly releasedBy: string | null;
}

/** How a handle was released: by its owner changing it, or by the account's deletion. */
export type HandleRelease =
  | { readonly reason: 'changed'; readonly releasedBy: string }
  | { readonly reason: 'deleted' };

function time(date: Date, what: string): number {
  const value = date.getTime();
  if (Number.isNaN(value)) {
    throw new RangeError(`handle hold: ${what} is not a valid date`);
  }
  return value;
}

/** The hold to store when `handle` is released at `releasedAt`. */
export function createHandleHold(handle: string, release: HandleRelease, releasedAt: Date): HandleHold {
  if (!isHandleFormat(handle)) {
    throw new RangeError('createHandleHold: not a handle');
  }
  const heldUntil = new Date(time(releasedAt, 'the release time') + HANDLE_HOLD_DAYS * DAY_MS);
  if (release.reason === 'deleted') {
    return { handleLower: handleKey(handle), heldUntil, reason: 'deleted', releasedBy: null };
  }
  if (release.reason !== 'changed' || typeof release.releasedBy !== 'string' || release.releasedBy.length === 0) {
    throw new RangeError('createHandleHold: a changed handle needs the identity that released it');
  }
  return { handleLower: handleKey(handle), heldUntil, reason: 'changed', releasedBy: release.releasedBy };
}

/**
 * True while the handle is kept from the one asking (spec FR-021: "not available to others").
 *
 * Until `heldUntil` a hold keeps everyone out except the identity that released the handle by
 * changing it, who may take it back. A deleted account's handle is held for everyone. Someone
 * who is not named (`askingUserId` left out) is always one of the others. At `heldUntil` the
 * handle is free again. An invalid date throws: a hold never ends by accident.
 */
export function isHandleHeld(hold: HandleHold | undefined, now: Date, askingUserId?: string | undefined): boolean {
  const nowMs = time(now, 'the current time');
  if (hold === undefined) return false;
  if (nowMs >= time(hold.heldUntil, 'the end of the hold')) return false;
  const releasedByTheOneAsking =
    hold.reason === 'changed' && hold.releasedBy !== null && hold.releasedBy.length > 0 && hold.releasedBy === askingUserId;
  return !releasedByTheOneAsking;
}
