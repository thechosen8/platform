import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ScriptedClient } from './client.ts';
import { SEALED, selectedRuntimes, skipLiveTests, startLiveServer, type LiveServer, type Player } from './server.ts';
import { closeAll, decisionAt, seatTable, startTable } from './tables.ts';

// T038: the pending store (`m:{matchId}:pending`) holds the moves the host accepted and has not
// resolved: hidden information of every seat that made one. It is never readable through any route:
// no module a route or the socket handler loads reads it, and with a move kept there nothing any
// route answers, nor any frame to another seat or a spectator, carries it or the key.

const serverSrc = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : path.endsWith('.ts') ? [path] : [];
  });
}

describe('the pending store in the source (T038)', () => {
  it('is loaded only by the room, the manager that hands it to rooms, and the start that makes it', () => {
    const loaders = sourceFiles(serverSrc)
      .filter((path) => /(from |import\()'[./]*(match\/)?pending(\.ts)?'/.test(readFileSync(path, 'utf8')))
      .map((path) => relative(serverSrc, path).replaceAll('\\', '/'))
      .sort();
    expect(loaders).toEqual(['match/manager.ts', 'match/room.ts', 'start.ts']);
    // The manager only passes it on: it types it and never reads from it.
    expect(readFileSync(join(serverSrc, 'match', 'manager.ts'), 'utf8')).not.toMatch(/\.list\(|hgetall|pendingKey/);
    // Nothing a route or the socket handler is given carries it.
    for (const path of ['live.ts', 'app.ts', 'ws/match-gateway.ts', ...readdirSync(join(serverSrc, 'routes')).map((name) => `routes/${name}`)]) {
      expect(readFileSync(join(serverSrc, path), 'utf8'), path).not.toMatch(/pending\.ts|PendingStore|m:\$\{|:pending/);
    }
  });
});

describe.skipIf(skipLiveTests).each(selectedRuntimes())('the pending store on %s (T038)', (runtime) => {
  let server: LiveServer;

  beforeAll(async () => {
    server = await startLiveServer(runtime, { turnMs: 20_000 });
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
  }, 30_000);

  it('a kept move reaches no route and no other connection', async () => {
    const table = await seatTable(server, { humans: 2, bots: 1, options: SEALED, spectatorsAllowed: true });
    const matchId = table.room.matchId;
    const [a, b] = table.seats as [ScriptedClient, ScriptedClient];
    await startTable(table);
    const watcherPlayer = await server.player();
    const watcher = await ScriptedClient.open(server, watcherPlayer, matchId);
    await watcher.waitFor('match.sync');

    const step = await decisionAt(a, 0);
    const bid = (step.d.view as { hand: number[] }).hand.at(-1)!;
    const probe = 'pending-probe-5c1e';
    expect((await a.request('act', { step: 0, action: { bid } }, probe)).t).toBe('ack');
    const kept = await server.redis.hgetall(`m:${matchId}:pending`);
    expect(Object.entries(kept).filter(([field]) => field.startsWith('0:')).map(([, text]) => text).join('\n')).toContain(probe);

    // Every route, as each of them, with the move kept.
    const players: Player[] = [a.player, b.player, watcherPlayer];
    const answers: string[] = [];
    for (const who of players) {
      const headers = { cookie: who.cookie, 'x-forwarded-for': who.address, origin: server.webOrigin };
      for (const path of ['/api/me', '/api/me/account', '/api/me/sessions', `/api/rooms/${table.room.code}`, `/api/profiles/${a.player.handle}`, `/api/health`, `/api/matches/${matchId}`, `/api/matches/${matchId}/pending`]) {
        const response = await fetch(`${server.url}${path}`, { headers });
        answers.push(`${path} ${response.status} ${await response.text()}`);
      }
      const connect = await server.connect(who, matchId);
      answers.push(`connect ${connect.status} ${await connect.text()}`);
    }
    for (const answer of answers) {
      expect(answer).not.toContain(probe);
      expect(answer).not.toContain(':pending');
    }
    // The routes that do not exist stay that way.
    expect(answers.filter((answer) => answer.startsWith(`/api/matches/${matchId}`)).map((answer) => answer.split(' ')[1])).toEqual(['404', '404', '404', '404', '404', '404']);

    // A new connection of the other seat and of the spectator: their pictures carry nothing of it.
    const bAgain = await ScriptedClient.open(server, b.player, matchId);
    const bSync = await bAgain.waitFor('match.sync');
    expect(bSync.d.mine).toBeNull();
    const watcherAgain = await ScriptedClient.open(server, watcherPlayer, matchId);
    expect((await watcherAgain.waitFor('match.sync')).d.mine).toBeNull();
    // The seat that made it sees it as its own.
    const aAgain = await ScriptedClient.open(server, a.player, matchId);
    expect((await aAgain.waitFor('match.sync')).d.mine).toEqual({ bid });

    for (const client of [b, bAgain, watcher, watcherAgain]) {
      expect(client.raw.join('\n')).not.toContain(probe);
      expect(client.raw.join('\n')).not.toContain('"mine":{');
    }
    expect(server.output()).not.toContain(probe);

    for (const client of [a, b]) await client.request('resign');
    await watcher.waitFor('match.end');
    // The match is over: the store keeps nothing of it.
    await expect.poll(() => server.redis.exists(`m:${matchId}:pending`), { timeout: 5000 }).toBe(0);
    await closeAll([a, b, watcher, bAgain, watcherAgain, aAgain]);
  }, 60_000);
});
