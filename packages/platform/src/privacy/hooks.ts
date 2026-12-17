// What other features do when an identity is deleted (tasks T066; spec edge case "Deletion
// requested while the player is in a running match").
//
// A feature registers an `onUserDeleted` callback. The callbacks run before the deletion's
// transaction (./delete.ts), one after the other in the order they were registered, while the
// identity still exists: live play (004) hands a running seat to a bot as a forfeit there and
// closes the player's connections, and the deletion then goes on.
//
// A callback that fails stops the deletion, and nothing of the identity is removed: an account
// asked to be deleted gets an error and can ask again, and an expired guest is tried again on the
// job's next run. The error names the callback and carries nothing of what it threw, whose message
// could hold anything.

/** Why an identity is deleted: its owner asked (spec FR-027), or a guest went unused for 90 days (FR-005). */
export type DeletionReason = 'requested' | 'guestExpired';

export interface UserDeletion {
  readonly userId: string;
  readonly reason: DeletionReason;
}

export type OnUserDeleted = (deletion: UserDeletion) => Promise<void> | void;

/** A callback failed, so the deletion did not happen. */
export class DeletionHookError extends Error {
  /** The name the callback was registered under. */
  readonly hook: string;
  constructor(hook: string) {
    super(`deletion hook failed: ${hook}`);
    this.name = 'DeletionHookError';
    this.hook = hook;
  }
}

export interface DeletionHooks {
  /**
   * Registers `callback` under `name`, which must be unique (a feature's name, for the log).
   * Returns a function that removes it again.
   */
  onUserDeleted(name: string, callback: OnUserDeleted): () => void;
  /** The registered names, in the order the callbacks run. */
  names(): readonly string[];
  /** Runs every callback, in order; the first that fails stops the rest with a `DeletionHookError`. */
  run(deletion: UserDeletion): Promise<void>;
}

const NAME = /^[a-z][a-z0-9-]{0,63}$/;

export function createDeletionHooks(): DeletionHooks {
  const callbacks = new Map<string, OnUserDeleted>();
  return {
    onUserDeleted(name, callback) {
      if (!NAME.test(name)) throw new RangeError('deletion hook: the name must be 1 to 64 lower-case letters, digits or hyphens, starting with a letter');
      if (callbacks.has(name)) throw new RangeError(`deletion hook: "${name}" is registered already`);
      if (typeof callback !== 'function') throw new TypeError('deletion hook: the callback must be a function');
      callbacks.set(name, callback);
      return () => {
        if (callbacks.get(name) === callback) callbacks.delete(name);
      };
    },
    names: () => [...callbacks.keys()],
    async run(deletion) {
      // A copy, so a callback that registers or removes another does not change this run.
      for (const [name, callback] of [...callbacks]) {
        try {
          await callback(deletion);
        } catch {
          throw new DeletionHookError(name);
        }
      }
    },
  };
}
