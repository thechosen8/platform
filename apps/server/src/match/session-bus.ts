// Ended sessions told to every node (specs/004-live-play/tasks.md T048; ruling on PR #48): a match
// socket lives no longer than the session its ticket was issued to, and the socket may be held by
// another node than the one whose route ended the session (a sign-out, a revocation, a password
// change or reset, a guest's upgrade, a deletion).
//
// The node whose route ended sessions closes its own sockets at once (`OpenSockets.sessionsEnded`)
// and publishes the account's public id on one Redis channel; every other node, subscribed to it,
// does the same for the sockets it holds. A message says nothing but the account and the node that
// sent it, and a node ignores its own. When Redis cannot carry the message, each socket still checks
// its session again at its first command after the session's end as it stood at `connect`.

/** The Redis channel of ended sessions. */
export const SESSIONS_ENDED_CHANNEL = 'c8:sessions-ended';

/** What publishing needs; an `ioredis` client has it. */
export interface BusPublisher {
  publish(channel: string, message: string): Promise<unknown>;
}

/** What listening needs: an `ioredis` client in subscriber mode, of its own. */
export interface BusSubscriber {
  subscribe(channel: string): Promise<unknown>;
  on(event: 'message', listener: (channel: string, message: string) => void): unknown;
  disconnect(): void;
}

export interface SessionBusOptions {
  readonly nodeId: string;
  readonly publisher: BusPublisher;
  readonly subscriber: BusSubscriber;
  /** Closes this node's sockets of the account's sessions that have ended. */
  readonly ended: (userId: string) => void;
  readonly log: (line: string) => void;
}

export interface SessionBus {
  /** Subscribes to the channel; resolves once Redis has confirmed it. */
  start(): Promise<void>;
  /** Sessions of the account ended on this node: told to the others. */
  announce(userId: string): void;
  stop(): void;
}

/** A message of the channel, or null when it is not one. */
export function readBusMessage(text: string): { node: string; userId: string } | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null) return null;
  const { node, userId } = value as { node?: unknown; userId?: unknown };
  if (typeof node !== 'string' || typeof userId !== 'string' || userId.length < 1 || userId.length > 64) return null;
  return { node, userId };
}

export function createSessionBus(options: SessionBusOptions): SessionBus {
  const { nodeId, publisher, subscriber } = options;
  const warn = (msg: string, error: unknown): void => {
    try {
      options.log(JSON.stringify({ level: 'warn', msg, error: error instanceof Error ? error.name : 'unknown' }));
    } catch {
      // Nothing more to do.
    }
  };
  let listening = false;
  return {
    async start() {
      if (!listening) {
        listening = true;
        subscriber.on('message', (channel, text) => {
          if (channel !== SESSIONS_ENDED_CHANNEL) return;
          const message = readBusMessage(text);
          if (message === null || message.node === nodeId) return;
          try {
            options.ended(message.userId);
          } catch (error) {
            warn('sessions_ended_failed', error);
          }
        });
      }
      await subscriber.subscribe(SESSIONS_ENDED_CHANNEL);
    },
    announce(userId) {
      publisher.publish(SESSIONS_ENDED_CHANNEL, JSON.stringify({ node: nodeId, userId })).catch((error: unknown) => warn('sessions_ended_unannounced', error));
    },
    stop() {
      subscriber.disconnect();
    },
  };
}
