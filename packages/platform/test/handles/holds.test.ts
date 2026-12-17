import { describe, expect, it } from 'vitest';
import { createHandleHold, HANDLE_HOLD_DAYS, isHandleHeld } from '../../src/handles/holds.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const RELEASED = new Date('2027-01-15T12:00:00.000Z');

describe('held handles (spec FR-021, data-model.md handle_holds)', () => {
  it('holds a released handle for 90 days under its lower-case form', () => {
    expect(HANDLE_HOLD_DAYS).toBe(90);
    const hold = createHandleHold('Lumen_Fox', 'changed', RELEASED);
    expect(hold).toEqual({
      handleLower: 'lumen_fox',
      heldUntil: new Date('2027-04-15T12:00:00.000Z'),
      reason: 'changed',
    });
    expect(hold.heldUntil.getTime() - RELEASED.getTime()).toBe(90 * DAY_MS);
  });

  it('records why the handle was released', () => {
    expect(createHandleHold('gone_player', 'deleted', RELEASED).reason).toBe('deleted');
  });

  it('is held up to, and not at, the end of the hold', () => {
    const hold = createHandleHold('lumen_fox', 'changed', RELEASED);
    expect(isHandleHeld(hold, RELEASED)).toBe(true);
    expect(isHandleHeld(hold, new Date(RELEASED.getTime() + 89 * DAY_MS))).toBe(true);
    expect(isHandleHeld(hold, new Date(hold.heldUntil.getTime() - 1))).toBe(true);
    expect(isHandleHeld(hold, hold.heldUntil)).toBe(false);
    expect(isHandleHeld(hold, new Date(hold.heldUntil.getTime() + DAY_MS))).toBe(false);
  });

  it('treats no hold as not held', () => {
    expect(isHandleHeld(undefined, RELEASED)).toBe(false);
  });

  it('does not change the date it was given', () => {
    const releasedAt = new Date(RELEASED);
    createHandleHold('lumen_fox', 'changed', releasedAt);
    expect(releasedAt.getTime()).toBe(RELEASED.getTime());
  });

  it('refuses to make a hold for something that is not a handle', () => {
    expect(() => createHandleHold('no', 'changed', RELEASED)).toThrow();
    expect(() => createHandleHold('\u0430dmin', 'changed', RELEASED)).toThrow();
  });
});
