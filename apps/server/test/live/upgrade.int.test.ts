import { randomBytes } from 'node:crypto';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { MAX_FRAME_BYTES, SUBPROTOCOL, TICKET_SUBPROTOCOL_PREFIX, type ConnectResponse } from '@chosen8/protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ticketKey } from '../../src/match/tickets.ts';
import { ScriptedClient } from './client.ts';
import { freshAddress, freshEmail, freshHandle, PASSWORD, SESSION_COOKIE, TERMS } from '../helpers/accounts-server.ts';
import { OTHER_CLIENT_ORIGIN, selectedRuntimes, skipLiveTests, startLiveServer, type LiveServer, type Player } from './server.ts';

// T012: the socket's upgrade and its frame rules (contracts/realtime-protocol.md section 2;
// FR-014, FR-014a). Refusals are read from a plain HTTP upgrade request, so the test sees the
// status and the headers the server answers with.

interface Upgrade {
  status: number;
  headers: IncomingHttpHeaders;
}

/** A WebSocket upgrade request by hand; resolves with the status (101 when accepted) and the answer's headers. */
function rawUpgrade(url: string, headers: Record<string, string>): Promise<Upgrade> {
  const target = new URL(url.replace(/^ws/, 'http'));
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: target.hostname,
      port: target.port,
      path: target.pathname,
      headers: {
        connection: 'Upgrade',
        upgrade: 'websocket',
        'sec-websocket-version': '13',
        'sec-websocket-key': randomBytes(16).toString('base64'),
        ...headers,
      },
    });
    req.on('upgrade', (response, socket) => {
      socket.destroy();
      resolve({ status: response.statusCode ?? 0, headers: response.headers });
    });
    req.on('response', (response) => {
      response.resume();
      resolve({ status: response.statusCode ?? 0, headers: response.headers });
    });
    req.on('error', reject);
    req.end();
  });
}

const protocols = (ticket: string): string => `${SUBPROTOCOL}, ${TICKET_SUBPROTOCOL_PREFIX}${ticket}`;

describe.skipIf(skipLiveTests).each(selectedRuntimes())('the match socket on %s (T012)', (runtime) => {
  let server: LiveServer;
  let host: Player;
  let matchId: string;
  let otherMatchId: string;
  /** Every ticket handed out here, to look for in the server's output. */
  const issued: string[] = [];

  async function ticketFor(player: Player, match = matchId, via: 'cookie' | 'bearer' = 'cookie'): Promise<ConnectResponse> {
    const response = await server.connect(player, match, via);
    expect(response.status, await response.clone().text()).toBe(200);
    const answer = (await response.json()) as ConnectResponse;
    issued.push(answer.ticket);
    expect(answer.url).not.toContain(answer.ticket);
    expect(answer.url).toBe(`${server.url.replace(/^http/, 'ws')}/ws/m/a/${match}`);
    return answer;
  }

  /** An account signed in with its password, as a player with its handle. */
  async function accountPlayer(): Promise<Player & { email: string }> {
    const address = freshAddress();
    const account = await server.accounts.newAccount(address);
    return { userId: account.userId, handle: account.handle, cookie: account.cookie, bearer: account.bearer, address, email: account.email };
  }

  beforeAll(async () => {
    server = await startLiveServer(runtime);
    host = await server.player();
    matchId = (await server.newRoom(host)).matchId;
    otherMatchId = (await server.newRoom(await server.player())).matchId;
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  }, 30_000);

  it('a valid ticket connects, and the server selects the protocol and never the ticket', async () => {
    const { url, ticket } = await ticketFor(host);
    // The ticket offered first: the answer still names the protocol, not the ticket.
    const answer = await rawUpgrade(url, { origin: server.webOrigin, 'sec-websocket-protocol': `${TICKET_SUBPROTOCOL_PREFIX}${ticket}, ${SUBPROTOCOL}` });
    expect(answer.status).toBe(101);
    expect(answer.headers['sec-websocket-protocol']).toBe(SUBPROTOCOL);

    const client = await ScriptedClient.open(server, host, matchId);
    issued.push(client.ticket);
    const first = await client.waitFor('lobby.state');
    expect(first.d.you).toMatchObject({ userId: host.userId, role: 'player', seat: 0, host: true });
    client.close();
    await client.closed;
  });

  it('refuses no ticket, an unknown one, a used one, an expired one and one for another match with 401', async () => {
    const { url } = await ticketFor(host);
    expect((await rawUpgrade(url, { origin: server.webOrigin, 'sec-websocket-protocol': SUBPROTOCOL })).status).toBe(401);
    const unknown = randomBytes(32).toString('base64url');
    expect((await rawUpgrade(url, { origin: server.webOrigin, 'sec-websocket-protocol': protocols(unknown) })).status).toBe(401);
    expect((await rawUpgrade(url, { origin: server.webOrigin, 'sec-websocket-protocol': `${SUBPROTOCOL}, ${TICKET_SUBPROTOCOL_PREFIX}not-a-ticket` })).status).toBe(401);
    // Two tickets at once are no ticket.
    const two = [await ticketFor(host), await ticketFor(host)];
    expect(
      (await rawUpgrade(url, { origin: server.webOrigin, 'sec-websocket-protocol': `${SUBPROTOCOL}, ${TICKET_SUBPROTOCOL_PREFIX}${two[0]!.ticket}, ${TICKET_SUBPROTOCOL_PREFIX}${two[1]!.ticket}` })).status,
    ).toBe(401);

    const used = await ticketFor(host);
    expect((await rawUpgrade(used.url, { origin: server.webOrigin, 'sec-websocket-protocol': protocols(used.ticket) })).status).toBe(101);
    expect((await rawUpgrade(used.url, { origin: server.webOrigin, 'sec-websocket-protocol': protocols(used.ticket) })).status).toBe(401);

    // Older than 30 s, two ways: the key ran out in Redis; or the key is there and its time is past.
    const ranOut = await ticketFor(host);
    await server.redis.pexpire(ticketKey(ranOut.ticket), 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await rawUpgrade(ranOut.url, { origin: server.webOrigin, 'sec-websocket-protocol': protocols(ranOut.ticket) })).status).toBe(401);
    const past = await ticketFor(host);
    const stored = JSON.parse((await server.redis.get(ticketKey(past.ticket)))!) as { expiresAt: number };
    expect(stored).not.toHaveProperty('ticket');
    await server.redis.set(ticketKey(past.ticket), JSON.stringify({ ...stored, expiresAt: Date.now() - 1 }), 'PX', 30_000);
    expect((await rawUpgrade(past.url, { origin: server.webOrigin, 'sec-websocket-protocol': protocols(past.ticket) })).status).toBe(401);

    // A ticket for this match, offered at another match's address, is refused and spent.
    const elsewhere = await ticketFor(host);
    const otherUrl = elsewhere.url.replace(matchId, otherMatchId);
    expect((await rawUpgrade(otherUrl, { origin: server.webOrigin, 'sec-websocket-protocol': protocols(elsewhere.ticket) })).status).toBe(401);
    expect((await rawUpgrade(elsewhere.url, { origin: server.webOrigin, 'sec-websocket-protocol': protocols(elsewhere.ticket) })).status).toBe(401);
  });

  it('refuses an origin outside the list with 403 without spending the ticket; no origin at all is let in on the ticket', async () => {
    const { url, ticket } = await ticketFor(host);
    expect((await rawUpgrade(url, { origin: 'https://elsewhere.example', 'sec-websocket-protocol': protocols(ticket) })).status).toBe(403);
    expect((await rawUpgrade(url, { origin: 'null', 'sec-websocket-protocol': protocols(ticket) })).status).toBe(403);
    // A native client sends no Origin: its ticket alone lets it in, and that ticket was not spent above.
    expect((await rawUpgrade(url, { 'sec-websocket-protocol': protocols(ticket) })).status).toBe(101);
    // Another allowed origin is let in too.
    const other = await ticketFor(host);
    expect((await rawUpgrade(other.url, { origin: OTHER_CLIENT_ORIGIN, 'sec-websocket-protocol': protocols(other.ticket) })).status).toBe(101);
  });

  it('refuses a request without the protocol (400), another node (404) and a plain GET', async () => {
    const { url, ticket } = await ticketFor(host);
    expect((await rawUpgrade(url, { origin: server.webOrigin, 'sec-websocket-protocol': `${TICKET_SUBPROTOCOL_PREFIX}${ticket}` })).status).toBe(400);
    expect((await rawUpgrade(url.replace('/ws/m/a/', '/ws/m/b/'), { origin: server.webOrigin, 'sec-websocket-protocol': protocols(ticket) })).status).toBe(404);
    // The ticket survived both refusals.
    expect((await rawUpgrade(url, { origin: server.webOrigin, 'sec-websocket-protocol': protocols(ticket) })).status).toBe(101);
    expect((await fetch(url.replace(/^ws/, 'http'))).status).toBe(426);
  });

  it('gives a ticket to a session sent as a bearer token as well as to the cookie, and the socket is the same for both', async () => {
    const guest = await server.player();
    const byCookie = await ScriptedClient.open(server, guest, matchId, { via: 'cookie' });
    const byToken = await ScriptedClient.open(server, guest, matchId, { via: 'bearer' });
    issued.push(byCookie.ticket, byToken.ticket);
    const [a, b] = [await byCookie.waitFor('lobby.state'), await byToken.waitFor('lobby.state')];
    expect(a.d.you).toEqual(b.d.you);
    expect(a.d.you).toMatchObject({ userId: guest.userId, role: 'visitor', seat: null });
    expect((await byToken.request('lobby.seat', { seat: 1 })).t).toBe('ack');
    // The other socket of the same identity sees the seat change.
    await byCookie.waitUntil(() => byCookie.seat() === 1, 'the seat on the other socket');
    expect((await byCookie.request('lobby.leave')).t).toBe('ack');
    byCookie.close();
    byToken.close();
    await Promise.all([byCookie.closed, byToken.closed]);
    // Without a session there is no ticket.
    const anonymous = await fetch(`${server.url}/api/matches/${matchId}/connect`, { method: 'POST', headers: { origin: server.webOrigin } });
    expect(anonymous.status).toBe(401);
  });

  it('closes a frame over 16 KB with 1009 and takes one of exactly 16 KB', async () => {
    const client = await ScriptedClient.open(server, host, matchId);
    issued.push(client.ticket);
    await client.waitFor('lobby.state');
    const exact = JSON.stringify({ id: 'big', t: 'ping', d: { t0: 1 }, pad: '' });
    const padded = exact.replace('"pad":""', `"pad":"${'x'.repeat(MAX_FRAME_BYTES - exact.length)}"`);
    expect(Buffer.byteLength(padded)).toBe(MAX_FRAME_BYTES);
    client.sendRaw(padded);
    expect((await client.waitFor('pong', (message) => message.re === 'big')).d.t0).toBe(1);
    client.sendRaw(padded.replace('"pad":"', '"pad":"x'));
    expect((await client.closed).code).toBe(1009);
  });

  it('answers a binary frame and broken JSON with BAD_MESSAGE without re, and closes on the third within a minute with 1008', async () => {
    const client = await ScriptedClient.open(server, host, matchId);
    issued.push(client.ticket);
    await client.waitFor('lobby.state');
    client.sendRaw(new Uint8Array([1, 2, 3]));
    client.sendRaw('{not json');
    await client.waitUntil(() => client.all('err').length >= 2, 'two errors');
    for (const err of client.all('err')) {
      expect(err.d.code).toBe('BAD_MESSAGE');
      expect(err).not.toHaveProperty('re');
    }
    // A frame with an id is answered with re, whatever else is wrong with it, and is not counted.
    expect((await client.request('no.such.type', {})).d).toMatchObject({ code: 'BAD_MESSAGE' });
    expect((await client.request('lobby.seat', { seat: 'one' })).d).toMatchObject({ code: 'BAD_MESSAGE' });
    expect(client.closeCode).toBeNull();
    client.sendRaw('[]');
    expect((await client.closed).code).toBe(1008);
  });

  it('refuses the 21st command within a second with RATE_LIMITED', async () => {
    const client = await ScriptedClient.open(server, host, matchId);
    issued.push(client.ticket);
    await client.waitFor('lobby.state');
    const ids = Array.from({ length: 21 }, (_, index) => client.send('ping', { t0: index }));
    await client.waitUntil(() => ids.every((id) => client.answersTo(id).length === 1), 'every answer');
    const answers = ids.map((id) => client.answersTo(id)[0]!);
    expect(answers.filter((answer) => answer.t === 'pong')).toHaveLength(20);
    const refused = answers.filter((answer) => answer.t === 'err');
    expect(refused).toHaveLength(1);
    expect(refused[0]!.d).toMatchObject({ code: 'RATE_LIMITED', detail: { retryAfterMs: expect.any(Number) } });
    client.close();
    await client.closed;
  });

  it('lets exactly one of two upgrades at once with one ticket in', async () => {
    // Review of PR #48, finding 8.
    const { url, ticket } = await ticketFor(await server.player());
    const both = await Promise.all([0, 1].map(() => rawUpgrade(url, { origin: server.webOrigin, 'sec-websocket-protocol': protocols(ticket) })));
    expect(both.map((answer) => answer.status).sort()).toEqual([101, 401]);
  });

  it(`refuses an identity's 6th socket to one match with 429 at connect and before the upgrade, and lets it in once one closes`, async () => {
    // Review of PR #48, finding 3.
    const player = await server.player();
    // A ticket taken while the identity still had room, used once it has none.
    const sixth = await ticketFor(player);
    const clients: ScriptedClient[] = [];
    for (let i = 0; i < 5; i += 1) {
      const client = await ScriptedClient.open(server, player, matchId);
      issued.push(client.ticket);
      await client.waitFor('lobby.state');
      clients.push(client);
    }
    // `connect` already says so (contract section 1)...
    const full = await server.connect(player, matchId);
    expect(full.status).toBe(429);
    expect(full.headers.get('retry-after')).toBe('1');
    expect(((await full.json()) as { code: string }).code).toBe('RATE_LIMITED');
    // ...and the upgrade counts again.
    const refused = await rawUpgrade(sixth.url, { origin: server.webOrigin, 'sec-websocket-protocol': protocols(sixth.ticket) });
    expect(refused.status).toBe(429);
    expect(refused.headers['sec-websocket-protocol']).toBeUndefined();
    // Another identity and another match are counted apart.
    const other = await ticketFor(await server.player());
    expect((await rawUpgrade(other.url, { origin: server.webOrigin, 'sec-websocket-protocol': protocols(other.ticket) })).status).toBe(101);
    const elsewhere = await ticketFor(player, otherMatchId);
    expect((await rawUpgrade(elsewhere.url, { origin: server.webOrigin, 'sec-websocket-protocol': protocols(elsewhere.ticket) })).status).toBe(101);
    clients[0]!.close();
    await clients[0]!.closed;
    const again = await ScriptedClient.open(server, player, matchId);
    issued.push(again.ticket);
    await again.waitFor('lobby.state');
    for (const client of [...clients.slice(1), again]) client.close();
    await Promise.all([...clients.slice(1), again].map((client) => client.closed));
  });

  it('counts connect calls, 30 a minute per identity and per client address, with 429 and Retry-After past them', async () => {
    // Review of PR #48, finding 3. Each run uses fresh identities and addresses: the buckets outlive it.
    const player = await server.player();
    for (let i = 0; i < 30; i += 1) expect((await server.connect(player, matchId)).status).toBe(200);
    const over = await server.connect(player, matchId);
    expect(over.status).toBe(429);
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(((await over.json()) as { code: string }).code).toBe('RATE_LIMITED');
    // The same identity from another address is still refused; another identity from the full address too.
    const fresh = await server.player();
    expect((await server.connect({ ...player, address: fresh.address }, matchId)).status).toBe(429);
    expect((await server.connect({ ...fresh, address: player.address }, matchId)).status).toBe(429);
    expect((await server.connect(fresh, matchId)).status).toBe(200);
  });

  it('closes the socket with 1008 when its session signs out', async () => {
    // Review of PR #48, finding 2.
    const account = await accountPlayer();
    const client = await ScriptedClient.open(server, account, matchId);
    issued.push(client.ticket);
    await client.waitFor('lobby.state');
    const out = await server.accounts.post('/api/auth/sign-out', {}, account.cookie, { 'x-forwarded-for': account.address });
    expect(out.status).toBe(200);
    expect((await client.closed).code).toBe(1008);
    // The signed-out session gets no new ticket either.
    expect((await server.connect(account, matchId)).status).toBe(401);
  });

  it('closes the sockets of the other sessions with 1008 when they are signed out, and keeps the asker\'s', async () => {
    const account = await accountPlayer();
    const signedIn = await server.accounts.signIn(account.email, undefined, account.address);
    expect(signedIn.status).toBe(200);
    const second: Player = { ...account, ...server.accounts.sessionOf(signedIn) };
    const first = await ScriptedClient.open(server, account, matchId);
    const kept = await ScriptedClient.open(server, second, matchId);
    issued.push(first.ticket, kept.ticket);
    await Promise.all([first.waitFor('lobby.state'), kept.waitFor('lobby.state')]);
    const revoked = await server.accounts.post('/api/auth/revoke-other-sessions', {}, second.cookie, { 'x-forwarded-for': second.address });
    expect(revoked.status).toBe(200);
    expect((await first.closed).code).toBe(1008);
    expect((await kept.request('ping', { t0: 1 })).t).toBe('pong');
    expect(kept.closeCode).toBeNull();
    kept.close();
    await kept.closed;
  });

  it('closes a guest\'s socket with 1008 when the guest upgrades, and the new session connects again', async () => {
    // Review of PR #48, round 2, finding 1.
    const guest = await server.player();
    const client = await ScriptedClient.open(server, guest, matchId);
    issued.push(client.ticket);
    await client.waitFor('lobby.state');
    const upgraded = await server.accounts.request('/api/me/upgrade', {
      method: 'POST',
      headers: { origin: server.webOrigin, cookie: guest.cookie, 'x-forwarded-for': guest.address },
      body: { email: freshEmail('upgraded'), password: PASSWORD, handle: freshHandle(), ...TERMS, ageConfirmed: true },
    });
    expect(upgraded.status, await upgraded.clone().text()).toBe(200);
    expect((await client.closed).code).toBe(1008);
    // A request with the cookie gets the new session as a cookie only.
    const cookie = upgraded.headers.getSetCookie().find((line) => line.startsWith(`${SESSION_COOKIE}=`))?.split(';')[0] ?? '';
    expect(cookie.length).toBeGreaterThan(SESSION_COOKIE.length + 1);
    expect(cookie).not.toBe(guest.cookie);
    const account: Player = { ...guest, cookie };
    const back = await ScriptedClient.open(server, account, matchId);
    issued.push(back.ticket);
    expect((await back.waitFor('lobby.state')).d.you.userId).toBe(guest.userId);
    back.close();
    await back.closed;
  });

  it('closes the sockets of the account whose password was reset with 1008, and only those', async () => {
    // Review of PR #48, round 2, finding 2.
    const [reset, bystander] = [await accountPlayer(), await accountPlayer()];
    const resetClient = await ScriptedClient.open(server, reset, matchId);
    const bystanderClient = await ScriptedClient.open(server, bystander, matchId);
    issued.push(resetClient.ticket, bystanderClient.ticket);
    await Promise.all([resetClient.waitFor('lobby.state'), bystanderClient.waitFor('lobby.state')]);
    expect((await server.accounts.askReset(reset.email)).status).toBe(200);
    const token = await server.accounts.resetToken(reset.email);
    const done = await server.accounts.post('/api/auth/reset-password', { token, newPassword: 'fixture-password-2' }, undefined, { 'x-forwarded-for': freshAddress() });
    expect(done.status).toBe(200);
    expect((await resetClient.closed).code).toBe(1008);
    expect((await bystanderClient.request('ping', { t0: 1 })).t).toBe('pong');
    expect(bystanderClient.closeCode).toBeNull();
    bystanderClient.close();
    await bystanderClient.closed;
  });

  it('closes the sockets of an account that deletes itself with 1008, and only those (003 T063)', async () => {
    // From the review of PR #48: a deletion ends every session of the identity, so live play is told.
    const [deleted, bystander] = [await accountPlayer(), await accountPlayer()];
    const byCookie = await ScriptedClient.open(server, deleted, matchId, { via: 'cookie' });
    const byToken = await ScriptedClient.open(server, deleted, matchId, { via: 'bearer' });
    const bystanderClient = await ScriptedClient.open(server, bystander, matchId);
    issued.push(byCookie.ticket, byToken.ticket, bystanderClient.ticket);
    await Promise.all([byCookie.waitFor('lobby.state'), byToken.waitFor('lobby.state'), bystanderClient.waitFor('lobby.state')]);
    // The account signed in a moment ago, so the deletion's 5 minutes hold.
    const gone = await server.accounts.request('/api/me/delete', {
      method: 'POST',
      headers: { origin: server.webOrigin, cookie: deleted.cookie, 'x-forwarded-for': deleted.address },
      body: { confirm: 'DELETE' },
    });
    expect(gone.status, await gone.clone().text()).toBe(204);
    expect((await byCookie.closed).code).toBe(1008);
    expect((await byToken.closed).code).toBe(1008);
    // No new ticket for the deleted identity.
    expect((await server.connect(deleted, matchId)).status).toBe(401);
    expect((await bystanderClient.request('ping', { t0: 1 })).t).toBe('pong');
    expect(bystanderClient.closeCode).toBeNull();
    bystanderClient.close();
    await bystanderClient.closed;
  });

  it('never writes a ticket to its output', () => {
    expect(issued.length).toBeGreaterThan(5);
    const output = server.output();
    for (const ticket of issued) expect(output).not.toContain(ticket);
  });
});
