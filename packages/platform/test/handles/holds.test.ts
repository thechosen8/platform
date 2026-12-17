import { describe, expect, it } from 'vitest';
import { createHandleHold, HANDLE_HOLD_DAYS, isHandleHeld } from '../../src/handles/holds.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const RELEASED = new Date('2027-01-15T12:00:00.000Z');
const OWNER = 'user_fixture_owner';
const OTHER = 'user_fixture_other';
const changedBy = (releasedBy: string) => ({ reason: 'changed', releasedBy }) as const;
const DELETED = { reason: 'deleted' } as const;

describe('held handles (spec FR-021, data-model.md handle_holds)', () => {
  it('holds a handle released by a change for 90 days, under its lower-case form, with who released it', () => {
    expect(HANDLE_HOLD_DAYS).toBe(90);
    const hold = createHandleHold('Lumen_Fox', changedBy(OWNER), RELEASED);
    expect(hold).toEqual({
      handleLower: 'lumen_fox',
      heldUntil: new Date('2027-04-15T12:00:00.000Z'),
      reason: 'changed',
      releasedBy: OWNER,
    });
    expect(hold.heldUntil.getTime() - RELEASED.getTime()).toBe(90 * DAY_MS);
  });

  it('holds a handle released by a deletion with nobody as its releaser', () => {
    expect(createHandleHold('gone_player', DELETED, RELEASED)).toEqual({
      handleLower: 'gone_player',
      heldUntil: new Date('2027-04-15T12:00:00.000Z'),
      reason: 'deleted',
      releasedBy: null,
    });
  });

  it('is held for another identity up to, and not at, the end of the hold', () => {
    const hold = createHandleHold('lumen_fox', changedBy(OWNER), RELEASED);
    expect(isHandleHeld(hold, RELEASED, OTHER)).toBe(true);
    expect(isHandleHeld(hold, new Date(RELEASED.getTime() + 89 * DAY_MS), OTHER)).toBe(true);
    expect(isHandleHeld(hold, new Date(hold.heldUntil.getTime() - 1), OTHER)).toBe(true);
    expect(isHandleHeld(hold, hold.heldUntil, OTHER)).toBe(false);
    expect(isHandleHeld(hold, new Date(hold.heldUntil.getTime() + DAY_MS), OTHER)).toBe(false);
  });

  it('is held for someone who is not named: a visitor asking whether the handle is free', () => {
    const hold = createHandleHold('lumen_fox', changedBy(OWNER), RELEASED);
    expect(isHandleHeld(hold, RELEASED)).toBe(true);
    expect(isHandleHeld(hold, RELEASED, undefined)).toBe(true);
    expect(isHandleHeld(hold, RELEASED, '')).toBe(true);
  });

  it('is not held for the identity that released it by a change (FR-021: "to others")', () => {
    const hold = createHandleHold('lumen_fox', changedBy(OWNER), RELEASED);
    expect(isHandleHeld(hold, RELEASED, OWNER)).toBe(false);
    expect(isHandleHeld(hold, new Date(hold.heldUntil.getTime() - 1), OWNER)).toBe(false);
  });

  it('holds a deleted account\'s handle for everyone: nobody passes', () => {
    const hold = createHandleHold('gone_player', DELETED, RELEASED);
    for (const asking of [OWNER, OTHER, '', 'null', undefined]) {
      expect(isHandleHeld(hold, RELEASED, asking), String(asking)).toBe(true);
    }
    // A stored row that names a releaser beside the reason "deleted" still lets nobody through.
    expect(isHandleHeld({ ...hold, releasedBy: OWNER }, RELEASED, OWNER)).toBe(true);
  });

  it('treats no hold as not held', () => {
    expect(isHandleHeld(undefined, RELEASED, OTHER)).toBe(false);
  });

  it('does not change the date it was given', () => {
    const releasedAt = new Date(RELEASED);
    createHandleHold('lumen_fox', changedBy(OWNER), releasedAt);
    expect(releasedAt.getTime()).toBe(RELEASED.getTime());
  });

  it('refuses to make a hold for something that is not a handle', () => {
    expect(() => createHandleHold('no', changedBy(OWNER), RELEASED)).toThrow();
    expect(() => createHandleHold(String.fromCharCode(0x430) + 'dmin', changedBy(OWNER), RELEASED)).toThrow();
  });

  it('refuses a change without a releaser', () => {
    expect(() => createHandleHold('lumen_fox', changedBy(''), RELEASED)).toThrow();
    expect(() => createHandleHold('lumen_fox', { reason: 'changed' } as never, RELEASED)).toThrow();
  });

  it('throws on an invalid date instead of failing open', () => {
    const invalid = new Date(Number.NaN);
    const hold = createHandleHold('lumen_fox', changedBy(OWNER), RELEASED);
    expect(() => createHandleHold('lumen_fox', changedBy(OWNER), invalid)).toThrow();
    expect(() => isHandleHeld(hold, invalid, OTHER)).toThrow();
    expect(() => isHandleHeld({ ...hold, heldUntil: invalid }, RELEASED, OTHER)).toThrow();
    expect(() => isHandleHeld(undefined, invalid, OTHER)).toThrow();
  });
});
