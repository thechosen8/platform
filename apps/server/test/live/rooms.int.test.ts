import type { CreateRoomResponse, RoomLookupResponse } from '@chosen8/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshAddress } from '../helpers/accounts-server.ts';
import { ScriptedClient } from './client.ts';
import { FAST, OTHER_CLIENT_ORIGIN, SEALED, selectedRuntimes, skipLiveTests, startLiveServer, type LiveServer, type Player } from './server.ts';
import { closeAll, seatTable, startTable } from './tables.ts';

// T011: making a room and looking a code up (contracts/realtime-protocol.md section 1; FR-001 to
// FR-003, FR-007, FR-025).

const CODE = /^[2-9A-HJKMNP-Z]{6}$/;

async function errorOf(response: Response): Promise<{ status: number; code: string; detail?: unknown }> {
  const body = (await response.json()) as { code: string; detail?: unknown };
  return { status: response.status, code: body.code, ...(body.detail === undefined ? {} : { detail: body.detail }) };
}

describe.skipIf(skipLiveTests).each(selectedRuntimes())('rooms on %s (T011)', (runtime) => {
  let server: LiveServer;

  beforeAll(async () => {
    server = await startLiveServer(runtime);
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  }, 30_000);

  it('a guest makes a room: seat 0 as host, unrated, no spectator delay, a link with its code', async () => {
    const guest = await server.player();
    const response = await server.createRoom(guest, { spectatorsAllowed: false });
    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const room = (await response.json()) as CreateRoomResponse;
    expect(room.code).toMatch(CODE);
    expect(room.url).toBe(`${server.webOrigin}/r/${room.code}`);

    const [row] = await server.accounts.sql<
      { status: string; rated: boolean; spectator_delay_steps: number; room_code: string; host_user_id: string; spectators_allowed: boolean; game_id: string; seed: string | null }[]
    >`select status, rated, spectator_delay_steps, room_code, host_user_id, spectators_allowed, game_id, seed from matches where id = ${room.matchId}`;
    expect(row).toEqual({
      status: 'waiting',
      rated: false,
      spectator_delay_steps: 0,
      room_code: room.code,
      host_user_id: guest.userId,
      spectators_allowed: false,
      game_id: 'refbid',
      seed: null,
    });
    const seats = await server.accounts.sql<{ seat: number; user_id: string | null; bot_id: string | null }[]>`
      select seat, user_id, bot_id from match_seats where match_id = ${room.matchId} order by seat`;
    expect(seats).toEqual([
      { seat: 0, user_id: guest.userId, bot_id: null },
      { seat: 1, user_id: null, bot_id: null },
      { seat: 2, user_id: null, bot_id: null },
      { seat: 3, user_id: null, bot_id: null },
    ]);

    // The host's first picture says so.
    const host = await ScriptedClient.open(server, guest, room.matchId);
    const state = await host.waitFor('lobby.state');
    expect(state.d).toMatchObject({ code: room.code, gameId: 'refbid', seatCount: 4, clockPreset: FAST, spectatorsAllowed: false });
    expect(state.d.you).toMatchObject({ userId: guest.userId, handle: guest.handle, role: 'player', seat: 0, host: true });
    await closeAll([host]);
  });

  it('an account makes a room, by cookie or by bearer token from another allowed origin', async () => {
    const address = freshAddress();
    const account = await server.accounts.newAccount(address);
    const player: Player = { userId: account.userId, handle: account.handle, cookie: account.cookie, bearer: account.bearer, address };
    const byCookie = await server.newRoom(player);
    const byToken = await server.createRoom({ ...player, cookie: '' }, {}, { origin: OTHER_CLIENT_ORIGIN, authorization: `Bearer ${account.bearer}` });
    expect(byToken.status).toBe(201);
    const second = (await byToken.json()) as CreateRoomResponse;
    expect(second.code).not.toBe(byCookie.code);
    const hosts = await server.accounts.sql<{ host_user_id: string }[]>`select host_user_id from matches where id in (${byCookie.matchId}, ${second.matchId})`;
    expect(hosts.map((row) => row.host_user_id)).toEqual([account.userId, account.userId]);
  });

  it('refuses a caller without a session (401) and a foreign origin (403)', async () => {
    const guest = await server.player();
    const anonymous = await fetch(`${server.url}/api/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.webOrigin, 'x-forwarded-for': guest.address },
      body: JSON.stringify({ gameId: 'refbid', options: SEALED, seatCount: 4, clockPreset: FAST }),
    });
    expect(anonymous.status).toBe(401);
    const code = (await server.newRoom(guest)).code;
    expect((await fetch(`${server.url}/api/rooms/${code}`, { headers: { 'x-forwarded-for': guest.address } })).status).toBe(401);
    expect((await server.createRoom(guest, {}, { origin: 'https://elsewhere.example' })).status).toBe(403);
    expect((await server.createRoom(guest, {}, { origin: 'null' })).status).toBe(403);
  });

  it('names the failing field of a request the game cannot take (422), and counts none of them', async () => {
    const guest = await server.player();
    const refusals: Array<[Record<string, unknown>, string]> = [
      [{ gameId: 'no-such-game' }, 'gameId'],
      [{ gameId: undefined }, 'gameId'],
      [{ options: { variant: 'open', teams: false } }, 'options'],
      [{ options: 'sealed' }, 'options'],
      [{ seatCount: 1 }, 'seatCount'],
      [{ seatCount: 9 }, 'seatCount'],
      [{ seatCount: 2.5 }, 'seatCount'],
      [{ clockPreset: 'no-such-pace' }, 'clockPreset'],
      [{ clockPreset: '' }, 'clockPreset'],
    ];
    for (const [request, field] of refusals) {
      const response = await server.createRoom(guest, request);
      expect(await errorOf(response), JSON.stringify(request)).toEqual({ status: 422, code: 'ROOM_INVALID', detail: { field } });
    }
    // Not a field of the list, or not JSON at all: 400.
    expect((await server.createRoom(guest, { spectatorsAllowed: 'yes' as unknown as boolean })).status).toBe(400);
    const broken = await fetch(`${server.url}/api/rooms`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.webOrigin, cookie: guest.cookie, 'x-forwarded-for': guest.address },
      body: '{"gameId":',
    });
    expect(broken.status).toBe(400);

    // None of those counted: ten rooms an hour are still there, and the eleventh is refused.
    for (let room = 0; room < 10; room += 1) await server.newRoom(guest);
    const eleventh = await server.createRoom(guest);
    expect(eleventh.status).toBe(429);
    expect(Number(eleventh.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await errorOf(eleventh)).code).toBe('RATE_LIMITED');
    // Another identity is not touched by it.
    expect((await server.createRoom(await server.player())).status).toBe(201);
  }, 60_000);

  it('looks up a waiting and a running room, whatever the case of the code', async () => {
    const guest = await server.player();
    const room = await server.newRoom(guest, { spectatorsAllowed: false });
    const found = await server.lookup(await server.player(), room.code.toLowerCase());
    expect(found.status).toBe(200);
    expect(found.headers.get('cache-control')).toBe('no-store');
    expect((await found.json()) as RoomLookupResponse).toEqual({ matchId: room.matchId, gameId: 'refbid', status: 'waiting', seatsFree: 3, spectatorsAllowed: false });

    const table = await seatTable(server, { humans: 2, bots: 1 });
    await startTable(table);
    const running = await server.lookup(await server.player(), table.room.code);
    expect(running.status).toBe(200);
    const body = (await running.json()) as RoomLookupResponse;
    expect(body).toMatchObject({ matchId: table.room.matchId, gameId: 'refbid', seatsFree: 0, spectatorsAllowed: true });
    expect(['countdown', 'running']).toContain(body.status);
    await closeAll(table.seats);
  });

  it('answers a closed, an unknown and a malformed code with the same 404', async () => {
    const guest = await server.player();
    const room = await server.newRoom(guest);
    const host = await ScriptedClient.open(server, guest, room.matchId);
    await host.waitFor('lobby.state');
    // The last player leaves: the room closes.
    expect((await host.request('lobby.leave')).t).toBe('ack');
    expect((await host.closed).code).toBe(1000);

    const asker = await server.player();
    const bodies: string[] = [];
    for (const code of [room.code, 'ZZZZZZ', '2222', 'not a code!', 'AAAAAAA']) {
      const response = await server.lookup(asker, code);
      expect(response.status, code).toBe(404);
      bodies.push(await response.text());
    }
    expect(new Set(bodies).size).toBe(1);
    expect(JSON.parse(bodies[0]!)).toMatchObject({ code: 'ROOM_NOT_FOUND' });
  });

  it('refuses the 11th lookup within a minute per identity and per client address with 429 and Retry-After', async () => {
    const room = await server.newRoom(await server.player());
    // One identity from eleven addresses.
    const one = await server.player();
    for (let lookup = 0; lookup < 10; lookup += 1) {
      const code = lookup % 2 === 0 ? room.code : 'ZZZZZZ';
      expect((await server.lookup(one, code, { 'x-forwarded-for': freshAddress() })).status).not.toBe(429);
    }
    const byIdentity = await server.lookup(one, room.code, { 'x-forwarded-for': freshAddress() });
    expect(byIdentity.status).toBe(429);
    expect(Number(byIdentity.headers.get('retry-after'))).toBeGreaterThan(0);

    // Eleven identities from one address.
    const address = freshAddress();
    for (let lookup = 0; lookup < 10; lookup += 1) {
      expect((await server.lookup(await server.player(), 'bad code', { 'x-forwarded-for': address })).status).toBe(404);
    }
    const byAddress = await server.lookup(await server.player(), room.code, { 'x-forwarded-for': address });
    expect(byAddress.status).toBe(429);
    expect(Number(byAddress.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await errorOf(byAddress)).code).toBe('RATE_LIMITED');
  }, 60_000);
});

describe.skipIf(skipLiveTests).each(selectedRuntimes())('rooms without the tool games on %s (T011)', (runtime) => {
  let server: LiveServer;

  beforeAll(async () => {
    server = await startLiveServer(runtime, { env: { ROOM_TOOL_GAMES: '' } });
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  }, 30_000);

  it('refuses a game that is registered for tools only', async () => {
    const guest = await server.player();
    for (const gameId of ['refbid', 'conquest']) {
      expect(await errorOf(await server.createRoom(guest, { gameId }))).toEqual({ status: 422, code: 'ROOM_INVALID', detail: { field: 'gameId' } });
    }
  });
});
