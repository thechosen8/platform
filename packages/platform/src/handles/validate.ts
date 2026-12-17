import { handleKey, isHandleFormat } from './format.ts';
import { isHandleHeld, type HandleHold } from './holds.ts';
import { isReservedHandle } from './reserved.ts';

export { HANDLE_MAX_LENGTH, HANDLE_MIN_LENGTH, HANDLE_PATTERN, handleKey, isHandleFormat } from './format.ts';

/** Why a handle is refused; the `reason` of `GET /api/handles/:handle/available` (contracts/http-api.md). */
export type HandleRefusal = 'invalid' | 'reserved' | 'taken' | 'held';

export type HandleCheck<Reason extends HandleRefusal = HandleRefusal> =
  | {
      readonly ok: true;
      /** As typed; this is what is stored and shown. */
      readonly handle: string;
      /** The form under which it is unique. */
      readonly handleLower: string;
    }
  | { readonly ok: false; readonly reason: Reason };

/**
 * Checks what can be known without the database: the format and the reserved list.
 *
 * The value is checked as given. It is never trimmed or normalised, so a handle that is accepted
 * is exactly the handle that was typed.
 */
export function checkHandle(value: string): HandleCheck<'invalid' | 'reserved'> {
  if (!isHandleFormat(value)) {
    return { ok: false, reason: 'invalid' };
  }
  if (isReservedHandle(value)) {
    return { ok: false, reason: 'reserved' };
  }
  return { ok: true, handle: value, handleLower: handleKey(value) };
}

/** What the caller looked up for the handle's lower-case form before asking. */
export interface HandleClaimFacts {
  readonly now: Date;
  /** Another identity's profile has this handle, in any letter case. */
  readonly takenByAnother: boolean;
  /** The `handle_holds` row for this handle, if there is one. */
  readonly hold?: HandleHold | undefined;
  /** The identity asking, when it has one. The identity that released a handle by a change may take it back. */
  readonly askingUserId?: string | undefined;
}

/**
 * Decides whether an account may take `value` as its handle, and gives the first reason that
 * applies when it may not: invalid, reserved, taken, held.
 *
 * This is the answer for the request; two requests at the same moment are settled by the unique
 * index in the database, not here.
 */
export function decideHandleClaim(value: string, facts: HandleClaimFacts): HandleCheck {
  if (Number.isNaN(facts.now.getTime())) {
    throw new RangeError('decideHandleClaim: the current time is not a valid date');
  }
  const checked = checkHandle(value);
  if (!checked.ok) {
    return checked;
  }
  if (facts.hold !== undefined && facts.hold.handleLower !== checked.handleLower) {
    throw new RangeError('decideHandleClaim: the hold given belongs to a different handle');
  }
  if (facts.takenByAnother) {
    return { ok: false, reason: 'taken' };
  }
  if (isHandleHeld(facts.hold, facts.now, facts.askingUserId)) {
    return { ok: false, reason: 'held' };
  }
  return checked;
}
