// Setting up a table for the live tests: a room, its players seated, its bots placed, and the start.

import type { CreateRoomResponse, ServerMessage } from '@chosen8/protocol';
import { expect } from 'vitest';
import { ScriptedClient } from './client.ts';
import { SEALED, type LiveServer, type Player, type RoomRequest } from './server.ts';

export interface Table {
  readonly room: CreateRoomResponse;
  /** One client per human seat, in seat order; the host is seat 0. */
  readonly seats: ScriptedClient[];
  readonly host: ScriptedClient;
}

export interface TableOptions {
  /** Human seats, the host's included; they take seats 0, 1, 2 ... */
  readonly humans: number;
  /** Bot seats after them. */
  readonly bots?: number;
  readonly options?: unknown;
  readonly spectatorsAllowed?: boolean;
  readonly via?: 'cookie' | 'bearer';
  /** Players to seat, for a test that needs to know them; new guests otherwise. */
  readonly players?: Player[];
}

/** Makes a room and fills it; nobody has pressed start yet. */
export async function seatTable(server: LiveServer, options: TableOptions): Promise<Table> {
  const bots = options.bots ?? 0;
  const players = options.players ?? (await Promise.all(Array.from({ length: options.humans }, () => server.player())));
  const request: RoomRequest = {
    options: options.options ?? SEALED,
    seatCount: options.humans + bots,
    ...(options.spectatorsAllowed === undefined ? {} : { spectatorsAllowed: options.spectatorsAllowed }),
  };
  const room = await server.newRoom(players[0]!, request);
  const host = await ScriptedClient.open(server, players[0]!, room.matchId, { via: options.via ?? 'cookie' });
  await host.waitFor('lobby.state');
  const seats = [host];
  for (let seat = 1; seat < options.humans; seat += 1) {
    const client = await ScriptedClient.open(server, players[seat]!, room.matchId, { via: options.via ?? 'cookie' });
    await client.waitFor('lobby.state');
    const answer = await client.request('lobby.seat', { seat });
    expect(answer.t, JSON.stringify(answer)).toBe('ack');
    seats.push(client);
  }
  for (let seat = options.humans; seat < options.humans + bots; seat += 1) {
    const answer = await host.request('lobby.bot', { seat, botId: 'heuristic' });
    expect(answer.t, JSON.stringify(answer)).toBe('ack');
  }
  // Every seated client knows its seat before the start.
  for (const [seat, client] of seats.entries()) await client.waitUntil(() => client.seat() === seat, `seat ${seat}`);
  return { room, seats, host };
}

/** The host starts; resolves once every seated client has the first decision. */
export async function startTable(table: Table): Promise<void> {
  const answer = await table.host.request('start');
  expect(answer.t, JSON.stringify(answer)).toBe('ack');
  for (const client of table.seats) {
    await client.waitFor('match.step', (message) => message.d.decision !== null && message.d.startsAt === undefined);
  }
}

/** The open decision as the newest step message of this client shows it. */
export function openDecision(client: ScriptedClient): Extract<ServerMessage, { t: 'match.step' }>['d'] {
  const step = client.all('match.step').at(-1);
  if (step === undefined) throw new Error(`${client.name} has no step`);
  return step.d;
}

/** Waits until this client has the decision of step `n` open. */
export function decisionAt(client: ScriptedClient, n: number): Promise<Extract<ServerMessage, { t: 'match.step' }>> {
  return client.waitFor('match.step', (message) => message.d.decision !== null && message.d.decision.step === n && message.d.startsAt === undefined);
}

/** Closes every client of a table and waits for the closes. */
export async function closeAll(clients: readonly ScriptedClient[]): Promise<void> {
  for (const client of clients) if (client.closeCode === null) client.close();
  await Promise.all(clients.map((client) => client.closed));
}
