import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createTicketStore, TICKET_TTL_MS, ticketKey, type TicketRedis } from '../../src/match/tickets.ts';

// T020: connect tickets against a Redis in memory. Identities and match ids are made up.

const T0 = 1_900_000_000_000;
const HOLDER = { userId: 'user-fixture-1', handle: 'fixture-one', matchId: 'match-fixture-1', sessionId: 'session-fixture-1', sessionEndsAt: T0 + 86_400_000 };

class FakeRedis implements TicketRedis {
  readonly values = new Map<string, { value: string; px: number }>();
  readonly calls: string[] = [];

  async set(key: string, value: string, mode: 'PX', ms: number): Promise<unknown> {
    this.calls.push(`set ${key} ${mode} ${ms}`);
    this.values.set(key, { value, px: ms });
    return 'OK';
  }

  async getdel(key: string): Promise<string | null> {
    this.calls.push(`getdel ${key}`);
    const held = this.values.get(key);
    this.values.delete(key);
    return held?.value ?? null;
  }
}

function store(start = T0) {
  const redis = new FakeRedis();
  let now = start;
  const tickets = createTicketStore({ redis, now: () => now });
  return {
    redis,
    tickets,
    advance(ms: number) {
      now += ms;
    },
  };
}

describe('connect tickets (T020)', () => {
  it('are 32 random bytes in base64url, stored under their SHA-256 for 30 s, with the holder and never the ticket', async () => {
    const { redis, tickets } = store();
    const issued = await tickets.issue(HOLDER);
    expect(issued.ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(issued.ticket, 'base64url')).toHaveLength(32);
    expect(issued.expiresAt).toBe(T0 + TICKET_TTL_MS);
    const key = `ticket:${createHash('sha256').update(issued.ticket).digest('hex')}`;
    expect(ticketKey(issued.ticket)).toBe(key);
    expect([...redis.values.keys()]).toEqual([key]);
    const held = redis.values.get(key)!;
    expect(held.px).toBe(30_000);
    expect(held.value).not.toContain(issued.ticket);
    expect(JSON.parse(held.value)).toEqual({ ...HOLDER, expiresAt: T0 + 30_000 });
    for (const call of redis.calls) expect(call).not.toContain(issued.ticket);
  });

  it('differ every time', async () => {
    const { tickets } = store();
    const seen = new Set<string>();
    for (let i = 0; i < 50; i += 1) seen.add((await tickets.issue(HOLDER)).ticket);
    expect(seen.size).toBe(50);
  });

  it('let in their holder once, for their match only', async () => {
    const { tickets } = store();
    const { ticket } = await tickets.issue(HOLDER);
    expect(await tickets.redeem(ticket, HOLDER.matchId)).toEqual(HOLDER);
    expect(await tickets.redeem(ticket, HOLDER.matchId)).toBeNull();

    // Offered for another match: refused, and spent all the same.
    const other = await tickets.issue(HOLDER);
    expect(await tickets.redeem(other.ticket, 'match-fixture-2')).toBeNull();
    expect(await tickets.redeem(other.ticket, HOLDER.matchId)).toBeNull();
  });

  it('run out after 30 s by the stored time even when the key is still there', async () => {
    const { tickets, advance } = store();
    const early = await tickets.issue(HOLDER);
    const late = await tickets.issue(HOLDER);
    advance(TICKET_TTL_MS - 1);
    expect(await tickets.redeem(early.ticket, HOLDER.matchId)).toEqual(HOLDER);
    advance(1);
    expect(await tickets.redeem(late.ticket, HOLDER.matchId)).toBeNull();
  });

  it('refuse what is not a ticket without asking Redis, and a stored value they cannot read', async () => {
    const { redis, tickets } = store();
    for (const bad of ['', 'short', 'x'.repeat(44), `${'a'.repeat(42)}=`, `${'a'.repeat(42)}+`, 7 as unknown as string]) {
      expect(await tickets.redeem(bad, HOLDER.matchId)).toBeNull();
    }
    expect(redis.calls).toEqual([]);
    const { ticket } = await tickets.issue(HOLDER);
    redis.values.set(ticketKey(ticket), { value: '{"userId":1}', px: 30_000 });
    expect(await tickets.redeem(ticket, HOLDER.matchId)).toBeNull();
    const second = await tickets.issue(HOLDER);
    redis.values.set(ticketKey(second.ticket), { value: 'not json', px: 30_000 });
    expect(await tickets.redeem(second.ticket, HOLDER.matchId)).toBeNull();
    // A ticket bound to no session lets nobody in (review of PR #48, finding 2).
    const third = await tickets.issue(HOLDER);
    const { sessionId: _sessionId, ...unbound } = { ...HOLDER, expiresAt: T0 + 30_000 };
    redis.values.set(ticketKey(third.ticket), { value: JSON.stringify(unbound), px: 30_000 });
    expect(await tickets.redeem(third.ticket, HOLDER.matchId)).toBeNull();
  });

  it('pass a Redis failure on to the caller', async () => {
    const tickets = createTicketStore({
      redis: {
        set: () => Promise.reject(new Error('down')),
        getdel: () => Promise.reject(new Error('down')),
      },
    });
    await expect(tickets.issue(HOLDER)).rejects.toThrow('down');
    await expect(tickets.redeem('a'.repeat(43), HOLDER.matchId)).rejects.toThrow('down');
  });
});
