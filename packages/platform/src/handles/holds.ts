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
}

/** The hold to store when `handle` is released at `releasedAt` by a change or an account deletion. */
export function createHandleHold(handle: string, reason: HandleHoldReason, releasedAt: Date): HandleHold {
  if (!isHandleFormat(handle)) {
    throw new RangeError('createHandleHold: not a handle');
  }
  return {
    handleLower: handleKey(handle),
    heldUntil: new Date(releasedAt.getTime() + HANDLE_HOLD_DAYS * DAY_MS),
    reason,
  };
}

/** True while the hold lasts; at `heldUntil` the handle is free again. */
export function isHandleHeld(hold: HandleHold | undefined, now: Date): boolean {
  return hold !== undefined && now.getTime() < hold.heldUntil.getTime();
}
