// T026, T039, T043: the match shell over a connection that a fake socket has brought into each state.
// The shell is rendered to markup; the board is a stand-in that writes down what it was handed.
import type { Component } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MatchShell from '../../src/match/MatchShell.svelte';
import type { MatchConnection } from '../../src/match/socket.ts';
import type { GameBoardProps } from '../../src/match/types.ts';
import StubBoard from './StubBoard.svelte';
import { MATCH_ID, SERVER_NOW, SPECTATOR, harness, lobbyState, matchStep, matchSync, refusal } from './fakes.ts';
import { attrs, elements, html, openingTag, text } from '../../src/testing/html.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const board = StubBoard as unknown as Component<GameBoardProps>;

function shell(connection: MatchConnection, change: Partial<{ board: Component<GameBoardProps> | null }> = {}): string {
  return html(MatchShell, { matchId: MATCH_ID, board, connection, bots: [{ id: 'random', label: 'Random bidder' }], ...change });
}

/** What the stand-in board was handed, by attribute. */
function handed(markup: string): Record<string, string> {
  const [stub] = elements(markup, 'div', /data-stub-board/);
  expect(stub, 'the board').toBeDefined();
  const tag = openingTag(stub!);
  return Object.fromEntries([...tag.matchAll(/\sdata-([a-z-]+)="([^"]*)"/g)].map((found) => [found[1]!, found[2]!.replace(/&quot;/g, '"')]));
}

const notices = (markup: string): string[] => attrs(markup, 'data-notice');

describe('MatchShell: before the match', () => {
  it('says that it is connecting, and shows no board', async () => {
    const h = harness();
    expect(notices(shell(h.connection))).toEqual(['connecting']);
    h.connection.start();
    await h.settle();
    const markup = shell(h.connection);
    expect(text(markup)).toBe('Connecting to the match…');
    expect(elements(markup, 'div', /data-stub-board/)).toHaveLength(0);
  });

  it('shows the lobby while the room waits', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'lobby.state', d: lobbyState() });
    const markup = shell(h.connection);
    expect(attrs(markup, 'data-phase')).toEqual(['lobby']);
    expect(text(markup)).toContain('Room code K7M2QX');
    expect(text(markup)).toContain('Add bot: Random bidder');
    expect(notices(markup)).toEqual([]);
    expect(elements(markup, 'div', /data-stub-board/)).toHaveLength(0);
  });

  it('says why there is nothing to connect to', async () => {
    for (const [status, code, said] of [
      [403, 'SPECTATORS_OFF', 'This match is not open to spectators.'],
      [404, 'MATCH_NOT_FOUND', 'There is no such match.'],
      [409, 'MATCH_OVER', 'This match has ended.'],
      [401, 'UNAUTHENTICATED', 'You are not signed in. Sign in or play as a guest, then open the match again.'],
    ] as const) {
      const h = harness();
      h.answers.push(refusal(status, code));
      h.connection.start();
      await h.settle();
      expect(text(shell(h.connection))).toBe(said);
    }
  });

  it('says that the room closed, and why', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'lobby.state', d: lobbyState() });
    socket.push({ t: 'lobby.closed', d: { reason: 'idle' } });
    socket.drop(1000);
    expect(text(shell(h.connection))).toBe('This room has closed. Nobody did anything in it for a while.');
  });
});

describe('MatchShell: the match', () => {
  it('shows the countdown with the seats and the board, and lets nobody act yet', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ phase: 'countdown', decision: null, startsAt: SERVER_NOW + 5_000 }) });
    const markup = shell(h.connection);
    expect(attrs(markup, 'data-phase')).toEqual(['countdown']);
    expect(text(elements(markup, 'p', /data-mark="countdown"/)[0]!)).toBe('The match is about to start. Starts in 0:05');
    expect(handed(markup)).toMatchObject({ seat: '0', 'can-act': 'false', decision: 'none' });
    expect(attrs(elements(markup, 'ul', /aria-label="Seats"/)[0]!, 'data-seat')).toEqual(['0', '1', '2']);
  });

  it('hands the board the view untouched, the seat of the connection and the right to act', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ step: 4, locked: [1] }) });
    const given = handed(shell(h.connection));
    expect(given).toMatchObject({ seat: '0', 'can-act': 'true', step: '4', mine: 'null', locked: '1', decision: '4', people: 'ada,Careful bidder,bryn', pending: 'false', refusal: 'none' });
    expect(JSON.parse(given['view']!)).toEqual({ fixture: 'view', step: 4 });
  });

  it('draws the clocks from the server\'s time, whatever the device clock says', async () => {
    const h = harness();
    h.clock.now = SERVER_NOW + 600_000;   // ten minutes fast
    const socket = await h.open();
    h.clock.now += 100;
    socket.push({ t: 'pong', re: socket.of('ping')[0]!.id, now: SERVER_NOW + 50, d: socket.of('ping')[0]!.d });
    socket.push({ t: 'match.sync', now: SERVER_NOW + 100, d: matchSync() });
    h.clock.now += 9_900;   // ten seconds into the decision: 20 s of the turn's 30 are left
    const [clock] = elements(shell(h.connection), 'span', /data-clock="seat"/);
    expect(text(clock!)).toBe('Turn 0:20 Bank 1:00');
  });

  it('does not let a seat act that has answered a decision it cannot revise, that is not asked, or that is not its player\'s', async () => {
    const answered = harness();
    const a = await answered.open();
    const fixed = matchSync({ step: 2, mine: { bid: 3 }, locked: [0] });
    a.push({ t: 'match.sync', d: { ...fixed, decision: { ...fixed.decision!, revisable: false } } });
    expect(handed(shell(answered.connection))).toMatchObject({ 'can-act': 'false', mine: '{"bid":3}' });

    const notAsked = harness();
    const b = await notAsked.open();
    const other = matchSync({ step: 2 });
    b.push({ t: 'match.sync', d: { ...other, decision: { ...other.decision!, seats: [2] } } });
    expect(handed(shell(notAsked.connection))['can-act']).toBe('false');

    const autopilot = harness();
    const c = await autopilot.open();
    c.push({ t: 'match.sync', d: matchSync({ step: 2 }) });
    c.push({ t: 'match.seat', d: { seat: 0, controller: 'autopilot', connected: true, left: null } });
    expect(handed(shell(autopilot.connection))['can-act']).toBe('false');
  });

  it('a revisable decision can be answered again', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ step: 2, mine: { bid: 3 }, locked: [0] }) });
    expect(handed(shell(h.connection))).toMatchObject({ 'can-act': 'true', mine: '{"bid":3}' });
  });

  it('a spectator is told that they watch, gets a board without a seat or a submission, and cannot act', async () => {
    const h = harness();
    const socket = await h.open();
    // `mine` is always null for a spectator; even a server that sent one would not get it to the board.
    socket.push({ t: 'match.sync', d: matchSync({ you: SPECTATOR, step: 4, mine: { bid: 13 } }) });
    const markup = shell(h.connection);
    expect(text(elements(markup, 'p', /data-mark="watching"/)[0]!)).toBe('You are watching this match.');
    expect(handed(markup)).toMatchObject({ seat: 'none', 'can-act': 'false', mine: 'null' });
    expect(elements(markup, 'div', /data-own-seat/)).toHaveLength(0);
    expect(attrs(markup, 'data-action')).toEqual([]);
    expect(attrs(markup, 'data-channel')).toEqual(['spectators']);
    expect(socket.of('act')).toHaveLength(0);
  });

  it('gives a player the table chat', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync() });
    socket.push({ t: 'chat.msg', d: { channel: 'players', from: { seat: 2, handle: 'bryn' }, phrase: 'gl', at: SERVER_NOW } });
    const markup = shell(h.connection);
    expect(attrs(markup, 'data-channel')).toEqual(['players']);
    expect(text(elements(markup, 'ol', /role="log"/)[0]!)).toBe('bryn: Good luck');
  });

  it('says "loading" while the game\'s board is not there yet', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync() });
    const markup = shell(h.connection, { board: null });
    const [section] = elements(markup, 'section', /aria-label="Board"/);
    expect(elements(section!, 'p', /role="status"/).map((line) => text(line))).toEqual(['Loading the game…']);
  });
});

describe('MatchShell: reconnecting (T039)', () => {
  it('shows a "reconnecting" notice as a status and keeps the board on the screen', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ step: 4 }) });
    expect(notices(shell(h.connection))).toEqual([]);

    socket.drop(1012);
    const markup = shell(h.connection);
    const [notice] = elements(markup, 'p', /data-notice="reconnecting"/);
    expect(openingTag(notice!)).toContain('role="status"');
    expect(text(notice!)).toContain('Reconnecting');
    expect(handed(markup)).toMatchObject({ step: '4', 'can-act': 'true' });
    // Commands wait for the connection: the chat's buttons are off, the board keeps its own.
    expect(elements(markup, 'button', /data-phrase/).every((button) => /\sdisabled/.test(openingTag(button)))).toBe(true);

    await vi.advanceTimersByTimeAsync(750);
    h.socket().accept();
    expect(notices(shell(h.connection))).toEqual([]);
  });
});

describe('MatchShell: a player\'s own seat (T043)', () => {
  it('offers "resign" to a player in control', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync() });
    const markup = shell(h.connection);
    expect(attrs(markup, 'data-action')).toEqual(['resign']);
    // It stands below the board, not above everything: the status section has no box for the seat.
    expect(attrs(elements(markup, 'section', /aria-label="Match status"/)[0]!, 'data-own-seat')).toEqual([]);
    const [section] = elements(markup, 'section', /aria-label="Board"/);
    expect(section!.indexOf('data-action="resign"')).toBeGreaterThan(section!.indexOf('data-stub-board'));
  });

  it('shows a player on autopilot the notice and the "take back control" button', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync() });
    socket.push({ t: 'match.seat', d: { seat: 0, controller: 'autopilot', connected: true, left: null } });
    const markup = shell(h.connection);
    expect(notices(markup)).toEqual(['autopilot']);
    expect(text(elements(markup, 'button', /data-action="reclaim"/)[0]!)).toBe('Take back control');
    // Everyone sees the state in the seat list too.
    expect(text(elements(markup, 'li', /data-seat="0"/)[0]!)).toContain('Autopilot');
  });

  it('shows a forfeited player what happened: a bot plays the seat, and they can keep watching', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync() });
    socket.push({ t: 'match.seat', d: { seat: 0, controller: 'bot', connected: true, left: 'forfeited' } });
    const markup = shell(h.connection);
    expect(text(elements(markup, 'p', /data-notice="forfeited"/)[0]!)).toBe('You were away too long. A bot plays your seat. You can keep watching.');
    expect(handed(markup)).toMatchObject({ seat: '0', 'can-act': 'false' });   // still their view, nothing to send
    expect(attrs(markup, 'data-action')).toEqual([]);
    // The match goes on for them.
    socket.push(matchStep(1));
    expect(handed(shell(h.connection))['step']).toBe('1');
  });
});

describe('MatchShell: the end', () => {
  it('shows the final ranking with ties as shared places', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ step: 13 }) });
    const outcome = { placements: [{ seat: 0, place: 2 }, { seat: 1, place: 1 }, { seat: 2, place: 2 }], reason: 'complete' };
    socket.push({ t: 'match.end', d: { end: 'complete', step: 13, outcome, seed: 'cd'.repeat(32) } });
    socket.drop(1000);
    const markup = shell(h.connection);
    expect(attrs(markup, 'data-phase')).toEqual(['finished']);
    expect(text(markup)).toContain('The match is over');
    const rows = elements(elements(markup, 'tbody')[0]!, 'tr').map((row) => text(row));
    expect(rows).toEqual(['1st Careful bidder Bot', '2nd shared ada You', '2nd shared bryn']);
    expect(notices(markup)).toEqual([]);
    expect(attrs(markup, 'data-action')).toEqual([]);
    expect(handed(markup)['can-act']).toBe('false');
    // The seed is public now, and still nothing the page needs to show.
    expect(markup).not.toContain('cd'.repeat(32));
  });

  it('shows the ranking to someone who arrives after the end: the match.end that follows the match.sync of an ended match', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ step: 13, phase: 'finished', decision: null, end: { how: 'complete', reason: '' } }) });
    // Between the two messages there is no ranking yet, and nothing invented in its place.
    expect(elements(shell(h.connection), 'tbody')).toHaveLength(0);
    const outcome = { placements: [{ seat: 0, place: 2 }, { seat: 1, place: 1 }, { seat: 2, place: 3 }] };
    socket.push({ t: 'match.end', d: { end: 'complete', step: 13, outcome, seed: 'cd'.repeat(32) } });
    const rows = elements(elements(shell(h.connection), 'tbody')[0]!, 'tr').map((row) => text(row));
    expect(rows).toEqual(['1st Careful bidder Bot', '2nd ada You', '3rd bryn']);
  });

  it('says how a match ended that was not played to its end', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ step: 3 }) });
    const outcome = { placements: [{ seat: 0, place: 1 }, { seat: 1, place: 1 }, { seat: 2, place: 3 }], reason: 'unfinished' };
    socket.push({ t: 'match.end', d: { end: 'all-left', step: 3, outcome, seed: 'cd'.repeat(32) } });
    expect(text(shell(h.connection))).toContain('Every player left, so the match was ranked as it stood.');
  });

  it('says that an aborted match has no result, and shows no ranking', async () => {
    const h = harness();
    const socket = await h.open();
    socket.push({ t: 'match.sync', d: matchSync({ phase: 'countdown', decision: null, startsAt: SERVER_NOW + 5_000 }) });
    socket.push({ t: 'match.end', d: { end: 'aborted', reason: 'never-started' } });
    const markup = shell(h.connection);
    expect(text(elements(markup, 'p', /data-notice="aborted"/)[0]!)).toBe('The match ended without a result: nobody made a move.');
    expect(elements(markup, 'table')).toHaveLength(0);
  });
});
