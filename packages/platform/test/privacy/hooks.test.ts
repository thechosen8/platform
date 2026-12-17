import { describe, expect, it } from 'vitest';
import { createDeletionHooks, DeletionHookError, type UserDeletion } from '../../src/privacy/hooks.ts';

// T066: the registry of what other features do before an identity is deleted. Every value is made up.

const deletion: UserDeletion = { userId: 'made-up-user-id', reason: 'requested' };

describe('deletion hooks (T066)', () => {
  it('runs every callback once, in the order registered, with the deletion', async () => {
    const hooks = createDeletionHooks();
    const seen: string[] = [];
    hooks.onUserDeleted('live-play', async (given) => {
      await Promise.resolve();
      seen.push(`live-play:${given.userId}:${given.reason}`);
    });
    hooks.onUserDeleted('ratings', (given) => {
      seen.push(`ratings:${given.userId}:${given.reason}`);
    });
    expect(hooks.names()).toEqual(['live-play', 'ratings']);
    await hooks.run(deletion);
    expect(seen).toEqual(['live-play:made-up-user-id:requested', 'ratings:made-up-user-id:requested']);
  });

  it('waits for a callback before the next one starts', async () => {
    const hooks = createDeletionHooks();
    const order: string[] = [];
    hooks.onUserDeleted('slow', async () => {
      order.push('slow:start');
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push('slow:end');
    });
    hooks.onUserDeleted('fast', () => {
      order.push('fast');
    });
    await hooks.run(deletion);
    expect(order).toEqual(['slow:start', 'slow:end', 'fast']);
  });

  it('stops at the first callback that fails, names it, and carries nothing of what it threw', async () => {
    const hooks = createDeletionHooks();
    const ran: string[] = [];
    hooks.onUserDeleted('first', () => {
      ran.push('first');
    });
    hooks.onUserDeleted('broken', () => {
      throw new Error('made-up secret detail made-up-user-id');
    });
    hooks.onUserDeleted('after', () => {
      ran.push('after');
    });
    const failure = await hooks.run(deletion).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DeletionHookError);
    expect((failure as DeletionHookError).hook).toBe('broken');
    expect((failure as DeletionHookError).message).not.toContain('secret');
    expect((failure as DeletionHookError).message).not.toContain('made-up-user-id');
    expect((failure as DeletionHookError).cause).toBeUndefined();
    expect(ran).toEqual(['first']);
  });

  it('counts a rejected promise as a failure', async () => {
    const hooks = createDeletionHooks();
    hooks.onUserDeleted('rejects', () => Promise.reject(new Error('no')));
    await expect(hooks.run(deletion)).rejects.toBeInstanceOf(DeletionHookError);
  });

  it('refuses a name twice, a malformed name and a callback that is not a function', () => {
    const hooks = createDeletionHooks();
    hooks.onUserDeleted('live-play', () => {});
    expect(() => hooks.onUserDeleted('live-play', () => {})).toThrow(RangeError);
    for (const name of ['', 'Live', '1abc', 'with space', 'a'.repeat(65)]) expect(() => hooks.onUserDeleted(name, () => {}), name).toThrow(RangeError);
    expect(() => hooks.onUserDeleted('not-a-function', 'nope' as unknown as () => void)).toThrow(TypeError);
    expect(hooks.names()).toEqual(['live-play']);
  });

  it('removes a callback with the function it gave back, and only that callback', async () => {
    const hooks = createDeletionHooks();
    const ran: string[] = [];
    const remove = hooks.onUserDeleted('gone', () => {
      ran.push('gone');
    });
    hooks.onUserDeleted('kept', () => {
      ran.push('kept');
    });
    remove();
    // A second call, after another callback took the name, removes nothing.
    hooks.onUserDeleted('gone', () => {
      ran.push('gone again');
    });
    remove();
    await hooks.run(deletion);
    expect(ran).toEqual(['kept', 'gone again']);
  });

  it('runs nothing and succeeds with no callback registered', async () => {
    await expect(createDeletionHooks().run(deletion)).resolves.toBeUndefined();
  });
});
